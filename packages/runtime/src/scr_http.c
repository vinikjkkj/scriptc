/* node:http — the SERVER and CLIENT slices, layered on scr_net.c's
 * native hooks: a hand-written HTTP/1.1 parser (request OR status line,
 * headers, Content-Length / chunked / read-to-EOF bodies, keep-alive)
 * and Node-shaped serializers (the response's writeHead/setHeader/end
 * with Content-Length or chunked framing, the Date header, keep-alive
 * Connection headers; the client's request head with Node's exact
 * header order and framing decisions).
 *
 * The CLIENT (scr_http_request — http.request/http.get): a request with no
 * `agent` keeps its connection for the next one, as through Node's global
 * agent (the pool below); agent: false, createConnection and the runtime's
 * own Agent dial one connection per request and close it with the response. The response is an ordinary ScrHttpReq
 * (IncomingMessage) parsed in RESPONSE mode: status line instead of
 * request line, and a body that may be EOF-delimited; HEAD/204/304
 * responses have none. Error shapes are Node's: the net layer's
 * 'connect ECONNREFUSED ip:port' via the socket's native error hook, a
 * premature close before any response is 'socket hang up' on the
 * request, and mid-body death is 'aborted' on the RESPONSE (the request
 * just closes) — all pinned by the client differential fixtures.
 * Deferred 'close' emits ride the emit QUEUE drained from scr_net.c's
 * proto sweep, so req/res 'close' fire a pass after the work that
 * flagged them, Node's later-than-the-handler ordering (client order:
 * res 'end', req 'close', res 'close').
 * NO external dependencies — the parser implements exactly what the
 * differential fixtures and portless-shaped handlers exercise, and
 * SEMANTICS.md states its bounds honestly.
 *
 * Object model: http.createServer returns an ORDINARY ScrNetServer (the
 * frontend maps http.Server to the same netServer kind — listen/close/
 * address()/error all reuse the net lowering) whose native-connection
 * hook installs one ScrHttpConn parser per accepted socket. ScrHttpReq /
 * ScrHttpRes are lean refcounted handles (the ScrChild story): the req
 * holds the parsed method/url/headers and the body listener lists
 * (dropped when the body completes or the connection dies); the res
 * holds the socket (+1), the pending header list, and the framing state.
 *
 * Keep-alive: HTTP/1.1 requests keep the connection open (1.0 opts in
 * with Connection: keep-alive) and the parser resets for the next
 * request on the same socket, pipelining included; Connection: close —
 * either side — ends the socket after the response finishes. There is NO
 * idle keep-alive timeout in this slice (Node reaps idle connections
 * after server.keepAliveTimeout, 5s — SEMANTICS.md); real clients close
 * their idle sockets and the fixtures' drivers do too.
 *
 * Event dispatch rides scr_net.c wholesale: the request handler and the
 * req 'data'/'end' listeners fire from the socket read path (macrotasks,
 * snapshot semantics, once-before-run), and errors/teardown follow the
 * socket's own story. */
#include "scr_runtime.h"

#include <ctype.h>
#include <math.h> /* INFINITY — the Agent's maxSockets default */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static void scr_http_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

/* ── what may go on the wire (shared with scr_http_ownreq.c) ─────────── */

/* RFC 9110 tchar, one bit per code below 128. */
bool scr_http_is_token(const ScrStr *s) {
  static const uint64_t tchar[2] = {0x03ff6cfa00000000ull, 0x57ffffffc7fffffeull};
  if (s->len == 0) return false;
  for (size_t i = 0; i < s->len; i++) {
    unsigned char ch = (unsigned char)s->data[i];
    if (ch >= 128 || ((tchar[ch >> 6] >> (ch & 63)) & 1) == 0) return false;
  }
  return true;
}

/* A field value or reason phrase holds only tab, printable ASCII and U+0080..U+00FF (UTF-8 lead bytes below 0xc4). */
bool scr_http_has_bad_char(const ScrStr *s) {
  for (size_t i = 0; i < s->len; i++) {
    unsigned char ch = (unsigned char)s->data[i];
    if ((ch < 0x20 && ch != '\t') || ch == 0x7f || ch >= 0xc4) return true;
  }
  return false;
}

/* Node's validateHeaderName then validateHeaderValue, over strings: false with the TypeError pending. */
static bool scr_http_header_ok(const ScrStr *name, const ScrStr *value) {
  const bool named = scr_http_is_token(name);
  if (named && !scr_http_has_bad_char(value)) return true;
  char msg[256];
  int shown = (int)(name->len < 150 ? name->len : 150);
  int n = named ? snprintf(msg, sizeof msg, "Invalid character in header content [\"%.*s\"]", shown, name->data)
                : snprintf(msg, sizeof msg, "Header name must be a valid HTTP token [\"%.*s\"]", shown, name->data);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, named ? "ERR_INVALID_CHAR" : "ERR_INVALID_HTTP_TOKEN");
  return false;
}

/* Node's `aborted` on a request/response whose body was cut short. It is
 * a connReset exception there, so it carries `code: 'ECONNRESET'`
 * (measured, v25.9.0 — repro-inc/m5.mjs), and the MESSAGE fan-out cannot
 * deliver that: the shared adapter recovers a code by reading an errno
 * NAME back out of the text, and "aborted" contains none, so every
 * listener that asked for the object got `code: undefined`. Firing the
 * OBJECT — the destroy(err) route, one event over — carries it. */
static void scr_http_fire_aborted(ScrNetLs *ls, ScrHttpReq *req) {
  ScrStr *msg = scr_str_new("aborted", 7);
  ScrError *e = scr_error_new(0 /* Error */, msg);
  scr_error_set_code(e, "ECONNRESET");
  scr_net_fire_err_obj_this(ls, e, req, SCR_DYNH_HTTP_REQ);
  scr_error_release(e);
  scr_str_release(msg);
}

/* Node's STATUS_CODES, the whole table: the default reason phrases and `http.STATUS_CODES` read the same rows. */
#define SCR_HTTP_STATUS(X) \
  X(100, "Continue") \
  X(101, "Switching Protocols") \
  X(102, "Processing") \
  X(103, "Early Hints") \
  X(200, "OK") \
  X(201, "Created") \
  X(202, "Accepted") \
  X(203, "Non-Authoritative Information") \
  X(204, "No Content") \
  X(205, "Reset Content") \
  X(206, "Partial Content") \
  X(207, "Multi-Status") \
  X(208, "Already Reported") \
  X(226, "IM Used") \
  X(300, "Multiple Choices") \
  X(301, "Moved Permanently") \
  X(302, "Found") \
  X(303, "See Other") \
  X(304, "Not Modified") \
  X(305, "Use Proxy") \
  X(307, "Temporary Redirect") \
  X(308, "Permanent Redirect") \
  X(400, "Bad Request") \
  X(401, "Unauthorized") \
  X(402, "Payment Required") \
  X(403, "Forbidden") \
  X(404, "Not Found") \
  X(405, "Method Not Allowed") \
  X(406, "Not Acceptable") \
  X(407, "Proxy Authentication Required") \
  X(408, "Request Timeout") \
  X(409, "Conflict") \
  X(410, "Gone") \
  X(411, "Length Required") \
  X(412, "Precondition Failed") \
  X(413, "Payload Too Large") \
  X(414, "URI Too Long") \
  X(415, "Unsupported Media Type") \
  X(416, "Range Not Satisfiable") \
  X(417, "Expectation Failed") \
  X(418, "I'm a Teapot") \
  X(421, "Misdirected Request") \
  X(422, "Unprocessable Entity") \
  X(423, "Locked") \
  X(424, "Failed Dependency") \
  X(425, "Too Early") \
  X(426, "Upgrade Required") \
  X(428, "Precondition Required") \
  X(429, "Too Many Requests") \
  X(431, "Request Header Fields Too Large") \
  X(451, "Unavailable For Legal Reasons") \
  X(500, "Internal Server Error") \
  X(501, "Not Implemented") \
  X(502, "Bad Gateway") \
  X(503, "Service Unavailable") \
  X(504, "Gateway Timeout") \
  X(505, "HTTP Version Not Supported") \
  X(506, "Variant Also Negotiates") \
  X(507, "Insufficient Storage") \
  X(508, "Loop Detected") \
  X(509, "Bandwidth Limit Exceeded") \
  X(510, "Not Extended") \
  X(511, "Network Authentication Required")

static const char *scr_http_reason(int code) {
  switch (code) {
#define SCR_HTTP_STATUS_CASE(c, t) case c: return t;
  SCR_HTTP_STATUS(SCR_HTTP_STATUS_CASE)
#undef SCR_HTTP_STATUS_CASE
  default: return "unknown";
  }
}

/* The object a program reads: one per process (identity and writes persist, as in Node). Returns +1. */
static ScrDyn *scr_http_status_table = NULL;
static void scr_http_status_teardown(void) {
  scr_dyn_release(scr_http_status_table);
  scr_http_status_table = NULL;
}
ScrDyn *scr_http_status_codes(void) {
  if (scr_http_status_table == NULL) {
    static const struct { const char *key; const char *text; } rows[] = {
#define SCR_HTTP_STATUS_ROW(c, t) {#c, t},
        SCR_HTTP_STATUS(SCR_HTTP_STATUS_ROW)
#undef SCR_HTTP_STATUS_ROW
    };
    scr_http_status_table = scr_dyn_new_obj();
    for (size_t i = 0; i < sizeof rows / sizeof *rows; i++) {
      ScrStr *k = scr_str_new(rows[i].key, strlen(rows[i].key));
      ScrStr *t = scr_str_new(rows[i].text, strlen(rows[i].text));
      ScrDyn *v = scr_dyn_new_str(t);
      scr_dyn_key_set(scr_http_status_table, k, v);
      scr_dyn_release(v);
      scr_str_release(t);
      scr_str_release(k);
    }
    scr_atexit(scr_http_status_teardown);
  }
  return scr_dyn_retain(scr_http_status_table);
}

/* ── the h2 compat transport seam ────────────────────────────────────────
 *
 * Http2ServerRequest/Http2ServerResponse ARE these req/res handles: the
 * http/1 surface is the API template, the h2 stream machinery is the
 * transport. scr_http2.c (linked exactly when the program uses the real
 * h2 surface — this unit can link WITHOUT it) installs a vtable for the
 * response write paths (HEADERS/DATA frames instead of HTTP/1 bytes) and
 * a request-registration hook so server.on("request", ...) on an
 * h2-tagged server ctx routes to the h2 request list. The vtable's
 * typedef lives in scr_runtime.h (both units name it). */
static const ScrHttpH2Ops *scr_http_h2_ops = NULL;
static void (*scr_http_h2_request_hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                        void *fn, bool once) = NULL;

void scr_http_set_h2_ops(const ScrHttpH2Ops *ops) { scr_http_h2_ops = ops; }

void scr_http_set_h2_request_hook(void (*hook)(void *h2ctx, ScrClosure *cb, void *fn, bool once)) {
  scr_http_h2_request_hook = hook;
}

/* ── the request handle ──────────────────────────────────────────────── */

struct ScrHttpReq {
  size_t rc;
  int status;      /* -1 on server requests (Node's undefined statusCode) */
  ScrStr *method;
  ScrStr *url;
  ScrNetSocket *sock; /* +1 — req.socket, may be NULL defensively */
  void *h2_stream; /* +1 through scr_http_h2_ops — the h2 compat request's
                    * stream (destroy() RSTs it, never the shared socket) */
  ScrStr **hnames;  /* lowercased */
  ScrStr **hnames_raw; /* arrival case — rawHeaders */
  ScrStr **hvalues;
  size_t nheaders;
  ScrStr *status_msg; /* client responses' reason phrase; NULL on server requests */
  ScrNetLs data_ls, end_ls, err_ls, close_ls;
  ScrNetLs timeout_ls; /* req.setTimeout's cb / req.on('timeout'): Node's socketOnTimeout fires it while the request is incomplete */
  /* pipe destinations (req.pipe(...) — one of each kind, +1; released at
   * finish, so a piped destination never outlives the body) */
  ScrHttpRes *pipe_res;
  struct ScrHttpClientReq *pipe_client;
  ScrNetSocket *pipe_sock;
  bool ended; /* body complete (or connection dead): data/end drop */
  /* `ended` is "this message is done, one way or another" — it is the
   * guard on data/end delivery, and a body CUT SHORT sets it too. Node's
   * `complete` / `readableEnded` mean something narrower: the body
   * arrived in full and 'end' was emitted. Measured (v25.9.0,
   * repro-ef/n7.mjs): through a mid-body teardown both read FALSE at the
   * 'aborted' event and still false at 'close'; through a natural end
   * both read true. Reading `ended` for them answered true on the
   * aborted path — silently, since a cut-short body reaches 'close'
   * either way. */
  bool completed;
  bool enc_utf8; /* setEncoding('utf8'): 'data' delivers strings */
  bool http10;   /* the parsed request/status line's version (httpVersion) */
  bool http2;    /* an h2 compat request (httpVersion "2.0") */
  bool aborted;  /* h2: the stream died with our writable side open */
  bool close_queued;
  bool close_emitted; /* settled: err/close listeners dropped */
  bool join_dup; /* joinDuplicateHeaders: repeated names read joined ", " */
  /* Not flowing: arrived body bytes buffer in pend and 'end' defers
   * (end_pending) until a consumer starts the flow, which drains through
   * the emit queue, never the consumer's stack. An http/1 message starts
   * this way (Node's IncomingMessage is a Readable nobody has read yet);
   * 'data', resume() and pipe() start it, pause() holds it again. Past the
   * stream's high-water mark the socket stops being read (held). */
  bool paused;
  bool user_paused;   /* pause() was called: a new 'data' listener does not resume */
  bool held;          /* this message holds its socket's reads */
  bool close_pending; /* 'close' waits for the deferred 'end' */
  bool socket_waits;  /* the agent gets its socket back at that 'end' */
  struct ScrHttpClientReq *end_client; /* BORROWED (the registry holds it until its 'close'): the request closes after this response's 'end' */
  struct ScrHttpClientReq *keep_client; /* BORROWED: a kept connection's request, released on the tick 'end' queues */
  bool end_pending;
  bool drain_queued;
  char *pend;
  size_t pend_len, pend_cap;
  bool destroyed; /* req.destroy()/the teardown ran — req.destroyed */
  ScrError *destroy_err; /* destroy(err) on this message (+1, NULL = none) */
  bool self_destroyed;   /* destroy() was called on the message itself */
  ScrNetLs aborted_ls; /* req.on('aborted') — the h2 compat event */
  /* The Readable VIEW of this body (scr_http_body.c), OPAQUE here: the
   * request owns exactly one reference to it and gives that reference
   * up through the callback the view installed. Keeping it opaque is
   * what lets scr_http.c stay free of every scr_stream_* symbol, so an
   * http program that never puts a response in a Readable slot links
   * without the stream unit — the scr_http_pipe.c gate, one direction
   * over. NULL until the first conversion; the slot is also the MEMO,
   * so a second conversion answers the same stream. */
  void *body_view;
  void (*body_view_settle)(void *);
  void (*body_view_free)(void *);
};


static void scr_http_req_unhold(ScrHttpReq *r);
static void scr_http_req_flow(ScrHttpReq *r);
static void scr_http_req_abandon(ScrHttpReq *r);
static void scr_http_free_later(struct ScrHttpClientReq *c);
static void scr_http_req_after_end(ScrHttpReq *r);
static void scr_http_req_dump(ScrHttpReq *r);
struct ScrHttpConn;
struct ScrHttpClientReq;
static void scr_http_client_leave_socket(struct ScrHttpConn *conn, struct ScrHttpClientReq *c);

ScrHttpReq *scr_http_req_retain(ScrHttpReq *r) {
  if (r->rc != SIZE_MAX) r->rc++;
  return r;
}

/* req.setEncoding(enc) — IncomingMessage's readable setEncoding (server
 * requests and client responses alike): utf8 flips 'data' delivery to
 * strings (the chunk-encoding window); other REAL Node encodings meet
 * the loud not-supported ladder; unknown names throw Node's
 * ERR_UNKNOWN_ENCODING TypeError. */
void scr_http_req_set_encoding(ScrHttpReq *r, ScrStr *enc /*borrowed*/) {
  if ((enc->len == 4 && memcmp(enc->data, "utf8", 4) == 0) ||
      (enc->len == 5 && memcmp(enc->data, "utf-8", 5) == 0)) {
    r->enc_utf8 = true;
    return;
  }
  static const char *const known[] = { "ascii", "latin1", "binary", "base64",
    "base64url", "hex", "ucs2", "ucs-2", "utf16le", "utf-16le", NULL };
  for (size_t i = 0; known[i]; i++) {
    if (enc->len == strlen(known[i]) && memcmp(enc->data, known[i], enc->len) == 0) {
      char msg[128];
      int n = snprintf(msg, sizeof msg, "setEncoding('%s') is not supported yet (only 'utf8' here)",
                       known[i]);
      scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
      return;
    }
  }
  char msg[128];
  int n = snprintf(msg, sizeof msg, "Unknown encoding: %.*s",
                   (int)(enc->len < 64 ? enc->len : 64), enc->data);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_UNKNOWN_ENCODING");
}

void scr_http_req_release(ScrHttpReq *r) {
  if (!r || r->rc == SIZE_MAX) return;
  if (--r->rc == 0) {
    scr_str_release(r->method);
    scr_str_release(r->url);
    for (size_t i = 0; i < r->nheaders; i++) {
      scr_str_release(r->hnames[i]);
      scr_str_release(r->hnames_raw[i]);
      scr_str_release(r->hvalues[i]);
    }
    free(r->hnames);
    free(r->hnames_raw);
    free(r->hvalues);
    scr_str_release(r->status_msg);
    scr_net_ls_drop(&r->data_ls);
    scr_net_ls_drop(&r->end_ls);
    scr_net_ls_drop(&r->err_ls);
    scr_net_ls_drop(&r->close_ls);
    scr_net_ls_drop(&r->aborted_ls);
    scr_net_ls_drop(&r->timeout_ls);
    scr_http_res_release(r->pipe_res);
    scr_http_client_release(r->pipe_client);
    scr_net_sock_release(r->pipe_sock);
    free(r->pend);
    scr_http_req_unhold(r);
    if (r->destroy_err) scr_error_release(r->destroy_err);
    if (r->sock) scr_net_sock_release(r->sock);
    if (r->h2_stream) scr_http_h2_ops->release(r->h2_stream);
    /* AFTER the listener lists have dropped: the view's four listeners
     * hold it, and its free callback releases the stream, whose own
     * teardown must not find a listener list mid-free. */
    if (r->body_view != NULL) {
      void *v = r->body_view;
      void (*freefn)(void *) = r->body_view_free;
      r->body_view = NULL;
      freefn(v);
    }
    scr_httpmsg_free_note();
    free(r);
  }
}

/* The Readable-view slot (scr_http_body.c owns what goes in it). */
void *scr_http_req_body_view(ScrHttpReq *r) { return r->body_view; }
void scr_http_req_attach_body_view(ScrHttpReq *r, void *view, void (*settle)(void *),
                                    void (*freefn)(void *)) {
  r->body_view = view;
  r->body_view_settle = settle;
  r->body_view_free = freefn;
}

void *scr_http_req_retain_v(void *p) { return scr_http_req_retain((ScrHttpReq *)p); }
void scr_http_req_release_v(void *p) { scr_http_req_release((ScrHttpReq *)p); }

ScrStr *scr_http_req_url(ScrHttpReq *r) { return scr_str_retain(r->url); }
ScrStr *scr_http_req_method(ScrHttpReq *r) { return scr_str_retain(r->method); }

/* Case-insensitive equality of two lowercased-vs-any names. */
static bool scr_http_name_eq(const ScrStr *lower, const ScrStr *name) {
  if (lower->len != name->len) return false;
  for (size_t j = 0; j < name->len; j++) {
    if (lower->data[j] != (char)tolower((unsigned char)name->data[j])) return false;
  }
  return true;
}

/* The joined ", " value of every occurrence of hnames[i]'s name — the
 * joinDuplicateHeaders read (createServer option): Node joins repeats
 * where the default keeps the first. Always +1. */
static ScrStr *scr_http_req_joined_value(ScrHttpReq *r, size_t i) {
  size_t total = 0, count = 0;
  for (size_t k = 0; k < r->nheaders; k++) {
    if (scr_http_name_eq(r->hnames[k], r->hnames[i])) {
      total += r->hvalues[k]->len;
      count++;
    }
  }
  if (count == 1) return scr_str_retain(r->hvalues[i]);
  char *buf = malloc(total + (count - 1) * 2 + 1);
  if (!buf) scr_http_oom();
  size_t off = 0;
  for (size_t k = 0; k < r->nheaders; k++) {
    if (!scr_http_name_eq(r->hnames[k], r->hnames[i])) continue;
    if (off > 0) {
      memcpy(buf + off, ", ", 2);
      off += 2;
    }
    memcpy(buf + off, r->hvalues[k]->data, r->hvalues[k]->len);
    off += r->hvalues[k]->len;
  }
  ScrStr *out = scr_str_new(buf, off);
  free(buf);
  return out;
}

/* The snapshot pairs behind `{ ...req.headers }` (the record-building
 * helper's feed): [lowercased name, value, ...] in arrival order — the
 * same keys the per-name reads answer (under joinDuplicateHeaders a
 * repeated name appears once, at its first position, joined). Always a
 * fresh +1 array. */
ScrArr *scr_http_req_header_pairs(ScrHttpReq *r) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, r->nheaders * 2);
  for (size_t i = 0; i < r->nheaders; i++) {
    if (r->join_dup) {
      bool seen = false;
      for (size_t k = 0; k < i && !seen; k++) {
        seen = scr_http_name_eq(r->hnames[k], r->hnames[i]);
      }
      if (seen) continue;
      scr_arr_push_ref(out, scr_str_retain(r->hnames[i]));
      scr_arr_push_ref(out, scr_http_req_joined_value(r, i));
      continue;
    }
    scr_arr_push_ref(out, scr_str_retain(r->hnames[i]));
    scr_arr_push_ref(out, scr_str_retain(r->hvalues[i]));
  }
  return out;
}

/* req.rawHeaders: [name, value, name, value, ...] in arrival order, names
 * in their ORIGINAL case (Node's shape). Always a fresh +1 array. */
ScrArr *scr_http_req_raw_headers(ScrHttpReq *r) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, r->nheaders * 2);
  for (size_t i = 0; i < r->nheaders; i++) {
    scr_arr_push_ref(out, scr_str_retain(r->hnames_raw[i]));
    scr_arr_push_ref(out, scr_str_retain(r->hvalues[i]));
  }
  return out;
}

/* res.statusMessage: the reason phrase on client responses (+1, "" when
 * the status line carried none); NULL on server requests — the
 * compiler's undefined arm, the statusCode split. */
ScrStr *scr_http_req_status_message(ScrHttpReq *r) {
  return r->status_msg ? scr_str_retain(r->status_msg) : NULL;
}

/* Header lookup by (case-insensitively matched) name: +1 value, or NULL —
 * the compiler's undefined arm, exactly process.envGet's contract. */
ScrStr *scr_http_req_header(ScrHttpReq *r, ScrStr *name) {
  for (size_t i = 0; i < r->nheaders; i++) {
    if (scr_http_name_eq(r->hnames[i], name)) {
      /* joinDuplicateHeaders: every occurrence joins ", " (Node's option);
       * the default answers the first, Node's keep-first rule. */
      return r->join_dup ? scr_http_req_joined_value(r, i) : scr_str_retain(r->hvalues[i]);
    }
  }
  return NULL;
}

/* req.pipe(dest) — the proxy legs: an IncomingMessage body streams into
 * a ServerResponse, a ClientRequest, or a raw socket (chunk-for-chunk, no
 * backpressure — divergence 54's stream model); the body's natural end
 * ends the destination, Node's pipe default. A body that already ended
 * ends the destination NOW (nothing more will flow). */
void scr_http_req_pipe_res(ScrHttpReq *r, ScrHttpRes *dst /*borrowed*/) {
  if (r->ended) {
    scr_http_res_end(dst);
    return;
  }
  if (r->pipe_res) scr_http_res_release(r->pipe_res);
  r->pipe_res = scr_http_res_retain(dst);
  scr_http_req_resume(r);
}

/* socket.pipe(res) — the extended-CONNECT bridge leg: a native reader on
 * the SOURCE socket turns raw chunks into response body writes (the
 * response's own framing applies) and EOF into res.end(), pipe's
 * default. The ctx owns the response (+1, released with the socket's
 * native-reader teardown); errors/closes need no handling here — the
 * caller registers its own socket listeners (the portless cleanup). */
typedef struct {
  ScrHttpRes *res; /* +1 */
} ScrSockResPipe;

static void scr_http_sock_res_data(void *ctx, const char *buf, size_t n) {
  ScrSockResPipe *p = (ScrSockResPipe *)ctx;
  ScrBytes *chunk = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)n));
  if (n > 0) memcpy(chunk->data, buf, n);
  scr_http_res_write_bytes(p->res, chunk);
  scr_bytes_release(chunk);
}

static void scr_http_sock_res_eof(void *ctx) {
  ScrSockResPipe *p = (ScrSockResPipe *)ctx;
  scr_http_res_end(p->res);
}

static void scr_http_sock_res_closed(void *ctx) { (void)ctx; }

static void scr_http_sock_res_free(void *ctx) {
  ScrSockResPipe *p = (ScrSockResPipe *)ctx;
  scr_http_res_release(p->res);
  free(p);
}

void scr_http_sock_pipe_res(ScrNetSocket *src, ScrHttpRes *dst /*borrowed*/) {
  ScrSockResPipe *p = calloc(1, sizeof *p);
  if (!p) scr_http_oom();
  p->res = scr_http_res_retain(dst);
  scr_net_sock_set_native_reader(src, &scr_http_sock_res_data, &scr_http_sock_res_eof,
                                  &scr_http_sock_res_closed, p, &scr_http_sock_res_free);
}

void scr_http_req_pipe_client(ScrHttpReq *r, ScrHttpClientReq *dst /*borrowed*/) {
  if (r->ended) {
    scr_http_client_end(dst);
    return;
  }
  if (r->pipe_client) scr_http_client_release(r->pipe_client);
  r->pipe_client = scr_http_client_retain(dst);
  scr_http_req_resume(r);
}

void scr_http_req_pipe_sock(ScrHttpReq *r, ScrNetSocket *dst /*borrowed*/) {
  if (r->ended) {
    scr_net_sock_end(dst);
    return;
  }
  if (r->pipe_sock) scr_net_sock_release(r->pipe_sock);
  r->pipe_sock = scr_net_sock_retain(dst);
  scr_http_req_resume(r);
}

void scr_http_req_on_data(ScrHttpReq *r, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once) {
  if (r->ended) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->data_ls, cb, (void *)fn, once);
  if (!r->user_paused) scr_http_req_flow(r);
}

void scr_http_req_on_end(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->ended) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->end_ls, cb, NULL, once);
}

double scr_http_req_status(ScrHttpReq *r) { return (double)r->status; }

ScrNetSocket *scr_http_req_socket(ScrHttpReq *r) {
  /* +1; a NULL socket cannot reach the program (every req is built over
   * a live connection), but stay defensive for the emitter's contract */
  return r->sock ? scr_net_sock_retain(r->sock) : NULL;
}

/* the deferred-emit queue lives below (the proto sweep) — resume()'s
 * drain rides it; the parser's deliver and the cork flush live below
 * their callers too */
static void scr_http_emit_push(int kind, void *h /*moves +1*/);
static void scr_http_req_deliver(ScrHttpReq *r, const char *data, size_t n);
static void scr_http_res_cork_flush(ScrHttpRes *r);
#define SCR_HTTP_EMIT_REQ_DRAIN_K 6

/* resume(): a flow-control no-op unless pause() held delivery — then the
 * buffered bytes (and a deferred 'end') drain through the emit queue,
 * never the resuming stack. This parser always consumes body bytes
 * (SEMANTICS.md; Node requires the stream to flow). */
static void scr_http_req_unhold(ScrHttpReq *r) {
  if (!r->held) return;
  r->held = false;
  if (r->sock) scr_net_sock_hold(r->sock, false);
}

static void scr_http_req_flow(ScrHttpReq *r) {
  if (!r->paused) return;
  r->paused = false;
  scr_http_req_unhold(r);
  if ((r->pend_len > 0 || r->end_pending) && !r->drain_queued) {
    r->drain_queued = true;
    scr_http_emit_push(SCR_HTTP_EMIT_REQ_DRAIN_K, scr_http_req_retain(r));
  }
}

void scr_http_req_resume(ScrHttpReq *r) {
  r->user_paused = false;
  scr_http_req_flow(r);
}

/* pause(): delivery holds until resume() (scr_http_req_deliver buffers;
 * a completed body's 'end' waits too). */
void scr_http_req_pause(ScrHttpReq *r) {
  if (r->ended) return;
  r->user_paused = true;
  r->paused = true;
}

/* req.setTimeout(ms[, cb]): the underlying socket's idle timer — the cb
 * registers once('timeout') there, Node's delegation. Finished/destroyed
 * messages skip (Node no-ops once the stream is done). */
/* Node's IncomingMessage.setTimeout: `if (callback) this.on('timeout',
 * callback)`, then this.socket.setTimeout(msecs) — validated even after the
 * message ended (the socket is still the connection's, measured). */
void scr_http_req_set_timeout(ScrHttpReq *r, double ms, ScrClosure *cb /*moves, nullable*/) {
  if (!r->sock) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (cb) scr_net_ls_add(&r->timeout_ls, cb, NULL, false);
  scr_net_sock_set_timeout(r->sock, ms);
}

/* The typed answer: the message (+1), or NULL with the throw pending. */
ScrHttpReq *scr_http_req_set_timeout_ret(ScrHttpReq *r, double ms, ScrClosure *cb /*moves, nullable*/) {
  scr_http_req_set_timeout(r, ms, cb);
  if (scr_exc_pending()) return NULL;
  return scr_http_req_retain(r);
}

bool scr_http_req_destroyed_flag(ScrHttpReq *r) { return r->destroyed; }
bool scr_http_req_readable(ScrHttpReq *r) { return !r->ended && !r->destroyed; }

/* destroy(): tears the underlying connection down NOW; the teardown
 * events flow through the socket's native hooks like a peer close. */
void scr_http_req_destroy(ScrHttpReq *r) {
  r->destroyed = true;
  r->self_destroyed = true;
  if (r->end_pending) scr_http_req_abandon(r);
  if (r->h2_stream != NULL) {
    scr_http_h2_ops->destroy(r->h2_stream);
    return;
  }
  if (r->sock) scr_net_sock_destroy(r->sock);
}

static void scr_http_queue_req_aborted(ScrHttpReq *req);

/* destroy(err), before 'end' was emitted. On a client response the error
 * reaches the request's 'error' and then the response's own
 * (scr_http_client_premature). On a server request the request's 'aborted'
 * fires now and its 'error' from the queue. The first destroy wins. */
void scr_http_req_destroy_err(ScrHttpReq *r, ScrError *err /*borrowed*/) {
  if (r->destroyed) return;
  if (err != NULL && !r->completed) {
    r->destroy_err = scr_error_retain(err);
    if (r->status == -1 && r->h2_stream == NULL && !r->close_emitted) {
      scr_http_req_retain(r); /* the listeners below may drop the last one */
      scr_http_h2_req_aborted(r);
      if (!scr_exc_pending()) scr_http_queue_req_aborted(r);
      scr_http_req_destroy(r);
      scr_http_req_release(r);
      return;
    }
  }
  scr_http_req_destroy(r);
}

void scr_http_req_on_error(ScrHttpReq *r, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once) {
  if (r->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->err_ls, cb, (void *)fn, once);
}

void scr_http_req_on_close(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->close_ls, cb, NULL, once);
}

/* req.on('aborted') — the h2 compat event (an http/1 request registers
 * too; the parser lane never fires it, matching its 'error'-only story). */
void scr_http_req_on_aborted(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->close_emitted || r->aborted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->aborted_ls, cb, NULL, once);
}

/* Delivery waits: paused, or resumed with held bytes whose drain has not run yet. What arrives in that window goes behind
 * them, never past them, and 'end' waits for them too. */
static bool scr_http_req_holding(const ScrHttpReq *r) { return r->paused || (r->drain_queued && r->pend_len > 0); }

/* Body completion: 'end' fires, then both listener lists drop (the
 * settle-releases-listeners story — a handler closure capturing its own
 * req cannot cycle past the body). */
static void scr_http_req_finish(ScrHttpReq *r, bool fire) {
  if (r->ended) return;
  if (fire && scr_http_req_holding(r)) {
    /* not flowing: 'end' waits too — the drain finishes the body */
    r->end_pending = true;
    r->completed = true;
    return;
  }
  r->end_pending = false;
  r->ended = true;
  if (fire) r->completed = true; /* `fire` IS "the body arrived in full" */
  /* Node's responseOnEnd runs before the program's 'end' listeners: what it queues comes before what they queue */
  if (fire && r->keep_client != NULL) scr_http_free_later(r->keep_client);
  r->keep_client = NULL;
  if (fire) scr_net_fire0_this(&r->end_ls, r, SCR_DYNH_HTTP_REQ);
  scr_net_ls_drop(&r->data_ls);
  scr_net_ls_drop(&r->end_ls);
  /* pipes: a NATURAL end ends the destination (Node's pipe end:true
   * default); an aborted body just drops the edge — the destination's
   * own error/close story is already running */
  if (r->pipe_res) {
    if (fire) scr_http_res_end(r->pipe_res);
    scr_http_res_release(r->pipe_res);
    r->pipe_res = NULL;
  }
  if (r->pipe_client) {
    if (fire) scr_http_client_end(r->pipe_client);
    scr_http_client_release(r->pipe_client);
    r->pipe_client = NULL;
  }
  if (r->pipe_sock) {
    if (fire) scr_net_sock_end(r->pipe_sock);
    scr_net_sock_release(r->pipe_sock);
    r->pipe_sock = NULL;
  }
}

/* ── the response handle ─────────────────────────────────────────────── */

struct ScrHttpRes {
  size_t rc;
  ScrNetSocket *sock; /* +1; writes after the connection died are no-ops */
  void *h2_stream; /* +1 through scr_http_h2_ops — set on h2 compat
                    * responses; every write path routes to frames */
  struct ScrHttpConn *conn; /* backref, no ref (conn outlives via socket ctx) */
  int status;
  ScrStr *status_msg; /* res.statusMessage / writeHead's reason phrase;
                       * NULL = the status code's default phrase */
  ScrStr **hnames; /* as-set (serialized verbatim, Node keeps the case) */
  ScrStr **hvalues;
  size_t nheaders, cap_headers;
  bool head_sent;
  bool chunked;
  bool no_body;      /* the answer to HEAD, a 204 or a 304: a head and nothing else (Node's _hasBody = false) */
  bool finished;
  bool detached;     /* Node's resOnFinish ran: no socket for setTimeout */
  bool detach_queued;
  bool no_date; /* res.sendDate = false: suppress the implicit Date header */
  bool keep_alive; /* the REQUEST's verdict; Connection: close overrides */
  bool destroyed; /* res.destroy()/teardown — res.destroyed (true in 'close') */
  /* cork()/uncork(): corked counts the nesting (res.writableCorked);
   * writes while corked coalesce in cork_buf and flush as ONE write when
   * the count reaches zero (or at end()) — Node's coalescing, and the
   * h2 lane's single DATA frame. */
  int corked;
  char *cork_buf;
  size_t cork_len, cork_cap;
  /* res.req: the paired request (+1; req never points back — no cycle).
   * A `res.req = null` write clears the READ (req_cleared) — Node's
   * plain-property write. */
  ScrHttpReq *req_ref;
  bool req_cleared;
  ScrNetLs close_ls;
  ScrNetLs finish_ls; /* res.end(cb) — fires deferred once the body went out */
  ScrNetLs timeout_ls; /* res.setTimeout's cb / res.on('timeout'): Node's socketOnTimeout fires it while the response is the socket's */
  ScrNetLs wcb_ls;    /* res.write(chunk, cb) — fires from the queue */
  /* HTTP pipelining: a response whose request was parsed while an earlier one is unanswered has no socket yet (Node's
   * res.socket null). Its wire bytes collect here and it takes the socket when every earlier response has finished. */
  struct ScrHttpRes *pipe_next; /* the next one in request order; the connection owns a ref on each */
  char *held_buf;
  size_t held_len, held_cap;
  bool waiting;         /* behind an earlier response */
  bool orphaned;        /* the connection gave up before this one's turn: its bytes go nowhere */
  bool destroy_on_turn; /* res.destroy() while waiting: the socket goes when it gets here */
  bool req_close;       /* its request was the socket's last (Connection: close, HTTP/1.0 without keep-alive) */
  bool finish_queued;
  bool wcb_queued;
  bool close_queued;
  bool close_emitted;
};

ScrHttpRes *scr_http_res_retain(ScrHttpRes *r) {
  if (r->rc != SIZE_MAX) r->rc++;
  return r;
}

void scr_http_res_release(ScrHttpRes *r) {
  if (!r || r->rc == SIZE_MAX) return;
  if (--r->rc == 0) {
    for (size_t i = 0; i < r->nheaders; i++) {
      scr_str_release(r->hnames[i]);
      scr_str_release(r->hvalues[i]);
    }
    free(r->hnames);
    free(r->hvalues);
    scr_str_release(r->status_msg);
    scr_net_ls_drop(&r->close_ls);
    scr_net_ls_drop(&r->finish_ls);
    scr_net_ls_drop(&r->wcb_ls);
    scr_net_ls_drop(&r->timeout_ls);
    free(r->cork_buf);
    free(r->held_buf);
    if (r->req_ref) scr_http_req_release(r->req_ref);
    if (r->sock) scr_net_sock_release(r->sock);
    if (r->h2_stream) scr_http_h2_ops->release(r->h2_stream);
    scr_httpmsg_free_note();
    free(r);
  }
}

void *scr_http_res_retain_v(void *p) { return scr_http_res_retain((ScrHttpRes *)p); }
void scr_http_res_release_v(void *p) { scr_http_res_release((ScrHttpRes *)p); }

bool scr_http_res_headers_sent(ScrHttpRes *r) { return r->head_sent; }

/* res.statusCode: 200 until assigned (Node's fresh-response default);
 * assignment after the head went out is inert (Node throws on the WRITE
 * paths, not the property — the sent head simply no longer changes). */
double scr_http_res_status_get(ScrHttpRes *r) { return r->status > 0 ? (double)r->status : 200; }

void scr_http_res_status_set(ScrHttpRes *r, double status) {
  if (r->head_sent) return;
  r->status = (int)status;
}

/* res.statusMessage: the assigned reason phrase, or the current status
 * code's default once none was set (Node answers undefined before the
 * head goes out — divergence: this surface is string-typed). */
ScrStr *scr_http_res_status_msg_get(ScrHttpRes *r) {
  if (r->status_msg) return scr_str_retain(r->status_msg);
  const char *reason = scr_http_reason(r->status > 0 ? r->status : 200);
  return scr_str_new(reason, strlen(reason));
}

void scr_http_res_status_msg_set(ScrHttpRes *r, ScrStr *msg /*borrowed*/) {
  if (r->head_sent) return;
  scr_str_release(r->status_msg);
  r->status_msg = scr_str_retain(msg);
}

/* getHeader(name): the value as SET (case-insensitive lookup), +1, or
 * NULL — the compiler's undefined arm. */
ScrStr *scr_http_res_get_header(ScrHttpRes *r, ScrStr *name) {
  for (size_t i = 0; i < r->nheaders; i++) {
    if (r->hnames[i]->len == name->len) {
      bool eq = true;
      for (size_t j = 0; j < name->len && eq; j++) {
        if (tolower((unsigned char)r->hnames[i]->data[j]) !=
            tolower((unsigned char)name->data[j])) eq = false;
      }
      if (eq) return scr_str_retain(r->hvalues[i]);
    }
  }
  return NULL;
}

bool scr_http_res_has_header_named(ScrHttpRes *r, ScrStr *name) {
  ScrStr *v = scr_http_res_get_header(r, name);
  if (v) scr_str_release(v);
  return v != NULL;
}

/* removeHeader(name): drops every case-insensitive match (setHeader keeps
 * one entry per name, but the array-valued writeHead appends repeats). */
void scr_http_res_remove_header(ScrHttpRes *r, ScrStr *name) {
  if (r->head_sent) return; /* Node throws ERR_HTTP_HEADERS_SENT; this slice drops */
  size_t w = 0;
  for (size_t i = 0; i < r->nheaders; i++) {
    bool eq = r->hnames[i]->len == name->len;
    for (size_t j = 0; j < name->len && eq; j++) {
      if (tolower((unsigned char)r->hnames[i]->data[j]) !=
          tolower((unsigned char)name->data[j])) eq = false;
    }
    if (eq) {
      scr_str_release(r->hnames[i]);
      scr_str_release(r->hvalues[i]);
    } else {
      r->hnames[w] = r->hnames[i];
      r->hvalues[w] = r->hvalues[i];
      w++;
    }
  }
  r->nheaders = w;
}

static bool scr_http_res_has_header(ScrHttpRes *r, const char *name) {
  size_t len = strlen(name);
  for (size_t i = 0; i < r->nheaders; i++) {
    if (r->hnames[i]->len == len) {
      bool eq = true;
      for (size_t j = 0; j < len && eq; j++) {
        if (tolower((unsigned char)r->hnames[i]->data[j]) != tolower((unsigned char)name[j])) eq = false;
      }
      if (eq) return true;
    }
  }
  return false;
}

/* Append one header line verbatim (the array-valued writeHead expansion:
 * repeated names each get their own line). */
static bool scr_http_res_append_header(ScrHttpRes *r, ScrStr *name /*borrowed*/,
                                        ScrStr *value /*borrowed*/) {
  if (r->head_sent) return true;
  if (r->h2_stream == NULL && !scr_http_header_ok(name, value)) return false;
  if (r->nheaders == r->cap_headers) {
    r->cap_headers = r->cap_headers ? r->cap_headers * 2 : 8;
    r->hnames = realloc(r->hnames, r->cap_headers * sizeof *r->hnames);
    r->hvalues = realloc(r->hvalues, r->cap_headers * sizeof *r->hvalues);
    if (!r->hnames || !r->hvalues) scr_http_oom();
  }
  r->hnames[r->nheaders] = scr_str_retain(name);
  r->hvalues[r->nheaders] = scr_str_retain(value);
  r->nheaders++;
  return true;
}

/* setHeader: replace-by-name (case-insensitive), Node's semantics. */
static bool scr_http_res_put_header(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/) {
  if (r->head_sent) return true; /* Node throws ERR_HTTP_HEADERS_SENT; slice drops (SEMANTICS) */
  if (r->h2_stream == NULL && !scr_http_header_ok(name, value)) return false;
  for (size_t i = 0; i < r->nheaders; i++) {
    if (r->hnames[i]->len == name->len) {
      bool eq = true;
      for (size_t j = 0; j < name->len && eq; j++) {
        if (tolower((unsigned char)r->hnames[i]->data[j]) != tolower((unsigned char)name->data[j])) eq = false;
      }
      if (eq) {
        scr_str_release(r->hvalues[i]);
        r->hvalues[i] = scr_str_retain(value);
        return true;
      }
    }
  }
  if (r->nheaders == r->cap_headers) {
    r->cap_headers = r->cap_headers ? r->cap_headers * 2 : 8;
    r->hnames = realloc(r->hnames, r->cap_headers * sizeof *r->hnames);
    r->hvalues = realloc(r->hvalues, r->cap_headers * sizeof *r->hvalues);
    if (!r->hnames || !r->hvalues) scr_http_oom();
  }
  r->hnames[r->nheaders] = scr_str_retain(name);
  r->hvalues[r->nheaders] = scr_str_retain(value);
  r->nheaders++;
  return true;
}

/* False leaves the TypeError pending and the header unset. */
void scr_http_res_set_header(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/) {
  (void)scr_http_res_put_header(r, name, value);
}

/* Grow-and-append head builder. */
typedef struct {
  char *data;
  size_t len, cap;
} ScrHttpBuf;

static void scr_http_buf_append(ScrHttpBuf *b, const char *s, size_t n) {
  if (b->len + n > b->cap) {
    size_t cap = b->cap ? b->cap : 512;
    while (cap < b->len + n) cap *= 2;
    b->data = realloc(b->data, cap);
    if (!b->data) scr_http_oom();
    b->cap = cap;
  }
  memcpy(b->data + b->len, s, n);
  b->len += n;
}

static void scr_http_buf_str(ScrHttpBuf *b, const char *s) { scr_http_buf_append(b, s, strlen(s)); }

/* Serializes and sends the head. `body_len` >= 0 fixes Content-Length
 * (the end(data)-before-head path); -1 means chunked unless the user set
 * Content-Length or Transfer-Encoding (Node's useChunkedEncodingByDefault
 * for 1.1). Header order matches Node's storeHeader: user headers as set,
 * then the injected Date / Connection (+Keep-Alive) / framing header. */
static double scr_http_res_keepalive_ms(const ScrHttpRes *r);
/* Where a response's bytes go: the socket, or its own buffer while it waits for its turn. */
static void scr_http_res_wire(ScrHttpRes *r, const char *data, size_t len) {
  if (!r->waiting) {
    if (r->sock) scr_net_sock_write_native(r->sock, data, len);
    return;
  }
  if (r->orphaned || len == 0) return;
  if (r->held_len + len > r->held_cap) {
    size_t cap = r->held_cap ? r->held_cap : 256;
    while (cap < r->held_len + len) cap *= 2;
    r->held_buf = realloc(r->held_buf, cap);
    if (!r->held_buf) scr_http_oom();
    r->held_cap = cap;
  }
  memcpy(r->held_buf + r->held_len, data, len);
  r->held_len += len;
}

/* Node's utcDate: "Wed, 16 Jul 2026 04:20:00 GMT" */
static void scr_http_utc_date(char *out, size_t cap) {
  time_t now = time(NULL);
  struct tm tm;
  gmtime_r(&now, &tm);
  static const char *days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
  static const char *months[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                 "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
  snprintf(out, cap, "%s, %02d %s %04d %02d:%02d:%02d GMT", days[tm.tm_wday], tm.tm_mday, months[tm.tm_mon],
           tm.tm_year + 1900, tm.tm_hour, tm.tm_min, tm.tm_sec);
}

ScrStr *scr_http_date_now(void) {
  char date[64];
  scr_http_utc_date(date, sizeof date);
  return scr_str_new(date, strlen(date));
}

/* False: the reason phrase is not sendable, the TypeError is pending and nothing went out. */
static bool scr_http_res_send_head(ScrHttpRes *r, long long body_len) {
  if (r->head_sent) return true;
  if (__builtin_expect(r->status_msg != NULL, 0) && r->h2_stream == NULL && scr_http_has_bad_char(r->status_msg)) {
    static const char msg[] = "Invalid character in statusMessage";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_CHAR");
    return false;
  }
  r->head_sent = true;
  int status = r->status > 0 ? r->status : 200;
  if (r->h2_stream != NULL) {
    /* the h2 transport: a HEADERS frame — no HTTP/1 framing headers */
    (void)body_len;
    scr_http_h2_ops->respond(r->h2_stream, (double)status, r->hnames, r->hvalues,
                             r->nheaders, !r->no_date);
    return true;
  }
  ScrHttpBuf b = {NULL, 0, 0};
  char line[96];
  snprintf(line, sizeof line, "HTTP/1.1 %d ", status);
  scr_http_buf_str(&b, line);
  /* the assigned reason phrase wins (writeHead's statusMessage argument /
   * the res.statusMessage assignment — "" serializes as an empty phrase,
   * Node's "HTTP/1.1 200 " line) */
  if (r->status_msg) scr_http_buf_append(&b, r->status_msg->data, r->status_msg->len);
  else scr_http_buf_str(&b, scr_http_reason(status));
  scr_http_buf_str(&b, "\r\n");
  for (size_t i = 0; i < r->nheaders; i++) {
    scr_http_buf_append(&b, r->hnames[i]->data, r->hnames[i]->len);
    scr_http_buf_str(&b, ": ");
    scr_http_buf_append(&b, r->hvalues[i]->data, r->hvalues[i]->len);
    scr_http_buf_str(&b, "\r\n");
  }
  if (!r->no_date && !scr_http_res_has_header(r, "date")) {
    char date[64];
    scr_http_utc_date(date, sizeof date);
    scr_http_buf_str(&b, "Date: ");
    scr_http_buf_str(&b, date);
    scr_http_buf_str(&b, "\r\n");
  }
  /* HTTP/1.0 has no chunked framing: a body of no declared length ends with the connection, so Node declares none and keeps
   * no such connection */
  const bool http10 = r->req_ref != NULL && r->req_ref->http10;
  const bool have_len = scr_http_res_has_header(r, "content-length") || scr_http_res_has_header(r, "transfer-encoding");
  if (http10 && !have_len) r->keep_alive = false;
  if (scr_http_res_has_header(r, "connection")) {
    /* the user's own Connection header is serialized already and decides: `close` makes this the last response, anything
     * else keeps the connection (Node's matchHeader) */
    r->keep_alive = !http10 || have_len;
    for (size_t i = 0; i < r->nheaders; i++)
      if (r->hnames[i]->len == 10 && strcasestr(r->hnames[i]->data, "connection") != NULL &&
          strcasestr(r->hvalues[i]->data, "close") != NULL)
        r->keep_alive = false;
  } else if (r->keep_alive) {
    /* Node: Keep-Alive: timeout=<keepAliveTimeout in whole seconds>, and no
     * line at all when the server's keepAliveTimeout is 0. */
    double ka = scr_http_res_keepalive_ms(r);
    scr_http_buf_str(&b, "Connection: keep-alive\r\n");
    if (ka > 0) {
      char ka_line[48];
      snprintf(ka_line, sizeof ka_line, "Keep-Alive: timeout=%lld\r\n", (long long)floor(ka / 1000.0));
      scr_http_buf_str(&b, ka_line);
    }
  } else {
    scr_http_buf_str(&b, "Connection: close\r\n");
  }
  if (status == 204 || status == 304) r->no_body = true;
  if (!have_len && !r->no_body && !http10) {
    if (body_len >= 0) {
      char cl[48];
      snprintf(cl, sizeof cl, "Content-Length: %lld\r\n", body_len);
      scr_http_buf_str(&b, cl);
    } else {
      scr_http_buf_str(&b, "Transfer-Encoding: chunked\r\n");
      r->chunked = true;
    }
  }
  scr_http_buf_str(&b, "\r\n");
  scr_http_res_wire(r, b.data, b.len);
  free(b.data);
  return true;
}

/* Writes while corked coalesce here and flush as ONE write when the
 * cork count reaches zero (or at end()) — Node's coalescing, and one
 * DATA frame on the h2 lane. */
static void scr_http_res_cork_buffer(ScrHttpRes *r, const char *data, size_t len) {
  if (len == 0) return;
  if (r->cork_len + len > r->cork_cap) {
    size_t cap = r->cork_cap ? r->cork_cap : 1024;
    while (cap < r->cork_len + len) cap *= 2;
    r->cork_buf = realloc(r->cork_buf, cap);
    if (!r->cork_buf) scr_http_oom();
    r->cork_cap = cap;
  }
  memcpy(r->cork_buf + r->cork_len, data, len);
  r->cork_len += len;
}

static void scr_http_res_write_raw(ScrHttpRes *r, const char *data, size_t len) {
  if (r->finished) return;
  if (r->corked > 0) {
    scr_http_res_cork_buffer(r, data, len);
    return;
  }
  if (!r->head_sent && !scr_http_res_send_head(r, -1)) return; /* streaming: chunked */
  if (r->h2_stream != NULL) {
    scr_http_h2_ops->write(r->h2_stream, data, len);
    return;
  }
  if (!r->sock || r->no_body) return;
  if (r->chunked) {
    char size[32];
    snprintf(size, sizeof size, "%zx\r\n", len);
    if (len > 0) {
      scr_http_res_wire(r, size, strlen(size));
      scr_http_res_wire(r, data, len);
      scr_http_res_wire(r, "\r\n", 2);
    }
  } else {
    scr_http_res_wire(r, data, len);
  }
}

void scr_http_res_write_str(ScrHttpRes *r, ScrStr *data /*borrowed*/) {
  scr_http_res_write_raw(r, data->data, data->len);
}

void scr_http_res_write_bytes(ScrHttpRes *r, ScrBytes *data /*borrowed*/) {
  scr_http_res_write_raw(r, (const char *)data->data, data->len);
}

/* res.flushHeaders(): the head goes out NOW (streaming framing — chunked
 * unless the user fixed the length; the h2 lane's HEADERS frame). */
void scr_http_res_flush_headers(ScrHttpRes *r) {
  if (!r->head_sent && !r->finished) scr_http_res_send_head(r, -1);
}

/* cork()/uncork(): the count IS res.writableCorked; the last uncork
 * flushes the coalesced bytes as one write. */
void scr_http_res_cork(ScrHttpRes *r) { r->corked++; }

void scr_http_res_uncork(ScrHttpRes *r) {
  if (r->corked == 0) return;
  if (--r->corked == 0) scr_http_res_cork_flush(r);
}

double scr_http_res_writable_corked(ScrHttpRes *r) { return (double)r->corked; }

bool scr_http_res_destroyed_flag(ScrHttpRes *r) { return r->destroyed || r->close_emitted; }

/* res.req — the paired request; a res.req = null write cleared it. */
void scr_http_res_set_req(ScrHttpRes *r, ScrHttpReq *req /*borrowed*/) {
  if (r->req_ref) scr_http_req_release(r->req_ref);
  r->req_ref = req ? scr_http_req_retain(req) : NULL;
}

/* res.setTimeout(ms[, cb]): the socket's idle timer, Node's delegation. */
/* Node's OutgoingMessage.setTimeout: `if (callback) this.on('timeout',
 * callback)` (persistent, before the delay is validated), then the socket's
 * setTimeout. A detached response (its 'finish' ran) has no socket and
 * answers without validation or effect. */
void scr_http_res_set_timeout(ScrHttpRes *r, double ms, ScrClosure *cb /*moves, nullable*/) {
  if (r->detached || !r->sock) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (cb) scr_net_ls_add(&r->timeout_ls, cb, NULL, false);
  scr_net_sock_set_timeout(r->sock, ms);
}

ScrHttpRes *scr_http_res_set_timeout_ret(ScrHttpRes *r, double ms, ScrClosure *cb /*moves, nullable*/) {
  scr_http_res_set_timeout(r, ms, cb);
  if (scr_exc_pending()) return NULL;
  return scr_http_res_retain(r);
}

static void scr_http_conn_response_finished(struct ScrHttpConn *conn, bool keep_alive);
static void scr_http_queue_res_finish(ScrHttpRes *res);
static void scr_http_queue_res_detach(ScrHttpRes *res);
static void scr_http_res_queue_wcb(ScrHttpRes *r);

/* Flush corked bytes as one write (corked already zero, or forced by
 * end()). */
static void scr_http_res_cork_flush(ScrHttpRes *r) {
  if (r->cork_len == 0) return;
  char *held = r->cork_buf;
  size_t held_len = r->cork_len;
  r->cork_buf = NULL;
  r->cork_len = r->cork_cap = 0;
  scr_http_res_write_raw(r, held, held_len);
  free(held);
}

static void scr_http_res_end_raw(ScrHttpRes *r, const char *data, size_t len) {
  if (r->finished) return;
  if (r->corked > 0 || r->cork_len > 0) {
    /* end() flushes every cork level (Node) — the body streamed, so the
     * framing below takes the already-committed streaming path */
    r->corked = 0;
    scr_http_res_cork_flush(r);
    if (r->finished) return; /* a teardown inside the flush */
    if (!r->head_sent && r->status_msg != NULL && scr_exc_pending()) return; /* the flush refused the head */
  }
  if (r->h2_stream != NULL) {
    if (!r->head_sent) (void)scr_http_res_send_head(r, (long long)len); /* h2 carries no reason phrase */
    scr_http_h2_ops->end(r->h2_stream, data, len);
    r->finished = true;
    if (r->finish_ls.n > 0) scr_http_queue_res_finish(r);
    scr_http_queue_res_detach(r);
    return;
  }
  if (!r->head_sent) {
    /* whole body known NOW: Content-Length framing, Node's implicit head */
    if (!scr_http_res_send_head(r, (long long)len)) return;
    if (len > 0 && !r->no_body) scr_http_res_wire(r, data, len);
  } else {
    scr_http_res_write_raw(r, data, len);
    if (r->chunked) scr_http_res_wire(r, "0\r\n\r\n", 5);
  }
  r->finished = true;
  if (r->waiting) return; /* 'finish' and the connection's turn come when the socket does */
  if (r->finish_ls.n > 0) scr_http_queue_res_finish(r);
  scr_http_queue_res_detach(r);
  if (r->conn) scr_http_conn_response_finished(r->conn, r->keep_alive);
}

void scr_http_res_end(ScrHttpRes *r) { scr_http_res_end_raw(r, "", 0); }

void scr_http_res_end_str(ScrHttpRes *r, ScrStr *data /*borrowed*/) {
  scr_http_res_end_raw(r, data->data, data->len);
}

void scr_http_res_end_bytes(ScrHttpRes *r, ScrBytes *data /*borrowed*/) {
  scr_http_res_end_raw(r, (const char *)data->data, data->len);
}

/* A writeHead with headers that threw: Node stores them one by one only on a response that already had one
 * (`had`); otherwise they never became the response's headers. */
static void scr_http_res_forget_unsent(ScrHttpRes *r, size_t had) {
  if (had != 0 || r->head_sent || !scr_exc_pending()) return;
  while (r->nheaders > 0) {
    r->nheaders--;
    scr_str_release(r->hnames[r->nheaders]);
    scr_str_release(r->hvalues[r->nheaders]);
  }
}

void scr_http_res_write_head(ScrHttpRes *r, double status) {
  if (r->head_sent) return;
  r->status = (int)status;
  scr_http_res_send_head(r, -1); /* Node: an explicit writeHead means chunked unless CL was set */
}

/* writeHead(status, { ...literal headers... }): the packed form — names
 * and values arrive as parallel string arrays (evaluation order was the
 * literal's), each setHeader'd, then the head goes out. */
/* writeHead(status, headers) with a CHECKED-DYNAMIC headers value (an
 * untyped JS helper's parameter — the suite's test(headers) idiom): OBJ
 * entries setHeader in insertion order (string values verbatim, numbers
 * via ToString, string arrays one line per element via the append path),
 * then the head goes out. undefined/null headers are the plain head;
 * other kinds throw the ERR_INVALID_ARG_TYPE-flavored fence. */
void scr_http_res_write_head_dyn(ScrHttpRes *r, double status, const ScrDyn *headers) {
  if (r->head_sent) return;
  if (headers->kind == SCR_DYN_UNDEF || headers->kind == SCR_DYN_NULL) {
    scr_http_res_write_head(r, status);
    return;
  }
  if (headers->kind != SCR_DYN_OBJ) {
    scr_dyn_arg_type_fail("headers", "an instance of Object", headers);
    return;
  }
  /* This walk reads the member table directly and has no getter path, so
   * an ENUMERABLE ACCESSOR here would send a header whose value is the
   * SLOT — undefined — where Node sends the getter's. Loud. */
  scr_dyn_obj_acc_fence(headers, "setting response headers from an object");
  if (scr_exc_pending()) return;
  const size_t had = r->nheaders;
  for (size_t i = 0; i < headers->v.obj.len; i++) {
    const ScrDynEntry *e = &headers->v.obj.entries[i];
    const ScrDyn *v = e->value;
    ScrStr *name = scr_str_new(e->key, e->key_len);
    if (v->kind == SCR_DYN_STR) {
      (void)scr_http_res_put_header(r, name, v->v.str);
    } else if (v->kind == SCR_DYN_NUM) {
      char num[32];
      size_t n = scr_f64_to_str(v->v.num, num);
      ScrStr *value = scr_str_new(num, n);
      (void)scr_http_res_put_header(r, name, value);
      scr_str_release(value);
    } else {
      scr_str_release(name);
      scr_dyn_arg_type_fail("value", "of type string or number", v);
      scr_http_res_forget_unsent(r, had);
      return;
    }
    scr_str_release(name);
    if (scr_exc_pending()) {
      scr_http_res_forget_unsent(r, had);
      return;
    }
  }
  scr_http_res_write_head(r, status);
  scr_http_res_forget_unsent(r, had);
}

void scr_http_res_write_head_n(ScrHttpRes *r, double status, ScrArr *names, ScrArr *values) {
  if (r->head_sent) return;
  size_t n = (size_t)scr_arr_len(names);
  const size_t had = r->nheaders;
  for (size_t i = 0; i < n; i++) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(names, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(values, (double)i);
    const bool ok = scr_http_res_put_header(r, name, value);
    scr_str_release(name);
    scr_str_release(value);
    if (!ok) {
      scr_http_res_forget_unsent(r, had);
      return;
    }
  }
  scr_http_res_write_head(r, status);
  scr_http_res_forget_unsent(r, had);
}

/* writeHead(status, record): the flat [k0, v0, k1, v1, ...] pairs the
 * env.pairs helper produces — each entry setHeader'd, then the head goes
 * out (undefined-valued entries were dropped by the helper, the Node-
 * drops-undefined env rule; Node's writeHead would throw on them). */
void scr_http_res_write_head_pairs(ScrHttpRes *r, double status, ScrArr *pairs /*borrowed*/) {
  if (r->head_sent) return;
  size_t n = (size_t)scr_arr_len(pairs);
  const size_t had = r->nheaders;
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(pairs, (double)(i + 1));
    /* A REPEATED name within this pairs array is an ARRAY-VALUED header
     * (["a", "b"] expands to consecutive same-name pairs): the first
     * occurrence replaces any earlier setHeader (Node's writeHead-wins
     * merge), the repeats APPEND — Node writes one line per element. */
    bool repeat = false;
    for (size_t j = 0; j < i && !repeat; j += 2) {
      ScrStr *prev = (ScrStr *)scr_arr_get_ref(pairs, (double)j);
      if (prev->len == name->len) {
        bool eq = true;
        for (size_t k = 0; k < name->len && eq; k++) {
          if (tolower((unsigned char)prev->data[k]) != tolower((unsigned char)name->data[k])) eq = false;
        }
        repeat = eq;
      }
      scr_str_release(prev);
    }
    const bool ok = repeat ? scr_http_res_append_header(r, name, value) : scr_http_res_put_header(r, name, value);
    scr_str_release(name);
    scr_str_release(value);
    if (!ok) {
      scr_http_res_forget_unsent(r, had);
      return;
    }
  }
  scr_http_res_write_head(r, status);
  scr_http_res_forget_unsent(r, had);
}

void scr_http_res_destroy_err(ScrHttpRes *r, const void *err) {
  (void)err;
  scr_http_res_destroy(r);
}

/* res.destroy(): tears the connection down NOW (mid-stream RST is the
 * point — portless aborts a proxied response with it); 'close' follows
 * through the teardown path. Node-matched: no 'error' from a destroy. */
void scr_http_res_destroy(ScrHttpRes *r) {
  r->destroyed = true;
  if (r->h2_stream != NULL) {
    /* h2 compat: destroy the STREAM (RST), never the shared session */
    scr_http_h2_ops->destroy(r->h2_stream);
    return;
  }
  if (r->waiting) {
    r->destroy_on_turn = true;
    return;
  }
  if (r->sock) scr_net_sock_destroy(r->sock);
}

void scr_http_res_on_close(ScrHttpRes *r, ScrClosure *cb /*moves*/, bool once) {
  if (r->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&r->close_ls, cb, NULL, once);
}

/* ── the deferred-emit queue (scr_net.c's proto sweep drains it) ───────
 *
 * 'close' on requests/responses and the client's own 'close' fire a
 * sweep pass AFTER the work that flagged them — Node's ordering (the
 * handler's synchronous tail runs first; res 'close' precedes req
 * 'close'; the client's res 'end' precedes req 'close' precedes res
 * 'close'). RES_ABORTED is the mid-body premature-close 'error' on a
 * client response ("aborted", Node's message) — queued between the
 * client close and the response close, the oracle-pinned order. Each
 * entry holds +1 on its handle; firing settles the handle (listener
 * lists drop — the cycle story). */

enum {
  SCR_HTTP_EMIT_RES_CLOSE = 1,   /* ScrHttpRes */
  SCR_HTTP_EMIT_REQ_CLOSE = 2,   /* ScrHttpReq */
  SCR_HTTP_EMIT_REQ_ABORTED = 3, /* ScrHttpReq: 'error' ("aborted") */
  SCR_HTTP_EMIT_CLIENT_CLOSE = 4, /* ScrHttpClientReq */
  SCR_HTTP_EMIT_RES_FINISH = 5,  /* ScrHttpRes: the end(cb) callbacks */
  SCR_HTTP_EMIT_REQ_DRAIN = SCR_HTTP_EMIT_REQ_DRAIN_K, /* ScrHttpReq: resume()'s drain */
  SCR_HTTP_EMIT_RES_WCB = 7,     /* ScrHttpRes: write(chunk, cb) callbacks */
  SCR_HTTP_EMIT_RES_DETACH = 8   /* ScrHttpRes: the socket leaves the response (Node's resOnFinish) */
};

typedef struct {
  int kind;
  void *h; /* +1 */
} ScrHttpEmit;

static ScrHttpEmit *scr_http_emits = NULL;
static size_t scr_http_emits_head = 0, scr_http_emits_len = 0, scr_http_emits_cap = 0;

static void scr_http_client_release_internal(struct ScrHttpClientReq *c);
static void scr_http_client_settle(struct ScrHttpClientReq *c);
static void scr_http_client_freed(struct ScrHttpClientReq *c);

/* Exit-time flag (set by the atexit cleanup, which runs BEFORE the net
 * unit's — atexit LIFO, http installs after net): once the emits queue
 * has drained for the last time, teardown paths that would queue close
 * emits (scr_net_cleanup_atexit freeing in-flight parsers) discard the
 * payload instead — nothing will ever sweep again. */
static bool scr_http_exiting = false;

static void scr_http_emit_release(ScrHttpEmit *e);

static void scr_http_emit_push(int kind, void *h /*moves +1*/) {
  if (scr_http_exiting) {
    ScrHttpEmit e = { kind, h };
    scr_http_emit_release(&e);
    return;
  }
  if (scr_http_emits_len == scr_http_emits_cap) {
    /* compact the consumed head first */
    if (scr_http_emits_head > 0) {
      memmove(scr_http_emits, scr_http_emits + scr_http_emits_head,
              (scr_http_emits_len - scr_http_emits_head) * sizeof *scr_http_emits);
      scr_http_emits_len -= scr_http_emits_head;
      scr_http_emits_head = 0;
    }
    if (scr_http_emits_len == scr_http_emits_cap) {
      scr_http_emits_cap = scr_http_emits_cap ? scr_http_emits_cap * 2 : 8;
      scr_http_emits = realloc(scr_http_emits, scr_http_emits_cap * sizeof *scr_http_emits);
      if (!scr_http_emits) scr_http_oom();
    }
  }
  scr_http_emits[scr_http_emits_len].kind = kind;
  scr_http_emits[scr_http_emits_len].h = h;
  scr_http_emits_len++;
}

static void scr_http_emit_release(ScrHttpEmit *e) {
  switch (e->kind) {
  case SCR_HTTP_EMIT_RES_CLOSE:
  case SCR_HTTP_EMIT_RES_WCB:
  case SCR_HTTP_EMIT_RES_FINISH:
  case SCR_HTTP_EMIT_RES_DETACH: scr_http_res_release((ScrHttpRes *)e->h); break;
  case SCR_HTTP_EMIT_REQ_CLOSE:
  case SCR_HTTP_EMIT_REQ_DRAIN:
  case SCR_HTTP_EMIT_REQ_ABORTED: scr_http_req_release((ScrHttpReq *)e->h); break;
  case SCR_HTTP_EMIT_CLIENT_CLOSE:
    scr_http_client_release_internal((struct ScrHttpClientReq *)e->h);
    break;
  }
}

/* Enqueue helpers: idempotent per handle (the close_queued flags). */
static void scr_http_queue_res_close(ScrHttpRes *res) {
  if (res->orphaned) return;
  if (res->close_queued || res->close_emitted) return;
  res->close_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_RES_CLOSE, scr_http_res_retain(res));
}

static void scr_http_queue_req_close(ScrHttpReq *req) {
  if (req->close_queued || req->close_emitted) return;
  if (req->end_pending && !req->ended) {
    req->close_pending = true;
    return;
  }
  req->close_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_REQ_CLOSE, scr_http_req_retain(req));
}

static void scr_http_queue_req_aborted(ScrHttpReq *req) {
  scr_http_emit_push(SCR_HTTP_EMIT_REQ_ABORTED, scr_http_req_retain(req));
}

/* The end(cb) deferral: 'finish'-time callbacks fire one sweep after the
 * body went out (the handler's synchronous tail runs first, Node's
 * deferred emit — the res 'close' precedent). */
static void scr_http_queue_res_finish(ScrHttpRes *res) {
  if (res->finish_queued) return;
  res->finish_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_RES_FINISH, scr_http_res_retain(res));
}

/* The detach is a macrotask after the response finished (Node's 'finish'
 * arrives after the flush): queued once, released by the emit drain. */
static void scr_http_queue_res_detach(ScrHttpRes *res) {
  if (res->detach_queued) return;
  res->detach_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_RES_DETACH, scr_http_res_retain(res));
}

/* res.end(cb)'s callback slot: registered just before the end call; a
 * response that already finished (a second end) still fires it deferred
 * — Node errbacks ERR_STREAM_ALREADY_FINISHED there (divergence: this
 * surface's callbacks take no arguments, so it fires plainly). */
void scr_http_res_on_finish(ScrHttpRes *r, ScrClosure *cb /*moves*/) {
  scr_net_ls_add(&r->finish_ls, cb, NULL, true);
  if (r->finished && !r->waiting) scr_http_queue_res_finish(r);
}

static void scr_http_res_queue_wcb(ScrHttpRes *r) {
  if (r->wcb_queued) return;
  r->wcb_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_RES_WCB, scr_http_res_retain(r));
}

/* res.write(chunk, cb): the callback fires from the queue (this surface
 * flushes synchronously into the socket buffer — the deferral keeps the
 * cb off the writing stack, Node's contract). */
void scr_http_res_on_write_flush(ScrHttpRes *r, ScrClosure *cb /*moves*/) {
  scr_net_ls_add(&r->wcb_ls, cb, NULL, true);
  if (!r->waiting) scr_http_res_queue_wcb(r);
}

static bool scr_http_proto_pending(void) { return scr_http_emits_head < scr_http_emits_len; }

static void scr_http_proto_sweep(void) {
  while (scr_http_emits_head < scr_http_emits_len) {
    ScrHttpEmit e = scr_http_emits[scr_http_emits_head++];
    switch (e.kind) {
    case SCR_HTTP_EMIT_RES_CLOSE: {
      ScrHttpRes *res = (ScrHttpRes *)e.h;
      if (!res->close_emitted) {
        res->close_emitted = true;
        res->destroyed = true; /* Node: destroyed reads true inside 'close' */
        scr_net_fire0_this(&res->close_ls, res, SCR_DYNH_HTTP_RES);
        scr_net_ls_drop(&res->close_ls);
      }
      break;
    }
    case SCR_HTTP_EMIT_RES_WCB: {
      ScrHttpRes *res = (ScrHttpRes *)e.h;
      res->wcb_queued = false; /* later write(chunk, cb)s re-queue */
      scr_net_fire0_this(&res->wcb_ls, res, SCR_DYNH_HTTP_RES);
      break;
    }
    case SCR_HTTP_EMIT_REQ_CLOSE: {
      ScrHttpReq *req = (ScrHttpReq *)e.h;
      if (!req->close_emitted) {
        req->close_emitted = true;
        req->destroyed = true; /* Node: destroyed reads true inside 'close' */
        scr_net_fire0_this(&req->close_ls, req, SCR_DYNH_HTTP_REQ);
        scr_net_ls_drop(&req->err_ls);
        scr_net_ls_drop(&req->close_ls);
        scr_net_ls_drop(&req->aborted_ls);
        /* ...and the Readable view's stream goes with them. The listener
         * drop here is the settle-releases-listeners story, and the view
         * is the same kind of edge: the USER's listeners live on the
         * stream's own emitter, one of them captures the response, and
         * the response reaches this request through the connection --
         * so a request that kept owning its view after the exchange was
         * over would close a cycle no listener drop could break, and the
         * whole ring would still be live at exit. Measured: a server
         * handler that reads its request body through the view leaked 16
         * strings, 2 boxes, 2 closures and an object with the release at
         * free instead of here.
         *
         * The view itself stays ATTACHED so the free path can still clear
         * its borrowed back-pointer, and a conversion after this point
         * refills the same view with a fresh (immediately ended) stream. */
        if (req->body_view != NULL && req->body_view_settle != NULL) {
          req->body_view_settle(req->body_view);
        }
      }
      break;
    }
    case SCR_HTTP_EMIT_REQ_DRAIN: {
      /* resume() after pause(): the held bytes deliver as one chunk (the
       * reassembled body is the contract), then a deferred 'end'. A
       * re-pause mid-drain re-buffers — the swap keeps the walk sound. */
      ScrHttpReq *req = (ScrHttpReq *)e.h;
      req->drain_queued = false;
      if (!req->paused) {
        char *held = req->pend;
        size_t held_len = req->pend_len;
        req->pend = NULL;
        req->pend_len = req->pend_cap = 0;
        if (held_len > 0) scr_http_req_deliver(req, held, held_len);
        free(held);
        if (!scr_exc_pending() && !req->paused && req->end_pending) {
          scr_http_req_finish(req, true);
          scr_http_req_after_end(req);
        }
      }
      break;
    }
    case SCR_HTTP_EMIT_REQ_ABORTED: {
      ScrHttpReq *req = (ScrHttpReq *)e.h;
      if (!req->close_emitted) {
        /* Node raises a response's 'aborted' error only for a listener */
        if (req->destroy_err == NULL && req->err_ls.n > 0) scr_http_fire_aborted(&req->err_ls, req);
        else if (req->destroy_err != NULL && req->err_ls.n > 0) scr_net_fire_err_obj_this(&req->err_ls, req->destroy_err, req, SCR_DYNH_HTTP_REQ);
      }
      break;
    }
    case SCR_HTTP_EMIT_CLIENT_CLOSE:
      scr_http_client_settle((struct ScrHttpClientReq *)e.h);
      break;
    case SCR_HTTP_EMIT_RES_FINISH: {
      ScrHttpRes *res = (ScrHttpRes *)e.h;
      res->finish_queued = false; /* a later end(cb) on the finished res re-queues */
      scr_net_fire0_this(&res->finish_ls, res, SCR_DYNH_HTTP_RES);
      break;
    }
    case SCR_HTTP_EMIT_RES_DETACH: {
      /* Node's resOnFinish: the response no longer owns its socket, so a
       * later res.setTimeout neither validates nor arms (measured). */
      ScrHttpRes *res = (ScrHttpRes *)e.h;
      res->detached = true;
      break;
    }
    }
    scr_http_emit_release(&e);
    if (scr_exc_pending()) return;
  }
  scr_http_emits_head = scr_http_emits_len = 0;
}

static void scr_http_clients_cleanup(void);
static void scr_http_agents_cleanup(void);
static void scr_http_idle_cleanup(void);
static void scr_http_client_agent_timeout(struct ScrHttpClientReq *c);
static bool scr_http_client_asks_close(const struct ScrHttpClientReq *c);
static void scr_http_free_later(struct ScrHttpClientReq *c);

static void scr_http_cleanup_atexit(void) {
  scr_http_exiting = true;
  while (scr_http_emits_head < scr_http_emits_len) {
    ScrHttpEmit e = scr_http_emits[scr_http_emits_head++];
    scr_http_emit_release(&e);
  }
  free(scr_http_emits);
  scr_http_emits = NULL;
  scr_http_emits_head = scr_http_emits_len = scr_http_emits_cap = 0;
  scr_http_agents_cleanup(); /* break agent↔client edges first */
  scr_http_idle_cleanup();
  scr_http_clients_cleanup();
}

/* One-time wiring into the net sweep (both createServer and request call
 * through here). */
static double scr_http_timeouts_due(void);
static void scr_http_timeouts_sweep(void);

static void scr_http_install(void) {
  static bool installed = false;
  if (installed) return;
  installed = true;
  atexit(scr_http_cleanup_atexit);
  scr_net_set_proto_sweep(&scr_http_proto_pending, &scr_http_proto_sweep);
  scr_loop_set_http_timeouts(&scr_http_timeouts_due, &scr_http_timeouts_sweep);
}

/* ── the per-connection parser ───────────────────────────────────────── */

typedef enum {
  SCR_HTTP_HEAD = 0,
  SCR_HTTP_BODY_CL,
  SCR_HTTP_CHUNK_SIZE,
  SCR_HTTP_CHUNK_DATA,
  SCR_HTTP_CHUNK_CRLF,
  SCR_HTTP_CHUNK_TRAILER,
  SCR_HTTP_BODY_EOF, /* RESPONSE mode: no framing header — body until EOF */
} ScrHttpParseState;

typedef struct ScrHttpConn {
  ScrNetSocket *sock;  /* BORROWED: the ctx lives and dies with the socket
                        * (a retained ref here would be a cycle the RC
                        * could never break) */
  struct ScrHttpSrvCtx *srv; /* +1; NULL in client mode — the server ctx
                              * whose 'request' listeners fire per parsed
                              * request (EMIT-time resolution, Node's
                              * dispatch: a listener installed after the
                              * accept but before the request still runs) */
  char *buf;
  size_t len, cap;
  ScrHttpParseState state;
  size_t body_remaining;
  ScrHttpReq *req; /* the in-flight request (server) or response (client),
                    * +1; NULL between requests / before the head */
  ScrHttpRes *res; /* +1; server mode only */
  bool close_after; /* client mode: the response said Connection: close */
  double idle_ms;  /* client mode, a kept socket: how long it may stay idle */
  bool req_last;    /* server mode: the parsed request said it is the last; nothing after it is read */
  bool closing;    /* server mode: a last response went out; requests already read still run, with no socket to answer on */
  ScrHttpRes *res_tail; /* server mode: the newest of res and the ones waiting behind it (no ref of its own) */
  bool client_mode; /* RESPONSE parsing: status line, EOF bodies */
  bool client_resp_started; /* the status line parsed (conn-level twin of
                             * the client's response_started — the pump
                             * runs below the client struct's definition) */
  struct ScrHttpClientReq *client; /* +1 in client mode; released at close */
  size_t idle_epoch; /* the epoch this connection last became idle in */
  bool ka_armed; /* Node's state.keepAliveTimeoutSet: the idle timer is the keep-alive one */
  /* Node's per-parser timeout clock (server side only). msg_start is the
   * scr_now_ms stamp the current message began: set at accept (a fresh
   * connection is timed like a request, MEASURED) and at the first byte of
   * the next message; 0 between messages (Node resets last_message_start_
   * at message complete, so an idle keep-alive connection is not timed
   * here). hdr_done: the head is complete, so headersTimeout no longer
   * applies, while requestTimeout still counts from msg_start. */
  double msg_start;
  bool hdr_done;
  bool on_tl; /* linked on scr_http_tl_head */
  struct ScrHttpConn *tl_prev, *tl_next;
} ScrHttpConn;

/* Client-mode forward declarations (implementations live with the client
 * below the server parser). */
static bool scr_http_client_parse_head(ScrHttpConn *conn, size_t head_len);
static void scr_http_client_head_overflow(ScrHttpConn *conn);

/* The server-side ctx: the 'request' listener list, shared by every
 * connection. REFCOUNTED: the server's native-conn chain holds one ref
 * (released through scr_http_srv_ctx_free) and each live connection
 * holds one — a socket can outlive its server handle. createServer's
 * eager handler is just the first listener; server.on("request", ...)
 * appends (scr_http_server_on_request), and requests fire the list
 * snapshot-at-emit like every other event here. */
typedef struct ScrHttpSrvCtx {
  int proto; /* SCR_NET_PROTO_HTTP1 — FIRST: the http_ctx alias slot is
              * shared with scr_http2.c's ScrH2SrvCtx; each family checks
              * the tag before treating the ctx as its own */
  size_t rc;
  ScrNetLs request_ls;
  ScrNetLs upgrade_ls;
  ScrNetLs connect_ls; /* HTTP CONNECT — the upgrade machinery's twin */
  ScrNetLs timeout_ls; /* server.setTimeout's cb / server.on('timeout'): socketOnTimeout's last resort */
  double timeout_ms;   /* server.timeout: applied to each accepted socket (0 = none) */
  double keep_alive_ms; /* server.keepAliveTimeout (Node default 5000; 0 = none) */
  bool join_dup; /* createServer({ joinDuplicateHeaders: true }) */
  /* createServer's connection timeouts (Node's defaults; see
   * scr_http_server_set_timeouts). hdr/req 0 = disabled. */
  double hdr_ms, req_ms, interval_ms;
  bool anchor_set; /* the checker grid's origin: the first accepted connection */
  double anchor_ms;
  double next_tick; /* this server's next checker tick (ms); the loop's sleep cap */
  bool checker_on; /* false once server.close() ran (Node clears the checker) */
} ScrHttpSrvCtx;

static ScrHttpSrvCtx *scr_http_srv_ctx_retain(ScrHttpSrvCtx *ctx) {
  ctx->rc++;
  return ctx;
}

static void scr_http_srv_ctx_release(ScrHttpSrvCtx *ctx) {
  if (--ctx->rc > 0) return;
  scr_net_ls_drop(&ctx->request_ls);
  scr_net_ls_drop(&ctx->upgrade_ls);
  scr_net_ls_drop(&ctx->connect_ls);
  scr_net_ls_drop(&ctx->timeout_ls);
  free(ctx);
}

static void scr_http_srv_ctx_free(void *p) { scr_http_srv_ctx_release((ScrHttpSrvCtx *)p); }

/* The server-settle hook (scr_net_server_set_proto_settle): the ctx's own
 * listener lists drop when the server settles — no request can fire past
 * the settle (the fd is closed and every connection drained), and a
 * handler closure capturing its own server through a dyn binding box
 * would otherwise cycle through collector-invisible edges. */
static void scr_http_srv_ctx_settle(void *p) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)p;
  scr_net_ls_drop(&ctx->request_ls);
  scr_net_ls_drop(&ctx->upgrade_ls);
  scr_net_ls_drop(&ctx->connect_ls);
  scr_net_ls_drop(&ctx->timeout_ls);
}

/* The responses that never get the socket: their requests close, their bytes go nowhere. */
static void scr_http_conn_drop_waiting(ScrHttpRes *w) {
  while (w != NULL) {
    ScrHttpRes *next = w->pipe_next;
    w->pipe_next = NULL;
    w->conn = NULL;
    w->orphaned = true;
    free(w->held_buf);
    w->held_buf = NULL;
    w->held_len = w->held_cap = 0;
    if (w->req_ref && w->req_ref->end_pending) scr_http_req_dump(w->req_ref);
    if (w->req_ref) scr_http_queue_req_close(w->req_ref);
    scr_http_res_release(w);
    w = next;
  }
}

static void scr_http_conn_drop_request(ScrHttpConn *conn, bool fire_end);

/* The head response finished with others behind it: each takes the socket in request order; one already ended is written and
 * finished at once, in this loop, so any number of them costs no stack. */
static void scr_http_conn_next_response(ScrHttpConn *conn, bool keep_alive) {
  while (conn->res != NULL && conn->res->pipe_next != NULL) {
    ScrHttpRes *done = conn->res;
    ScrHttpRes *next = done->pipe_next;
    const bool keep = keep_alive && !done->req_close;
    done->pipe_next = NULL;
    scr_http_queue_res_close(done);
    if (done->req_ref && done->req_ref->end_pending) scr_http_req_dump(done->req_ref);
    if (done->req_ref && done->req_ref != conn->req) scr_http_queue_req_close(done->req_ref);
    done->conn = NULL;
    scr_http_res_release(done);
    conn->res = next;
    if (!keep) {
      next->orphaned = true; /* never had the socket: no close of its own */
      conn->closing = true;
      scr_net_sock_destroy_soon(conn->sock);
      scr_http_conn_drop_request(conn, false);
      return;
    }
    next->waiting = false;
    if (next->held_len > 0) scr_net_sock_write_native(conn->sock, next->held_buf, next->held_len);
    free(next->held_buf);
    next->held_buf = NULL;
    next->held_len = next->held_cap = 0;
    if (next->wcb_ls.n > 0) scr_http_res_queue_wcb(next);
    if (next->destroy_on_turn) {
      scr_net_sock_destroy(conn->sock);
      return;
    }
    if (!next->finished) return;
    if (next->finish_ls.n > 0) scr_http_queue_res_finish(next);
    scr_http_queue_res_detach(next);
    keep_alive = next->keep_alive;
    if (next->pipe_next == NULL) {
      scr_http_conn_response_finished(conn, keep_alive);
      return;
    }
  }
}

static void scr_http_conn_drop_request(ScrHttpConn *conn, bool fire_end) {
  /* the deferred 'close' emits: res before req, Node's order */
  if (conn->res) scr_http_queue_res_close(conn->res);
  if (conn->res && conn->res->pipe_next && conn->res->req_ref) scr_http_queue_req_close(conn->res->req_ref);
  if (conn->req) scr_http_queue_req_close(conn->req);
  if (conn->req) {
    /* a whole body nobody has read yet stays readable */
    scr_http_req_unhold(conn->req);
    if (!conn->req->end_pending) scr_http_req_finish(conn->req, fire_end);
    else if (scr_http_exiting) scr_http_req_abandon(conn->req);
    scr_http_req_release(conn->req);
    conn->req = NULL;
  }
  if (conn->res) {
    ScrHttpRes *w = conn->res->pipe_next;
    conn->res->pipe_next = NULL;
    conn->res->conn = NULL;
    scr_http_res_release(conn->res);
    conn->res = NULL;
    conn->res_tail = NULL;
    scr_http_conn_drop_waiting(w);
  }
}

/* The response finished: with keep-alive the parser waits for the next
 * request (pipelined bytes may already sit in the buffer — the read path
 * keeps parsing); without it the socket half-closes, Node's teardown. */
static void scr_http_conn_response_finished(ScrHttpConn *conn, bool keep_alive) {
  if (conn->res != NULL && conn->res->pipe_next != NULL) {
    scr_http_conn_next_response(conn, keep_alive);
    return;
  }
  const bool req_close = conn->res != NULL && conn->res->req_close;
  bool fire_end = conn->req != NULL && conn->state == SCR_HTTP_HEAD;
  /* the handler answered before consuming the whole body: the request
   * settles quietly (Node destroys unconsumed bodies on 'close') */
  if (conn->req != NULL && conn->req->end_pending) scr_http_req_dump(conn->req);
  scr_http_conn_drop_request(conn, fire_end && false);
  conn->idle_epoch = scr_net_epoch_now();
  if (!keep_alive || req_close) {
    conn->closing = true;
    scr_net_sock_destroy_soon(conn->sock); /* Node's resOnFinish: a last response does not wait for the peer's FIN */
  } else if (conn->srv != NULL && conn->sock != NULL && conn->srv->keep_alive_ms > 0) {
    /* Node's responseKeepAlive: the idle clock is keepAliveTimeout plus the
     * 1000 ms buffer; the timeout destroys an idle socket nobody handles. */
    scr_net_sock_set_timeout(conn->sock, conn->srv->keep_alive_ms + 1000.0);
    conn->ka_armed = true;
  }
}

/* The response's server keepAliveTimeout (5000 when the response has no
 * server context, e.g. a bare compat response). */
static double scr_http_res_keepalive_ms(const ScrHttpRes *r) {
  return (r->conn != NULL && r->conn->srv != NULL) ? r->conn->srv->keep_alive_ms : 5000.0;
}

/* The next request's head starts: Node's resetSocketTimeout puts the
 * socket back on server.timeout (|| 0) when the keep-alive clock ran. */
static void scr_http_conn_next_request(ScrHttpConn *conn) {
  if (!conn->ka_armed || conn->sock == NULL) return;
  conn->ka_armed = false;
  double t = conn->srv != NULL ? conn->srv->timeout_ms : 0;
  scr_net_sock_set_timeout(conn->sock, (t != 0 && !isnan(t)) ? t : 0);
}

/* One parsed header line (name lowercased into the req). */
static void scr_http_req_add_header(ScrHttpReq *r, const char *name, size_t nlen,
                                     const char *value, size_t vlen) {
  char *lower = malloc(nlen);
  if (!lower && nlen > 0) scr_http_oom();
  for (size_t i = 0; i < nlen; i++) lower[i] = (char)tolower((unsigned char)name[i]);
  r->hnames = realloc(r->hnames, (r->nheaders + 1) * sizeof *r->hnames);
  r->hnames_raw = realloc(r->hnames_raw, (r->nheaders + 1) * sizeof *r->hnames_raw);
  r->hvalues = realloc(r->hvalues, (r->nheaders + 1) * sizeof *r->hvalues);
  if (!r->hnames || !r->hnames_raw || !r->hvalues) scr_http_oom();
  r->hnames[r->nheaders] = scr_str_new(lower, nlen);
  r->hnames_raw[r->nheaders] = scr_str_new(name, nlen);
  r->hvalues[r->nheaders] = scr_str_new(value, vlen);
  r->nheaders++;
  free(lower);
}

/* Malformed input: this slice answers 400 and closes — Node's lenient
 * spots (bare LF line endings, obsolete folding) are NOT accepted;
 * SEMANTICS.md states the bound. */
static void scr_http_conn_bad_request(ScrHttpConn *conn) {
  static const char bad[] =
      "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
  scr_net_sock_write_native(conn->sock, bad, sizeof bad - 1);
  scr_net_sock_end(conn->sock);
  conn->len = 0;
  scr_http_conn_drop_request(conn, false);
}

/* Delivers a body slice to a request's data listeners (the parser's
 * feed, and the h2 compat DATA-frame feed). */
static void scr_http_req_deliver(ScrHttpReq *r, const char *data, size_t n) {
  if (!r || n == 0 || r->ended) return;
  if (scr_http_req_holding(r)) {
    /* req.pause(): the parser keeps consuming (memory is the buffer —
     * a documented bound), delivery waits for resume()'s drain */
    if (r->pend_len + n > r->pend_cap) {
      size_t cap = r->pend_cap ? r->pend_cap : 4096;
      while (cap < r->pend_len + n) cap *= 2;
      r->pend = realloc(r->pend, cap);
      if (!r->pend) scr_http_oom();
      r->pend_cap = cap;
    }
    memcpy(r->pend + r->pend_len, data, n);
    r->pend_len += n;
    /* Node's backpressure: a full stream stops the socket's reads. */
    /* only a paused stream is released by a later flow(), so only it holds the socket */
    if (r->paused && !r->held && r->pend_len >= SCR_STREAM_DEFAULT_HWM && r->sock != NULL && r->h2_stream == NULL) {
      r->held = true;
      scr_net_sock_hold(r->sock, true);
    }
    return;
  }
  bool piped = r->pipe_res != NULL || r->pipe_client != NULL || r->pipe_sock != NULL;
  if (r->data_ls.n == 0 && !piped) return;
  ScrBytes *chunk = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)n));
  memcpy(chunk->data, data, n);
  if (r->data_ls.n > 0) {
    ScrNetL *snap;
    size_t nl = scr_net_ls_snapshot(&r->data_ls, &snap);
    scr_dyn_this_push(r, SCR_DYNH_HTTP_REQ);
    scr_dyn_chunk_enc(r->enc_utf8);
    for (size_t i = 0; i < nl; i++) {
      if (!scr_exc_pending()) ((ScrNetDataFn)snap[i].fn)(snap[i].cb, chunk);
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_chunk_enc(false);
    scr_dyn_this_pop();
    free(snap);
  }
  if (!scr_exc_pending()) {
    if (r->pipe_res) scr_http_res_write_bytes(r->pipe_res, chunk);
    if (r->pipe_client) scr_http_client_write_bytes(r->pipe_client, chunk);
    if (r->pipe_sock) scr_net_sock_write_bytes(r->pipe_sock, chunk);
  }
  scr_bytes_release(chunk);
}

static void scr_http_conn_body_data(ScrHttpConn *conn, const char *data, size_t n) {
  scr_http_req_deliver(conn->req, data, n);
}

static void scr_http_client_response_done(ScrHttpConn *conn);

/* Body complete: 'end' fires on the request; the response may already be
 * finished (handler answered from the head alone) — then the connection
 * resets here instead. Client mode: 'end' on the response, then the
 * whole exchange tears down (one request per connection). */
static void scr_http_conn_body_done(ScrHttpConn *conn) {
  conn->state = SCR_HTTP_HEAD;
  conn->body_remaining = 0;
  if (conn->client_mode) {
    scr_http_client_response_done(conn);
    return;
  }
  /* message complete: the timeout clock stops (Node's last_message_start_
   * reset) — a slow handler after a full body is never timed out */
  conn->msg_start = 0;
  conn->hdr_done = false;
  ScrHttpReq *r = conn->req;
  if (r) {
    scr_http_req_retain(r);
    scr_http_req_finish(r, true);
    scr_http_req_release(r);
  }
  if (conn->res && conn->res->finished && conn->res->pipe_next == NULL) {
    bool keep = conn->res->keep_alive && !conn->res->req_close;
    if (conn->req != NULL && conn->req->end_pending) scr_http_req_dump(conn->req);
    scr_http_conn_drop_request(conn, false);
    if (!keep) {
      conn->closing = true;
      scr_net_sock_destroy_soon(conn->sock);
    }
  }
}

/* Parses one complete request HEAD sitting at buf[0..head_len). Returns
 * false on malformed input (already answered). */
static bool scr_http_expects_continue(const ScrHttpReq *r) {
  static const char name[] = "expect", want[] = "100-continue";
  for (size_t i = 0; i < r->nheaders; i++) {
    const ScrStr *k = r->hnames[i], *v = r->hvalues[i];
    if (k->len != sizeof name - 1 || memcmp(k->data, name, k->len) != 0 || v->len != sizeof want - 1) continue;
    size_t j = 0;
    while (j < v->len && tolower((unsigned char)v->data[j]) == want[j]) j++;
    if (j == v->len) return true;
  }
  return false;
}

static bool scr_http_conn_parse_head(ScrHttpConn *conn, size_t head_len) {
  const char *buf = conn->buf;
  const char *line_end = memchr(buf, '\r', head_len);
  if (!line_end || line_end + 1 >= buf + head_len || line_end[1] != '\n') return false;
  /* METHOD SP request-target SP HTTP/1.x */
  const char *sp1 = memchr(buf, ' ', (size_t)(line_end - buf));
  if (!sp1) return false;
  const char *sp2 = memchr(sp1 + 1, ' ', (size_t)(line_end - sp1 - 1));
  if (!sp2) return false;
  const char *ver = sp2 + 1;
  size_t verlen = (size_t)(line_end - ver);
  bool http10;
  if (verlen == 8 && memcmp(ver, "HTTP/1.1", 8) == 0) http10 = false;
  else if (verlen == 8 && memcmp(ver, "HTTP/1.0", 8) == 0) http10 = true;
  else return false;

  ScrHttpReq *req = calloc(1, sizeof *req);
  if (!req) scr_http_oom();
  req->rc = 1;
  req->paused = true; /* nobody reads it yet */
  req->status = -1; /* Node: statusCode is undefined on server requests */
  req->join_dup = conn->srv != NULL && conn->srv->join_dup;
  req->sock = scr_net_sock_retain(conn->sock);
  scr_httpmsg_alloc_note();
  req->method = scr_str_new(buf, (size_t)(sp1 - buf));
  req->url = scr_str_new(sp1 + 1, (size_t)(sp2 - sp1 - 1));
  req->http10 = http10;

  /* header lines until the blank line */
  const char *p = line_end + 2;
  const char *end = buf + head_len;
  bool ok = true;
  while (p < end) {
    const char *eol = memchr(p, '\r', (size_t)(end - p));
    if (!eol || eol + 1 >= end || eol[1] != '\n') {
      ok = false;
      break;
    }
    if (eol == p) {
      p += 2; /* the blank line */
      break;
    }
    const char *colon = memchr(p, ':', (size_t)(eol - p));
    if (!colon || colon == p) {
      ok = false;
      break;
    }
    const char *v = colon + 1;
    while (v < eol && (*v == ' ' || *v == '\t')) v++;
    const char *ve = eol;
    while (ve > v && (ve[-1] == ' ' || ve[-1] == '\t')) ve--;
    scr_http_req_add_header(req, p, (size_t)(colon - p), v, (size_t)(ve - v));
    p = eol + 2;
  }
  if (!ok) {
    scr_http_req_release(req);
    return false;
  }

  /* framing: chunked wins over Content-Length (RFC 9112) */
  bool chunked = false;
  long long content_length = 0;
  bool req_keep_alive = !http10;
  bool has_upgrade_hdr = false;
  bool conn_upgrade_token = false;
  for (size_t i = 0; i < req->nheaders; i++) {
    const ScrStr *n = req->hnames[i];
    const ScrStr *v = req->hvalues[i];
    if (n->len == 17 && memcmp(n->data, "transfer-encoding", 17) == 0) {
      if (v->len >= 7 && strstr(v->data, "chunked") != NULL) chunked = true;
    } else if (n->len == 14 && memcmp(n->data, "content-length", 14) == 0) {
      content_length = atoll(v->data);
      if (content_length < 0) content_length = 0;
    } else if (n->len == 7 && memcmp(n->data, "upgrade", 7) == 0) {
      has_upgrade_hdr = true;
    } else if (n->len == 10 && memcmp(n->data, "connection", 10) == 0) {
      /* token scan, case-insensitive enough for close/keep-alive */
      if (strcasestr(v->data, "upgrade") != NULL) conn_upgrade_token = true;
      if (strcasestr(v->data, "close") != NULL) req_keep_alive = false;
      else if (strcasestr(v->data, "keep-alive") != NULL) req_keep_alive = true;
    }
  }

  /* A CONNECT request: 'connect' fires INSTEAD of 'request' — the
   * upgrade machinery's exact shape ((req, socket, head); the parser
   * steps aside; no listener destroys the socket, Node's default). The
   * h2 compat server's HTTP/1.1 arm lands here too — under the
   * allowHTTP1 lowering it is the ONLY arm (SEMANTICS.md divergence
   * 57), so a portless-style listener always takes the raw socket. */
  if (req->method->len == 7 && memcmp(req->method->data, "CONNECT", 7) == 0) {
    memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
    conn->len -= head_len;
    if (conn->srv->connect_ls.n == 0) {
      scr_http_req_release(req);
      conn->len = 0;
      scr_net_sock_destroy(conn->sock);
      return true;
    }
    ScrBytes *head = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)conn->len));
    if (conn->len > 0) memcpy(head->data, conn->buf, conn->len);
    conn->len = 0;
    scr_net_sock_clear_native_reader(conn->sock);
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(&conn->srv->connect_ls, &snap);
    scr_dyn_this_push(scr_net_sock_server(conn->sock), SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpUpgradeFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(req),
                                       scr_net_sock_retain(conn->sock), scr_bytes_retain(head));
      }
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
    scr_bytes_release(head);
    scr_http_req_release(req);
    return true;
  }

  /* An Upgrade request (Connection: upgrade + an Upgrade header): the
   * 'upgrade' listeners take the socket RAW — the parser steps aside
   * (fn pointers clear; the conn ctx stays until the socket dies), bytes
   * already read past the head travel as `head`, and no 'request' fires.
   * With no listener Node destroys the socket; so does this slice. */
  if (has_upgrade_hdr && conn_upgrade_token) {
    memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
    conn->len -= head_len;
    if (conn->srv->upgrade_ls.n == 0) {
      scr_http_req_release(req);
      conn->len = 0;
      scr_net_sock_destroy(conn->sock);
      return true;
    }
    ScrBytes *head = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)conn->len));
    if (conn->len > 0) memcpy(head->data, conn->buf, conn->len);
    conn->len = 0;
    scr_net_sock_clear_native_reader(conn->sock);
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(&conn->srv->upgrade_ls, &snap);
    scr_dyn_this_push(scr_net_sock_server(conn->sock), SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpUpgradeFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(req),
                                       scr_net_sock_retain(conn->sock), scr_bytes_retain(head));
      }
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
    scr_bytes_release(head);
    scr_http_req_release(req);
    return true;
  }

  ScrHttpRes *res = calloc(1, sizeof *res);
  if (!res) scr_http_oom();
  res->rc = 1;
  scr_httpmsg_alloc_note();
  res->sock = scr_net_sock_retain(conn->sock);
  res->conn = conn;
  res->keep_alive = req_keep_alive;
  res->req_close = !req_keep_alive;
  res->no_body = req->method->len == 4 && memcmp(req->method->data, "HEAD", 4) == 0;
  res->req_ref = scr_http_req_retain(req); /* res.req — req never points back */
  scr_http_conn_next_request(conn);
  if (conn->req != NULL) scr_http_req_release(conn->req); /* complete, its response still pending: res->req_ref has it */
  conn->req = req; /* conn's +1 */
  if (conn->closing) res->waiting = res->orphaned = true; /* Node's res.socket stays null: no 'finish', no 'close' */
  if (conn->res == NULL) {
    conn->res = res;
  } else {
    res->waiting = true;
    conn->res_tail->pipe_next = res;
  }
  conn->res_tail = res;
  conn->req_last = !req_keep_alive;

  conn->hdr_done = true; /* the head is complete: headersTimeout stops here */
  if (chunked) {
    conn->state = SCR_HTTP_CHUNK_SIZE;
  } else if (content_length > 0) {
    conn->state = SCR_HTTP_BODY_CL;
    conn->body_remaining = (size_t)content_length;
  } else {
    conn->state = SCR_HTTP_HEAD; /* no body */
  }

  /* consume the head bytes */
  memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
  conn->len -= head_len;

  /* Node's default for Expect: 100-continue: the go-ahead precedes 'request'. */
  if (!http10 && scr_http_expects_continue(req)) {
    static const char go[] = "HTTP/1.1 100 Continue\r\n\r\n";
    scr_net_sock_write_native(conn->sock, go, sizeof go - 1);
  }

  /* fire the 'request' listeners (macrotask, main stack) — snapshot at
   * emit time, the scr_net_fire0 discipline; each listener gets its own
   * req/res refs (the adapters release what their shape drops) */
  {
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(&conn->srv->request_ls, &snap);
    scr_dyn_this_push(scr_net_sock_server(conn->sock), SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpReqFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(req), scr_http_res_retain(res));
      }
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
  }
  if (scr_exc_pending()) return true; /* the loop surfaces it */
  if (!chunked && content_length == 0) {
    /* headless body: 'end' delivers to the listeners the handler attached */
    scr_http_conn_body_done(conn);
  }
  return true;
}

/* The parse pump: consume as much of conn->buf as the state machine can. */
/* Bytes after the request that said it was the last one (llhttp's HPE_CLOSED_CONNECTION, blank lines aside): nothing of them
 * reaches a handler. Node's socketOnError answers 400 when the pending response has sent nothing, and destroys the socket. */
static void scr_http_conn_after_last(ScrHttpConn *conn) {
  size_t i = 0;
  while (i < conn->len && (conn->buf[i] == '\r' || conn->buf[i] == '\n')) i++;
  const bool junk = i < conn->len;
  conn->len = 0;
  if (!junk || conn->res == NULL || conn->res->finished) return; /* answered: the socket is closing already */
  static const char bad[] = "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n";
  if (!conn->res->head_sent) scr_net_sock_write_native(conn->sock, bad, sizeof bad - 1);
  scr_net_sock_destroy_soon(conn->sock);
  scr_http_conn_drop_request(conn, false);
}

static void scr_http_conn_pump(ScrHttpConn *conn) {
  for (;;) {
    if (scr_exc_pending()) return;
    if (conn->state == SCR_HTTP_HEAD) {
      if (conn->client_mode) {
        if (conn->client == NULL || conn->client_resp_started) {
          /* response already delivered (or torn down): stray bytes after
           * the exchange are discarded — the socket is closing anyway */
          conn->len = 0;
          return;
        }
      } else if (conn->req != NULL && conn->res == NULL) {
        return; /* torn down */
      }
      /* between requests, or awaiting a head */
      if (conn->len == 0) return;
      if (!conn->client_mode && conn->req_last) {
        scr_http_conn_after_last(conn);
        return;
      }
      /* the first byte of a message starts its timeout clock (Node's
       * on_message_begin); a fresh connection was stamped at accept */
      if (!conn->client_mode && conn->msg_start == 0) conn->msg_start = scr_now_ms();
      /* find CRLFCRLF */
      char *hit = NULL;
      if (conn->len >= 4) {
        for (size_t i = 0; i + 3 < conn->len; i++) {
          if (conn->buf[i] == '\r' && conn->buf[i + 1] == '\n' && conn->buf[i + 2] == '\r' &&
              conn->buf[i + 3] == '\n') {
            hit = conn->buf + i;
            break;
          }
        }
      }
      if (!hit) {
        if (conn->len > 65536) {
          if (conn->client_mode) scr_http_client_head_overflow(conn);
          else scr_http_conn_bad_request(conn); /* header cap */
        }
        return;
      }
      size_t head_len = (size_t)(hit - conn->buf) + 4;
      if (conn->client_mode) {
        if (!scr_http_client_parse_head(conn, head_len)) {
          scr_http_client_head_overflow(conn); /* malformed: hang up */
        }
        if (scr_exc_pending()) return;
        continue;
      }
      /* Node parses a pipelined request as it arrives, answered or not the one before: its response waits its turn */
      if (conn->res != NULL && conn->res->finished && conn->res->pipe_next == NULL) scr_http_conn_drop_request(conn, false);
      if (!scr_http_conn_parse_head(conn, head_len)) {
        scr_http_conn_bad_request(conn);
        return;
      }
      continue;
    }
    if (conn->state == SCR_HTTP_BODY_CL) {
      if (conn->len == 0) return;
      size_t take = conn->len < conn->body_remaining ? conn->len : conn->body_remaining;
      scr_http_conn_body_data(conn, conn->buf, take);
      memmove(conn->buf, conn->buf + take, conn->len - take);
      conn->len -= take;
      conn->body_remaining -= take;
      if (conn->body_remaining == 0) scr_http_conn_body_done(conn);
      else return;
      continue;
    }
    if (conn->state == SCR_HTTP_CHUNK_SIZE) {
      char *eol = NULL;
      for (size_t i = 0; i + 1 < conn->len; i++) {
        if (conn->buf[i] == '\r' && conn->buf[i + 1] == '\n') {
          eol = conn->buf + i;
          break;
        }
      }
      if (!eol) return;
      size_t size = 0;
      bool any = false;
      for (char *p = conn->buf; p < eol; p++) {
        char c = *p;
        if (c == ';') break; /* chunk extensions: ignored */
        int digit;
        if (c >= '0' && c <= '9') digit = c - '0';
        else if (c >= 'a' && c <= 'f') digit = c - 'a' + 10;
        else if (c >= 'A' && c <= 'F') digit = c - 'A' + 10;
        else {
          scr_http_conn_bad_request(conn);
          return;
        }
        size = size * 16 + (size_t)digit;
        any = true;
      }
      if (!any) {
        scr_http_conn_bad_request(conn);
        return;
      }
      size_t consumed = (size_t)(eol - conn->buf) + 2;
      memmove(conn->buf, conn->buf + consumed, conn->len - consumed);
      conn->len -= consumed;
      if (size == 0) {
        conn->state = SCR_HTTP_CHUNK_TRAILER;
      } else {
        conn->state = SCR_HTTP_CHUNK_DATA;
        conn->body_remaining = size;
      }
      continue;
    }
    if (conn->state == SCR_HTTP_CHUNK_DATA) {
      if (conn->len == 0) return;
      size_t take = conn->len < conn->body_remaining ? conn->len : conn->body_remaining;
      scr_http_conn_body_data(conn, conn->buf, take);
      memmove(conn->buf, conn->buf + take, conn->len - take);
      conn->len -= take;
      conn->body_remaining -= take;
      if (conn->body_remaining == 0) conn->state = SCR_HTTP_CHUNK_CRLF;
      else return;
      continue;
    }
    if (conn->state == SCR_HTTP_CHUNK_CRLF) {
      if (conn->len < 2) return;
      if (conn->buf[0] != '\r' || conn->buf[1] != '\n') {
        scr_http_conn_bad_request(conn);
        return;
      }
      memmove(conn->buf, conn->buf + 2, conn->len - 2);
      conn->len -= 2;
      conn->state = SCR_HTTP_CHUNK_SIZE;
      continue;
    }
    if (conn->state == SCR_HTTP_BODY_EOF) {
      /* RESPONSE mode, no framing header: every arrived byte is body;
       * EOF completes it (the eof hook calls body_done). */
      if (conn->len == 0) return;
      scr_http_conn_body_data(conn, conn->buf, conn->len);
      conn->len = 0;
      return;
    }
    if (conn->state == SCR_HTTP_CHUNK_TRAILER) {
      /* trailers until the blank line; all discarded */
      if (conn->len < 2) return;
      if (conn->buf[0] == '\r' && conn->buf[1] == '\n') {
        memmove(conn->buf, conn->buf + 2, conn->len - 2);
        conn->len -= 2;
        scr_http_conn_body_done(conn);
        continue;
      }
      char *eol = NULL;
      for (size_t i = 0; i + 1 < conn->len; i++) {
        if (conn->buf[i] == '\r' && conn->buf[i + 1] == '\n') {
          eol = conn->buf + i;
          break;
        }
      }
      if (!eol) return;
      size_t consumed = (size_t)(eol - conn->buf) + 2;
      memmove(conn->buf, conn->buf + consumed, conn->len - consumed);
      conn->len -= consumed;
      continue;
    }
    return;
  }
}

/* ── the native socket hooks ─────────────────────────────────────────── */

static void scr_http_conn_data(void *ctx, const char *buf, size_t n) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->len + n > conn->cap) {
    size_t cap = conn->cap ? conn->cap : 8192;
    while (cap < conn->len + n) cap *= 2;
    conn->buf = realloc(conn->buf, cap);
    if (!conn->buf) scr_http_oom();
    conn->cap = cap;
  }
  memcpy(conn->buf + conn->len, buf, n);
  conn->len += n;
  scr_http_conn_pump(conn);
}

static void scr_http_client_eof(ScrHttpConn *conn);
static void scr_http_client_closed(ScrHttpConn *conn);
static void scr_http_client_conn_free(ScrHttpConn *conn);

static void scr_http_conn_eof(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_mode) {
    scr_http_client_eof(conn);
    return;
  }
  /* client FIN between requests: our half closes too (keep-alive over);
   * mid-request it is an aborted request — everything settles quietly */
  scr_http_conn_drop_request(conn, false);
  conn->len = 0;
}

static void scr_http_conn_closed(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_mode) {
    scr_http_client_closed(conn);
    return;
  }
  scr_http_conn_drop_request(conn, false);
}

/* Socket errors under a parser: the protocol layer owns the story. On
 * the SERVER an abrupt client death (ECONNRESET mid-request) must never
 * crash the process — Node's http server swallows these into request
 * teardown ('error' listeners on the req get "aborted"); the CLIENT
 * routes them to the request handle's 'error'. Always consumed: the
 * underlying socket's own listeners never see a parser-owned error. */
static bool scr_http_client_sock_err(ScrHttpConn *conn, ScrStr *msg);

static bool scr_http_conn_err(void *ctx, ScrStr *msg) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_mode) return scr_http_client_sock_err(conn, msg);
  if (conn->req && conn->req->err_ls.n > 0) {
    scr_http_fire_aborted(&conn->req->err_ls, conn->req);
  }
  scr_http_conn_drop_request(conn, false);
  return true;
}

/* The server-side connections that carry a timeout clock (every accepted
 * connection, linked at accept). One list for all servers: the checker
 * walks it per loop turn. */
static ScrHttpConn *scr_http_tl_head = NULL;

static void scr_http_tl_unlink(ScrHttpConn *conn) {
  if (!conn->on_tl) return;
  if (conn->tl_prev) conn->tl_prev->tl_next = conn->tl_next;
  else scr_http_tl_head = conn->tl_next;
  if (conn->tl_next) conn->tl_next->tl_prev = conn->tl_prev;
  conn->on_tl = false;
  conn->tl_prev = conn->tl_next = NULL;
}

static void scr_http_conn_free(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_mode) {
    scr_http_client_conn_free(conn);
    return;
  }
  scr_http_tl_unlink(conn);
  scr_http_conn_drop_request(conn, false);
  if (conn->srv) scr_http_srv_ctx_release(conn->srv);
  free(conn->buf);
  scr_httpconn_free_note();
  free(conn);
}

/* Node's closeIdleConnections() predicate: no request head is partly
 * parsed, no request or response is in flight. A keep-alive connection that
 * has answered its last request and is waiting for the next one is idle,
 * except one that finished its response in the callback still running
 * (res.end() then server.close(), as a handler does): Node keeps that socket
 * (measured on the http-proxy-close-order fixture, where backend.close() must
 * not take the proxy's own socket). */
static bool scr_http_conn_idle(void *ctx) {
  const ScrHttpConn *conn = (const ScrHttpConn *)ctx;
  return !conn->client_mode && conn->req == NULL && conn->res == NULL &&
         conn->state == SCR_HTTP_HEAD && conn->len == 0 &&
         conn->idle_epoch < scr_net_epoch_now();
}

/* Node's socketOnTimeout (lib/_http_server.js), the server socket's native
 * 'timeout': the in-flight request (while incomplete), the current response
 * and the server each emit; a socket nobody handled is destroyed. */
static void scr_http_conn_timeout(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  if (conn->client_mode || conn->sock == NULL) return;
  bool handled = false;
  /* Node asks `req.complete`: a message that arrived in full is complete even while its unread body holds 'end' back. */
  if (conn->req != NULL && !conn->req->completed && !conn->req->ended && conn->req->timeout_ls.n > 0) {
    handled = true;
    scr_net_fire0_this(&conn->req->timeout_ls, conn->req, SCR_DYNH_HTTP_REQ);
    if (scr_exc_pending()) return;
  }
  if (conn->res != NULL && conn->res->timeout_ls.n > 0) {
    handled = true;
    scr_net_fire0_this(&conn->res->timeout_ls, conn->res, SCR_DYNH_HTTP_RES);
    if (scr_exc_pending()) return;
  }
  if (conn->srv != NULL && conn->srv->timeout_ls.n > 0) {
    handled = true;
    scr_net_fire0(&conn->srv->timeout_ls);
    if (scr_exc_pending()) return;
  }
  if (!handled) scr_net_sock_destroy(conn->sock);
}

static double scr_http_tick_after(const ScrHttpSrvCtx *ctx, double now);

/* The server's native connection hook: one parser per accepted socket.
 * Node's connectionListenerInternal: `if (server.timeout) socket.setTimeout(
 * server.timeout)` (truthy: NaN and 0 skip, a negative value throws here). */
static void scr_http_on_connection(void *ctx, ScrNetSocket *sock) {
  ScrHttpSrvCtx *srv = (ScrHttpSrvCtx *)ctx;
  ScrHttpConn *conn = calloc(1, sizeof *conn);
  if (!conn) scr_http_oom();
  scr_httpconn_alloc_note();
  conn->sock = sock; /* borrowed — see the struct comment */
  conn->srv = scr_http_srv_ctx_retain(srv);
  conn->idle_epoch = scr_net_epoch_now();
  conn->msg_start = scr_now_ms(); /* a fresh connection is timed from accept */
  if (!srv->anchor_set) {
    srv->anchor_set = true;
    srv->anchor_ms = conn->msg_start;
  }
  if (srv->next_tick <= conn->msg_start) srv->next_tick = scr_http_tick_after(srv, conn->msg_start);
  conn->on_tl = true;
  conn->tl_prev = NULL;
  conn->tl_next = scr_http_tl_head;
  if (scr_http_tl_head) scr_http_tl_head->tl_prev = conn;
  scr_http_tl_head = conn;
  scr_net_sock_set_native_reader(sock, &scr_http_conn_data, &scr_http_conn_eof,
                                  &scr_http_conn_closed, conn, &scr_http_conn_free);
  scr_net_sock_set_native_idle(sock, &scr_http_conn_idle);
  scr_net_sock_set_native_events(sock, &scr_http_conn_timeout, &scr_http_conn_err);
  scr_net_sock_set_role(sock, SCR_NET_ROLE_HTTP_SERVER);
  double t = srv->timeout_ms;
  if (t != 0 && !isnan(t)) scr_net_sock_set_timeout(sock, t);
}

/* server.setTimeout(ms[, cb]) / server.timeout = ms (Node: `this.timeout =
 * msecs` with NO validation at call time: the value validates per accepted
 * socket). The callback is a persistent 'timeout' listener. */
void scr_http_server_set_timeout(ScrNetServer *s, double ms, ScrClosure *cb /*moves, nullable*/) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (cb) {
    if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) scr_net_ls_add(&ctx->timeout_ls, cb, NULL, false);
    else scr_closure_release(cb);
  }
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ctx->timeout_ms = ms;
}

/* Node's validateInteger(value, 'keepAliveTimeout', 0, 2^53-1) — the
 * createServer option. False with the throw pending. */
static bool scr_http_validate_keepalive(double v) {
  char recv[48], msg[192];
  int len;
  if (!isfinite(v) || trunc(v) != v) {
    scr_num_received(v, recv);
    len = snprintf(msg, sizeof msg, "The value of \"keepAliveTimeout\" is out of range. It must be an integer. Received %s", recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (v < 0 || v > 9007199254740991.0) {
    scr_num_received(v, recv);
    len = snprintf(msg, sizeof msg, "The value of \"keepAliveTimeout\" is out of range. It must be >= 0 && <= 9007199254740991. Received %s", recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

/* createServer({ keepAliveTimeout }): validated at construction (Node's
 * constructor), then stored. */
ScrNetServer *scr_http_server_keepalive_new_ret(ScrNetServer *s, double ms) {
  if (!scr_http_validate_keepalive(ms)) return NULL;
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ctx->keep_alive_ms = ms;
  return scr_net_server_retain(s);
}

/* server.keepAliveTimeout = ms: a plain property (no validation). */
ScrNetServer *scr_net_server_keepalive_set_ret(ScrNetServer *s, double ms) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ctx->keep_alive_ms = ms;
  return scr_net_server_retain(s);
}

double scr_net_server_keepalive_get(ScrNetServer *s) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  return (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ? ctx->keep_alive_ms : 5000;
}

/* The typed answers: the server (+1) and server.timeout's stored value. */
ScrNetServer *scr_net_server_set_timeout_ret(ScrNetServer *s, double ms, ScrClosure *cb /*moves, nullable*/) {
  scr_http_server_set_timeout(s, ms, cb);
  return scr_net_server_retain(s);
}

double scr_net_server_timeout_get(ScrNetServer *s) { return scr_http_server_get_timeout(s); }

double scr_http_server_get_timeout(ScrNetServer *s) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  return (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ? ctx->timeout_ms : 0;
}

/* The unguarded h2-only stream call (`req.stream.on(...)`): stream IS
 * undefined on every connection this lowering accepts — and on every
 * HTTP/1.1 connection of Node's own allowHTTP1 server — so calling
 * through it is Node's member read on undefined: the exact catchable
 * TypeError, member name interpolated. Borrows the name; never returns. */
void scr_http2_stream_undef_call(ScrStr *member) {
  char msg[128];
  int n = snprintf(msg, sizeof msg, "Cannot read properties of undefined (reading '%.*s')",
                   (int)member->len, member->data);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
}

/* http.createServer(handler): an ordinary net server whose connections
 * feed the parser; listen/close/address/'error' all ride the net surface.
 * A NULL handler (http2.createSecureServer's route) creates the server
 * with an empty 'request' list — server.on("request", ...) fills it. */
static void scr_http_server_closing(void *p);

ScrNetServer *scr_http_create_server(ScrClosure *handler /*moves, nullable*/, ScrHttpReqFn fn) {
  scr_http_install();
  ScrNetServer *s = scr_net_create_server(NULL, NULL);
  ScrHttpSrvCtx *ctx = calloc(1, sizeof *ctx);
  if (!ctx) scr_http_oom();
  ctx->proto = SCR_NET_PROTO_HTTP1;
  ctx->rc = 1;
  ctx->keep_alive_ms = 5000; /* Node's keepAliveTimeout default */
  /* Node's defaults: headersTimeout = min(60000, requestTimeout),
   * requestTimeout 300000, connectionsCheckingInterval 30000 */
  ctx->req_ms = 300000.0;
  ctx->hdr_ms = 60000.0;
  ctx->interval_ms = 30000.0;
  ctx->checker_on = true;
  if (handler != NULL) scr_net_ls_add(&ctx->request_ls, handler, (void *)fn, false);
  scr_net_server_set_native_conn(s, &scr_http_on_connection, ctx, &scr_http_srv_ctx_free);
  scr_net_server_set_http_ctx(s, ctx);
  scr_net_server_set_proto_settle(s, &scr_http_srv_ctx_settle);
  scr_net_server_set_proto_close(s, &scr_http_server_closing);
  return s;
}

/* server.close(): Node's httpServerPreClose clears the connections checker,
 * so no further timeout fires for this server (a stalled client then keeps
 * the loop alive exactly as Node's does). */
static void scr_http_server_closing(void *p) {
  ((ScrHttpSrvCtx *)p)->checker_on = false;
}

/* ── the connections checker (Node's checkConnections) ─────────────────
 * Node runs checkConnections on setInterval(connectionsCheckingInterval),
 * unref'd: an expired connection is answered 408 (when no response head
 * has gone out) and destroyed. The grid is anchored at the first accept,
 * so a request expires at the first tick strictly past its window. The
 * loop learns the next tick as a sleep cap only (scr_loop_set_http_timeouts)
 * and never counts it as liveness, so the checker cannot hold the process. */

static bool scr_http_conn_timed(const ScrHttpConn *c) {
  const ScrHttpSrvCtx *ctx = c->srv;
  return c->msg_start > 0 && ctx != NULL && ctx->checker_on && ctx->anchor_set &&
         (ctx->hdr_ms > 0 || ctx->req_ms > 0);
}

static bool scr_http_conn_expired(const ScrHttpConn *c, double now) {
  const ScrHttpSrvCtx *ctx = c->srv;
  double age = now - c->msg_start;
  if (ctx->hdr_ms > 0 && !c->hdr_done && age > ctx->hdr_ms) return true;
  return ctx->req_ms > 0 && age > ctx->req_ms;
}

/* The first grid tick strictly after now for this server. */
static double scr_http_tick_after(const ScrHttpSrvCtx *ctx, double now) {
  double iv = ctx->interval_ms < 1.0 ? 1.0 : ctx->interval_ms;
  double k = floor((now - ctx->anchor_ms) / iv) + 1.0;
  return ctx->anchor_ms + k * iv;
}

static double scr_http_timeouts_due(void) {
  double due = HUGE_VAL;
  for (ScrHttpConn *c = scr_http_tl_head; c; c = c->tl_next) {
    if (scr_http_conn_timed(c) && c->srv->next_tick < due) due = c->srv->next_tick;
  }
  return due;
}

/* One checker pass at the loop's clock. Only servers whose tick has come
 * are checked: a connection expires at its own server's tick, as in Node's
 * per-server setInterval. Expired connections leave the timed state before
 * they are answered, so each is answered once. Then every server whose tick
 * has passed advances to the first tick strictly after now. */
static void scr_http_timeouts_sweep(void) {
  double now = scr_now_ms();
  size_t n = 0;
  for (ScrHttpConn *c = scr_http_tl_head; c; c = c->tl_next) {
    if (scr_http_conn_timed(c) && c->srv->next_tick <= now && scr_http_conn_expired(c, now)) n++;
  }
  if (n > 0) {
    ScrHttpConn **hit = malloc(n * sizeof *hit);
    if (!hit) scr_http_oom();
    size_t k = 0;
    for (ScrHttpConn *c = scr_http_tl_head; c && k < n; c = c->tl_next) {
      if (scr_http_conn_timed(c) && c->srv->next_tick <= now && scr_http_conn_expired(c, now)) {
        hit[k++] = c;
      }
    }
    /* Node's socketOnError: the 408 goes out unless a response head is in
     * flight on the socket (socket._httpMessage set and _headerSent): a
     * finished response has detached, so a stalled request body after it
     * still gets the 408. Then the socket is destroyed. */
    static const char t408[] = "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n";
    for (size_t i = 0; i < k; i++) {
      ScrHttpConn *c = hit[i];
      c->msg_start = 0;
      ScrNetSocket *sk = scr_net_sock_retain(c->sock);
      bool answered = c->res != NULL && !c->res->finished && c->res->head_sent;
      /* socket.writable: a response that ended with Connection: close has
       * already half-closed the socket, so there is nothing to answer on */
      bool ended = c->res != NULL && c->res->finished && c->res->req_close;
      if (!answered && !ended) scr_net_sock_write_native(sk, t408, sizeof t408 - 1);
      scr_net_sock_destroy(sk);
      scr_net_sock_release(sk);
    }
    free(hit);
  }
  for (ScrHttpConn *c = scr_http_tl_head; c; c = c->tl_next) {
    if (c->srv->next_tick <= now) c->srv->next_tick = scr_http_tick_after(c->srv, now);
  }
}

/* createServer({ headersTimeout, requestTimeout, connectionsCheckingInterval })
 * — the values the lowering passes after construction. flags: 1 = a
 * requestTimeout was given, 2 = headersTimeout, 4 = connectionsCheckingInterval.
 * Validation and messages are Node's (validateInteger, then the
 * headersTimeout <= requestTimeout check), in Node's order. */
static bool scr_http_timeout_valid(double v, const char *name) {
  char recv[48], msg[200];
  if (!isfinite(v) || v != floor(v)) {
    scr_num_received(v, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be an integer. Received %s",
                       name, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (v < 0 || v > 9007199254740991.0) {
    scr_num_received(v, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be >= 0 && <= 9007199254740991. Received %s",
                       name, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

void scr_http_server_set_timeouts(ScrNetServer *s, double req, double hdr, double interval,
                                  double flags) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1) return;
  bool has_req = ((int)flags & 1) != 0, has_hdr = ((int)flags & 2) != 0;
  bool has_int = ((int)flags & 4) != 0;
  double r = ctx->req_ms, h = ctx->hdr_ms;
  if (has_req) {
    if (!scr_http_timeout_valid(req, "requestTimeout")) return;
    r = req;
  }
  if (has_hdr) {
    if (!scr_http_timeout_valid(hdr, "headersTimeout")) return;
    h = hdr;
  } else if (has_req) {
    h = r < 60000.0 ? r : 60000.0; /* Node: min(60000, requestTimeout) */
  }
  if (r > 0 && h > 0 && h > r) {
    char recv[48], msg[200];
    scr_num_received(h, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"headersTimeout\" is out of range. It must be <= requestTimeout. Received %s",
                       recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return;
  }
  if (has_int && !scr_http_timeout_valid(interval, "connectionsCheckingInterval")) return;
  ctx->req_ms = r;
  ctx->hdr_ms = h;
  if (has_int) ctx->interval_ms = interval;
}

/* createServer({ joinDuplicateHeaders: true, ... }): repeated request
 * header names read back joined with ", " where Node's default (and this
 * parser's) keeps the first occurrence. A no-op on parserless servers. */
void scr_http_server_join_duplicate_headers(ScrNetServer *s) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_HTTP1) ctx->join_dup = true;
}

/* Late 'request' listener installs (server.on/once("request", ...)): the
 * http2 allowHTTP1 server's handler route, and http.Server's 'request'
 * event. On a server with no HTTP parser the closure releases
 * unregistered — 'request' never fires there, like Node. */
void scr_http_server_on_request(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpReqFn fn,
                                 bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto != SCR_NET_PROTO_HTTP1) {
    /* an h2 server's ctx: the compat seam — scr_http2.c's hook owns the
     * registration (Http2ServerRequest/Response over h2 streams) */
    if (scr_http_h2_request_hook != NULL && !scr_net_server_settled(s)) {
      scr_http_h2_request_hook(ctx, cb, (void *)fn, once);
      return;
    }
    ctx = NULL;
  }
  if (ctx == NULL || scr_net_server_settled(s)) {
    /* no parser, or the server already settled ('request' can never fire
     * again — an install would only re-arm the cycle the settle broke) */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->request_ls, cb, (void *)fn, once);
}

/* ── the h2 compat pair (built by scr_http2.c per server stream) ───────
 *
 * The request materializes from the decoded header list (:method/:path
 * feed the line; EVERY pair — pseudo-headers included — lands in
 * req.headers, Node's compat shape); the response routes its write paths
 * through the h2 ops vtable. Body DATA frames and END_STREAM feed the
 * req exactly like the parser's body states; 'close' rides this unit's
 * deferred-emit queue so ordering matches the http/1 story (res before
 * req). */

ScrHttpReq *scr_http_h2_req_new(ScrNetSocket *sock /*borrowed, nullable*/,
                                 void *stream /*borrowed, nullable*/) {
  scr_http_install();
  ScrHttpReq *req = calloc(1, sizeof *req);
  if (!req) scr_http_oom();
  req->rc = 1;
  req->status = -1; /* server requests: statusCode is Node's undefined */
  req->http2 = true;
  req->paused = true; /* nobody reads it yet */
  req->sock = sock ? scr_net_sock_retain(sock) : NULL;
  req->h2_stream = stream != NULL ? scr_http_h2_ops->retain(stream) : NULL;
  req->method = scr_str_new("GET", 3); /* :method replaces it */
  req->url = scr_str_new("/", 1);      /* :path replaces it */
  scr_httpmsg_alloc_note();
  return req;
}

void scr_http_h2_req_line(ScrHttpReq *r, ScrStr *method /*borrowed, nullable*/,
                           ScrStr *url /*borrowed, nullable*/) {
  if (method != NULL) {
    scr_str_release(r->method);
    r->method = scr_str_retain(method);
  }
  if (url != NULL) {
    scr_str_release(r->url);
    r->url = scr_str_retain(url);
  }
}

void scr_http_h2_req_header(ScrHttpReq *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/) {
  scr_http_req_add_header(r, name->data, name->len, value->data, value->len);
}

void scr_http_h2_req_data(ScrHttpReq *r, const char *data, size_t n) {
  scr_http_req_deliver(r, data, n);
}

void scr_http_h2_req_end(ScrHttpReq *r) { scr_http_req_finish(r, true); }

/* Typed member reads shared by both parser lanes: the version triple and
 * the compat pair's aborted/complete flags. */
ScrStr *scr_http_req_http_version(ScrHttpReq *r) {
  return scr_str_new(r->http2 ? "2.0" : r->http10 ? "1.0" : "1.1", 3);
}
double scr_http_req_http_version_major(ScrHttpReq *r) { return r->http2 ? 2 : 1; }
double scr_http_req_http_version_minor(ScrHttpReq *r) { return r->http2 || r->http10 ? 0 : 1; }
bool scr_http_req_aborted_flag(ScrHttpReq *r) { return r->aborted; }
bool scr_http_req_complete(ScrHttpReq *r) { return r->completed; }

/* The stream died with the response side open: 'aborted' fires NOW (the
 * teardown macrotask, Node's position), then the close rides the sweep. */
void scr_http_h2_req_aborted(ScrHttpReq *r) {
  if (r->close_emitted || r->aborted) return;
  r->aborted = true;
  scr_net_fire0_this(&r->aborted_ls, r, SCR_DYNH_HTTP_REQ);
  scr_net_ls_drop(&r->aborted_ls);
}

void scr_http_h2_req_close(ScrHttpReq *r) {
  if (r->end_pending) scr_http_req_dump(r); /* the stream closed with the body unread */
  scr_http_queue_req_close(r);
}

ScrHttpRes *scr_http_h2_res_new(ScrNetSocket *sock /*borrowed, nullable*/,
                                 void *stream /*borrowed*/) {
  scr_http_install();
  ScrHttpRes *res = calloc(1, sizeof *res);
  if (!res) scr_http_oom();
  res->rc = 1;
  res->sock = sock ? scr_net_sock_retain(sock) : NULL;
  res->h2_stream = scr_http_h2_ops->retain(stream);
  res->keep_alive = true; /* inert on h2 — no Connection header exists */
  scr_httpmsg_alloc_note();
  return res;
}

void scr_http_h2_res_close(ScrHttpRes *r) { scr_http_queue_res_close(r); }

bool scr_http_h2_res_finished(ScrHttpRes *r) { return r->finished; }

/* server.on("connect", (req, socket, head) => ...) — HTTP CONNECT, and
 * server.on("upgrade", ...) below: the registration twins of on_request.
 * On a server with no HTTP parser neither list ever fires — honest dead
 * weight, Node's shape. */
void scr_http_server_on_connect(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn,
                                 bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto != SCR_NET_PROTO_HTTP1) ctx = NULL; /* an h2 server's ctx */
  if (ctx == NULL) {
    /* no HTTP parser on this server: the event can never fire (Node's
     * net server never emits 'connect' either) — honest dead weight */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->connect_ls, cb, (void *)fn, once);
}

void scr_http_server_on_upgrade(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn,
                                 bool once) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto != SCR_NET_PROTO_HTTP1) ctx = NULL; /* an h2 server's ctx */
  if (ctx == NULL) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->upgrade_ls, cb, (void *)fn, once);
}

/* The upgrade adapters: (req, socket, head), and every shorter prefix.
 * All three arrive +1; unused ones release here. */
void scr_http_upgrade_thunk3(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  ((void (*)(ScrClosure *, ScrHttpReq *, ScrNetSocket *, ScrBytes *))cb->fn)(cb, req, sock, head);
}

void scr_http_upgrade_thunk2(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  scr_bytes_release(head);
  ((void (*)(ScrClosure *, ScrHttpReq *, ScrNetSocket *))cb->fn)(cb, req, sock);
}

void scr_http_upgrade_thunk1(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  scr_bytes_release(head);
  scr_net_sock_release(sock);
  ((void (*)(ScrClosure *, ScrHttpReq *))cb->fn)(cb, req);
}

void scr_http_upgrade_thunk0(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  scr_bytes_release(head);
  scr_net_sock_release(sock);
  scr_http_req_release(req);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* The handler adapters: (req, res), (req), and (). Both handles arrive
 * +1; unused ones release here. */
void scr_http_handler_thunk2(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res) {
  ((void (*)(ScrClosure *, ScrHttpReq *, ScrHttpRes *))cb->fn)(cb, req, res);
}

void scr_http_handler_thunk1(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res) {
  scr_http_res_release(res);
  ((void (*)(ScrClosure *, ScrHttpReq *))cb->fn)(cb, req);
}

void scr_http_handler_thunk0(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res) {
  scr_http_req_release(req);
  scr_http_res_release(res);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* ── the CLIENT (http.request / http.get) ────────────────────────────────
 *
 * One handle per request, one dialed connection per handle (no agent
 * pooling — SEMANTICS.md; the wire is Node's regardless, Connection:
 * keep-alive included, and the socket closes when the response
 * completes). Ownership: the handle holds the socket (+1) and, once
 * parsed, the response req (+1); the socket's parser ctx holds the
 * handle (+1) until the connection dies — the registry-shaped cycle
 * breaks at teardown exactly like the server's conn→req edge. A live
 * client is registered (+1, atexit-cleaned) so abandoned handles behave
 * like abandoned sockets. */

#define SCR_HTTP_IDLE_MS 5000.0 /* the global agent's socket timeout */

struct ScrHttpClientReq {
  size_t rc;
  ScrNetSocket *sock; /* +1 */
  ScrHttpConn *conn;  /* borrowed backref (the socket's ctx); NULL after free */
  ScrStr *host, *path, *method;
  int port;
  int default_port; /* the Host header omits it (80 http, 443 https) */
  ScrStr **hnames; /* user headers, verbatim case */
  ScrStr **hvalues;
  size_t nheaders;
  bool user_cl;      /* caller set content-length/transfer-encoding */
  bool head_sent;
  bool chunked;      /* streaming framing committed */
  bool ended;
  bool destroyed;
  bool response_started; /* head parsed, res exists */
  bool response_done;
  bool response_complete; /* the whole response arrived: destroy() no longer takes the socket with it */
  bool had_error;
  bool close_queued;
  bool close_emitted; /* settled: listeners dropped, off the registry */
  /* request.destroy(err)'s error (+1, NULL = none): the premature-teardown
   * pass fires THIS object instead of synthesising 'socket hang up', which
   * is both what Node emits and why the emission stays DEFERRED — measured:
   * destroy(err) returns before its 'error' runs, so firing it inline here
   * would reorder the program. Set once; a second destroy is a no-op. */
  ScrError *destroy_err;
  /* The `signal` option's seam (scr_abort_http.c). `abort_sig` is an
   * ScrAbortSignal * held +1 and OPAQUE here — this unit names no
   * scr_abort.c symbol, because the two units are independently
   * link-gated and either one has to be able to link without the other.
   * `abort_detach` removes the native listener and drops that reference;
   * it runs at 'close' (before the listeners, so a 'close' handler sees
   * the signal already clean — Node's listener count is 0 there) or at
   * this handle's own free, whichever comes first, and at most once. */
  void *abort_sig;
  ScrHttpAbortDetach abort_detach;
  ScrHttpReq *res; /* +1 once the head parses */
  ScrNetLs resp_ls, err_ls, timeout_ls, close_ls, upgrade_ls;
  /* the owning Agent (+1; the agent's entry holds this client +1 too —
   * the cycle breaks at settle, or at the atexit agent sweep) */
  struct ScrHttpAgent *agent;
  bool in_registry;
  struct ScrHttpClientReq *next;
  /* A request handed to an Agent-like agent: its socket comes through
   * req.onSocket, and its Node-shaped state lives behind these. */
  const ScrHttpOwnOps *own_ops;
  void *own;
  double pend_timeout_ms; /* the constructor's timeout, armed when the socket arrives */
  bool own_aborted;
  bool res_sock_traced; /* the last trace reported res->sock: gcfree must treat it the same way */
  bool cyc; /* allocated with a collector header: an own agent's request */
  ScrDyn *sym_bag; /* symbol-keyed properties a program stores on the request; NULL until the first write */
  ScrNetLs socket_ls;
  /* A plain request's listeners for event names Node's ClientRequest never emits itself; NULL until the first one. */
  void *custom;
  bool socket_assigned; /* onSocket ran, or the constructor dialed */
  bool socket_emit_queued;
  ScrStr *pool_key; /* a request with no agent: the name its socket is kept under (+1), NULL = not kept */
  bool reused;      /* its socket is a kept one: req.reusedSocket */
  struct ScrHttpFreeing *freeing; /* BORROWED: the release its response's 'end' queued */
};

static void scr_http_client_drop_custom(ScrHttpClientReq *c);

static void scr_http_client_fire_err(ScrHttpClientReq *c, ScrError *err /*borrowed*/) {
  if (c->own) c->own_ops->error(c, err);
  else scr_net_fire_err_obj(&c->err_ls, err);
}

static ScrHttpClientReq *scr_http_clients = NULL; /* registry: +1 each */

ScrHttpClientReq *scr_http_client_retain(ScrHttpClientReq *c) {
  if (c->rc != SIZE_MAX) {
    c->rc++;
    if (c->cyc) scr_cyc_mark_live(c);
  }
  return c;
}

/* Runs the abort seam's detach exactly once: the native listener leaves
 * the signal's vector and the signal's reference drops. Idempotent, and
 * safe to call from the free path — the client pointer the listener
 * borrows stops being reachable in the same statement. */
static void scr_http_client_abort_detach(ScrHttpClientReq *c) {
  ScrHttpAbortDetach d = c->abort_detach;
  void *sig = c->abort_sig;
  if (d == NULL) return;
  c->abort_detach = NULL;
  c->abort_sig = NULL;
  d(sig, c);
}

void scr_http_client_set_abort(ScrHttpClientReq *c, void *sig /*moves*/, ScrHttpAbortDetach detach) {
  c->abort_sig = sig;
  c->abort_detach = detach;
}

/* Everything a dead request holds. `collected`: the cycle collector's
 * teardown, whose traced edges are already accounted for. */
static void scr_http_client_teardown(ScrHttpClientReq *c, bool collected) {
  scr_http_client_abort_detach(c);
  if (c->own) c->own_ops->free(c->own, collected);
  if (!collected) scr_http_client_drop_custom(c);
  if (c->sym_bag != NULL && !collected) scr_dyn_release(c->sym_bag);
  scr_net_ls_drop(&c->socket_ls);
  scr_net_ls_drop(&c->resp_ls);
  scr_net_ls_drop(&c->err_ls);
  scr_net_ls_drop(&c->timeout_ls);
  scr_net_ls_drop(&c->close_ls);
  scr_net_ls_drop(&c->upgrade_ls);
  scr_str_release(c->host);
  scr_str_release(c->path);
  scr_str_release(c->method);
  scr_str_release(c->pool_key);
  for (size_t i = 0; i < c->nheaders; i++) {
    scr_str_release(c->hnames[i]);
    scr_str_release(c->hvalues[i]);
  }
  free(c->hnames);
  free(c->hvalues);
  if (c->res) scr_http_req_release(c->res);
  if (c->sock) scr_net_sock_release(c->sock);
  if (c->destroy_err) scr_error_release(c->destroy_err);
  scr_httpmsg_free_note();
}

/* The response's socket is the request's edge while the request is the response's only owner (a response the program holds
 * keeps its socket alive by itself). The collector never writes a response's count, so trace and gcfree agree. */
static bool scr_http_client_owns_res_sock(const ScrHttpClientReq *c) {
  return c->res != NULL && c->res->rc == 1 && c->res->sock != NULL;
}

ScrHttpReq *scr_http_client_response(const ScrHttpClientReq *c) { return c->res; }

static void scr_http_client_trace(void *o, ScrTraceVisit visit, void *ctx) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)o;
  /* sockets are collector nodes: `socket._httpMessage = req` closes a cycle through these */
  if (c->sock != NULL) visit(c->sock, ctx);
  c->res_sock_traced = scr_http_client_owns_res_sock(c);
  if (c->res_sock_traced) visit(c->res->sock, ctx);
  if (c->own) c->own_ops->trace(c->own, (void (*)(void *, void *))visit, ctx);
  if (c->custom != NULL) visit(c->custom, ctx);
  if (c->sym_bag != NULL) visit(c->sym_bag, ctx);
}

/* The trace a container of requests asks for. */
void scr_http_client_trace_v(void *o, ScrTraceVisit visit, void *ctx) { scr_http_client_trace(o, visit, ctx); }

static void scr_http_client_gcfree(void *o) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)o;
  /* the traced sockets are already accounted for */
  if (c->res_sock_traced) c->res->sock = NULL;
  c->sock = NULL;
  scr_http_client_teardown(c, true);
  scr_cyc_free(o);
}

void scr_http_client_release(ScrHttpClientReq *c) {
  if (!c || c->rc == SIZE_MAX) return;
  if (--c->rc != 0) {
    if (c->cyc) scr_cyc_on_release(c); /* possible cycle root; may collect */
    return;
  }
  bool cyc = c->cyc;
  if (cyc) scr_cyc_on_dead(c);
  scr_http_client_teardown(c, false);
  if (cyc) scr_cyc_free(c);
  else free(c);
}

static void scr_http_client_release_internal(struct ScrHttpClientReq *c) {
  scr_http_client_release(c);
}

void *scr_http_client_retain_v(void *p) { return scr_http_client_retain((ScrHttpClientReq *)p); }
void scr_http_client_release_v(void *p) { scr_http_client_release((ScrHttpClientReq *)p); }

static void scr_http_client_register(ScrHttpClientReq *c) {
  if (c->in_registry) return;
  c->in_registry = true;
  c->next = NULL;
  ScrHttpClientReq **link = &scr_http_clients;
  while (*link) link = &(*link)->next;
  *link = scr_http_client_retain(c);
}

static void scr_http_client_unregister(ScrHttpClientReq *c) {
  if (!c->in_registry) return;
  ScrHttpClientReq **link = &scr_http_clients;
  while (*link && *link != c) link = &(*link)->next;
  if (*link) {
    *link = c->next;
    c->next = NULL;
    c->in_registry = false;
    scr_http_client_release(c);
  }
}

/* Agent bookkeeping (implementation below, with the Agent unit): the
 * settling client leaves its agent's lists and frees a slot. */
static void scr_http_agent_client_done(struct ScrHttpAgent *ag, struct ScrHttpClientReq *c);
static struct ScrHttpAgent *scr_http_agent_release_p(struct ScrHttpAgent *ag);
static void scr_http_client_agent_detach(struct ScrHttpClientReq *c);

/* The queue's CLIENT_CLOSE emit: 'close' fires, the handle settles
 * (listeners drop — the cycle story) and leaves the registry. */
static void scr_http_client_settle(struct ScrHttpClientReq *c) {
  if (c->close_emitted) return;
  c->close_emitted = true;
  c->destroyed = true;
  scr_http_client_agent_detach(c); /* usually already detached at socket close */
  /* Before the 'close' listeners: Node's request removes its own abort
   * listener as it closes, and getEventListeners(signal, 'abort') already
   * answers 0 inside a 'close' handler (measured). */
  scr_http_client_abort_detach(c);
  if (c->own) c->own_ops->close(c);
  else scr_net_fire0(&c->close_ls);
  scr_net_ls_drop(&c->resp_ls);
  scr_net_ls_drop(&c->err_ls);
  scr_net_ls_drop(&c->timeout_ls);
  scr_net_ls_drop(&c->close_ls);
  scr_net_ls_drop(&c->socket_ls);
  if (c->own) c->own_ops->settle(c);
  scr_http_client_drop_custom(c);
  scr_http_client_unregister(c);
}

void scr_http_client_discard(ScrHttpClientReq *c) {
  c->close_emitted = true;
  c->destroyed = true;
  if (c->own) c->own_ops->settle(c);
  scr_http_client_drop_custom(c);
  scr_http_client_unregister(c);
}

void scr_http_client_own_install(ScrHttpClientReq *c, const ScrHttpOwnOps *ops, void *own) {
  c->own_ops = ops;
  c->own = own;
}
void *scr_http_client_own(const ScrHttpClientReq *c) { return c->own; }
void scr_http_client_own_set_ended(ScrHttpClientReq *c) { c->ended = true; }
void scr_http_client_own_set_aborted(ScrHttpClientReq *c) { c->own_aborted = true; }
void scr_http_client_own_set_method(ScrHttpClientReq *c, const ScrDyn *method) {
  if (method->kind != SCR_DYN_STR) return;
  scr_str_release(c->method);
  c->method = scr_str_retain(method->v.str); /* the response parser asks whether it was HEAD */
}

static void scr_http_client_freed(struct ScrHttpClientReq *c) {
  if (c->own) c->own_ops->freed(c);
}

static void scr_http_client_queue_close(ScrHttpClientReq *c) {
  if (c->close_queued || c->close_emitted) return;
  c->close_queued = true;
  scr_http_emit_push(SCR_HTTP_EMIT_CLIENT_CLOSE, scr_http_client_retain(c));
}

static void scr_http_req_close_after_end(ScrHttpReq *r) {
  if (r->close_pending && (!r->end_pending || r->ended)) {
    r->close_pending = false;
    scr_http_queue_req_close(r);
  }
}

/* What waited for a deferred 'end': the request's 'close', then the message's. */
static void scr_http_req_after_end(ScrHttpReq *r) {
  /* on a connection that is not kept the message's 'close' comes first, as in Node: the request's waits for the socket's */
  const bool message_first = r->end_client != NULL && !r->socket_waits;
  if (message_first) scr_http_req_close_after_end(r);
  if (r->end_client != NULL) {
    ScrHttpClientReq *c = r->end_client;
    r->end_client = NULL;
    if (r->socket_waits && c->sock != NULL && c->conn != NULL) { /* the socket waited for this 'end' */
      r->socket_waits = false;
      if (r->completed && !r->self_destroyed && !c->destroyed) {
        scr_http_client_leave_socket(c->conn, c);
      } else {
        scr_http_client_queue_close(c);
        scr_net_sock_destroy(c->sock);
      }
    } else {
      scr_http_client_queue_close(c);
    }
  }
  if (!message_first) scr_http_req_close_after_end(r);
}

/* A body nobody will read any more (destroy(), exit): no 'end'. */
static void scr_http_req_abandon(ScrHttpReq *r) {
  r->end_pending = false;
  scr_http_req_finish(r, false);
  /* destroy() closes the message first, then the request (Node). */
  if (r->close_pending) {
    r->close_pending = false;
    scr_http_queue_req_close(r);
  }
  scr_http_req_after_end(r);
}

/* The response went out with the request body unread: Node's _dump — the
 * data listeners go and the stream flows to its 'end'. */
static void scr_http_req_dump(ScrHttpReq *r) {
  if (scr_http_exiting) {
    scr_http_req_abandon(r);
    return;
  }
  scr_net_ls_drop(&r->data_ls);
  free(r->pend);
  r->pend = NULL;
  r->pend_len = r->pend_cap = 0;
  r->user_paused = false;
  if (r->end_ls.n > 0) {
    scr_http_req_flow(r); /* 'end' from the queue, not from inside res.end() */
    return;
  }
  r->paused = false;
  scr_http_req_finish(r, true);
  scr_http_req_after_end(r);
}

/* 'error' on the request handle: fires NOW (the callers sit in the net
 * sweep / dispatch, Node's own emit spots); no listener exits 1, the
 * unhandled-'error' story. The close follows through the queue. */
static void scr_http_client_error(ScrHttpClientReq *c, ScrStr *msg /*borrowed*/) {
  if (c->close_emitted) return;
  c->had_error = true;
  if (c->own) {
    ScrError *e = scr_error_new(0 /* Error */, msg);
    c->own_ops->error(c, e);
    scr_error_release(e);
    return;
  }
  scr_net_fire_err(&c->err_ls, msg);
}

/* A hang-up before any response head. Node's error is a plain Error
 * "socket hang up" carrying `code: 'ECONNRESET'` (measured, v25.9.0 —
 * repro-ef/n1.mjs; own properties are exactly code/message/stack), and
 * the MESSAGE fan-out above cannot deliver that code: the shared adapter
 * recovers one by reading an errno NAME back out of the text, and
 * "socket hang up" contains none, so every listener that asked for the
 * object got `code: undefined`. Firing the OBJECT — scr_http_fire_aborted's
 * route, one event over — carries it. */
static void scr_http_client_hangup(ScrHttpClientReq *c) {
  if (c->close_emitted) return;
  ScrStr *msg = scr_str_new("socket hang up", 14);
  ScrError *e = scr_error_new(0 /* Error */, msg);
  scr_error_set_code(e, "ECONNRESET");
  c->had_error = true;
  scr_http_client_fire_err(c, e);
  scr_error_release(e);
  scr_str_release(msg);
}

/* ── the wire: Node's exact request head ─────────────────────────────── */

static bool scr_http_client_has_header(ScrHttpClientReq *c, const char *name) {
  size_t len = strlen(name);
  for (size_t i = 0; i < c->nheaders; i++) {
    if (c->hnames[i]->len == len) {
      bool eq = true;
      for (size_t j = 0; j < len && eq; j++) {
        if (tolower((unsigned char)c->hnames[i]->data[j]) != tolower((unsigned char)name[j])) eq = false;
      }
      if (eq) return true;
    }
  }
  return false;
}

/* Serializes and sends the head. `body_len` >= 0 fixes Content-Length
 * (the end(data) path — and Node's Content-Length: 0 for empty POST/PUT/
 * PATCH bodies); -1 means STREAMING: chunked unless the caller set the
 * framing. Node's order: user headers verbatim, then Host (unless user-
 * set), Connection: keep-alive, and the framing header. */
static void scr_http_client_send_head(ScrHttpClientReq *c, long long body_len) {
  if (c->head_sent) return;
  c->head_sent = true;
  ScrHttpBuf b = {NULL, 0, 0};
  scr_http_buf_append(&b, c->method->data, c->method->len);
  scr_http_buf_str(&b, " ");
  scr_http_buf_append(&b, c->path->data, c->path->len);
  scr_http_buf_str(&b, " HTTP/1.1\r\n");
  for (size_t i = 0; i < c->nheaders; i++) {
    scr_http_buf_append(&b, c->hnames[i]->data, c->hnames[i]->len);
    scr_http_buf_str(&b, ": ");
    scr_http_buf_append(&b, c->hvalues[i]->data, c->hvalues[i]->len);
    scr_http_buf_str(&b, "\r\n");
  }
  if (!scr_http_client_has_header(c, "host")) {
    /* Host: name[:port] — the scheme's default port omitted (80 http,
     * 443 https), IPv6 literals bracketed (Node) */
    bool v6 = memchr(c->host->data, ':', c->host->len) != NULL;
    scr_http_buf_str(&b, "Host: ");
    if (v6) scr_http_buf_str(&b, "[");
    scr_http_buf_append(&b, c->host->data, c->host->len);
    if (v6) scr_http_buf_str(&b, "]");
    if (c->port != c->default_port) {
      char pbuf[16];
      snprintf(pbuf, sizeof pbuf, ":%d", c->port);
      scr_http_buf_str(&b, pbuf);
    }
    scr_http_buf_str(&b, "\r\n");
  }
  if (!scr_http_client_has_header(c, "connection")) {
    scr_http_buf_str(&b, "Connection: keep-alive\r\n");
  }
  if (!c->user_cl) {
    if (body_len < 0) {
      scr_http_buf_str(&b, "Transfer-Encoding: chunked\r\n");
      c->chunked = true;
    } else if (body_len > 0) {
      char cl[48];
      snprintf(cl, sizeof cl, "Content-Length: %lld\r\n", body_len);
      scr_http_buf_str(&b, cl);
    } else {
      /* empty body: POST/PUT/PATCH send Content-Length: 0, everything
       * else sends no framing header at all — Node's method split */
      const ScrStr *m = c->method;
      bool bodied = (m->len == 4 && memcmp(m->data, "POST", 4) == 0) ||
                    (m->len == 3 && memcmp(m->data, "PUT", 3) == 0) ||
                    (m->len == 5 && memcmp(m->data, "PATCH", 5) == 0);
      if (bodied) scr_http_buf_str(&b, "Content-Length: 0\r\n");
    }
  }
  scr_http_buf_str(&b, "\r\n");
  if (c->sock) scr_net_sock_write_native(c->sock, b.data, b.len);
  free(b.data);
}

static void scr_http_client_write_raw(ScrHttpClientReq *c, const char *data, size_t len) {
  if (c->ended || c->destroyed || c->close_emitted) return; /* write-after-end drops (divergence 48's stance) */
  if (!c->head_sent) scr_http_client_send_head(c, -1); /* streaming: chunked */
  if (!c->sock || len == 0) return;
  if (c->chunked) {
    char size[32];
    snprintf(size, sizeof size, "%zx\r\n", len);
    scr_net_sock_write_native(c->sock, size, strlen(size));
    scr_net_sock_write_native(c->sock, data, len);
    scr_net_sock_write_native(c->sock, "\r\n", 2);
  } else {
    scr_net_sock_write_native(c->sock, data, len);
  }
}

/* A str/bytes write or end on a request whose state is Node's. */
static void scr_http_client_own_chunk(ScrHttpClientReq *c, ScrDyn *chunk /*moves*/, bool end) {
  if (end) c->own_ops->end(c, chunk);
  else c->own_ops->write(c, chunk);
  scr_dyn_release(chunk);
}

void scr_http_client_write_str(ScrHttpClientReq *c, ScrStr *data /*borrowed*/) {
  if (c->own) {
    scr_http_client_own_chunk(c, scr_dyn_new_str(data), false);
    return;
  }
  scr_http_client_write_raw(c, data->data, data->len);
}

void scr_http_client_write_bytes(ScrHttpClientReq *c, ScrBytes *data /*borrowed*/) {
  if (c->own) {
    ScrDyn *d = scr_dyn_new_bytes_ref(data);
    d->buffer = true;
    scr_http_client_own_chunk(c, d, false);
    return;
  }
  scr_http_client_write_raw(c, (const char *)data->data, data->len);
}

static void scr_http_client_end_raw(ScrHttpClientReq *c, const char *data, size_t len) {
  if (c->ended || c->destroyed || c->close_emitted) return;
  if (!c->head_sent) {
    /* whole body known NOW: Content-Length framing (or none — the head
     * serializer's empty-body method split) */
    scr_http_client_send_head(c, (long long)len);
    if (c->sock && len > 0) scr_net_sock_write_native(c->sock, data, len);
  } else {
    scr_http_client_write_raw(c, data, len);
    if (c->chunked && c->sock) scr_net_sock_write_native(c->sock, "0\r\n\r\n", 5);
  }
  c->ended = true;
}

void scr_http_client_end(ScrHttpClientReq *c) {
  if (c->own) {
    c->own_ops->end(c, NULL);
    return;
  }
  scr_http_client_end_raw(c, "", 0);
}

void scr_http_client_end_str(ScrHttpClientReq *c, ScrStr *data /*borrowed*/) {
  if (c->own) {
    scr_http_client_own_chunk(c, scr_dyn_new_str(data), true);
    return;
  }
  scr_http_client_end_raw(c, data->data, data->len);
}

void scr_http_client_end_bytes(ScrHttpClientReq *c, ScrBytes *data /*borrowed*/) {
  if (c->own) {
    ScrDyn *d = scr_dyn_new_bytes_ref(data);
    d->buffer = true;
    scr_http_client_own_chunk(c, d, true);
    return;
  }
  scr_http_client_end_raw(c, (const char *)data->data, data->len);
}

/* req.setTimeout(ms) after construction (the island bridge's late arm —
 * the constructor's timeout_ms is the static lane's route). */
/* Node's ClientRequest.setTimeout: `if (this._ended) return this` (the
 * RESPONSE ended — responseOnEnd sets _ended, measured), then the delay
 * validates, then `once('timeout', cb)` registers, then the socket arms. */
void scr_http_client_set_timeout_cb(ScrHttpClientReq *c, double ms, ScrClosure *cb /*moves, nullable*/) {
  if (c->response_done) {
    if (cb) scr_closure_release(cb);
    return;
  }
  double v = ms;
  if (!scr_net_timer_duration(&v, "msecs")) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (cb) scr_http_client_on_timeout(c, cb, true);
  if (c->own && !c->sock) c->pend_timeout_ms = v;
  else if (c->sock) scr_net_sock_set_timeout(c->sock, v); /* v is clamped: no second warning */
}

void scr_http_client_set_timeout(ScrHttpClientReq *c, double ms) {
  scr_http_client_set_timeout_cb(c, ms, NULL);
}

ScrHttpClientReq *scr_http_client_set_timeout_ret(ScrHttpClientReq *c, double ms, ScrClosure *cb /*moves, nullable*/) {
  scr_http_client_set_timeout_cb(c, ms, cb);
  if (scr_exc_pending()) return NULL;
  return scr_http_client_retain(c);
}

/* destroy(): tears the connection down NOW. A destroy after the response
 * completed is a quiet no-op past the socket close (Node: just 'close');
 * before it, the teardown surfaces as 'socket hang up' — both flow
 * through the closed hook below. */
void scr_http_client_destroy(ScrHttpClientReq *c) {
  if (c->destroyed) return;
  c->destroyed = true;
  if (c->res != NULL && c->res->end_pending) scr_http_req_abandon(c->res);
  if (c->sock && !(c->own && c->response_complete)) scr_net_sock_destroy(c->sock);
}

void scr_http_client_destroy_err(ScrHttpClientReq *c, ScrError *err /*borrowed*/) {
  /* Node: the FIRST destroy wins — a second destroy(other) emits nothing
   * (oracle-pinned). Checking `destroyed` before stashing the error keeps
   * that true for destroy() followed by destroy(err) as well. */
  if (c->destroyed) return;
  c->destroyed = true;
  if (err != NULL && c->destroy_err == NULL) c->destroy_err = scr_error_retain(err);
  if (c->res != NULL && c->res->end_pending) scr_http_req_abandon(c->res);
  if (c->sock && !(c->own && c->response_complete)) scr_net_sock_destroy(c->sock);
}

/* Only a request with its own state can be given a kept socket (the port's reuseSocket says so there). */
bool scr_http_client_reused_socket(ScrHttpClientReq *c) {
  if (!c->own) return c->reused;
  ScrDyn *v = c->own_ops->get(c, "reusedSocket", 12);
  if (v == NULL) return false;
  bool yes = scr_dyn_truthy(v);
  scr_dyn_release(v);
  return yes;
}

bool scr_http_client_response_complete(const ScrHttpClientReq *c) { return c->response_complete; }

bool scr_http_client_destroyed(ScrHttpClientReq *c) {
  return c->destroyed || c->close_emitted;
}

void scr_http_client_on_response(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpRespFn fn, bool once) {
  if (c->own && !c->close_emitted) {
    c->own_ops->on(c, SCR_HTTP_EV_RESPONSE, cb, (void *)fn, once);
    return;
  }
  if (c->close_emitted || c->response_started) {
    /* the event is past (or the handle settled): never fires */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->resp_ls, cb, (void *)fn, once);
}

void scr_http_client_on_error(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once) {
  if (c->own && !c->close_emitted) {
    c->own_ops->on(c, SCR_HTTP_EV_ERROR, cb, (void *)fn, once);
    return;
  }
  if (c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->err_ls, cb, (void *)fn, once);
}

void scr_http_client_on_upgrade(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once) {
  if (c->own && !c->close_emitted) {
    c->own_ops->on(c, SCR_HTTP_EV_UPGRADE, cb, (void *)fn, once);
    return;
  }
  if (c->close_emitted || c->response_started) {
    /* the exchange already resolved (a 101 fired or a response landed) */
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->upgrade_ls, cb, (void *)fn, once);
}

void scr_http_client_on_timeout(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once) {
  if (c->own && !c->close_emitted) {
    c->own_ops->on(c, SCR_HTTP_EV_TIMEOUT, cb, NULL, once);
    return;
  }
  if (c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->timeout_ls, cb, NULL, once);
  scr_http_client_agent_timeout(c);
}

void scr_http_client_on_close(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once) {
  if (c->own && !c->close_emitted) {
    c->own_ops->on(c, SCR_HTTP_EV_CLOSE, cb, NULL, once);
    return;
  }
  if (c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->close_ls, cb, NULL, once);
}

/* ── response parsing (the conn's client mode) ───────────────────────── */

/* Parses one complete response HEAD sitting at buf[0..head_len):
 * "HTTP/1.x SP status SP reason CRLF" then headers. Returns false on
 * malformed input (the caller hangs up). */
static bool scr_http_client_parse_head(ScrHttpConn *conn, size_t head_len) {
  ScrHttpClientReq *c = conn->client;
  if (!c) return false;
  const char *buf = conn->buf;
  const char *line_end = memchr(buf, '\r', head_len);
  if (!line_end || line_end + 1 >= buf + head_len || line_end[1] != '\n') return false;
  const char *sp1 = memchr(buf, ' ', (size_t)(line_end - buf));
  if (!sp1) return false;
  size_t verlen = (size_t)(sp1 - buf);
  if (!(verlen == 8 && (memcmp(buf, "HTTP/1.1", 8) == 0 || memcmp(buf, "HTTP/1.0", 8) == 0))) {
    return false;
  }
  const char *st = sp1 + 1;
  int status = 0;
  int digits = 0;
  while (st < line_end && *st >= '0' && *st <= '9' && digits < 3) {
    status = status * 10 + (*st - '0');
    st++;
    digits++;
  }
  if (digits != 3) return false;

  ScrHttpReq *res = calloc(1, sizeof *res);
  if (!res) scr_http_oom();
  res->rc = 1;
  res->paused = true; /* nobody reads it yet */
  res->status = status;
  res->sock = scr_net_sock_retain(conn->sock);
  scr_httpmsg_alloc_note();
  res->method = scr_str_new("", 0);
  res->url = scr_str_new("", 0); /* Node: res.url is "" on client responses */
  res->http10 = memcmp(buf, "HTTP/1.0", 8) == 0;
  {
    /* the reason phrase — res.statusMessage ("" when absent, Node) */
    const char *reason = st;
    if (reason < line_end && *reason == ' ') reason++;
    res->status_msg = scr_str_new(reason, (size_t)(line_end - reason));
  }

  /* header lines until the blank line */
  const char *p = line_end + 2;
  const char *end = buf + head_len;
  bool ok = true;
  while (p < end) {
    const char *eol = memchr(p, '\r', (size_t)(end - p));
    if (!eol || eol + 1 >= end || eol[1] != '\n') {
      ok = false;
      break;
    }
    if (eol == p) break; /* the blank line */
    const char *colon = memchr(p, ':', (size_t)(eol - p));
    if (!colon || colon == p) {
      ok = false;
      break;
    }
    const char *v = colon + 1;
    while (v < eol && (*v == ' ' || *v == '\t')) v++;
    const char *ve = eol;
    while (ve > v && (ve[-1] == ' ' || ve[-1] == '\t')) ve--;
    scr_http_req_add_header(res, p, (size_t)(colon - p), v, (size_t)(ve - v));
    p = eol + 2;
  }
  if (!ok) {
    scr_http_req_release(res);
    return false;
  }

  /* framing: HEAD requests and 204/304 responses have NO body; chunked
   * wins over Content-Length; neither means EOF-delimited */
  bool chunked = false;
  long long content_length = -1;
  for (size_t i = 0; i < res->nheaders; i++) {
    const ScrStr *n = res->hnames[i];
    const ScrStr *v = res->hvalues[i];
    if (n->len == 17 && memcmp(n->data, "transfer-encoding", 17) == 0) {
      if (strstr(v->data, "chunked") != NULL) chunked = true;
    } else if (n->len == 14 && memcmp(n->data, "content-length", 14) == 0) {
      content_length = atoll(v->data);
      if (content_length < 0) content_length = 0;
    }
  }
  bool head_req = c->method->len == 4 && memcmp(c->method->data, "HEAD", 4) == 0;
  bool no_body = head_req || status == 204 || status == 304;

  if (c->own || c->pool_key != NULL) {
    /* does the server keep the connection? HTTP/1.1 unless it says close, 1.0 only if it says keep-alive; never with a body
     * the close delimits */
    bool keeps = !res->http10;
    for (size_t i = 0; i < res->nheaders; i++) {
      const ScrStr *n = res->hnames[i];
      if (n->len != 10 || memcmp(n->data, "connection", 10) != 0) continue;
      if (strcasestr(res->hvalues[i]->data, "close") != NULL) keeps = false;
      else if (strcasestr(res->hvalues[i]->data, "keep-alive") != NULL) keeps = true;
    }
    /* (llhttp decides this before it is told a HEAD response has no body) */
    if (status != 204 && status != 304 && !chunked && content_length < 0) keeps = false;
    if (c->own == NULL) {
      /* Node's keepSocketAlive: the server's `Keep-Alive: timeout=N` hint, less a second, shortens the idle time */
      conn->idle_ms = SCR_HTTP_IDLE_MS;
      for (size_t i = 0; i < res->nheaders; i++) {
        const ScrStr *n = res->hnames[i];
        if (n->len != 10 || memcmp(n->data, "keep-alive", 10) != 0) continue;
        const char *v = res->hvalues[i]->data;
        if (strncmp(v, "timeout=", 8) != 0 || !isdigit((unsigned char)v[8])) continue;
        double hint = strtod(v + 8, NULL) * 1000 - 1000;
        if (hint <= 0) keeps = false;
        else if (hint < conn->idle_ms) conn->idle_ms = hint;
      }
    }
    if (!keeps) {
      conn->close_after = true;
      if (c->own) c->own_ops->closes(c);
    }
  }

  /* 101 Switching Protocols: 'upgrade' fires INSTEAD of 'response' with
   * (res, socket, head) — the parser steps aside and the raw socket is
   * the listener's (the server-side handover, mirrored). With no
   * listener Node destroys the connection; so does this slice. */
  if (status == 101) {
    conn->client_resp_started = true;
    c->response_started = true;
    c->response_done = true; /* the exchange settled: no timeout/hang-up paths */
    c->res = scr_http_req_retain(res);
    memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
    conn->len -= head_len;
    if (c->own == NULL && c->upgrade_ls.n == 0) {
      scr_http_req_release(res);
      conn->len = 0;
      scr_net_sock_destroy(conn->sock);
      return true;
    }
    ScrBytes *head = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)conn->len));
    if (conn->len > 0) memcpy(head->data, conn->buf, conn->len);
    conn->len = 0;
    scr_net_sock_clear_native_reader(conn->sock);
    if (c->own && !c->own_ops->upgrade(c, res, conn->sock, head)) scr_net_sock_destroy(conn->sock);
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(&c->upgrade_ls, &snap);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrHttpUpgradeFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(res),
                                       scr_net_sock_retain(conn->sock), scr_bytes_retain(head));
      }
      scr_closure_release(snap[i].cb);
    }
    free(snap);
    scr_bytes_release(head);
    scr_http_req_release(res);
    /* The REQUEST handle's exchange is over: break the ctx→client edge
     * (the parser's native hooks are cleared, so the socket's 'closed'
     * would never break it — the cycle story) and settle 'close' through
     * the queue, Node's req 'close' after an upgrade. The handed-over
     * SOCKET lives on through its own refs. */
    conn->client = NULL;
    scr_http_client_queue_close(c);
    scr_http_client_release(c);
    return true;
  }

  conn->req = res; /* conn's +1 */
  conn->client_resp_started = true;
  c->response_started = true;
  scr_net_sock_set_role(conn->sock, SCR_NET_ROLE_HTTP_CLIENT_RESPONSE);
  c->res = scr_http_req_retain(res);

  /* consume the head bytes */
  memmove(conn->buf, conn->buf + head_len, conn->len - head_len);
  conn->len -= head_len;

  if (no_body) {
    conn->state = SCR_HTTP_HEAD;
  } else if (chunked) {
    conn->state = SCR_HTTP_CHUNK_SIZE;
  } else if (content_length > 0) {
    conn->state = SCR_HTTP_BODY_CL;
    conn->body_remaining = (size_t)content_length;
  } else if (content_length == 0) {
    conn->state = SCR_HTTP_HEAD;
  } else {
    conn->state = SCR_HTTP_BODY_EOF;
  }

  /* 'response' fires NOW (macrotask, main stack — Node emits it from the
   * socket's data path too) */
  if (c->own) c->own_ops->response(c, scr_http_req_retain(res));
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&c->resp_ls, &snap);
  if (n == 0 && !c->own) res->paused = false; /* nobody to hand it to: Node dumps the body */
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((ScrHttpRespFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(res));
    scr_closure_release(snap[i].cb);
  }
  free(snap);
  if (scr_exc_pending()) return true;

  if (conn->state == SCR_HTTP_HEAD) {
    /* bodiless response: 'end' + teardown immediately */
    scr_http_conn_body_done(conn);
  }
  return true;
}

/* ── the connections kept for requests with no agent ─────────────────────
 * Node sends such a request through its global agent: keepAlive, the most recently freed socket first, at most 256 free
 * sockets under one name, 5 s of idle time (less when the server's Keep-Alive hint says so), and idle sockets hold
 * neither the loop nor the process. One unref'd timer at the earliest deadline closes them; there is none when nothing
 * is kept. A socket enters when Node's would be free, on the tick after its response. */
#define SCR_HTTP_IDLE_PER_NAME 256

typedef struct ScrHttpIdle {
  ScrStr *key;        /* +1 */
  ScrNetSocket *sock; /* +1 while listed; the entry itself is the socket's reader ctx */
  double deadline;
  bool listed;
  struct ScrHttpIdle *next;
} ScrHttpIdle;

static ScrHttpIdle *scr_http_idle = NULL; /* newest first */
static double scr_http_idle_timer = 0, scr_http_idle_at = 0;

/* scr_tls.c installs these: what of a TLS config names a connection, and the config a reused socket does not need. */
void (*scr_http_tls_pool_key)(ScrJsonBuf *b, const void *ctx) = NULL;
void (*scr_http_tls_pool_drop)(void *ctx) = NULL;

static void scr_http_idle_fire(ScrClosure *self);

static void scr_http_idle_arm(void) {
  if (scr_http_idle == NULL) {
    if (scr_http_idle_timer != 0) scr_clear_interval(scr_http_idle_timer);
    scr_http_idle_timer = 0;
    return;
  }
  double at = scr_http_idle->deadline;
  for (const ScrHttpIdle *e = scr_http_idle->next; e != NULL; e = e->next) {
    if (e->deadline < at) at = e->deadline;
  }
  if (scr_http_idle_timer != 0 && scr_http_idle_at <= at) return;
  if (scr_http_idle_timer != 0) scr_clear_interval(scr_http_idle_timer);
  double wait = at - scr_now_ms();
  scr_http_idle_at = at;
  scr_http_idle_timer = scr_set_timeout_handle(scr_closure_new((void *)&scr_http_idle_fire, 0), wait < 1 ? 1 : wait);
  scr_timer_unref(scr_http_idle_timer);
}

static void scr_http_idle_unlink(ScrHttpIdle *e) {
  ScrHttpIdle **link = &scr_http_idle;
  while (*link != NULL && *link != e) link = &(*link)->next;
  if (*link != NULL) *link = e->next;
  e->listed = false;
}

/* Closes a listed socket. `e` belongs to the socket from here. */
static void scr_http_idle_evict(ScrHttpIdle *e) {
  if (!e->listed) return;
  scr_http_idle_unlink(e);
  ScrNetSocket *sock = e->sock;
  e->sock = NULL;
  scr_net_sock_destroy(sock);
  scr_net_sock_release(sock);
}

static void scr_http_idle_data(void *ctx, const char *buf, size_t n) {
  (void)buf;
  (void)n;
  scr_http_idle_evict((ScrHttpIdle *)ctx); /* a server speaking on an idle connection */
}

static void scr_http_idle_gone(void *ctx) { scr_http_idle_evict((ScrHttpIdle *)ctx); }

static bool scr_http_idle_err(void *ctx, ScrStr *msg) {
  (void)msg;
  scr_http_idle_evict((ScrHttpIdle *)ctx);
  return true;
}

static void scr_http_idle_free(void *ctx) {
  ScrHttpIdle *e = (ScrHttpIdle *)ctx;
  if (e->listed) scr_http_idle_unlink(e);
  scr_str_release(e->key);
  free(e);
}

static void scr_http_idle_fire(ScrClosure *self) {
  (void)self;
  scr_http_idle_timer = 0;
  double now = scr_now_ms() + 1;
  ScrHttpIdle *e = scr_http_idle;
  while (e != NULL) {
    if (e->deadline <= now) {
      scr_http_idle_evict(e);
      e = scr_http_idle; /* the list may have moved under the close */
    } else {
      e = e->next;
    }
  }
  scr_http_idle_arm();
}

static void scr_http_idle_add(ScrNetSocket *sock /*moves*/, ScrStr *key /*borrowed*/, double idle_ms) {
  size_t same = 0;
  for (const ScrHttpIdle *k = scr_http_idle; k != NULL; k = k->next) {
    if (k->key->len == key->len && memcmp(k->key->data, key->data, key->len) == 0) same++;
  }
  if (same >= SCR_HTTP_IDLE_PER_NAME || scr_net_sock_destroyed(sock)) {
    scr_net_sock_destroy(sock);
    scr_net_sock_release(sock);
    return;
  }
  ScrHttpIdle *e = calloc(1, sizeof *e);
  if (!e) scr_http_oom();
  e->key = scr_str_retain(key);
  e->sock = sock;
  e->deadline = scr_now_ms() + idle_ms;
  e->listed = true;
  e->next = scr_http_idle;
  scr_http_idle = e;
  scr_net_sock_set_timeout(sock, 0);
  scr_net_sock_release(scr_net_sock_unref(sock));
  scr_net_sock_set_native_reader(sock, &scr_http_idle_data, &scr_http_idle_gone, &scr_http_idle_gone, e,
                                 &scr_http_idle_free);
  scr_net_sock_set_native_events(sock, NULL, &scr_http_idle_err);
  scr_http_idle_arm();
}

/* Node's responseKeepAlive: what follows a response whose connection is kept runs on the next tick, after the 'end'
 * listeners and before any promise they resolved: the request's 'close', and only then is the socket free (emitFreeNT).
 * A request made inside 'end' or 'close' still finds no free socket. */
typedef struct ScrHttpFreeing {
  ScrHttpClientReq *c; /* +1 */
  ScrNetSocket *sock;  /* +1 on its way to the pool, NULL for an agent's (its request holds it) */
  double idle_ms;
  struct ScrHttpFreeing *next;
} ScrHttpFreeing;

static ScrHttpFreeing *scr_http_freeing = NULL, **scr_http_freeing_tail = &scr_http_freeing;

static void scr_http_free_tick(void) {
  ScrHttpFreeing *f = scr_http_freeing;
  if (f == NULL) return;
  scr_http_freeing = f->next;
  if (scr_http_freeing == NULL) scr_http_freeing_tail = &scr_http_freeing;
  ScrHttpClientReq *c = f->c;
  c->freeing = NULL;
  scr_http_client_settle(c);
  if (c->own != NULL) {
    if (!scr_exc_pending()) scr_http_client_freed(c);
  } else if (f->sock != NULL) { /* none: an 'end' listener destroyed the exchange */
    ScrNetSocket *kept = scr_net_sock_retain(f->sock);
    scr_http_idle_add(f->sock, c->pool_key, f->idle_ms);
    /* the program's 'free' listeners, after the pool has the socket (Node's agent registered first) */
    scr_net_sock_emit_free(kept);
    scr_net_sock_release(kept);
  }
  scr_http_client_release(c);
  free(f);
}

static void scr_http_free_later(ScrHttpClientReq *c) {
  ScrHttpFreeing *f = calloc(1, sizeof *f);
  if (!f) scr_http_oom();
  f->c = scr_http_client_retain(c);
  c->freeing = f;
  c->close_queued = true; /* this tick closes it */
  *scr_http_freeing_tail = f;
  scr_http_freeing_tail = &f->next;
  scr_next_tick_raw(&scr_http_free_tick);
}

/* The newest kept socket under `key` (+1), or NULL. One the server has closed unseen is reused as Node reuses it:
 * the request fails with ECONNRESET and reusedSocket set. */
static ScrNetSocket *scr_http_pool_take(const ScrStr *key) {
  ScrNetSocket *found = NULL;
  ScrHttpIdle *e = scr_http_idle;
  while (e != NULL && found == NULL) {
    if (e->key->len != key->len || memcmp(e->key->data, key->data, key->len) != 0) {
      e = e->next;
    } else if (e->deadline <= scr_now_ms() || scr_net_sock_destroyed(e->sock)) {
      scr_http_idle_evict(e);
      e = scr_http_idle;
    } else {
      scr_http_idle_unlink(e);
      found = e->sock;
      e->sock = NULL;
      scr_net_sock_clear_native_reader(found); /* the next reader frees the entry */
      scr_net_sock_release(scr_net_sock_ref(found));
    }
  }
  if (found != NULL) scr_http_idle_arm();
  return found;
}

/* At exit: the sockets still kept, or on their way in. */
static void scr_http_idle_cleanup(void) {
  while (scr_http_freeing != NULL) {
    ScrHttpFreeing *f = scr_http_freeing;
    scr_http_freeing = f->next;
    if (f->sock != NULL) scr_net_sock_release(f->sock);
    scr_http_client_release(f->c);
    free(f);
  }
  scr_http_freeing_tail = &scr_http_freeing;
  while (scr_http_idle != NULL) scr_http_idle_evict(scr_http_idle);
}

/* Node's getName: host:port:localAddress, and for TLS what of the options decides which connection will do. */
static ScrStr *scr_http_pool_name(const ScrHttpClientReq *c, const void *tls) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  for (size_t i = 0; i < c->host->len; i++) scr_jb_putc(&b, c->host->data[i]);
  char port[24];
  snprintf(port, sizeof port, ":%d:", c->port);
  scr_jb_puts(&b, port);
  if (tls != NULL) {
    /* the servername follows a Host header the caller set */
    for (size_t i = 0; i < c->nheaders; i++) {
      if (c->hnames[i]->len != 4 || strncasecmp(c->hnames[i]->data, "host", 4) != 0) continue;
      for (size_t j = 0; j < c->hvalues[i]->len; j++) scr_jb_putc(&b, c->hvalues[i]->data[j]);
    }
    scr_jb_putc(&b, ':');
    scr_http_tls_pool_key(&b, tls);
  }
  return scr_jb_finish(&b);
}

/* The caller's own `Connection: close` keeps the socket out of the pool. */
static bool scr_http_client_asks_close(const ScrHttpClientReq *c) {
  for (size_t i = 0; i < c->nheaders; i++) {
    if (c->hnames[i]->len == 10 && strncasecmp(c->hnames[i]->data, "connection", 10) == 0 &&
        strcasestr(c->hvalues[i]->data, "close") != NULL) {
      return true;
    }
  }
  return false;
}

/* The exchange leaves the socket to its agent (or to the pool above): the parser steps aside (its ctx is freed with the next reader, or with the
 * socket), the idle socket keeps reading so that the server's close is seen, and the agent hears 'free'. */
static void scr_http_client_leave_socket(ScrHttpConn *conn, ScrHttpClientReq *c) {
  ScrNetSocket *sock = c->sock;
  c->sock = NULL;
  c->conn = NULL;
  conn->client = NULL;
  scr_net_sock_clear_native_reader(sock);
  scr_net_sock_set_role(sock, SCR_NET_ROLE_HTTP_FREE);
  scr_net_sock_set_native_events(sock, NULL, NULL);
  scr_net_sock_release(scr_net_sock_resume(sock));
  if (c->own == NULL && c->freeing != NULL) {
    c->freeing->sock = sock; /* moves: the tick keeps it */
    c->freeing->idle_ms = conn->idle_ms;
  } else {
    scr_net_sock_release(sock);
  }
  scr_http_client_release(c); /* the ctx's ref */
}

/* The response completed: 'end' on the response, then the exchange tears
 * down — the socket is kept or closed, and the deferred closes queue in
 * Node's order: on a kept socket the request's 'close' before the response's,
 * otherwise the response's first. */
static void scr_http_client_response_done(ScrHttpConn *conn) {
  ScrHttpClientReq *c = conn->client;
  ScrHttpReq *res = conn->req;
  if (!c || c->response_done) return;
  c->response_done = true;
  c->response_complete = true;
  /* Node's responseOnEnd decides before the program's 'end' listeners run */
  const bool keep = c->sock != NULL && !conn->close_after &&
                    (c->own ? c->own_ops->keeps(c)
                            : c->pool_key != NULL && c->ended && !c->destroyed && !scr_http_client_asks_close(c));
  if (res) {
    scr_http_req_retain(res);
    res->keep_client = keep ? c : NULL;
    scr_http_req_finish(res, true); /* fires 'end' */
  }
  /* Node's order: the REQUEST's 'close' precedes the response's. Both
   * follow 'end', which waits for a consumer. A kept connection's 'close'
   * comes with its socket's release (scr_http_free_later). */
  const bool waits = res != NULL && res->end_pending;
  if (waits) res->end_client = c;
  if (res) {
    scr_http_queue_req_close(res);
    scr_http_req_release(res);
    /* drop the conn's ref NOW: the response outlives the exchange only
     * through user refs / c->res — a retained conn->req would cycle
     * (res→sock→ctx→res) past every settle */
    conn->req = NULL;
    scr_http_req_release(res);
  }
  /* not kept: the request's 'close' comes with the socket's, after the message's */
  if (!waits && !keep) scr_http_client_queue_close(c);
  if (keep) {
    /* an unread response keeps the socket in use: it leaves at 'end' (scr_http_req_after_end) */
    if (!waits) scr_http_client_leave_socket(conn, c);
    else res->socket_waits = true;
    return;
  }
  if (c->sock) scr_net_sock_destroy(c->sock); /* quiet close: not kept */
}

/* Premature teardown classification, shared by eof/closed/error:
 * before any response head → 'socket hang up' on the REQUEST; mid-body →
 * 'aborted' on the RESPONSE (the request just closes) — both orders
 * oracle-pinned. */
static void scr_http_client_premature(ScrHttpConn *conn) {
  ScrHttpClientReq *c = conn->client;
  if (!c || c->response_done || c->close_emitted) return;
  c->response_done = true; /* the exchange is over, one way or another */
  if (!c->response_started) {
    if (!c->had_error) {
      if (c->destroy_err != NULL) {
        /* destroy(err): the user's OWN object goes to the listeners —
         * identity, name, code and own properties intact — and it
         * REPLACES 'socket hang up' rather than preceding it, which is
         * Node's answer (measured: exactly one 'error', then 'close'). */
        if (!c->close_emitted) {
          c->had_error = true;
          scr_http_client_fire_err(c, c->destroy_err);
        }
      } else {
        scr_http_client_hangup(c);
      }
      if (scr_exc_pending()) return;
    }
    scr_http_client_queue_close(c);
  } else {
    /* Mid-head-to-body death. Node's order, measured against v25.9.0
     * (repro-ef/n3.mjs, and n2.mjs for the bare twin):
     *
     *   destroy(err)   req 'error' (the user's OWN object) ─┐ synchronous
     *   both           res 'aborted' (res.aborted = true)  ─┘
     *   both           req 'close'                         ─┐
     *   both           res 'error'  Error: aborted/ECONNRESET │ queued,
     *   both           res 'close'                           ─┘ in order
     *
     * A bare destroy() emits NO request 'error' in this window — the
     * response's ECONNRESET is the only error — which is why the object
     * fires only when destroy(err) stashed one. */
    /* Both emits below run USER code, and a listener can reach the
     * response — so this pass may not cache conn->req across them on the
     * connection's reference alone. It takes its OWN (the pattern the
     * queue entries use), and re-checks that the connection still names
     * the same handle before breaking the conn edge. */
    ScrHttpReq *res = conn->req;
    if (res != NULL) scr_http_req_retain(res);
    /* res.destroy(err): 'aborted' first, then the request's 'error' with the
     * user's object, then the response's own (only if it has a listener,
     * Node's IncomingMessage._destroy), 'close' for the response and last
     * for the request. */
    ScrError *from_res = res != NULL ? res->destroy_err : NULL;
    if (res != NULL && res->self_destroyed) {
      scr_http_h2_req_aborted(res);
      if (from_res != NULL && !scr_exc_pending() && !c->had_error && !c->close_emitted) {
        c->had_error = true;
        scr_http_client_fire_err(c, from_res);
      }
      if (scr_exc_pending()) {
        scr_http_req_release(res);
        return;
      }
      if (from_res != NULL) scr_http_queue_req_aborted(res);
      scr_http_queue_req_close(res);
      scr_http_client_queue_close(c);
      scr_http_req_finish(res, false);
      if (conn->req == res) {
        conn->req = NULL;
        scr_http_req_release(res);
      }
      scr_http_req_release(res);
      return;
    }
    if (c->destroy_err != NULL && !c->had_error && !c->close_emitted) {
      c->had_error = true;
      scr_http_client_fire_err(c, c->destroy_err);
      if (scr_exc_pending()) {
        if (res != NULL) scr_http_req_release(res);
        return;
      }
    }
    if (res != NULL) {
      /* the response's 'aborted' — same handle, same list the h2 lane
       * fires; the http/1 parser lane simply never reached it before */
      scr_http_h2_req_aborted(res);
      if (scr_exc_pending()) {
        scr_http_req_release(res);
        return;
      }
    }
    scr_http_client_queue_close(c);
    if (res != NULL) {
      scr_http_queue_req_aborted(res);
      scr_http_queue_req_close(res);
      scr_http_req_finish(res, false); /* body never completes */
      if (conn->req == res) {
        conn->req = NULL; /* break the res→sock→ctx→res cycle */
        scr_http_req_release(res); /* the connection's edge */
      }
      scr_http_req_release(res); /* this pass's own */
    }
  }
}

static void scr_http_client_eof(ScrHttpConn *conn) {
  ScrHttpClientReq *c = conn->client;
  if (!c) return;
  if (conn->state == SCR_HTTP_BODY_EOF && c->response_started && !c->response_done) {
    /* EOF-delimited body: this IS completion */
    scr_http_conn_body_done(conn);
    return;
  }
  scr_http_client_premature(conn);
}

/* Detach a client from its agent (the socket died, or the handle
 * settled): the entry leaves the lists BEFORE the socket's own 'close'
 * listeners run — Node's agent removes its socket first too, so
 * agent.sockets no longer names it inside a user 'close' handler. */
static void scr_http_client_agent_detach(ScrHttpClientReq *c) {
  if (!c->agent) return;
  struct ScrHttpAgent *ag = c->agent;
  c->agent = NULL;
  scr_http_agent_client_done(ag, c); /* frees the slot; may dial the next */
  scr_http_agent_release_p(ag);
}

static void scr_http_client_closed(ScrHttpConn *conn) {
  ScrHttpClientReq *c = conn->client;
  if (!c) return;
  scr_http_client_agent_detach(c);
  scr_http_client_premature(conn);
  /* the connection is gone: break the ctx→client edge (the client stays
   * alive through user refs / the queue until its 'close' settles) */
  conn->client = NULL;
  if (c->conn == conn) c->conn = NULL;
  scr_http_client_release(c);
}

static bool scr_http_client_sock_err(ScrHttpConn *conn, ScrStr *msg) {
  ScrHttpClientReq *c = conn->client;
  if (!c) return true;
  if (c->response_done || c->close_emitted) return true; /* teardown noise */
  if (!c->response_started) {
    /* connect/read failure before any response: the socket's message IS
     * Node's ('connect ECONNREFUSED ip:port') — fire it on the request */
    c->response_done = true;
    ScrError *po = c->sock != NULL ? scr_net_sock_pending_obj(c->sock) : NULL;
    if (po != NULL && !c->close_emitted) {
      /* a transport error with an identity (Node's ERR_TLS_CERT_ALTNAME_INVALID: code, reason, host, cert) reaches the request as that object */
      c->had_error = true;
      scr_http_client_fire_err(c, po);
    } else {
      scr_http_client_error(c, msg);
    }
    if (!scr_exc_pending()) scr_http_client_queue_close(c);
  } else {
    /* a socket error under a response (socket.destroy(err), a reset): Node's
     * socketErrorListener hands the request that error */
    ScrError *po = c->sock != NULL ? scr_net_sock_pending_obj(c->sock) : NULL;
    if (po != NULL && c->destroy_err == NULL) c->destroy_err = scr_error_retain(po);
    scr_http_client_premature(conn);
  }
  return true;
}

/* Header-cap overflow / malformed response head: Node surfaces a parse
 * error on the request; this slice hangs up with the same teardown shape
 * ('socket hang up' when nothing parsed yet). */
static void scr_http_client_head_overflow(ScrHttpConn *conn) {
  conn->len = 0;
  scr_http_client_premature(conn);
  if (conn->client && conn->client->sock) scr_net_sock_destroy(conn->client->sock);
}

/* The client socket's idle timeout: 'timeout' on the request handle
 * (never destroys anything — Node; the caller destroys). */
static void scr_http_client_sock_timeout(void *ctx) {
  ScrHttpConn *conn = (ScrHttpConn *)ctx;
  ScrHttpClientReq *c = conn->client;
  if (!c || c->response_done || c->close_emitted) return;
  if (c->own) c->own_ops->timeout(c);
  else scr_net_fire0(&c->timeout_ls);
}

static void scr_http_client_conn_free(ScrHttpConn *conn) {
  if (conn->req) {
    scr_http_req_finish(conn->req, false);
    scr_http_req_release(conn->req);
    conn->req = NULL;
  }
  if (conn->client) {
    ScrHttpClientReq *c = conn->client;
    conn->client = NULL;
    if (c->conn == conn) c->conn = NULL;
    scr_http_client_release(c);
  }
  free(conn->buf);
  scr_httpconn_free_note();
  free(conn);
}

/* ── http.request / http.get ─────────────────────────────────────────── */

/* The socket joins the request: the connection state, the native reader and
 * the idle timer. Bytes the request already produced go out after this. */
static void scr_http_client_attach(ScrHttpClientReq *c, ScrNetSocket *sock /*moves*/,
                                   void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                   double timeout_ms) {
  c->sock = sock;
  c->socket_assigned = true;
  ScrHttpConn *conn = calloc(1, sizeof *conn);
  if (!conn) scr_http_oom();
  scr_httpconn_alloc_note();
  conn->sock = c->sock; /* borrowed */
  conn->client_mode = true;
  conn->client = scr_http_client_retain(c);
  c->conn = conn;
  scr_net_sock_set_native_reader(c->sock, &scr_http_conn_data, &scr_http_conn_eof,
                                  &scr_http_conn_closed, conn, &scr_http_conn_free);
  scr_net_sock_set_native_events(c->sock, &scr_http_client_sock_timeout, &scr_http_conn_err);
  scr_net_sock_set_role(c->sock, SCR_NET_ROLE_HTTP_CLIENT);
  /* the transport (scr_tls.c's https) wraps the dialed socket before any
   * bytes go out — everything below buffers until its handshake ends */
  if (wrap) wrap(c->sock, wrap_ctx);
  if (timeout_ms > 0) scr_net_sock_set_timeout(c->sock, timeout_ms);
}

/* ── req.onSocket and the 'socket' event ─────────────────────────────────
 * Node defers both by one process.nextTick. The queue holds one entry per
 * pending emission; each tick serves one, in order. */
typedef struct ScrHttpSockTick {
  ScrHttpClientReq *c; /* +1 */
  ScrNetSocket *sock;  /* +1, NULL on the failure arm */
  ScrError *err;       /* +1, nullable */
  bool assign;         /* onSocket: adopt `sock`; else only emit */
  struct ScrHttpSockTick *next;
} ScrHttpSockTick;

static ScrHttpSockTick *scr_http_ticks = NULL, *scr_http_ticks_tail = NULL;

/* Node's global agent gives its sockets a 5 s idle timeout, which only a listener can see: armed when one is there. */
static void scr_http_client_agent_timeout(ScrHttpClientReq *c) {
  if (c->pool_key != NULL && c->sock != NULL && c->pend_timeout_ms <= 0 && !c->response_done) {
    scr_net_sock_set_timeout(c->sock, SCR_HTTP_IDLE_MS);
  }
}

static void scr_http_client_emit_socket(ScrHttpClientReq *c) {
  if (c->socket_ls.n > 0) scr_http_client_agent_timeout(c);
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&c->socket_ls, &snap);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(c->sock));
    scr_closure_release(snap[i].cb);
  }
  free(snap);
}

static void scr_http_client_sock_tick(void) {
  ScrHttpSockTick *t = scr_http_ticks;
  if (!t) return;
  scr_http_ticks = t->next;
  if (!scr_http_ticks) scr_http_ticks_tail = NULL;
  ScrHttpClientReq *c = t->c;
  if (!t->assign) {
    c->socket_emit_queued = false;
    if (!c->close_emitted && c->sock) scr_http_client_emit_socket(c);
  } else if (c->close_emitted || c->destroyed || t->err != NULL || t->sock == NULL) {
    /* Node's onSocketNT failure arm: the socket is torn down, the error (a
     * hang-up when none was given) reaches the request, then 'close'. */
    if (t->sock && c->own && t->err == NULL) c->own_ops->unused(c, t->sock); /* Node: 'free' */
    else if (t->sock) scr_net_sock_destroy(t->sock);
    if (!c->close_emitted) {
      c->destroyed = true;
      c->response_done = true;
      ScrError *err = t->err != NULL ? t->err : c->destroy_err;
      if (err != NULL) {
        c->had_error = true;
        scr_http_client_fire_err(c, err);
      } else if (!c->own_aborted) {
        scr_http_client_hangup(c);
      }
      if (!scr_exc_pending()) scr_http_client_queue_close(c);
    }
  } else {
    scr_http_client_attach(c, scr_net_sock_retain(t->sock), NULL, NULL, c->pend_timeout_ms);
    /* 'socket' listeners, then the queued output (tickOnSocket, _flush) */
    if (c->own) c->own_ops->socket(c, c->sock);
    else scr_http_client_emit_socket(c);
  }
  if (t->sock) scr_net_sock_release(t->sock);
  if (t->err) scr_error_release(t->err);
  scr_http_client_release(c);
  free(t);
}

static void scr_http_client_push_tick(ScrHttpClientReq *c, ScrNetSocket *sock, ScrError *err,
                                      bool assign) {
  ScrHttpSockTick *t = calloc(1, sizeof *t);
  if (!t) scr_http_oom();
  t->c = scr_http_client_retain(c);
  t->sock = sock ? scr_net_sock_retain(sock) : NULL;
  t->err = err ? scr_error_retain(err) : NULL;
  t->assign = assign;
  if (scr_http_ticks_tail) scr_http_ticks_tail->next = t;
  else scr_http_ticks = t;
  scr_http_ticks_tail = t;
  scr_next_tick_raw(&scr_http_client_sock_tick);
}

/* req.onSocket(socket[, error]): how an agent hands a request its socket.
 * A request that already has one ignores a second (a second parser over the
 * same exchange has no meaning here). */
void scr_http_client_on_socket_assign(ScrHttpClientReq *c, ScrNetSocket *sock /*borrowed, nullable*/,
                                      ScrError *err /*borrowed, nullable*/) {
  if (c->socket_assigned) return;
  c->socket_assigned = true;
  scr_http_client_push_tick(c, sock, err, true);
}

void scr_http_client_assign_socket(ScrHttpClientReq *c, ScrNetSocket *sock /*borrowed*/) {
  scr_http_client_on_socket_assign(c, sock, NULL);
}

void scr_http_client_on_socket(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once) {
  if (c->own && !c->close_emitted) {
    c->own_ops->on(c, SCR_HTTP_EV_SOCKET, cb, (void *)fn, once);
    return;
  }
  if (c->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&c->socket_ls, cb, (void *)fn, once);
  /* a dialed request has its socket already; Node's 'socket' is still a tick away */
  if (c->sock != NULL && !c->response_started && !c->socket_emit_queued) {
    c->socket_emit_queued = true;
    scr_http_client_push_tick(c, NULL, NULL, false);
  }
}

static ScrHttpClientReq *scr_http_request_impl(ScrStr *host /*borrowed*/, double port,
                                                ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                                double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                                bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                                ScrHttpRespFn fn, int default_port,
                                                void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx,
                                                ScrNetSocket *presock /*moves, nullable*/,
                                                bool socketless, bool pooled) {
  /* Node's ClientRequest constructor validates the method token
   * SYNCHRONOUSLY (RFC 9110 tchar, at least one): the catchable
   * ERR_INVALID_HTTP_TOKEN TypeError with Node's exact message, the raw
   * method text inside the quotes. Moved-in arguments release — the
   * request never exists. */
  bool method_ok = method->len > 0;
  for (size_t i = 0; i < method->len && method_ok; i++) {
    unsigned char ch = (unsigned char)method->data[i];
    method_ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                (ch >= '0' && ch <= '9') ||
                (ch != 0 && strchr("!#$%&'*+-.^_`|~", ch) != NULL);
  }
  if (!method_ok) {
    if (cb) scr_closure_release(cb);
    if (presock) scr_net_sock_release(presock);
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Method must be a valid HTTP token [\"");
    for (size_t i = 0; i < method->len; i++) scr_jb_putc(&b, method->data[i]);
    scr_jb_puts(&b, "\"]");
    ScrStr *msg = scr_jb_finish(&b);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_HTTP_TOKEN");
    scr_str_release(msg);
    return NULL;
  }
  /* Node's ClientRequest validates options.timeout synchronously (getTimerDuration
   * with the name 'timeout'); the clamped value is what the socket arms. */
  if (!scr_net_timer_duration(&timeout_ms, "timeout")) {
    if (cb) scr_closure_release(cb);
    if (presock) scr_net_sock_release(presock);
    return NULL;
  }
  for (size_t i = 0, n = (size_t)scr_arr_len(header_pairs); i + 1 < n; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(header_pairs, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(header_pairs, (double)(i + 1));
    const bool ok = name->len == 0 || scr_http_header_ok(name, value); /* an empty name is the compiler's `agent: false` */
    scr_str_release(name);
    scr_str_release(value);
    if (!ok) {
      if (cb) scr_closure_release(cb);
      if (presock) scr_net_sock_release(presock);
      return NULL;
    }
  }
  scr_http_install();
  /* Every request is a collector node: a listener or a property may name it back (`socket.once('error', () =>
   * req.destroy())`), and a box holding it can only hand the collector a request that has a header. */
  ScrHttpClientReq *c = SCR_CYC_ALLOC(sizeof *c, &scr_http_client_trace, &scr_http_client_gcfree);
  if (!c) scr_http_oom();
  c->cyc = true;
  c->rc = 1;
  scr_httpmsg_alloc_note();
  c->host = scr_str_retain(host);
  c->path = scr_str_retain(path);
  c->method = scr_str_retain(method);
  c->port = (int)port;
  c->default_port = default_port;
  size_t npairs = (size_t)scr_arr_len(header_pairs);
  if (npairs >= 2) {
    c->hnames = malloc((npairs / 2) * sizeof *c->hnames);
    c->hvalues = malloc((npairs / 2) * sizeof *c->hvalues);
    if (!c->hnames || !c->hvalues) scr_http_oom();
    for (size_t i = 0; i + 1 < npairs; i += 2) {
      ScrStr *name = (ScrStr *)scr_arr_get_ref(header_pairs, (double)i);
      if (name->len == 0) { /* agent: false, as the compiler writes it */
        scr_str_release(name);
        pooled = false;
        continue;
      }
      c->hnames[c->nheaders] = name;
      c->hvalues[c->nheaders] = (ScrStr *)scr_arr_get_ref(header_pairs, (double)(i + 1));
      c->nheaders++;
    }
  }
  c->user_cl = scr_http_client_has_header(c, "content-length") ||
               scr_http_client_has_header(c, "transfer-encoding");
  if (cb) scr_net_ls_add(&c->resp_ls, cb, (void *)fn, true);

  /* dial — or take the caller's pre-made socket (createConnection); dial
   * failures are the async 'error' either way, the net story.
   *
   * The hostname resolves HERE, at the client dial, the way the island's
   * client and the native fetch resolve at theirs: node:net's own connect
   * surface stays resolver-less on purpose (Node's async lookup semantics
   * are not this), so a client that dials by name has to ask. Only the
   * dial takes the address — c->host keeps the ORIGINAL name, which is
   * what the Host header carries and what the caller built the TLS
   * client's SNI from. An unresolvable name comes back unchanged and the
   * dial delivers Node's deferred ENOTFOUND. scr_net_connect_host holds
   * the whole answer and dials it on Node's autoSelectFamily schedule. */
  if (pooled && (wrap == NULL || scr_http_tls_pool_key != NULL)) {
    c->pool_key = scr_http_pool_name(c, wrap != NULL ? wrap_ctx : NULL);
    presock = scr_http_pool_take(c->pool_key);
    if (presock != NULL) {
      c->reused = true;
      if (wrap != NULL) scr_http_tls_pool_drop(wrap_ctx);
      wrap = NULL;
    }
    c->pend_timeout_ms = 0;
  }
  if (socketless) {
    c->pend_timeout_ms = timeout_ms;
  } else {
    scr_http_client_attach(c, presock != NULL ? presock : scr_net_connect_host(port, host, NULL),
                           wrap, wrap_ctx, timeout_ms);
    if (presock != NULL) scr_net_sock_set_role(presock, SCR_NET_ROLE_DIALED);
  }
  scr_http_client_register(c);
  if (auto_end) scr_http_client_end(c);
  return c;
}

/* A request with no socket: an agent supplies one through req.onSocket. */
ScrHttpClientReq *scr_http_request_socketless(ScrStr *host /*borrowed*/, double port,
                                              ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                              double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                              ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                              int default_port) {
  return scr_http_request_impl(host, port, path, method, timeout_ms, header_pairs, false, cb, fn,
                               default_port, NULL, NULL, NULL, true, false);
}

ScrHttpClientReq *scr_http_request_ex(ScrStr *host /*borrowed*/, double port,
                                       ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                       double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                       bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                       ScrHttpRespFn fn, int default_port,
                                       void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx) {
  return scr_http_request_impl(host, port, path, method, timeout_ms, header_pairs, auto_end,
                                cb, fn, default_port, wrap, wrap_ctx, NULL, false, false);
}

/* http.request with no `agent`: the connection is kept for the next one (Node's global agent). */
ScrHttpClientReq *scr_http_request_default_ex(ScrStr *host /*borrowed*/, double port,
                                               ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                               double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                               bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                               ScrHttpRespFn fn, int default_port,
                                               void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx) {
  return scr_http_request_impl(host, port, path, method, timeout_ms, header_pairs, auto_end,
                                cb, fn, default_port, wrap, wrap_ctx, NULL, false, true);
}

/* http.request({ createConnection, ... }): the caller's DIALER supplies
 * the socket — conn_cb runs ONCE, synchronously (Node invokes it from
 * the request constructor's onSocket path), and its socket carries the
 * exchange exactly like a dialed one (head bytes buffer through connect
 * and flush on establishment). The Host header defaults to "localhost"
 * — the proxy shape sets headers.host itself, which wins verbatim. */
ScrHttpClientReq *scr_http_request_conn(ScrClosure *conn_cb /*moves*/, ScrStr *path /*borrowed*/,
                                         ScrStr *method /*borrowed*/, double timeout_ms,
                                         ScrArr *header_pairs /*borrowed*/, bool auto_end,
                                         ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn) {
  /* Node validates options.timeout in the ClientRequest constructor, before
   * the createConnection dialer runs; the clamped value rides on. */
  if (!scr_net_timer_duration(&timeout_ms, "timeout")) {
    scr_closure_release(conn_cb);
    if (cb != NULL) scr_closure_release(cb);
    return NULL;
  }
  ScrNetSocket *sock = ((ScrNetSocket *(*)(ScrClosure *))conn_cb->fn)(conn_cb); /* +1 result */
  scr_closure_release(conn_cb);
  if (scr_exc_pending() || sock == NULL) {
    /* the dialer threw: NULL result, dummy-released past the emitted
     * pending check (the libCall is in the may-throw seed set) */
    if (cb != NULL) scr_closure_release(cb);
    scr_net_sock_release(sock);
    return NULL;
  }
  ScrStr *host = scr_str_new("localhost", 9);
  ScrHttpClientReq *c = scr_http_request_impl(host, 80, path, method, timeout_ms, header_pairs,
                                               auto_end, cb, fn, 80, NULL, NULL, sock, false, false);
  scr_str_release(host);
  return c;
}

ScrHttpClientReq *scr_http_request(ScrStr *host /*borrowed*/, double port,
                                    ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                    double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                    bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                    ScrHttpRespFn fn) {
  return scr_http_request_default_ex(host, port, path, method, timeout_ms, header_pairs, auto_end, cb,
                                      fn, 80, NULL, NULL);
}

/* ── the http Agent ──────────────────────────────────────────────────────
 *
 * Options, getName, destroy, and REAL maxSockets accounting over the
 * one-dial-per-request connection model: an over-limit request's socket
 * defers its dial (scr_net_connect_deferred) and queues; a dying
 * active connection frees the slot and starts the next dial. What the
 * runtime cannot express stays a NAMED fence: keep-alive socket POOLING
 * (keepAlive: true) fences at construction — agent.freeSockets is
 * always empty; the runtime does not emulate a pool.
 *
 * Ownership: the agent registers (+1, atexit-swept); entries hold their
 * client +1 and the client holds the agent +1 — the cycle breaks when
 * the client's socket dies (scr_http_client_agent_detach) or at the
 * atexit sweep. */

typedef struct ScrHttpAgentEnt {
  ScrStr *name; /* getName's shape: "host:port:" */
  ScrHttpClientReq *client; /* +1 while listed */
  bool queued;              /* waiting for a slot: the dial is deferred */
  struct ScrHttpAgentEnt *next;
} ScrHttpAgentEnt;

typedef struct ScrHttpAgent {
  size_t rc;
  bool secure;      /* https.Agent: protocol/defaultPort answers */
  bool keep_alive;  /* always false here (true fences at construction) */
  double ka_msecs;
  double max_sockets; /* INFINITY = Node's default */
  double max_free;
  double timeout_ms; /* NaN = unset (Node: a falsy agent timeout arms nothing) */
  double default_port; /* settable (agent.defaultPort = p) */
  bool destroyed;
  ScrHttpAgentEnt *ents; /* append order — Node's FIFO queue */
  bool in_registry;
  struct ScrHttpAgent *next;
} ScrHttpAgent;

static ScrHttpAgent *scr_http_agents = NULL; /* registry: +1 each, atexit-swept */

static ScrHttpAgent *scr_http_agent_retain(ScrHttpAgent *a) {
  a->rc++;
  return a;
}

static void scr_http_agent_release(ScrHttpAgent *a) {
  if (!a || --a->rc > 0) return;
  ScrHttpAgentEnt *e = a->ents;
  while (e) {
    ScrHttpAgentEnt *next = e->next;
    scr_str_release(e->name);
    scr_http_client_release(e->client);
    free(e);
    e = next;
  }
  free(a);
}

static struct ScrHttpAgent *scr_http_agent_release_p(struct ScrHttpAgent *ag) {
  scr_http_agent_release(ag);
  return NULL;
}

static void *scr_http_agent_retain_v(void *p) { return scr_http_agent_retain((ScrHttpAgent *)p); }
static void scr_http_agent_release_v(void *p) { scr_http_agent_release((ScrHttpAgent *)p); }

/* Actives (dialed, not settled) under a name. */
static size_t scr_http_agent_active(const ScrHttpAgent *a, const ScrStr *name) {
  size_t n = 0;
  for (const ScrHttpAgentEnt *e = a->ents; e; e = e->next) {
    if (!e->queued && e->name->len == name->len &&
        memcmp(e->name->data, name->data, name->len) == 0) n++;
  }
  return n;
}

/* The settling/dying client leaves the lists; a freed slot starts the
 * first queued dial for the same name (Node's FIFO). */
static void scr_http_agent_client_done(struct ScrHttpAgent *ag, struct ScrHttpClientReq *c) {
  ScrHttpAgentEnt **link = &ag->ents;
  ScrStr *name = NULL;
  while (*link && (*link)->client != c) link = &(*link)->next;
  if (*link) {
    ScrHttpAgentEnt *e = *link;
    *link = e->next;
    name = e->name; /* ownership moves out for the pump below */
    scr_http_client_release(e->client);
    free(e);
  }
  if (name != NULL && !ag->destroyed) {
    for (ScrHttpAgentEnt *e = ag->ents; e; e = e->next) {
      if (e->queued && e->name->len == name->len &&
          memcmp(e->name->data, name->data, name->len) == 0) {
        if (scr_http_agent_active(ag, name) < ag->max_sockets) {
          e->queued = false;
          if (e->client->sock) scr_net_sock_dial_start(e->client->sock);
        }
        break;
      }
    }
  }
  scr_str_release(name);
}

/* getName's string builder — Node's exact shape:
 * host:port:localAddress[:family][:socketPath]. */
static ScrStr *scr_http_agent_name(const char *host, size_t host_len, const char *port,
                                    size_t port_len, const char *laddr, size_t laddr_len,
                                    int family, const char *spath, size_t spath_len) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  if (host_len == 0) { scr_jb_puts(&b, "localhost"); }
  else for (size_t i = 0; i < host_len; i++) scr_jb_putc(&b, host[i]);
  scr_jb_putc(&b, ':');
  for (size_t i = 0; i < port_len; i++) scr_jb_putc(&b, port[i]);
  scr_jb_putc(&b, ':');
  for (size_t i = 0; i < laddr_len; i++) scr_jb_putc(&b, laddr[i]);
  if (family == 4 || family == 6) {
    scr_jb_putc(&b, ':');
    scr_jb_putc(&b, family == 4 ? '4' : '6');
  }
  if (spath_len > 0) {
    scr_jb_putc(&b, ':');
    for (size_t i = 0; i < spath_len; i++) scr_jb_putc(&b, spath[i]);
  }
  return scr_jb_finish(&b);
}

/* The `ca` option in any of its spellings (a PEM string, a Buffer, an array of either, or nothing) as one PEM text. */
static void scr_https_ca_add(ScrJsonBuf *b, const ScrDyn *v) {
  if (v->kind == SCR_DYN_STR) {
    for (size_t i = 0; i < v->v.str->len; i++) scr_jb_putc(b, v->v.str->data[i]);
  } else if (v->kind == SCR_DYN_BYTES) {
    ScrBytes *bytes = scr_dyn_bytes_copy_out(v);
    for (size_t i = 0; i < bytes->len; i++) scr_jb_putc(b, (char)bytes->data[i]);
    scr_bytes_release(bytes);
  } else if (v->kind == SCR_DYN_ARR) {
    for (size_t i = 0; i < v->v.arr.len; i++) {
      scr_https_ca_add(b, v->v.arr.items[i]);
      scr_jb_putc(b, '\n');
    }
  }
}

ScrStr *scr_https_ca_text(const ScrDyn *ca /*borrowed*/) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_https_ca_add(&b, ca);
  return scr_jb_finish(&b);
}

/* `v instanceof http.Agent` / `https.Agent` for the runtime's own agents (subclass instances are a class test). */
bool scr_http_is_native_agent(const ScrDyn *d, bool secure) {
  if (d->kind != SCR_DYN_HANDLE || d->v.handle.tag != SCR_DYNH_HTTP_AGENT) return false;
  return !secure || ((const ScrHttpAgent *)d->v.handle.ptr)->secure;
}

ScrDyn *scr_http_agent_new(bool secure, bool keep_alive, double ka_msecs,
                            double max_sockets, double max_free, double timeout_ms,
                            double port /* < 0 = unset */) {
  if (keep_alive) {
    static const char msg[] =
        "an http Agent with keepAlive: true (socket pooling and reuse — compiled clients "
        "dial one connection per request and close it with the response) is not supported "
        "yet — construct the Agent without keepAlive, or drop the agent option";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
    return NULL;
  }
  scr_http_install();
  ScrHttpAgent *a = calloc(1, sizeof *a);
  if (!a) scr_http_oom();
  a->rc = 1;
  a->secure = secure;
  a->keep_alive = false;
  a->ka_msecs = ka_msecs >= 0 ? ka_msecs : 1000;
  a->max_sockets = max_sockets >= 0 ? max_sockets : (double)INFINITY;
  a->max_free = max_free >= 0 ? max_free : 256;
  a->timeout_ms = timeout_ms;
  /* an agent-options `port` merges under portless request options (Node
   * merges agent options into each connection) — the settable
   * defaultPort carries it */
  a->default_port = port >= 0 ? port : secure ? 443 : 80;
  /* registry (+1): the atexit sweep breaks agent↔client edges a program
   * legitimately leaves in flight */
  a->in_registry = true;
  a->next = scr_http_agents;
  scr_http_agents = scr_http_agent_retain(a);
  ScrDyn *d = scr_dyn_new_handle(a, SCR_DYNH_HTTP_AGENT);
  scr_http_agent_release(a); /* the handle's retain holds it */
  return d;
}

/* agent.destroy(): tears down every listed connection (actives destroy
 * their sockets, queued dials never start) — Node destroys in-use
 * sockets too; there is no free pool here. */
static void scr_http_agent_destroy(ScrHttpAgent *a) {
  a->destroyed = true;
  /* destroying sockets detaches entries re-entrantly — walk a snapshot */
  for (;;) {
    ScrHttpClientReq *victim = NULL;
    for (ScrHttpAgentEnt *e = a->ents; e; e = e->next) {
      if (e->client->sock && !e->client->close_emitted) {
        victim = e->client;
        break;
      }
    }
    if (!victim) break;
    scr_http_client_agent_detach(victim); /* leaves the list first */
    scr_net_sock_destroy(victim->sock);
  }
}

/* An agent that is not the runtime's own (an object with addRequest):
 * scr_http_agentlike.c installs itself here in programs that pass one. */
ScrHttpAgentLikeFn scr_http_agent_like = NULL;
ScrArr *(*scr_http_agent_pairs)(void) = NULL;

ScrHttpClientReq *scr_http_request_agent_ex(ScrStr *host /*borrowed*/, double port,
                                             ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                             double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                             bool auto_end, const ScrDyn *agent /*borrowed*/,
                                             ScrClosure *cb /*moves, nullable*/,
                                             ScrHttpRespFn fn, int default_port,
                                             void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx) {
  if (scr_http_agent_like != NULL && agent != NULL && (agent->kind == SCR_DYN_OBJ || agent->kind == SCR_DYN_OBJINST)) {
    return scr_http_agent_like(host, port, path, method, timeout_ms, header_pairs, auto_end, agent,
                               cb, fn, wrap != NULL);
  }
  if (scr_http_agent_pairs != NULL) {
    ScrArr *mine = scr_http_agent_pairs();
    if (mine != NULL) {
      ScrHttpClientReq *c = scr_http_request_agent_ex(host, port, path, method, timeout_ms, mine,
                                                       auto_end, agent, cb, fn, default_port, wrap,
                                                       wrap_ctx);
      scr_arr_release(mine);
      return c;
    }
    if (scr_exc_pending()) {
      if (cb) scr_closure_release(cb);
      return NULL;
    }
  }
  /* "" stands for an omitted method or path: the lowering leaves them out so
   * an Agent-like object sees the caller's options; every other agent gets
   * Node's defaults here ("" means the same in Node) */
  if (method->len == 0 || path->len == 0) {
    ScrStr *m = method->len == 0 ? scr_str_new("GET", 3) : NULL;
    ScrStr *p = path->len == 0 ? scr_str_new("/", 1) : NULL;
    ScrHttpClientReq *c = scr_http_request_agent_ex(host, port, p ? p : path, m ? m : method,
                                                     timeout_ms, header_pairs, auto_end, agent, cb,
                                                     fn, default_port, wrap, wrap_ctx);
    if (m) scr_str_release(m);
    if (p) scr_str_release(p);
    return c;
  }
  /* the null/undefined arms: the default path (port < 0 = no port option) */
  if (agent == NULL || agent->kind == SCR_DYN_UNDEF || agent->kind == SCR_DYN_NULL) {
    double p = port >= 0 ? port : (double)default_port;
    return scr_http_request_impl(host, p, path, method, timeout_ms, header_pairs, auto_end,
                                  cb, fn, default_port, wrap, wrap_ctx, NULL, false, true);
  }
  /* agent: false — Node's one-shot Agent: exactly this client's model,
   * plus its Connection: close request header (unless the caller set one) */
  if (agent->kind == SCR_DYN_BOOL && !agent->v.b) {
    double p = port >= 0 ? port : (double)default_port;
    bool has_conn = false;
    size_t npairs = (size_t)scr_arr_len(header_pairs);
    for (size_t i = 0; i + 1 < npairs && !has_conn; i += 2) {
      ScrStr *n = (ScrStr *)scr_arr_get_ref(header_pairs, (double)i);
      if (n->len == 10) {
        bool eq = true;
        for (size_t j = 0; j < 10 && eq; j++) {
          if (tolower((unsigned char)n->data[j]) != "connection"[j]) eq = false;
        }
        has_conn = eq;
      }
      scr_str_release(n);
    }
    ScrArr *pairs = header_pairs;
    ScrArr *copy = NULL;
    if (!has_conn) {
      copy = scr_arr_new(SCR_ELEM_STR, npairs + 2);
      for (size_t i = 0; i < npairs; i++) scr_arr_push_ref(copy, scr_arr_get_ref(header_pairs, (double)i));
      scr_arr_push_ref(copy, scr_str_new("Connection", 10));
      scr_arr_push_ref(copy, scr_str_new("close", 5));
      pairs = copy;
    }
    ScrHttpClientReq *c = scr_http_request_impl(host, p, path, method, timeout_ms, pairs,
                                                 auto_end, cb, fn, default_port, wrap, wrap_ctx, NULL, false, false);
    if (copy) scr_arr_release(copy);
    return c;
  }
  if (agent->kind != SCR_DYN_HANDLE || agent->v.handle.tag != SCR_DYNH_HTTP_AGENT) {
    if (cb) scr_closure_release(cb);
    scr_dyn_arg_type_fail("options.agent", "an instance of http.Agent, false, null, or undefined", agent);
    return NULL;
  }
  ScrHttpAgent *ag = (ScrHttpAgent *)agent->v.handle.ptr;
  double p = port >= 0 ? port
           : ag->default_port > 0 ? ag->default_port
           : (double)default_port;
  char portbuf[16];
  int portn = snprintf(portbuf, sizeof portbuf, "%d", (int)p);
  ScrStr *name = scr_http_agent_name(host->data, host->len, portbuf, (size_t)portn,
                                      NULL, 0, 0, NULL, 0);
  /* Node validates options.timeout in the ClientRequest constructor, then
   * createSocket dials through net.connect, whose `if (options.timeout)` checks
   * the agent's own timeout: both throw before anything is dialed. NaN (the
   * unset sentinel) and 0 arm nothing, so they are skipped like Node's falsy test. */
  double agent_ms = ag->timeout_ms;
  if (!scr_net_timer_duration(&timeout_ms, "timeout")) {
    scr_str_release(name);
    if (cb) scr_closure_release(cb); /* not consumed yet: the throw path owns it */
    return NULL;
  }
  if (agent_ms != 0 && !isnan(agent_ms) && !scr_net_timer_duration(&agent_ms, "msecs")) {
    scr_str_release(name);
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  bool queue = scr_http_agent_active(ag, name) >= ag->max_sockets;
  ScrNetSocket *presock = queue ? scr_net_connect_deferred(p, host) : NULL;
  ScrHttpClientReq *c = scr_http_request_impl(host, p, path, method, timeout_ms, header_pairs,
                                               auto_end, cb, fn, default_port, wrap, wrap_ctx,
                                               presock, false, false);
  if (c == NULL) { /* the method-token throw: nothing registered */
    scr_str_release(name);
    return NULL;
  }
  if (agent_ms > 0 && timeout_ms <= 0) scr_net_sock_set_timeout(c->sock, agent_ms);
  c->agent = scr_http_agent_retain(ag);
  ScrHttpAgentEnt *e = calloc(1, sizeof *e);
  if (!e) scr_http_oom();
  e->name = name; /* ownership moves */
  e->client = scr_http_client_retain(c);
  e->queued = queue;
  ScrHttpAgentEnt **link = &ag->ents;
  while (*link) link = &(*link)->next;
  *link = e;
  return c;
}

ScrHttpClientReq *scr_http_request_agent(ScrStr *host /*borrowed*/, double port,
                                          ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                          double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                          bool auto_end, const ScrDyn *agent /*borrowed*/,
                                          ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn) {
  return scr_http_request_agent_ex(host, port, path, method, timeout_ms, header_pairs, auto_end,
                                    agent, cb, fn, 80, NULL, NULL);
}

/* The atexit sweep: break agent↔client edges a program leaves in flight
 * (queued dials that never ran) so the RC audit sees a clean heap. */
static void scr_http_agents_cleanup(void) {
  while (scr_http_agents) {
    ScrHttpAgent *a = scr_http_agents;
    scr_http_agents = a->next;
    a->in_registry = false;
    ScrHttpAgentEnt *e = a->ents;
    a->ents = NULL;
    while (e) {
      ScrHttpAgentEnt *next = e->next;
      if (e->client->agent) {
        scr_http_agent_release(e->client->agent);
        e->client->agent = NULL;
      }
      scr_str_release(e->name);
      scr_http_client_release(e->client);
      free(e);
      e = next;
    }
    scr_http_agent_release(a);
  }
}

/* Exit-time registry cleanup (the net-unit precedent): clients a program
 * legitimately leaves in flight at exit release their listeners and
 * registry references so the RC audit sees a clean heap. */
static void scr_http_clients_cleanup(void) {
  while (scr_http_clients) {
    ScrHttpClientReq *c = scr_http_clients;
    scr_net_ls_drop(&c->resp_ls);
    scr_net_ls_drop(&c->err_ls);
    scr_net_ls_drop(&c->timeout_ls);
    scr_net_ls_drop(&c->close_ls);
    scr_net_ls_drop(&c->upgrade_ls);
    scr_net_ls_drop(&c->socket_ls);
    if (c->res != NULL) { /* a response never read keeps no listener cycle */
      c->res->end_client = NULL;
      scr_net_ls_drop(&c->res->data_ls);
      scr_net_ls_drop(&c->res->end_ls);
      scr_net_ls_drop(&c->res->err_ls);
      scr_net_ls_drop(&c->res->close_ls);
      scr_net_ls_drop(&c->res->aborted_ls);
    }
    scr_http_client_unregister(c);
  }
}

/* The response-callback adapters: res arrives +1; the zero-param shape
 * releases it. */
void scr_http_resp_thunk0(ScrClosure *cb, ScrHttpReq *res) {
  scr_http_req_release(res);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_http_resp_thunk_res(ScrClosure *cb, ScrHttpReq *res) {
  ((void (*)(ScrClosure *, ScrHttpReq *))cb->fn)(cb, res);
}

/* ── checked-dynamic handle dispatch (SCR_DYN_HANDLE ops) ──────────────
 *
 * The receiver surface behind `server.on('request', mustCall((req, res)
 * => ...))`: the mustCall wrapper makes the listener dyn, req/res box
 * into the checked-dynamic tree as HANDLE values, and member uses inside the listener
 * body dispatch HERE — onto the very entry points the static lowerings
 * use, with per-argument gates shaped like Node's (the libCall signature
 * table in validate.ts is the modeled surface; this dispatcher mirrors
 * it name for name).
 *
 * Honesty ladder (the scr_dyn_invoke stance):
 *   - modeled member: the static entry point's exact semantics;
 *   - a member the class HAS but this table does not model: a LOUD
 *     "not supported yet" Error — never a silent wrong answer;
 *   - anything else: Node's "<spelling> is not a function" for calls,
 *     the undefined singleton for reads (the checked-dynamic tree's own-property answer;
 *     SEMANTICS.md documents the remainder).
 *
 * Ownership: invoke/get/set receive BORROWED handles/args and answer
 * owned (+1) results; listener registrations retain the dyn callback
 * into a runtime-built adapter closure (scr_dyn_listener_closure*). */

static void scr_http_dynh_unsupported(const char *cls, const char *member, const char *what) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "'%s.prototype.%s' on a dynamic value is not supported yet%s%s",
                   cls, member, what ? " — " : "", what ? what : "");
  scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
}

void scr_http_dynh_not_fn(const char *what) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "%s is not a function", what);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
}

static void scr_http_dynh_event_unsupported(const char *cls, const ScrDyn *name) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "listening for '");
  if (name->kind == SCR_DYN_STR) {
    for (size_t i = 0; i < name->v.str->len; i++) scr_jb_putc(&b, name->v.str->data[i]);
  }
  scr_jb_puts(&b, "' on a dynamic ");
  scr_jb_puts(&b, cls);
  scr_jb_puts(&b, " is not supported yet");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
}

static bool scr_http_dynh_name_is(const ScrDyn *name, const char *lit) {
  size_t n = strlen(lit);
  return name->kind == SCR_DYN_STR && name->v.str->len == n &&
         memcmp(name->v.str->data, lit, n) == 0;
}

static bool scr_http_dynh_in(const char *m, const char *const *names) {
  for (size_t i = 0; names[i]; i++) {
    if (strcmp(m, names[i]) == 0) return true;
  }
  return false;
}

/* The registration-family gate shared by every handle class: on/once/
 * addListener (prepend* is unmodeled — these per-event lists know no
 * front). Answers the once flag; leaves reg=false for other names. */
static bool scr_http_dynh_reg(const char *method, bool *once) {
  if (strcmp(method, "on") == 0 || strcmp(method, "addListener") == 0) {
    *once = false;
    return true;
  }
  if (strcmp(method, "once") == 0) {
    *once = true;
    return true;
  }
  return false;
}

/* String/Buffer chunk gate (res.end/res.write/socket.write): answers
 * which flavor, throws Node's ERR_INVALID_ARG_TYPE otherwise. */
static bool scr_http_dynh_chunk_ok(const ScrDyn *chunk) {
  if (chunk->kind == SCR_DYN_STR || chunk->kind == SCR_DYN_BYTES) return true;
  scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
  return false;
}

/* An optional trailing encoding argument on write/end: utf8 spellings
 * pass through (string chunks already carry utf8 bytes); every other
 * real Node encoding decodes the STRING chunk through Buffer.from's
 * decoder into *out (+1; buffer chunks ignore the encoding, Node);
 * unknown names throw Node's ERR_UNKNOWN_ENCODING. False = exception
 * pending. */
static bool scr_http_dynh_encode(const ScrDyn *chunk, const ScrDyn *enc, ScrBytes **out) {
  *out = NULL;
  if (enc->kind != SCR_DYN_STR || !scr_bytes_is_encoding(enc->v.str)) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Unknown encoding: ");
    if (enc->kind == SCR_DYN_STR) {
      for (size_t i = 0; i < enc->v.str->len && i < 64; i++) scr_jb_putc(&b, enc->v.str->data[i]);
    }
    ScrStr *msg = scr_jb_finish(&b);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_UNKNOWN_ENCODING");
    scr_str_release(msg);
    return false;
  }
  if (chunk->kind != SCR_DYN_STR) return true; /* buffers carry their bytes */
  /* lowercase + alias normalization down to scr_bytes_from_str's arms */
  char low[10];
  size_t n = enc->v.str->len < 9 ? enc->v.str->len : 9;
  for (size_t i = 0; i < n; i++) {
    char c = enc->v.str->data[i];
    low[i] = c >= 'A' && c <= 'Z' ? (char)(c + 32) : c;
  }
  low[n] = 0;
  const char *canon = low;
  if (strcmp(low, "utf8") == 0 || strcmp(low, "utf-8") == 0) return true; /* passthrough */
  if (strcmp(low, "binary") == 0) canon = "latin1";
  else if (strcmp(low, "ucs2") == 0 || strcmp(low, "ucs-2") == 0 || strcmp(low, "utf-16le") == 0) canon = "utf16le";
  ScrStr *cs = scr_str_new(canon, strlen(canon));
  *out = scr_bytes_stamp_buffer(scr_bytes_from_str(chunk->v.str, cs));
  scr_str_release(cs);
  return true;
}

/* ── IncomingMessage (SCR_DYNH_HTTP_REQ) ─────────────────────────────── */

static ScrDyn *scr_http_dynh_req_invoke(void *h, ScrDyn *self, const char *method,
                                        ScrDyn *const *args, size_t argc, const char *what) {
  ScrHttpReq *r = (ScrHttpReq *)h;
  bool once = false;
  if (scr_http_dynh_reg(method, &once)) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_http_dynh_name_is(name, "data")) {
      scr_http_req_on_data(r, scr_dyn_listener_closure_data(cb), (ScrNetDataFn)&scr_dyn_listener_fire_data, once);
    } else if (scr_http_dynh_name_is(name, "end")) {
      scr_http_req_on_end(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "error")) {
      scr_http_req_on_error(r, scr_dyn_listener_closure_err(cb), (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (scr_http_dynh_name_is(name, "close")) {
      scr_http_req_on_close(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "aborted")) {
      scr_http_req_on_aborted(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "timeout") && r->sock != NULL) {
      /* the socket's idle timer — req.setTimeout's event, Node's delegation */
      scr_net_ls_add(&r->timeout_ls, scr_dyn_listener_closure0(cb), NULL, once);
    } else {
      scr_http_dynh_event_unsupported("IncomingMessage", name);
      return NULL;
    }
    return scr_dyn_retain(self); /* chaining, like Node */
  }
  if (strcmp(method, "resume") == 0) {
    scr_http_req_resume(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "pause") == 0) {
    scr_http_req_pause(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setTimeout") == 0) {
    const ScrDyn *ms = argc > 0 ? args[0] : scr_dyn_undefined();
    if (ms->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("msecs", "of type number", ms);
      return NULL;
    }
    ScrClosure *cb = NULL;
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) cb = scr_dyn_listener_closure0(args[1]);
    else if (argc > 1 && args[1]->kind != SCR_DYN_UNDEF) {
      scr_dyn_check_listener(args[1], "callback");
      return NULL;
    }
    scr_http_req_set_timeout(r, ms->v.num, cb);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setEncoding") == 0) {
    const ScrDyn *enc = argc > 0 ? args[0] : scr_dyn_undefined();
    if (enc->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("encoding", "of type string", enc);
      return NULL;
    }
    scr_http_req_set_encoding(r, enc->v.str);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "destroy") == 0) {
    if (argc > 0 && args[0]->kind != SCR_DYN_UNDEF) {
      scr_http_dynh_unsupported("IncomingMessage", "destroy", "destroy(error) carries a payload this surface does not model");
      return NULL;
    }
    scr_http_req_destroy(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "pipe") == 0) {
    const ScrDyn *dst = argc > 0 ? args[0] : scr_dyn_undefined();
    if (dst->kind == SCR_DYN_HANDLE && dst->v.handle.tag == SCR_DYNH_HTTP_RES) {
      scr_http_req_pipe_res(r, (ScrHttpRes *)dst->v.handle.ptr);
      return scr_dyn_retain((ScrDyn *)dst); /* pipe answers the destination */
    }
    if (dst->kind == SCR_DYN_HANDLE && dst->v.handle.tag == SCR_DYNH_NET_SOCKET) {
      scr_http_req_pipe_sock(r, (ScrNetSocket *)dst->v.handle.ptr);
      return scr_dyn_retain((ScrDyn *)dst);
    }
    scr_http_dynh_unsupported("IncomingMessage", "pipe", "only ServerResponse and Socket destinations are modeled");
    return NULL;
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *s = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  {
    /* Real prototype members without a modeled dispatch: loud. */
    static const char *const known[] = { "unpipe",
      "read", "push", "off", "removeListener", "removeAllListeners", "emit",
      "prependListener", "prependOnceListener", "listenerCount", "listeners",
      "isPaused", "wrap", "cork", "uncork", NULL };
    if (scr_http_dynh_in(method, known)) {
      scr_http_dynh_unsupported("IncomingMessage", method, NULL);
      return NULL;
    }
  }
  scr_http_dynh_not_fn(what);
  return NULL;
}

static ScrDyn *scr_http_dynh_req_get(void *h, const char *key, size_t key_len) {
  ScrHttpReq *r = (ScrHttpReq *)h;
  (void)key_len;
  if (strcmp(key, "url") == 0) {
    ScrStr *s = scr_http_req_url(r);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "httpVersion") == 0) {
    /* The parsed request/status line's version — the 1.0 tests read it;
     * the h2 compat request answers Node's "2.0". */
    ScrStr *v = scr_str_new(r->http2 ? "2.0" : r->http10 ? "1.0" : "1.1", 3);
    ScrDyn *d = scr_dyn_new_str(v);
    scr_str_release(v);
    return d;
  }
  if (strcmp(key, "httpVersionMajor") == 0) return scr_dyn_new_num(r->http2 ? 2 : 1);
  if (strcmp(key, "httpVersionMinor") == 0) return scr_dyn_new_num(r->http2 ? 0 : r->http10 ? 0 : 1);
  if (strcmp(key, "method") == 0) {
    ScrStr *s = scr_http_req_method(r);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "headers") == 0) {
    /* The snapshot object `{ ...req.headers }` builds — lowercased
     * names, arrival order, keep-first duplicates (joined under the
     * joinDuplicateHeaders option), the static lane's exact feed. */
    ScrArr *pairs = scr_http_req_header_pairs(r);
    ScrDyn *obj = scr_dyn_new_obj();
    size_t n = (size_t)scr_arr_len(pairs);
    for (size_t i = 0; i + 1 < n; i += 2) {
      ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
      ScrStr *value = (ScrStr *)scr_arr_get_ref(pairs, (double)(i + 1));
      /* Keep-FIRST on repeated names (scr_dyn_obj_set is later-wins) —
       * the per-name read's rule (scr_http_req_header), so h.headers.x
       * and h.headers['x'] agree; joinDuplicateHeaders pairs arrive
       * pre-joined and unique. */
      if (!scr_dyn_obj_get(obj, name->data, name->len)) {
        scr_dyn_obj_set(obj, name->data, name->len, scr_dyn_new_str(value));
      }
      scr_str_release(name);
      scr_str_release(value);
    }
    scr_arr_release(pairs);
    return obj;
  }
  if (strcmp(key, "rawHeaders") == 0) {
    ScrArr *raw = scr_http_req_raw_headers(r);
    ScrDyn *arr = scr_dyn_new_arr();
    size_t n = (size_t)scr_arr_len(raw);
    for (size_t i = 0; i < n; i++) {
      ScrStr *s = (ScrStr *)scr_arr_get_ref(raw, (double)i);
      scr_dyn_arr_push(arr, scr_dyn_new_str(s));
      scr_str_release(s);
    }
    scr_arr_release(raw);
    return arr;
  }
  if (strcmp(key, "statusCode") == 0) {
    double st = scr_http_req_status(r);
    /* Node's IncomingMessage constructor sets statusCode = null; only a
     * client response assigns a number (the static lane's typed surface
     * spells this number|undefined — the checked-dynamic tree can afford Node's null). */
    return st < 0 ? scr_dyn_new_null() : scr_dyn_new_num(st);
  }
  if (strcmp(key, "statusMessage") == 0) {
    ScrStr *s = scr_http_req_status_message(r);
    if (!s) return scr_dyn_new_null(); /* null on server requests, like statusCode */
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "socket") == 0 || strcmp(key, "connection") == 0) {
    ScrNetSocket *s = scr_http_req_socket(r);
    if (!s) return NULL;
    ScrDyn *d = scr_dyn_new_handle(s, SCR_DYNH_NET_SOCKET);
    scr_net_sock_release(s);
    return d;
  }
  if (strcmp(key, "aborted") == 0) return scr_dyn_new_bool(r->aborted);
  if (strcmp(key, "complete") == 0) return scr_dyn_new_bool(r->completed);
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_http_req_destroyed_flag(r));
  if (strcmp(key, "readable") == 0) return scr_dyn_new_bool(scr_http_req_readable(r));
  if (strcmp(key, "readableEnded") == 0) return scr_dyn_new_bool(r->completed && !r->end_pending);
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(r->close_emitted);
  {
    /* Real instance properties without a modeled read: loud, never a
     * silent undefined where Node has a value. */
    static const char *const known[] = {
      "trailers", "rawTrailers", NULL };
    if (scr_http_dynh_in(key, known)) {
      scr_http_dynh_unsupported("IncomingMessage", key, NULL);
      return NULL;
    }
  }
  return NULL; /* unknown key: the undefined singleton (SEMANTICS.md) */
}

static bool scr_http_dynh_req_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h; (void)key; (void)key_len; (void)value;
  return false; /* no modeled writable properties — the caller's loud fence */
}

/* ── ServerResponse (SCR_DYNH_HTTP_RES) ──────────────────────────────── */

/* writeHead's header-object form over a dyn OBJ: flatten into the
 * [k0, v0, k1, v1, ...] pairs the static lowering feeds
 * scr_http_res_write_head_pairs (repeats append — array values expand to
 * consecutive same-name pairs). Numbers format through String(n). NULL =
 * a value this surface cannot honestly carry (exception pending). */
static ScrArr *scr_http_dynh_pairs(const ScrDyn *headers) {
  /* No getter path in this walk — see the writeHead object form above. */
  scr_dyn_obj_acc_fence(headers, "writeHead with a headers object");
  if (scr_exc_pending()) return NULL;
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, headers->v.obj.len * 2);
  for (size_t i = 0; i < headers->v.obj.len; i++) {
    const ScrDynEntry *e = &headers->v.obj.entries[i];
    const ScrDyn *v = e->value;
    size_t reps = v->kind == SCR_DYN_ARR ? v->v.arr.len : 1;
    for (size_t k = 0; k < reps; k++) {
      const ScrDyn *one = v->kind == SCR_DYN_ARR ? v->v.arr.items[k] : v;
      ScrStr *vs;
      if (one->kind == SCR_DYN_STR) {
        vs = scr_str_retain(one->v.str);
      } else if (one->kind == SCR_DYN_NUM) {
        vs = scr_f64_to_scrstr(one->v.num);
      } else {
        ScrJsonBuf b;
        scr_jb_init(&b);
        scr_jb_puts(&b, "Invalid value \"");
        scr_jb_puts(&b, one->kind == SCR_DYN_UNDEF ? "undefined" : "object");
        scr_jb_puts(&b, "\" for header \"");
        for (size_t c = 0; c < e->key_len; c++) scr_jb_putc(&b, e->key[c]);
        scr_jb_putc(&b, '"');
        ScrStr *msg = scr_jb_finish(&b);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP_INVALID_HEADER_VALUE");
        scr_str_release(msg);
        scr_arr_release(pairs);
        return NULL;
      }
      scr_arr_push_ref(pairs, scr_str_new(e->key, e->key_len));
      scr_arr_push_ref(pairs, vs);
    }
  }
  return pairs;
}

/* writeHead's RAW-array form over a dyn ARR: [k0, v0, k1, v1, ...]
 * flattens into the same pairs feed; an odd length throws Node's
 * ERR_INVALID_ARG_VALUE; value slots may be arrays (consecutive
 * same-name lines) or numbers (String(n)). NULL = exception pending. */
static ScrArr *scr_http_dynh_flat_pairs(const ScrDyn *list) {
  size_t n = list->v.arr.len;
  if (n % 2 != 0) {
    static const char msg[] = "The argument 'headers' is invalid.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_VALUE");
    return NULL;
  }
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, n);
  for (size_t i = 0; i + 1 < n; i += 2) {
    const ScrDyn *k = list->v.arr.items[i];
    const ScrDyn *v = list->v.arr.items[i + 1];
    if (k->kind != SCR_DYN_STR) {
      scr_arr_release(pairs);
      scr_dyn_arg_type_fail("name", "of type string", k);
      return NULL;
    }
    size_t reps = v->kind == SCR_DYN_ARR ? v->v.arr.len : 1;
    for (size_t rep = 0; rep < reps; rep++) {
      const ScrDyn *one = v->kind == SCR_DYN_ARR ? v->v.arr.items[rep] : v;
      ScrStr *vs;
      if (one->kind == SCR_DYN_STR) {
        vs = scr_str_retain(one->v.str);
      } else if (one->kind == SCR_DYN_NUM) {
        vs = scr_f64_to_scrstr(one->v.num);
      } else {
        ScrJsonBuf b;
        scr_jb_init(&b);
        scr_jb_puts(&b, "Invalid value \"");
        scr_jb_puts(&b, one->kind == SCR_DYN_UNDEF ? "undefined" : "object");
        scr_jb_puts(&b, "\" for header \"");
        for (size_t c = 0; c < k->v.str->len; c++) scr_jb_putc(&b, k->v.str->data[c]);
        scr_jb_putc(&b, '"');
        ScrStr *msg = scr_jb_finish(&b);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP_INVALID_HEADER_VALUE");
        scr_str_release(msg);
        scr_arr_release(pairs);
        return NULL;
      }
      scr_arr_push_ref(pairs, scr_str_new(k->v.str->data, k->v.str->len));
      scr_arr_push_ref(pairs, vs);
    }
  }
  return pairs;
}

static ScrDyn *scr_http_dynh_res_invoke(void *h, ScrDyn *self, const char *method,
                                        ScrDyn *const *args, size_t argc, const char *what) {
  ScrHttpRes *r = (ScrHttpRes *)h;
  bool once = false;
  if (scr_http_dynh_reg(method, &once)) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_http_dynh_name_is(name, "close")) {
      scr_http_res_on_close(r, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "finish")) {
      scr_http_res_on_finish(r, scr_dyn_listener_closure0(cb));
    } else if (scr_http_dynh_name_is(name, "drain")) {
      /* This surface never backpressures (write answers true), so Node's
       * contract says 'drain' never fires — an accepted, never-fired
       * registration is the consistent answer (SEMANTICS.md). */
    } else if (scr_http_dynh_name_is(name, "timeout") && r->sock != NULL) {
      /* the socket's idle timer — res.setTimeout's event, Node's delegation */
      scr_net_ls_add(&r->timeout_ls, scr_dyn_listener_closure0(cb), NULL, once);
    } else {
      scr_http_dynh_event_unsupported("ServerResponse", name);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "end") == 0) {
    /* end() / end(chunk) / end(chunk, enc) / end(cb) / end(chunk, cb) /
     * end(chunk, enc, cb) — Node's whole shape family. */
    size_t i = 0;
    const ScrDyn *chunk = NULL;
    const ScrDyn *cb = NULL;
    ScrBytes *decoded = NULL;
    if (i < argc && args[i]->kind == SCR_DYN_FUNC) {
      cb = args[i++];
    } else if (i < argc && args[i]->kind != SCR_DYN_UNDEF && args[i]->kind != SCR_DYN_NULL) {
      if (!scr_http_dynh_chunk_ok(args[i])) return NULL;
      chunk = args[i++];
      if (i < argc && args[i]->kind == SCR_DYN_STR) { /* encoding */
        if (!scr_http_dynh_encode(chunk, args[i], &decoded)) return NULL;
        i++;
      }
      if (i < argc && args[i]->kind == SCR_DYN_FUNC) cb = args[i++];
    }
    if (i < argc && args[i]->kind != SCR_DYN_UNDEF) {
      scr_bytes_release(decoded);
      scr_http_dynh_unsupported("ServerResponse", "end", "this argument shape is not modeled");
      return NULL;
    }
    if (cb) scr_http_res_on_finish(r, scr_dyn_listener_closure0(cb));
    if (decoded != NULL) {
      scr_http_res_end_bytes(r, decoded);
      scr_bytes_release(decoded);
    } else if (chunk == NULL) {
      scr_http_res_end(r);
    } else if (chunk->kind == SCR_DYN_STR) {
      scr_http_res_end_str(r, chunk->v.str);
    } else {
      scr_http_res_end_bytes(r, chunk->v.bytes);
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "write") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (!scr_http_dynh_chunk_ok(chunk)) return NULL;
    ScrBytes *decoded = NULL;
    size_t i = 1;
    if (i < argc && args[i]->kind == SCR_DYN_STR) { /* encoding */
      if (!scr_http_dynh_encode(chunk, args[i], &decoded)) return NULL;
      i++;
    }
    if (i < argc && args[i]->kind == SCR_DYN_FUNC) {
      /* write(chunk[, enc], cb): fires from the queue once the chunk
       * entered the socket buffer — this surface's flush moment */
      scr_http_res_on_write_flush(r, scr_dyn_listener_closure0(args[i]));
      i++;
    }
    if (decoded != NULL) {
      scr_http_res_write_bytes(r, decoded);
      scr_bytes_release(decoded);
    } else if (chunk->kind == SCR_DYN_STR) {
      scr_http_res_write_str(r, chunk->v.str);
    } else {
      scr_http_res_write_bytes(r, chunk->v.bytes);
    }
    /* Always-true: this surface buffers without a highWaterMark verdict
     * (SEMANTICS.md — backpressure is not modeled). */
    return scr_dyn_new_bool(true);
  }
  if (strcmp(method, "flushHeaders") == 0) {
    scr_http_res_flush_headers(r);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "cork") == 0) {
    scr_http_res_cork(r);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "uncork") == 0) {
    scr_http_res_uncork(r);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "setTimeout") == 0) {
    const ScrDyn *ms = argc > 0 ? args[0] : scr_dyn_undefined();
    if (ms->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("msecs", "of type number", ms);
      return NULL;
    }
    ScrClosure *tcb = NULL;
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) tcb = scr_dyn_listener_closure0(args[1]);
    else if (argc > 1 && args[1]->kind != SCR_DYN_UNDEF) {
      scr_dyn_check_listener(args[1], "callback");
      return NULL;
    }
    scr_http_res_set_timeout(r, ms->v.num, tcb);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "getHeaders") == 0) {
    /* the snapshot object — lowercased names; repeated names read as an
     * array in set order (Node's outgoing shape) */
    ScrDyn *obj = scr_dyn_new_obj();
    for (size_t k = 0; k < r->nheaders; k++) {
      const ScrStr *n = r->hnames[k];
      char lower[256];
      size_t nl = n->len < sizeof lower ? n->len : sizeof lower - 1;
      for (size_t c = 0; c < nl; c++) {
        char ch = n->data[c];
        lower[c] = ch >= 'A' && ch <= 'Z' ? (char)(ch + 32) : ch;
      }
      ScrDyn *prev = scr_dyn_obj_get(obj, lower, nl);
      ScrDyn *val = scr_dyn_new_str(r->hvalues[k]);
      if (prev == NULL) {
        scr_dyn_obj_set(obj, lower, nl, val); /* moves */
      } else if (prev->kind == SCR_DYN_ARR) {
        scr_dyn_arr_push(prev, val); /* moves */
      } else {
        ScrDyn *arr = scr_dyn_new_arr();
        scr_dyn_arr_push(arr, scr_dyn_retain(prev));
        scr_dyn_arr_push(arr, val);
        scr_dyn_obj_set(obj, lower, nl, arr); /* moves; releases prev */
      }
    }
    return obj;
  }
  if (strcmp(method, "writeHead") == 0) {
    const ScrDyn *st = argc > 0 ? args[0] : scr_dyn_undefined();
    if (st->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("statusCode", "of type number", st);
      return NULL;
    }
    size_t i = 1;
    if (i < argc && args[i]->kind == SCR_DYN_STR) {
      scr_http_res_status_msg_set(r, args[i]->v.str);
      i++;
    }
    if (i < argc && args[i]->kind == SCR_DYN_OBJ) {
      ScrArr *pairs = scr_http_dynh_pairs(args[i]);
      if (!pairs) return NULL;
      scr_http_res_write_head_pairs(r, st->v.num, pairs);
      scr_arr_release(pairs);
      i++;
    } else if (i < argc && args[i]->kind == SCR_DYN_ARR) {
      /* the RAW-array form: [k0, v0, k1, v1, ...] — an even length is
       * Node's contract (ERR_INVALID_ARG_VALUE otherwise), values may be
       * arrays (consecutive same-name lines, the setHeader expansion),
       * and per NAME the list overrides what setHeader() stored while
       * other names survive — the object form's writeHead-wins merge
       * (oracle-pinned: a res with setHeader('a') plus writeHead(200,
       * ['test', ...]) sends both). */
      ScrArr *pairs = scr_http_dynh_flat_pairs(args[i]);
      if (!pairs) return NULL;
      scr_http_res_write_head_pairs(r, st->v.num, pairs);
      scr_arr_release(pairs);
      i++;
    } else if (i < argc && args[i]->kind != SCR_DYN_UNDEF) {
      scr_http_dynh_unsupported("ServerResponse", "writeHead", "only the header-object and raw-array forms are modeled");
      return NULL;
    } else {
      scr_http_res_write_head(r, st->v.num);
    }
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self); /* chaining: writeHead(...).end(...) */
  }
  if (strcmp(method, "setHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *value = argc > 1 ? args[1] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    if (value->kind == SCR_DYN_STR || value->kind == SCR_DYN_NUM) {
      ScrStr *vs = value->kind == SCR_DYN_STR ? scr_str_retain(value->v.str)
                                              : scr_f64_to_scrstr(value->v.num);
      const bool ok = scr_http_res_put_header(r, name->v.str, vs);
      scr_str_release(vs);
      return ok ? scr_dyn_retain(self) : NULL;
    }
    if (value->kind == SCR_DYN_ARR) {
      for (size_t k = 0; k < value->v.arr.len; k++) {
        const ScrDyn *one = value->v.arr.items[k];
        ScrStr *vs;
        if (one->kind == SCR_DYN_STR) vs = scr_str_retain(one->v.str);
        else if (one->kind == SCR_DYN_NUM) vs = scr_f64_to_scrstr(one->v.num);
        else {
          scr_http_dynh_unsupported("ServerResponse", "setHeader", "array header values must be strings or numbers");
          return NULL;
        }
        const bool ok = k == 0 ? scr_http_res_put_header(r, name->v.str, vs) : scr_http_res_append_header(r, name->v.str, vs);
        scr_str_release(vs);
        if (!ok) return NULL;
      }
      return scr_dyn_retain(self);
    }
    scr_http_dynh_unsupported("ServerResponse", "setHeader", "only string, number, and array values are modeled");
    return NULL;
  }
  if (strcmp(method, "getHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    ScrStr *v = scr_http_res_get_header(r, name->v.str);
    if (!v) return scr_dyn_retain(scr_dyn_undefined());
    ScrDyn *d = scr_dyn_new_str(v);
    scr_str_release(v);
    return d;
  }
  if (strcmp(method, "hasHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    return scr_dyn_new_bool(scr_http_res_has_header_named(r, name->v.str));
  }
  if (strcmp(method, "removeHeader") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("name", "of type string", name);
      return NULL;
    }
    scr_http_res_remove_header(r, name->v.str);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "destroy") == 0) {
    scr_http_res_destroy(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *s = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  {
    static const char *const known[] = { "writeContinue", "writeEarlyHints",
      "getHeaderNames", "appendHeader",
      "addTrailers", "off", "removeListener", "removeAllListeners", "emit",
      "prependListener", "prependOnceListener", "listenerCount", "listeners", "setDefaultEncoding", NULL };
    if (scr_http_dynh_in(method, known)) {
      scr_http_dynh_unsupported("ServerResponse", method, NULL);
      return NULL;
    }
  }
  scr_http_dynh_not_fn(what);
  return NULL;
}

static ScrDyn *scr_http_dynh_res_get(void *h, const char *key, size_t key_len) {
  ScrHttpRes *r = (ScrHttpRes *)h;
  (void)key_len;
  if (strcmp(key, "statusCode") == 0) return scr_dyn_new_num(scr_http_res_status_get(r));
  if (strcmp(key, "statusMessage") == 0) {
    ScrStr *s = scr_http_res_status_msg_get(r);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "headersSent") == 0) return scr_dyn_new_bool(scr_http_res_headers_sent(r));
  if (strcmp(key, "finished") == 0 || strcmp(key, "writableEnded") == 0) {
    /* One flag serves both (Node splits ended-vs-flushed; this surface
     * flushes synchronously into the socket buffer — SEMANTICS.md). */
    return scr_dyn_new_bool(r->finished);
  }
  if (strcmp(key, "socket") == 0 || strcmp(key, "connection") == 0) {
    if (!r->sock || r->waiting) return scr_dyn_new_null(); /* destroyed, or not its turn: Node's null */
    return scr_dyn_new_handle(r->sock, SCR_DYNH_NET_SOCKET);
  }
  if (strcmp(key, "req") == 0) {
    if (r->req_cleared || r->req_ref == NULL) return scr_dyn_new_null();
    return scr_dyn_new_handle(r->req_ref, SCR_DYNH_HTTP_REQ);
  }
  if (strcmp(key, "writableCorked") == 0) return scr_dyn_new_num(scr_http_res_writable_corked(r));
  if (strcmp(key, "writableFinished") == 0) return scr_dyn_new_bool(r->finished && !r->waiting);
  if (strcmp(key, "writableHighWaterMark") == 0) {
    /* Node's default socket highWaterMark — a constant here (backpressure
     * is not modeled; SEMANTICS.md) */
    return scr_dyn_new_num(16384);
  }
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_http_res_destroyed_flag(r));
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(r->close_emitted);
  {
    static const char *const known[] = { "chunkedEncoding", "sendDate",
      "strictContentLength", "writableLength",
      "writableObjectMode", "errored", NULL };
    if (scr_http_dynh_in(key, known)) {
      scr_http_dynh_unsupported("ServerResponse", key, NULL);
      return NULL;
    }
  }
  return NULL;
}

static bool scr_http_dynh_res_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrHttpRes *r = (ScrHttpRes *)h;
  (void)key_len;
  if (strcmp(key, "statusCode") == 0) {
    if (value->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("statusCode", "of type number", value);
      return true; /* handled: the exception is pending */
    }
    scr_http_res_status_set(r, value->v.num);
    return true;
  }
  if (strcmp(key, "statusMessage") == 0) {
    if (value->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("statusMessage", "of type string", value);
      return true;
    }
    scr_http_res_status_msg_set(r, value->v.str);
    return true;
  }
  if (strcmp(key, "sendDate") == 0) {
    /* Node's boolean flag over the implicit Date header (ToBoolean, like
     * the property's own coercion). */
    r->no_date = !scr_dyn_truthy(value);
    return true;
  }
  if (strcmp(key, "req") == 0 &&
      (value->kind == SCR_DYN_NULL || value->kind == SCR_DYN_UNDEF)) {
    /* res.req is a plain property in Node — a null/undefined write
     * clears the read; other writes raise the named fence (the handle
     * cannot carry arbitrary values). */
    r->req_cleared = true;
    return true;
  }
  return false;
}

/* Pipe DESTINATION hook: `req.pipe(res)` dispatches inside this unit,
 * but `socket.pipe(res)` arrives from scr_net.c, which cannot name this
 * unit's entry points — the destination accepts the source here. */
static bool scr_http_dynh_res_pipe_from(void *dst, const ScrDyn *src) {
  ScrHttpRes *r = (ScrHttpRes *)dst;
  if (src->kind == SCR_DYN_HANDLE && src->v.handle.tag == SCR_DYNH_NET_SOCKET) {
    scr_http_sock_pipe_res((ScrNetSocket *)src->v.handle.ptr, r);
    return true;
  }
  if (src->kind == SCR_DYN_HANDLE && src->v.handle.tag == SCR_DYNH_HTTP_REQ) {
    scr_http_req_pipe_res((ScrHttpReq *)src->v.handle.ptr, r);
    return true;
  }
  return false;
}

static const ScrDynHandleOps scr_http_dynh_req_ops = {
  .cls = "IncomingMessage",
  .retain = &scr_http_req_retain_v,
  .release = &scr_http_req_release_v,
  .invoke = &scr_http_dynh_req_invoke,
  .get = &scr_http_dynh_req_get,
  .set = &scr_http_dynh_req_set,
  .pipe_from = NULL,
};

static const ScrDynHandleOps scr_http_dynh_res_ops = {
  .cls = "ServerResponse",
  .retain = &scr_http_res_retain_v,
  .release = &scr_http_res_release_v,
  .invoke = &scr_http_dynh_res_invoke,
  .get = &scr_http_dynh_res_get,
  .set = &scr_http_dynh_res_set,
  .pipe_from = &scr_http_dynh_res_pipe_from,
};

/* The 'request' fire for a DYN listener registered through the netServer
 * handle dispatch (`server.on('request', wrapper)` where `server` lives
 * in a dyn binding): box req/res by reference and call through the
 * checked-dynamic machinery. The ScrHttpReqFn ABI — req/res arrive +1
 * and the adapter owns them, like the compiler-emitted adapters. */
static void scr_http_dynh_fire_reqres(ScrClosure *cb, ScrHttpReq *req /* +1 */,
                                      ScrHttpRes *res /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dreq = scr_dyn_new_handle(req, SCR_DYNH_HTTP_REQ);
  ScrDyn *dres = scr_dyn_new_handle(res, SCR_DYNH_HTTP_RES);
  ScrDyn *args[2] = { dreq, dres };
  ScrDyn *r = scr_dyn_call(fn, args, 2, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dres);
  scr_dyn_release(dreq);
  scr_dyn_release(fn);
  scr_http_req_release(req);
  scr_http_res_release(res);
}

/* (req, socket, head) for a DYN 'upgrade' / 'connect' listener: the three arrive +1 and the adapter owns them. */
static void scr_http_dynh_fire_upgrade(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *args[3] = { scr_dyn_new_handle(req, SCR_DYNH_HTTP_REQ), scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET),
                      scr_dyn_new_bytes_ref(head) };
  ScrDyn *r = scr_dyn_call(fn, args, 3, "listener");
  scr_dyn_release(r);
  for (int i = 0; i < 3; i++) scr_dyn_release(args[i]);
  scr_dyn_release(fn);
  scr_bytes_release(head);
  scr_net_sock_release(sock);
  scr_http_req_release(req);
}

/* The listener list an HTTP server keeps for `event`, or NULL (removal and count on an untyped Server). */
static ScrNetLs *scr_http_dynh_server_ls(ScrNetServer *s, const char *event) {
  ScrHttpSrvCtx *ctx = (ScrHttpSrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_HTTP1) return NULL;
  if (strcmp(event, "request") == 0) return &ctx->request_ls;
  if (strcmp(event, "upgrade") == 0) return &ctx->upgrade_ls;
  if (strcmp(event, "connect") == 0) return &ctx->connect_ls;
  return NULL;
}

/* The netServer dyn dispatch's http-event hook (scr_net_set_dynh_http_on):
 * 'request', 'upgrade' and 'connect' register; anything else answers false
 * and the net side fences loudly. */
static bool scr_http_dynh_server_on(ScrNetServer *s, const char *event, const ScrDyn *cb,
                                    bool once) {
  if (strcmp(event, "request") == 0) {
    scr_http_server_on_request(s, scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_reqres),
                               (ScrHttpReqFn)&scr_http_dynh_fire_reqres, once);
    return true;
  }
  if (scr_http_dynh_server_ls(s, "upgrade") != NULL && (strcmp(event, "upgrade") == 0 || strcmp(event, "connect") == 0)) {
    ScrClosure *clo = scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_upgrade);
    if (event[0] == 'u') scr_http_server_on_upgrade(s, clo, &scr_http_dynh_fire_upgrade, once);
    else scr_http_server_on_connect(s, clo, &scr_http_dynh_fire_upgrade, once);
    return true;
  }
  return false;
}

/* ── ClientRequest (SCR_DYNH_HTTP_CLIENT) ────────────────────────────── */

/* The 'response' fire for a DYN listener (the reqres adapter's shape):
 * res arrives +1, boxes, and the checked-dynamic call runs. */
static void scr_http_dynh_fire_resp(ScrClosure *cb, ScrHttpReq *res /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dres = scr_dyn_new_handle(res, SCR_DYNH_HTTP_REQ);
  ScrDyn *args1[1] = { dres };
  ScrDyn *r = scr_dyn_call(fn, args1, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dres);
  scr_dyn_release(fn);
  scr_http_req_release(res);
}

static void scr_http_dynh_fire_socket(ScrClosure *cb, ScrNetSocket *sock /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *d = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  ScrDyn *args1[1] = { d };
  ScrDyn *r = scr_dyn_call(fn, args1, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(d);
  scr_dyn_release(fn);
  scr_net_sock_release(sock);
}

ScrDyn *(*scr_http_client_custom_invoke)(ScrHttpClientReq *c, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc) = NULL;
void (*scr_http_client_custom_drop)(void *custom) = NULL;
void **scr_http_client_custom_slot(ScrHttpClientReq *c) { return &c->custom; }

static void scr_http_client_drop_custom(ScrHttpClientReq *c) {
  void *custom = c->custom;
  if (custom == NULL) return;
  c->custom = NULL;
  scr_http_client_custom_drop(custom);
}

/* Is `method(name, ...)` an EventEmitter call over a name the request never emits itself? */
static bool scr_http_dynh_custom_event(const char *method, ScrDyn *const *args, size_t argc) {
  static const char *const methods[] = { "emit", "on", "addListener", "once", "off", "removeListener", "prependListener",
                                         "prependOnceListener", "listenerCount" };
  static const char *const own[] = { "response", "error", "socket", "close", "timeout", "upgrade", "finish", "drain", "abort",
                                     "continue", "information", "connect", "prefinish" };
  if (argc == 0 || args[0]->kind != SCR_DYN_STR) return false;
  bool emitter = false;
  for (size_t i = 0; i < sizeof methods / sizeof methods[0]; i++) emitter = emitter || strcmp(method, methods[i]) == 0;
  for (size_t i = 0; emitter && i < sizeof own / sizeof own[0]; i++)
    if (scr_http_dynh_name_is(args[0], own[i])) return false;
  return emitter;
}

static ScrDyn *scr_http_dynh_client_invoke(void *h, ScrDyn *self, const char *method,
                                           ScrDyn *const *args, size_t argc, const char *what) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)h;
  if (c->own) return c->own_ops->invoke(c, self, method, args, argc, what);
  /* A call by name runs the program's own property when it assigned one. */
  ScrDyn *stored = c->sym_bag != NULL ? scr_dyn_obj_get(c->sym_bag, method, strlen(method)) : NULL;
  if (stored != NULL) {
    ScrDyn *fn = scr_dyn_retain(stored);
    scr_dyn_this_push_dyn(self);
    ScrDyn *r = scr_dyn_call(fn, args, argc, what);
    scr_dyn_this_pop();
    scr_dyn_release(fn);
    return r;
  }
  if (scr_http_client_custom_invoke != NULL && scr_http_dynh_custom_event(method, args, argc))
    return scr_http_client_custom_invoke(c, self, method, args, argc);
  bool once = false;
  if (scr_http_dynh_reg(method, &once)) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_http_dynh_name_is(name, "response")) {
      scr_http_client_on_response(c, scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_resp),
                                  (ScrHttpRespFn)&scr_http_dynh_fire_resp, once);
    } else if (scr_http_dynh_name_is(name, "error")) {
      scr_http_client_on_error(c, scr_dyn_listener_closure_err(cb), (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (scr_http_dynh_name_is(name, "close")) {
      scr_http_client_on_close(c, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "timeout")) {
      scr_http_client_on_timeout(c, scr_dyn_listener_closure0(cb), once);
    } else if (scr_http_dynh_name_is(name, "socket")) {
      scr_http_client_on_socket(c, scr_dyn_listener_closure_fn(cb, (void *)&scr_http_dynh_fire_socket),
                                &scr_http_dynh_fire_socket, once);
    } else {
      scr_http_dynh_event_unsupported("ClientRequest", name);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "onSocket") == 0) {
    const ScrDyn *s = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *e = argc > 1 ? args[1] : scr_dyn_undefined();
    ScrNetSocket *sock = NULL;
    if (s->kind == SCR_DYN_HANDLE && s->v.handle.tag == SCR_DYNH_NET_SOCKET) {
      sock = (ScrNetSocket *)s->v.handle.ptr;
    } else if (s->kind != SCR_DYN_UNDEF && s->kind != SCR_DYN_NULL) {
      scr_dyn_arg_type_fail("socket", "an instance of net.Socket", s);
      return NULL;
    }
    ScrError *err = NULL;
    if (e->kind != SCR_DYN_UNDEF && e->kind != SCR_DYN_NULL) {
      err = scr_dyn_instanceof_error(e) ? scr_error_from_dyn(e) : scr_error_wrap_nonerr(e);
    }
    scr_http_client_on_socket_assign(c, sock, err);
    if (err) scr_error_release(err);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "end") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (chunk->kind == SCR_DYN_STR) scr_http_client_end_str(c, chunk->v.str);
    else if (chunk->kind == SCR_DYN_BYTES) scr_http_client_end_bytes(c, chunk->v.bytes);
    else if (chunk->kind == SCR_DYN_UNDEF || chunk->kind == SCR_DYN_NULL) scr_http_client_end(c);
    else {
      scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "write") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (!scr_http_dynh_chunk_ok(chunk)) return NULL;
    if (chunk->kind == SCR_DYN_STR) scr_http_client_write_str(c, chunk->v.str);
    else scr_http_client_write_bytes(c, chunk->v.bytes);
    return scr_dyn_new_bool(true);
  }
  if (strcmp(method, "destroy") == 0) {
    scr_http_client_destroy(c);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setTimeout") == 0) {
    const ScrDyn *ms = argc > 0 ? args[0] : scr_dyn_undefined();
    if (ms->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("msecs", "of type number", ms);
      return NULL;
    }
    ScrClosure *tcb = (argc > 1 && args[1]->kind == SCR_DYN_FUNC) ? scr_dyn_listener_closure0(args[1]) : NULL;
    scr_http_client_set_timeout_cb(c, ms->v.num, tcb);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "flushHeaders") == 0) {
    if (!c->head_sent && !c->destroyed) scr_http_client_send_head(c, -1);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *s = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  {
    static const char *const known[] = { "abort", "setNoDelay", "setSocketKeepAlive",
      "getHeader", "setHeader", "removeHeader", "getHeaders", "getHeaderNames", "hasHeader",
      "cork", "uncork", "pipe", "off", "removeListener", "removeAllListeners", "emit",
      "prependListener", "prependOnceListener", "listenerCount", "listeners", NULL };
    if (scr_http_dynh_in(method, known)) {
      scr_http_dynh_unsupported("ClientRequest", method, NULL);
      return NULL;
    }
  }
  scr_http_dynh_not_fn(what);
  return NULL;
}

static ScrDyn *scr_http_dynh_client_get(void *h, const char *key, size_t key_len) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)h;
  if (c->own) return c->own_ops->get(c, key, key_len);
  if (c->sym_bag != NULL) {
    ScrDyn *stored = scr_dyn_obj_get(c->sym_bag, key, key_len);
    if (stored != NULL) return scr_dyn_retain(stored);
  }
  if (strcmp(key, "socket") == 0 || strcmp(key, "connection") == 0) {
    if (!c->sock) return scr_dyn_new_null();
    return scr_dyn_new_handle(c->sock, SCR_DYNH_NET_SOCKET);
  }
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_http_client_destroyed(c));
  if (strcmp(key, "writableEnded") == 0) return scr_dyn_new_bool(c->ended);
  if (strcmp(key, "path") == 0) {
    ScrDyn *d = scr_dyn_new_str(c->path);
    return d;
  }
  if (strcmp(key, "method") == 0) return scr_dyn_new_str(c->method);
  {
    static const char *const known[] = { "aborted", "host", "protocol", "res",
      "reusedSocket", "maxHeadersCount", "headersSent", "writableFinished", NULL };
    if (scr_http_dynh_in(key, known)) {
      scr_http_dynh_unsupported("ClientRequest", key, NULL);
      return NULL;
    }
  }
  return NULL;
}

static bool scr_http_dynh_client_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)h;
  if (c->own) return c->own_ops->set(c, key, key_len, value);
  /* The request's own state is not the program's to assign, and 'emit' is
   * called by the runtime itself: an assigned one would never run. */
  static const char *const state[] = { "socket", "connection", "destroyed", "writableEnded", "path", "method",
    "aborted", "host", "protocol", "res", "reusedSocket", "maxHeadersCount", "headersSent", "writableFinished", "emit", NULL };
  if (scr_http_dynh_in(key, state)) return false;
  if (c->sym_bag == NULL) c->sym_bag = scr_dyn_new_obj();
  scr_dyn_obj_set(c->sym_bag, key, key_len, scr_dyn_retain((ScrDyn *)value));
  return true;
}

static ScrDyn *scr_http_dynh_client_own_props(void *h) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)h;
  return c->own ? c->own_ops->state(c) : NULL;
}

static bool scr_http_dynh_client_cyc(void *h) { return ((ScrHttpClientReq *)h)->cyc; }

static ScrDyn *scr_http_dynh_client_sym_bag(void *h, bool create) {
  ScrHttpClientReq *c = (ScrHttpClientReq *)h;
  if (c->sym_bag == NULL && create) c->sym_bag = scr_dyn_new_obj();
  return c->sym_bag;
}

static const ScrDynHandleOps scr_http_dynh_client_ops = {
  .cls = "ClientRequest",
  .retain = &scr_http_client_retain_v,
  .release = &scr_http_client_release_v,
  .invoke = &scr_http_dynh_client_invoke,
  .get = &scr_http_dynh_client_get,
  .set = &scr_http_dynh_client_set,
  .own_props = &scr_http_dynh_client_own_props,
  .cyc = &scr_http_dynh_client_cyc,
  .sym_bag = &scr_http_dynh_client_sym_bag,
};

/* ── Agent (SCR_DYNH_HTTP_AGENT) ─────────────────────────────────────── */

/* A string-ish option field out of a dyn OBJ: STR answers its bytes,
 * NUM formats (the port), everything else reads as absent. */
static ScrStr *scr_http_dynh_opt_str(const ScrDyn *opts, const char *key) {
  if (opts == NULL || opts->kind != SCR_DYN_OBJ) return NULL;
  const ScrDyn *v = scr_dyn_obj_get(opts, key, strlen(key));
  if (v == NULL) return NULL;
  if (v->kind == SCR_DYN_STR) return scr_str_retain(v->v.str);
  if (v->kind == SCR_DYN_NUM) return scr_f64_to_scrstr(v->v.num);
  return NULL;
}

static ScrDyn *scr_http_dynh_agent_invoke(void *h, ScrDyn *self, const char *method,
                                          ScrDyn *const *args, size_t argc, const char *what) {
  ScrHttpAgent *a = (ScrHttpAgent *)h;
  bool once = false;
  if (scr_http_dynh_reg(method, &once)) {
    /* Agent events ('free'/'timeout') ride the pooling the runtime does
     * not have — a named error, never an inert listener. */
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    scr_http_dynh_event_unsupported("Agent", name);
    return NULL;
  }
  if (strcmp(method, "getName") == 0) {
    const ScrDyn *opts = argc > 0 ? args[0] : scr_dyn_undefined();
    ScrStr *host = scr_http_dynh_opt_str(opts, "host");
    ScrStr *port = scr_http_dynh_opt_str(opts, "port");
    ScrStr *laddr = scr_http_dynh_opt_str(opts, "localAddress");
    ScrStr *spath = scr_http_dynh_opt_str(opts, "socketPath");
    int family = 0;
    if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
      const ScrDyn *f = scr_dyn_obj_get(opts, "family", 6);
      if (f != NULL && f->kind == SCR_DYN_NUM && (f->v.num == 4 || f->v.num == 6)) {
        family = (int)f->v.num;
      }
    }
    ScrStr *name = scr_http_agent_name(host ? host->data : NULL, host ? host->len : 0,
                                        port ? port->data : NULL, port ? port->len : 0,
                                        laddr ? laddr->data : NULL, laddr ? laddr->len : 0,
                                        family, spath ? spath->data : NULL,
                                        spath ? spath->len : 0);
    scr_str_release(host);
    scr_str_release(port);
    scr_str_release(laddr);
    scr_str_release(spath);
    ScrDyn *d = scr_dyn_new_str(name);
    scr_str_release(name);
    return d;
  }
  if (strcmp(method, "destroy") == 0) {
    scr_http_agent_destroy(a);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *s = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  {
    static const char *const known[] = { "createConnection", "createSocket", "keepSocketAlive",
      "reuseSocket", "addRequest", "removeSocket", "off", "removeListener",
      "removeAllListeners", "emit", "prependListener", "prependOnceListener",
      "listenerCount", "listeners", NULL };
    if (scr_http_dynh_in(method, known)) {
      scr_http_dynh_unsupported("Agent", method, NULL);
      return NULL;
    }
  }
  scr_http_dynh_not_fn(what);
  (void)self;
  return NULL;
}

/* The sockets/requests snapshots: name → array (fresh objects per read;
 * the tests read lengths, membership, and key presence — empty buckets
 * are OMITTED, Node deletes drained keys). */
static ScrDyn *scr_http_dynh_agent_table(ScrHttpAgent *a, bool queued) {
  ScrDyn *obj = scr_dyn_new_obj();
  for (ScrHttpAgentEnt *e = a->ents; e; e = e->next) {
    if (e->queued != queued) continue;
    ScrDyn *item = queued
        ? scr_dyn_new_handle(e->client, SCR_DYNH_HTTP_CLIENT)
        : e->client->sock ? scr_dyn_new_handle(e->client->sock, SCR_DYNH_NET_SOCKET) : NULL;
    if (item == NULL) continue;
    ScrDyn *arr = scr_dyn_obj_get(obj, e->name->data, e->name->len); /* borrowed */
    if (arr == NULL || arr->kind != SCR_DYN_ARR) {
      ScrDyn *fresh = scr_dyn_new_arr();
      scr_dyn_arr_push(fresh, item); /* moves */
      scr_dyn_obj_set(obj, e->name->data, e->name->len, fresh); /* moves */
    } else {
      scr_dyn_arr_push(arr, item); /* moves */
    }
  }
  return obj;
}

static ScrDyn *scr_http_dynh_agent_get(void *h, const char *key, size_t key_len) {
  ScrHttpAgent *a = (ScrHttpAgent *)h;
  (void)key_len;
  if (strcmp(key, "maxSockets") == 0) return scr_dyn_new_num(a->max_sockets);
  if (strcmp(key, "maxFreeSockets") == 0) return scr_dyn_new_num(a->max_free);
  if (strcmp(key, "keepAlive") == 0) return scr_dyn_new_bool(a->keep_alive);
  if (strcmp(key, "keepAliveMsecs") == 0) return scr_dyn_new_num(a->ka_msecs);
  if (strcmp(key, "defaultPort") == 0) return scr_dyn_new_num(a->default_port);
  if (strcmp(key, "protocol") == 0) {
    ScrStr *s = scr_str_new(a->secure ? "https:" : "http:", a->secure ? 6 : 5);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "sockets") == 0) return scr_http_dynh_agent_table(a, false);
  if (strcmp(key, "requests") == 0) return scr_http_dynh_agent_table(a, true);
  if (strcmp(key, "freeSockets") == 0) {
    /* Always empty: the runtime pools nothing (keepAlive fences). */
    return scr_dyn_new_obj();
  }
  if (strcmp(key, "totalSocketCount") == 0) {
    size_t n = 0;
    for (ScrHttpAgentEnt *e = a->ents; e; e = e->next) {
      if (!e->queued) n++;
    }
    return scr_dyn_new_num((double)n);
  }
  {
    static const char *const known[] = { "options", "maxTotalSockets", "scheduling", NULL };
    if (scr_http_dynh_in(key, known)) {
      scr_http_dynh_unsupported("Agent", key, NULL);
      return NULL;
    }
  }
  return NULL;
}

static bool scr_http_dynh_agent_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrHttpAgent *a = (ScrHttpAgent *)h;
  (void)key_len;
  if (strcmp(key, "defaultPort") == 0 || strcmp(key, "maxSockets") == 0 ||
      strcmp(key, "maxFreeSockets") == 0 || strcmp(key, "keepAliveMsecs") == 0) {
    if (value->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail(key, "of type number", value);
      return true; /* handled: the exception is pending */
    }
    if (strcmp(key, "defaultPort") == 0) a->default_port = value->v.num;
    else if (strcmp(key, "maxSockets") == 0) a->max_sockets = value->v.num;
    else if (strcmp(key, "maxFreeSockets") == 0) a->max_free = value->v.num;
    else a->ka_msecs = value->v.num;
    return true;
  }
  return false; /* createSocket/createConnection installs: the named fence */
}

static const ScrDynHandleOps scr_http_dynh_agent_ops = {
  .cls = "Agent",
  .retain = &scr_http_agent_retain_v,
  .release = &scr_http_agent_release_v,
  .invoke = &scr_http_dynh_agent_invoke,
  .get = &scr_http_dynh_agent_get,
  .set = &scr_http_dynh_agent_set,
  .pipe_from = NULL,
};

void scr_http_dyn_install(void) {
  scr_dyn_handle_install(SCR_DYNH_HTTP_REQ, &scr_http_dynh_req_ops);
  scr_dyn_handle_install(SCR_DYNH_HTTP_RES, &scr_http_dynh_res_ops);
  scr_dyn_handle_install(SCR_DYNH_HTTP_CLIENT, &scr_http_dynh_client_ops);
  scr_dyn_handle_install(SCR_DYNH_HTTP_AGENT, &scr_http_dynh_agent_ops);
  scr_net_set_dynh_http_on(&scr_http_dynh_server_on);
  scr_net_set_dynh_http_ls(&scr_http_dynh_server_ls);
}

/* Checked-dynamic chunks into TYPED res/client handles — the
 * scr_net_sock_write_dynv story (the static lowering's dyn-data arm). */
void scr_http_res_write_dynv(ScrHttpRes *r, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_http_res_write_str(r, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_http_res_write_bytes(r, d->v.bytes);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}

void scr_http_res_end_dynv(ScrHttpRes *r, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_http_res_end_str(r, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_http_res_end_bytes(r, d->v.bytes);
  else if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL) scr_http_res_end(r);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}

void scr_http_client_write_dynv(ScrHttpClientReq *c, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_http_client_write_str(c, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_http_client_write_bytes(c, d->v.bytes);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}

void scr_http_client_end_dynv(ScrHttpClientReq *c, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_http_client_end_str(c, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_http_client_end_bytes(c, d->v.bytes);
  else if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL) scr_http_client_end(c);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}

/* http.request/get with a URL-STRING first argument — the suite's
 * `http.get(`http://127.0.0.1:${port}/x`)` spelling. Parses through the
 * WHATWG unit (scr_url.c, always linked): an unparsable input throws
 * scr_url_new's catchable "Invalid URL" TypeError; a non-http scheme
 * throws Node's ERR_INVALID_PROTOCOL shape. Path is pathname + search
 * (fragment dropped, Node's client behavior). cb MOVES (nullable);
 * result +1 or NULL with the exception pending. */
#include "scr_url_internal.h"

bool scr_http_url_parts(ScrStr *url /*borrowed*/, bool secure, ScrStr **host_out /*+1*/,
                         double *port_out, ScrStr **path_out /*+1*/,
                         bool *explicit_port_out /*nullable*/) {
  ScrUrl *u = scr_url_new(url);
  if (!u) return false; /* Invalid URL pending */
  /* The scheme is checked against the MODULE the call came from, not read
   * off the URL: http.get('https://…') is Node's ERR_INVALID_PROTOCOL, not
   * a silent upgrade. Hence `secure` as a parameter. */
  const char *want = secure ? "https" : "http";
  const size_t wantlen = secure ? 5 : 4;
  if (!(u->scheme->len == wantlen && memcmp(u->scheme->data, want, wantlen) == 0)) {
    char msg[128];
    int n = snprintf(msg, sizeof msg, "Protocol \"%.*s:\" not supported. Expected \"%s:\"",
                     (int)(u->scheme->len < 32 ? u->scheme->len : 32), u->scheme->data, want);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_PROTOCOL");
    scr_url_release(u);
    return false;
  }
  double port = secure ? 443 : 80;
  /* Whether the AUTHORITY wrote a port at all. It is not the same question
   * as "is the port the default": Node's urlToHttpOptions hands the merge
   * an empty string for a portless URL, so an Agent's defaultPort wins
   * there and does NOT win over an explicit ":80". */
  if (explicit_port_out) *explicit_port_out = u->port->len > 0;
  if (u->port->len > 0) {
    port = 0;
    for (size_t i = 0; i < u->port->len; i++) port = port * 10 + (u->port->data[i] - '0');
  }
  /* IPv6 authority arrives bracketed ("[::1]") — the dial wants the bare
   * address, like Node's client strips them. */
  if (u->host->len >= 2 && u->host->data[0] == '[' && u->host->data[u->host->len - 1] == ']') {
    *host_out = scr_str_new(u->host->data + 1, u->host->len - 2);
  } else {
    *host_out = scr_str_retain(u->host);
  }
  if (u->query->len > 0) {
    *path_out = scr_str_concat(u->path, u->query);
  } else {
    *path_out = u->path->len > 0 ? scr_str_retain(u->path) : scr_str_new("/", 1);
  }
  *port_out = port;
  scr_url_release(u);
  return true;
}

ScrHttpClientReq *scr_http_request_url(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                        bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                        ScrHttpRespFn fn) {
  ScrStr *host;
  ScrStr *path;
  double port;
  if (!scr_http_url_parts(url, false, &host, &port, &path, NULL)) {
    if (cb) scr_closure_release(cb);
    return NULL; /* Invalid URL / ERR_INVALID_PROTOCOL pending */
  }
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, 0); /* request_impl reads the pairs array */
  ScrHttpClientReq *c = scr_http_request_default_ex(host, port, path, method, 0, pairs, auto_end,
                                                     cb, fn, 80, NULL, NULL);
  scr_arr_release(pairs);
  scr_str_release(host);
  scr_str_release(path);
  return c;
}

/* http.request(url, options[, cb]) — Node's three-argument form. The URL
 * still supplies host/port/path (same parse, same scheme check); the
 * options record supplies method, timeout and headers. Node merges the
 * options OVER the URL's parts, so the keys that would REPLACE a URL
 * part fence at the call rather than half-merge here. */
ScrHttpClientReq *scr_http_request_url_opts(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                            double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                            bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                            ScrHttpRespFn fn) {
  ScrStr *host;
  ScrStr *path;
  double port;
  if (!scr_http_url_parts(url, false, &host, &port, &path, NULL)) {
    if (cb) scr_closure_release(cb);
    return NULL; /* Invalid URL / ERR_INVALID_PROTOCOL pending */
  }
  ScrHttpClientReq *c = scr_http_request_default_ex(host, port, path, method, timeout_ms, header_pairs,
                                                     auto_end, cb, fn, 80, NULL, NULL);
  scr_str_release(host);
  scr_str_release(path);
  return c;
}

/* http.request(url, { agent, ... }[, cb]) — the URL row threading an Agent
 * handle. Same parse and same scheme check; the agent's getName-keyed
 * accounting then owns the dial. The port is the URL's when the authority
 * wrote one and the SENTINEL otherwise, because that is exactly when
 * Node's merge lets agent.defaultPort decide. */
ScrHttpClientReq *scr_http_request_url_agent(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                             double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                             bool auto_end, const ScrDyn *agent /*borrowed*/,
                                             ScrClosure *cb /*moves, nullable*/,
                                             ScrHttpRespFn fn) {
  ScrStr *host;
  ScrStr *path;
  double port;
  bool explicit_port = false;
  if (!scr_http_url_parts(url, false, &host, &port, &path, &explicit_port)) {
    if (cb) scr_closure_release(cb);
    return NULL; /* Invalid URL / ERR_INVALID_PROTOCOL pending */
  }
  ScrHttpClientReq *c = scr_http_request_agent_ex(host, explicit_port ? port : -1, path, method,
                                                   timeout_ms, header_pairs, auto_end, agent,
                                                   cb, fn, 80, NULL, NULL);
  scr_str_release(host);
  scr_str_release(path);
  return c;
}
