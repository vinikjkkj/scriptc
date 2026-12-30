/* The ClientRequest an Agent-like agent is handed: every member of Node 24.15's ClientRequest and OutgoingMessage, with the request's head
 * still editable until Node would write it. A port of lib/_http_outgoing.js and the client half of lib/_http_client.js over the native
 * request, which keeps the socket and parses the response. Linked only into programs that pass such an agent. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "scr_runtime.h"

typedef struct ScrOwn {
  ScrHttpClientReq *c; /* borrowed: c owns this */
  ScrDyn *st;          /* Node's instance fields, plus whatever the program writes */
  ScrEmitter *ee;
  ScrDyn *methods;     /* the functions already handed out, by name */
  ScrDyn *headers;     /* lowercased name -> [name, value]; NULL while Node's kOutHeaders is null */
  ScrDyn *chunks;      /* corked chunked writes: data, encoding, callback */
  ScrDyn *path;
  ScrDyn *error;       /* destroy(err)'s argument */
  ScrDyn *unique;      /* uniqueHeaders, lowercased names */
  ScrDyn *socket;      /* NULL until the socket is assigned */
  ScrDyn *typed_ls;    /* the typed listeners, as [event, function] pairs */
  double chunk_len, bytes_written;
  int corked;
  bool need_drain, assigned;
} ScrOwn;

#define OWN_HWM 65536.0

static void own_oom(void) { scr_trap("scriptc: out of memory\n"); }

/* ── small dyn helpers ────────────────────────────────────────────────── */

static ScrDyn *undef(void) { return scr_dyn_retain(scr_dyn_undefined()); }

static ScrDyn *str_dyn(const char *s, size_t n) {
  ScrStr *x = scr_str_new(s, n);
  ScrDyn *d = scr_dyn_new_str(x);
  scr_str_release(x);
  return d;
}

static ScrDyn *cstr_dyn(const char *s) { return str_dyn(s, strlen(s)); }

/* obj[key], borrowed; NULL when the object has no own key. */
static ScrDyn *field(const ScrDyn *obj, const char *key) { return scr_dyn_obj_get(obj, key, strlen(key)); }

static void put(ScrDyn *obj, const char *key, ScrDyn *v /*moves*/) { scr_dyn_obj_set(obj, key, strlen(key), v); }

static void put_bool(ScrOwn *o, const char *key, bool v) { put(o->st, key, scr_dyn_new_bool(v)); }
static void put_num(ScrOwn *o, const char *key, double v) { put(o->st, key, scr_dyn_new_num(v)); }

static bool truthy(ScrOwn *o, const char *key) {
  ScrDyn *v = field(o->st, key);
  return v != NULL && scr_dyn_truthy(v);
}

static double num(ScrOwn *o, const char *key) {
  ScrDyn *v = field(o->st, key);
  return v != NULL && v->kind == SCR_DYN_NUM ? v->v.num : 0;
}

/* The string form (+1), NULL with the exception pending. */
static ScrStr *to_str(const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) return scr_str_retain(d->v.str);
  return scr_dyn_to_string(d, NULL);
}

static bool nullish(const ScrDyn *d) { return d == NULL || d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL; }

static void throw_code(int kind, const char *code, const char *msg) {
  if (code != NULL) scr_throw_error_msg_code(kind, msg, strlen(msg), code);
  else scr_throw_error_msg(kind, msg, strlen(msg));
}

static ScrDyn *error_value(int kind, const char *code, const char *msg) {
  ScrStr *m = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_error_new(kind, m);
  if (code != NULL) scr_error_set_code(e, code);
  ScrDyn *d = scr_dyn_from_error(e);
  scr_error_release(e);
  scr_str_release(m);
  return d;
}

static bool headers_sent_error(const char *what) {
  char msg[96];
  snprintf(msg, sizeof msg, "Cannot %s headers after they are sent to the client", what);
  throw_code(SCR_ERR_ERROR, "ERR_HTTP_HEADERS_SENT", msg);
  return false;
}

/* Header names and methods are ASCII tokens. */
static ScrStr *ascii_case(const ScrStr *s, int from, int shift) {
  char small[128];
  char *p = s->len <= sizeof small ? small : malloc(s->len);
  if (!p) own_oom();
  for (size_t i = 0; i < s->len; i++) {
    int ch = (unsigned char)s->data[i];
    p[i] = (char)(ch >= from && ch < from + 26 ? ch + shift : ch);
  }
  ScrStr *r = scr_str_new(p, s->len);
  if (p != small) free(p);
  return r;
}

static ScrStr *lower(const ScrStr *s) { return ascii_case(s, 'A', 32); }

static bool is_token(const ScrStr *s) {
  if (s->len == 0) return false;
  for (size_t i = 0; i < s->len; i++) {
    unsigned char ch = (unsigned char)s->data[i];
    bool ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') ||
              (ch != 0 && strchr("!#$%&'*+-.^_`|~", ch) != NULL);
    if (!ok) return false;
  }
  return true;
}

/* A field value holds only tab, printable ASCII and U+0080..U+00FF. */
static bool has_bad_char(const ScrStr *s) {
  for (size_t i = 0; i < s->len; i++) {
    unsigned char ch = (unsigned char)s->data[i];
    if ((ch < 0x20 && ch != '\t') || ch == 0x7f || ch >= 0xc4) return true;
  }
  return false;
}

static bool header_name_ok(const ScrDyn *name, const char *label) {
  if (name->kind == SCR_DYN_STR && is_token(name->v.str)) return true;
  ScrStr *s = to_str(name);
  if (s == NULL) return false;
  char msg[256];
  snprintf(msg, sizeof msg, "%s must be a valid HTTP token [\"%.*s\"]", label, (int)(s->len < 150 ? s->len : 150), s->data);
  scr_str_release(s);
  throw_code(SCR_ERR_TYPE, "ERR_INVALID_HTTP_TOKEN", msg);
  return false;
}

static bool header_value_ok(const ScrStr *name, const ScrDyn *value) {
  char msg[256];
  if (value->kind == SCR_DYN_UNDEF) {
    snprintf(msg, sizeof msg, "Invalid value \"undefined\" for header \"%.*s\"", (int)(name->len < 150 ? name->len : 150), name->data);
    throw_code(SCR_ERR_TYPE, "ERR_HTTP_INVALID_HEADER_VALUE", msg);
    return false;
  }
  ScrStr *s = to_str(value);
  if (s == NULL) return false;
  bool bad = has_bad_char(s);
  scr_str_release(s);
  if (bad) {
    snprintf(msg, sizeof msg, "Invalid character in header content [\"%.*s\"]", (int)(name->len < 150 ? name->len : 150), name->data);
    throw_code(SCR_ERR_TYPE, "ERR_INVALID_CHAR", msg);
  }
  return !bad;
}

/* ── events ───────────────────────────────────────────────────────────── */

static ScrDyn *own_box(ScrOwn *o) { return scr_dyn_new_handle(o->c, SCR_DYNH_HTTP_CLIENT); }

/* emit(name, ...args), args borrowed. */
static bool own_emit_v(ScrOwn *o, ScrDyn *name, ScrDyn *const *args, size_t n) {
  ScrDyn *items[8];
  ScrDyn **v = n + 1 <= 8 ? items : malloc((n + 1) * sizeof *v);
  if (!v) own_oom();
  v[0] = name;
  for (size_t i = 0; i < n; i++) v[i + 1] = args[i];
  ScrDyn *self = own_box(o);
  scr_http_client_retain(o->c);
  bool had = scr_emitter_emit_dyn_list(o->ee, self, v, n + 1);
  scr_dyn_release(self);
  scr_http_client_release(o->c);
  if (v != items) free(v);
  return had;
}

static bool own_emit(ScrOwn *o, const char *name, ScrDyn *const *args, size_t n) {
  ScrDyn *d = cstr_dyn(name);
  bool had = own_emit_v(o, d, args, n);
  scr_dyn_release(d);
  return had;
}

static void own_listen(ScrOwn *o, ScrStr *name, const ScrDyn *fn, bool once, bool prepend) {
  ScrEmitter *r = scr_emitter_on_dyn(o->ee, name, fn, scr_closure_retain(scr_dyn_fn_clo(fn)), NULL, once, prepend);
  scr_emitter_release(r);
}

static void own_listen_c(ScrOwn *o, const char *name, const ScrDyn *fn, bool once) {
  ScrStr *s = scr_str_new(name, strlen(name));
  own_listen(o, s, fn, once, false);
  scr_str_release(s);
}

/* ── native functions handed to the program ───────────────────────────── */

static ScrDyn *make_fn(ScrDynThunk thunk, ScrDyn *a /*moves*/, ScrDyn *b /*moves, nullable*/, uint32_t arity, const char *name) {
  ScrClosure *clo = scr_closure_new((void *)thunk, b != NULL ? 2 : 1);
  ScrDyn *v[2] = { a, b };
  for (int i = 0; i < (b != NULL ? 2 : 1); i++) {
    ScrBox *box = scr_box_new_dyn();
    scr_box_set_ref(box, v[i]);
    clo->caps[i] = box;
  }
  return scr_dyn_new_func(clo, thunk, arity, "()", name);
}

static ScrDyn *cap(ScrClosure *clo, int i) { return (ScrDyn *)scr_box_get_ref(clo->caps[i]); /* +1 */ }

static ScrOwn *own_of(const ScrDyn *box) {
  return (ScrOwn *)scr_http_client_own((ScrHttpClientReq *)box->v.handle.ptr);
}

/* ── the deferred jobs (Node's process.nextTick callbacks) ─────────────── */

typedef struct ScrOwnJob {
  int kind;
  ScrDyn *req; /* +1, keeps the request alive */
  ScrDyn *fn;  /* +1, nullable */
  ScrDyn *arg; /* +1, nullable */
  struct ScrOwnJob *next;
} ScrOwnJob;

enum { JOB_CALL, JOB_EMIT, JOB_ERROR_CB };

static ScrOwnJob *jobs = NULL, *jobs_tail = NULL;

static void run_job(void) {
  ScrOwnJob *j = jobs;
  if (!j) return;
  jobs = j->next;
  if (!jobs) jobs_tail = NULL;
  ScrOwn *o = own_of(j->req);
  if (j->kind == JOB_CALL) {
    ScrDyn *args[1] = { j->arg };
    ScrDyn *r = scr_dyn_call(j->fn, args, j->arg != NULL ? 1 : 0, "callback");
    scr_dyn_release(r);
  } else if (j->kind == JOB_EMIT) {
    ScrDyn *args[1] = { j->arg };
    if (o != NULL) {
      ScrStr *name = to_str(j->fn);
      own_emit_v(o, j->fn, args, j->arg != NULL ? 1 : 0);
      scr_str_release(name);
    }
  } else {
    ScrDyn *args[1] = { j->arg };
    ScrDyn *r = scr_dyn_call(j->fn, args, 1, "callback");
    scr_dyn_release(r);
    if (o != NULL && !scr_exc_pending() && !truthy(o, "destroyed")) own_emit(o, "error", args, 1);
  }
  scr_dyn_release(j->req);
  if (j->fn) scr_dyn_release(j->fn);
  if (j->arg) scr_dyn_release(j->arg);
  free(j);
}

static void later(ScrOwn *o, int kind, ScrDyn *fn /*moves*/, ScrDyn *arg /*moves, nullable*/) {
  ScrOwnJob *j = calloc(1, sizeof *j);
  if (!j) own_oom();
  j->kind = kind;
  j->req = own_box(o);
  j->fn = fn;
  j->arg = arg;
  if (jobs_tail) jobs_tail->next = j;
  else jobs = j;
  jobs_tail = j;
  scr_next_tick_raw(&run_job);
}

static void later_call(ScrOwn *o, const ScrDyn *fn) {
  if (fn != NULL && fn->kind == SCR_DYN_FUNC) later(o, JOB_CALL, scr_dyn_retain((ScrDyn *)fn), NULL);
}

/* ── the socket ───────────────────────────────────────────────────────── */

static ScrNetSocket *native_sock(const ScrDyn *s) {
  return s != NULL && s->kind == SCR_DYN_HANDLE && s->v.handle.tag == SCR_DYNH_NET_SOCKET ? (ScrNetSocket *)s->v.handle.ptr : NULL;
}

static double sock_writable_length(const ScrDyn *s) {
  if (s == NULL) return 0;
  ScrDyn *v = scr_dyn_obj_key_get((ScrDyn *)s, "writableLength", 14);
  double n = v != NULL && v->kind == SCR_DYN_NUM ? v->v.num : 0;
  if (v) scr_dyn_release(v);
  return n;
}

/* socket.write(data, encoding) */
static void sock_write(ScrOwn *o, ScrDyn *sock, const ScrDyn *data, const ScrDyn *enc, ScrDyn *cb) {
  ScrNetSocket *s = native_sock(sock);
  if (s != NULL) {
    if (data->kind == SCR_DYN_BYTES) {
      scr_net_sock_write_native(s, (const char *)data->v.bytes->data, data->v.bytes->len);
    } else if (data->kind == SCR_DYN_STR) {
      if (enc == NULL || nullish(enc) ||
          (enc->kind == SCR_DYN_STR && (strcmp(enc->v.str->data, "utf8") == 0 || strcmp(enc->v.str->data, "utf-8") == 0))) {
        scr_net_sock_write_native(s, data->v.str->data, data->v.str->len);
      } else if (enc->kind == SCR_DYN_STR) {
        ScrBytes *b = scr_bytes_from_str(data->v.str, enc->v.str);
        if (b != NULL) {
          scr_net_sock_write_native(s, (const char *)b->data, b->len);
          scr_bytes_release(b);
        }
      }
    }
    later_call(o, cb);
    return;
  }
  ScrDyn *args[3] = { (ScrDyn *)data, (ScrDyn *)(enc ? enc : scr_dyn_undefined()), cb ? cb : scr_dyn_undefined() };
  ScrDyn *r = scr_dyn_invoke(sock, "write", args, 3, "socket.write");
  scr_dyn_release(r);
}

/* ── outputData ───────────────────────────────────────────────────────── */

static double data_length(const ScrDyn *data) {
  if (data->kind == SCR_DYN_STR) return scr_str_utf16_len(data->v.str);
  if (data->kind == SCR_DYN_BYTES) return (double)data->v.bytes->len;
  return 0;
}

static ScrDyn *output_entry(const ScrDyn *data, const ScrDyn *enc, const ScrDyn *cb) {
  ScrDyn *e = scr_dyn_new_obj();
  put(e, "data", scr_dyn_retain((ScrDyn *)data));
  put(e, "encoding", enc ? scr_dyn_retain((ScrDyn *)enc) : undef());
  put(e, "callback", cb ? scr_dyn_retain((ScrDyn *)cb) : undef());
  return e;
}

static ScrDyn *out_data(ScrOwn *o) {
  ScrDyn *a = field(o->st, "outputData");
  if (a == NULL || a->kind != SCR_DYN_ARR) {
    put(o->st, "outputData", scr_dyn_new_arr());
    a = field(o->st, "outputData");
  }
  return a;
}

/* _flushOutput(socket): the answer is socket.write's (true, backpressure is not modeled), NULL for an empty queue. */
static bool flush_output(ScrOwn *o, ScrDyn *sock) {
  ScrDyn *a = field(o->st, "outputData");
  if (a == NULL || a->kind != SCR_DYN_ARR || a->v.arr.len == 0) return false;
  scr_dyn_retain(a);
  for (size_t i = 0; i < a->v.arr.len && !scr_exc_pending(); i++) {
    ScrDyn *e = a->v.arr.items[i];
    if (e->kind != SCR_DYN_OBJ) continue;
    ScrDyn *data = scr_dyn_obj_key_get(e, "data", 4);
    ScrDyn *enc = scr_dyn_obj_key_get(e, "encoding", 8);
    ScrDyn *cb = scr_dyn_obj_key_get(e, "callback", 8);
    put(e, "data", scr_dyn_new_null());
    if (data != NULL) sock_write(o, sock, data, enc, cb);
    if (data) scr_dyn_release(data);
    if (enc) scr_dyn_release(enc);
    if (cb) scr_dyn_release(cb);
  }
  scr_dyn_release(a);
  put(o->st, "outputData", scr_dyn_new_arr());
  put_num(o, "outputSize", 0);
  return true;
}

static bool write_raw(ScrOwn *o, const ScrDyn *data, const ScrDyn *enc, const ScrDyn *cb) {
  ScrNetSocket *s = native_sock(o->socket);
  if (s != NULL && scr_net_sock_destroyed(s)) return false;
  if (o->socket != NULL && o->assigned && (s == NULL || scr_net_sock_writable(s))) {
    flush_output(o, o->socket);
    sock_write(o, o->socket, data, enc, (ScrDyn *)cb);
    return true;
  }
  ScrDyn *a = out_data(o);
  scr_dyn_arr_push(a, output_entry(data, enc, cb));
  put_num(o, "outputSize", num(o, "outputSize") + data_length(data));
  return num(o, "outputSize") < OWN_HWM;
}

/* _send: the header goes in front of the first chunk. */
static bool send_data(ScrOwn *o, const ScrDyn *data, const ScrDyn *enc, const ScrDyn *cb) {
  ScrDyn *header = field(o->st, "_header");
  if (!truthy(o, "_headerSent") && header != NULL && header->kind != SCR_DYN_NULL) {
    bool text = data->kind == SCR_DYN_STR &&
                (enc == NULL || !scr_dyn_truthy(enc) ||
                 (enc->kind == SCR_DYN_STR && (strcmp(enc->v.str->data, "utf8") == 0 || strcmp(enc->v.str->data, "latin1") == 0)));
    ScrStr *h = to_str(header);
    if (h == NULL) return false;
    if (text) {
      ScrStr *joined = scr_str_concat(h, data->v.str);
      ScrDyn *d = scr_dyn_new_str(joined);
      scr_str_release(joined);
      scr_str_release(h);
      put_bool(o, "_headerSent", true);
      bool r = write_raw(o, d, enc, cb);
      scr_dyn_release(d);
      return r;
    }
    ScrDyn *a = out_data(o);
    ScrDyn *hd = scr_dyn_new_str(h);
    ScrDyn *latin1 = cstr_dyn("latin1");
    ScrDyn *nul = scr_dyn_new_null();
    /* outputData.unshift */
    scr_dyn_arr_push(a, output_entry(hd, latin1, nul));
    ScrDyn *last = a->v.arr.items[a->v.arr.len - 1];
    memmove(a->v.arr.items + 1, a->v.arr.items, (a->v.arr.len - 1) * sizeof *a->v.arr.items);
    a->v.arr.items[0] = last;
    put_num(o, "outputSize", num(o, "outputSize") + scr_str_utf16_len(h));
    scr_dyn_release(hd);
    scr_dyn_release(latin1);
    scr_dyn_release(nul);
    scr_str_release(h);
    put_bool(o, "_headerSent", true);
  }
  return write_raw(o, data, enc, cb);
}

static bool send_cstr(ScrOwn *o, const char *s, const char *enc, const ScrDyn *cb) {
  ScrDyn *d = cstr_dyn(s);
  ScrDyn *e = enc ? cstr_dyn(enc) : NULL;
  bool r = send_data(o, d, e, cb);
  scr_dyn_release(d);
  if (e) scr_dyn_release(e);
  return r;
}

/* ── headers ──────────────────────────────────────────────────────────── */

static ScrDyn *header_entry(ScrOwn *o, const ScrStr *name) {
  if (o->headers == NULL) return NULL;
  ScrStr *l = lower(name);
  ScrDyn *e = scr_dyn_obj_get(o->headers, l->data, l->len);
  scr_str_release(l);
  return e;
}

static void header_put(ScrOwn *o, const ScrDyn *name, const ScrDyn *value) {
  if (o->headers == NULL) o->headers = scr_dyn_new_obj_null_proto();
  ScrDyn *e = scr_dyn_new_arr();
  scr_dyn_arr_push(e, scr_dyn_retain((ScrDyn *)name));
  scr_dyn_arr_push(e, scr_dyn_retain((ScrDyn *)value));
  ScrStr *l = lower(name->v.str);
  scr_dyn_obj_set(o->headers, l->data, l->len, e);
  scr_str_release(l);
}

static bool set_header(ScrOwn *o, const ScrDyn *name, const ScrDyn *value) {
  if (truthy(o, "_header")) return headers_sent_error("set");
  if (!header_name_ok(name, "Header name")) return false;
  if (!header_value_ok(name->v.str, value)) return false;
  header_put(o, name, value);
  return true;
}

static bool require_name(const ScrDyn *name) {
  if (name->kind == SCR_DYN_STR) return true;
  scr_dyn_arg_type_fail("name", "of type string", name);
  return false;
}

static ScrDyn *get_header(ScrOwn *o, const ScrDyn *name) {
  if (!require_name(name)) return NULL;
  ScrDyn *e = header_entry(o, name->v.str);
  return e ? scr_dyn_arr_at(e, 1) : undef();
}

static bool has_header_c(ScrOwn *o, const char *name) {
  if (o->headers == NULL) return false;
  return scr_dyn_obj_get(o->headers, name, strlen(name)) != NULL;
}

static bool set_header_c(ScrOwn *o, const char *name, ScrDyn *value /*moves*/) {
  ScrDyn *n = cstr_dyn(name);
  bool ok = set_header(o, n, value);
  scr_dyn_release(n);
  scr_dyn_release(value);
  return ok;
}

/* the header table as an array of [name, value] entries, in insertion order (+1) */
static ScrDyn *header_entries(ScrOwn *o) {
  ScrDyn *out = scr_dyn_new_arr();
  if (o->headers == NULL) return out;
  ScrDyn *keys = scr_dyn_obj_keys(o->headers);
  for (size_t i = 0; keys != NULL && i < keys->v.arr.len; i++) {
    const ScrStr *k = keys->v.arr.items[i]->v.str;
    ScrDyn *e = scr_dyn_obj_get(o->headers, k->data, k->len);
    if (e) scr_dyn_arr_push(out, scr_dyn_retain(e));
  }
  if (keys) scr_dyn_release(keys);
  return out;
}

/* ── _storeHeader ─────────────────────────────────────────────────────── */

typedef struct ScrHead {
  char *p;
  size_t n, cap;
  bool connection, content_length, te, date, expect, trailer;
} ScrHead;

static void head_add(ScrHead *h, const char *s, size_t n) {
  if (h->n + n > h->cap) {
    size_t cap = h->cap ? h->cap : 256;
    while (cap < h->n + n) cap *= 2;
    h->p = realloc(h->p, cap);
    if (!h->p) own_oom();
    h->cap = cap;
  }
  memcpy(h->p + h->n, s, n);
  h->n += n;
}

static void head_cstr(ScrHead *h, const char *s) { head_add(h, s, strlen(s)); }

static bool ci_eq(const char *a, size_t n, const char *lit) {
  if (strlen(lit) != n) return false;
  for (size_t i = 0; i < n; i++) {
    char ch = a[i];
    if (ch >= 'A' && ch <= 'Z') ch = (char)(ch + 32);
    if (ch != lit[i]) return false;
  }
  return true;
}

static bool is_word(unsigned char ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_';
}

/* /(?:^|\W)word(?:$|\W)/i */
static bool has_word(const ScrStr *s, const char *word) {
  size_t n = strlen(word);
  for (size_t i = 0; i + n <= s->len; i++) {
    if (i > 0 && is_word((unsigned char)s->data[i - 1])) continue;
    if (i + n < s->len && is_word((unsigned char)s->data[i + n])) continue;
    if (ci_eq(s->data + i, n, word)) return true;
  }
  return false;
}

static bool store_header(ScrOwn *o, ScrHead *h, const ScrStr *key, const ScrDyn *value, bool validate) {
  if (validate && !header_value_ok(key, value)) return false;
  ScrStr *v = to_str(value);
  if (v == NULL) return false;
  head_add(h, key->data, key->len);
  head_cstr(h, ": ");
  head_add(h, v->data, v->len);
  head_cstr(h, "\r\n");
  const char *k = key->data;
  size_t n = key->len;
  if (ci_eq(k, n, "connection")) {
    h->connection = true;
    put_bool(o, "_removedConnection", false);
    if (has_word(v, "close")) put_bool(o, "_last", true);
    else put_bool(o, "shouldKeepAlive", true);
  } else if (ci_eq(k, n, "transfer-encoding")) {
    h->te = true;
    put_bool(o, "_removedTE", false);
    if (has_word(v, "chunked")) put_bool(o, "chunkedEncoding", true);
  } else if (ci_eq(k, n, "content-length")) {
    h->content_length = true;
    put_num(o, "_contentLength", strtod(v->data, NULL));
    put_bool(o, "_removedContLen", false);
  } else if (ci_eq(k, n, "date")) {
    h->date = true;
  } else if (ci_eq(k, n, "expect")) {
    h->expect = true;
  } else if (ci_eq(k, n, "trailer")) {
    h->trailer = true;
  } else if (ci_eq(k, n, "keep-alive")) {
    put_bool(o, "_defaultKeepAlive", false);
  }
  scr_str_release(v);
  return true;
}

static bool is_unique(ScrOwn *o, const ScrStr *name) {
  if (o->unique == NULL) return false;
  ScrStr *l = lower(name);
  bool hit = scr_dyn_obj_get(o->unique, l->data, l->len) != NULL;
  scr_str_release(l);
  return hit;
}

/* value.join('; ') */
static ScrDyn *join_values(const ScrDyn *a) {
  ScrHead h = {0};
  for (size_t i = 0; i < a->v.arr.len; i++) {
    if (i > 0) head_cstr(&h, "; ");
    ScrDyn *item = a->v.arr.items[i];
    if (nullish(item)) continue;
    ScrStr *s = to_str(item);
    if (s == NULL) break;
    head_add(&h, s->data, s->len);
    scr_str_release(s);
  }
  ScrDyn *d = str_dyn(h.p ? h.p : "", h.n);
  free(h.p);
  return d;
}

static bool process_header(ScrOwn *o, ScrHead *h, const ScrDyn *key, const ScrDyn *value, bool validate) {
  if (validate && !header_name_ok(key, "Header name")) return false;
  ScrStr *k = to_str(key);
  if (k == NULL) return false;
  bool ok = true;
  if (value->kind == SCR_DYN_ARR) {
    bool cookie = ci_eq(k->data, k->len, "cookie");
    if ((value->v.arr.len < 2 || !cookie) && !is_unique(o, k)) {
      for (size_t i = 0; ok && i < value->v.arr.len; i++) ok = store_header(o, h, k, value->v.arr.items[i], validate);
    } else {
      ScrDyn *joined = join_values(value);
      ok = !scr_exc_pending() && store_header(o, h, k, joined, validate);
      scr_dyn_release(joined);
    }
  } else {
    ok = store_header(o, h, k, value, validate);
  }
  scr_str_release(k);
  return ok;
}

/* _storeHeader(firstLine, headers); headers NULL = the request's own table. */
static bool store_headers(ScrOwn *o, const ScrStr *first, const ScrDyn *headers) {
  ScrHead h = {0};
  head_add(&h, first->data, first->len);
  bool ok = true;
  if (headers == NULL) {
    ScrDyn *entries = header_entries(o);
    for (size_t i = 0; ok && i < entries->v.arr.len; i++) {
      ScrDyn *e = entries->v.arr.items[i];
      ScrDyn *k = scr_dyn_arr_at(e, 0), *v = scr_dyn_arr_at(e, 1);
      ok = process_header(o, &h, k, v, false);
      scr_dyn_release(k);
      scr_dyn_release(v);
    }
    scr_dyn_release(entries);
  } else if (headers->kind == SCR_DYN_ARR) {
    size_t n = headers->v.arr.len;
    if (n > 0 && headers->v.arr.items[0]->kind == SCR_DYN_ARR) {
      for (size_t i = 0; ok && i < n; i++) {
        ScrDyn *k = scr_dyn_arr_at(headers->v.arr.items[i], 0), *v = scr_dyn_arr_at(headers->v.arr.items[i], 1);
        ok = process_header(o, &h, k, v, true);
        scr_dyn_release(k);
        scr_dyn_release(v);
      }
    } else if (n % 2 != 0) {
      throw_code(SCR_ERR_TYPE, "ERR_INVALID_ARG_VALUE", "The argument 'headers' is invalid");
      ok = false;
    } else {
      for (size_t i = 0; ok && i < n; i += 2) ok = process_header(o, &h, headers->v.arr.items[i], headers->v.arr.items[i + 1], true);
    }
  } else if (headers->kind == SCR_DYN_OBJ) {
    ScrDyn *keys = scr_dyn_obj_keys(headers);
    for (size_t i = 0; ok && keys != NULL && i < keys->v.arr.len; i++) {
      const ScrStr *k = keys->v.arr.items[i]->v.str;
      ScrDyn *v = scr_dyn_obj_key_get((ScrDyn *)headers, k->data, k->len);
      if (v == NULL) continue;
      ok = process_header(o, &h, keys->v.arr.items[i], v, true);
      scr_dyn_release(v);
    }
    if (keys) scr_dyn_release(keys);
  }
  if (!ok) {
    free(h.p);
    return false;
  }

  if (truthy(o, "sendDate") && !h.date) {
    head_cstr(&h, "Date: ");
    ScrStr *now = scr_http_date_now();
    head_add(&h, now->data, now->len);
    scr_str_release(now);
    head_cstr(&h, "\r\n");
  }
  if (truthy(o, "_removedConnection")) {
    put_bool(o, "_last", !truthy(o, "shouldKeepAlive"));
  } else if (!h.connection) {
    bool keep = truthy(o, "shouldKeepAlive") &&
                (h.content_length || truthy(o, "useChunkedEncodingByDefault") || truthy(o, "agent"));
    if (keep && truthy(o, "maxRequestsOnConnectionReached")) {
      head_cstr(&h, "Connection: close\r\n");
    } else if (keep) {
      head_cstr(&h, "Connection: keep-alive\r\n");
      if (truthy(o, "_keepAliveTimeout") && truthy(o, "_defaultKeepAlive")) {
        char line[96];
        double max = num(o, "_maxRequestsPerSocket");
        int w = snprintf(line, sizeof line, "Keep-Alive: timeout=%.0f", (double)(long long)(num(o, "_keepAliveTimeout") / 1000));
        if (max >= 1) w += snprintf(line + w, sizeof line - (size_t)w, ", max=%.0f", max);
        head_add(&h, line, (size_t)w);
        head_cstr(&h, "\r\n");
      }
    } else {
      put_bool(o, "_last", true);
      head_cstr(&h, "Connection: close\r\n");
    }
  }
  if (!h.content_length && !h.te) {
    ScrDyn *cl = field(o->st, "_contentLength");
    if (!truthy(o, "_hasBody")) {
      put_bool(o, "chunkedEncoding", false);
    } else if (!truthy(o, "useChunkedEncodingByDefault")) {
      put_bool(o, "_last", true);
    } else if (!h.trailer && !truthy(o, "_removedContLen") && cl != NULL && cl->kind == SCR_DYN_NUM) {
      ScrStr *s = to_str(cl);
      head_cstr(&h, "Content-Length: ");
      head_add(&h, s->data, s->len);
      head_cstr(&h, "\r\n");
      scr_str_release(s);
    } else if (!truthy(o, "_removedTE")) {
      head_cstr(&h, "Transfer-Encoding: chunked\r\n");
      put_bool(o, "chunkedEncoding", true);
    } else {
      put_bool(o, "_last", true);
    }
  }
  if (!truthy(o, "chunkedEncoding") && h.trailer) {
    free(h.p);
    throw_code(SCR_ERR_ERROR, "ERR_HTTP_TRAILER_INVALID", "Trailers are invalid with this transfer encoding");
    return false;
  }
  head_cstr(&h, "\r\n");
  put(o->st, "_header", str_dyn(h.p, h.n));
  put_bool(o, "_headerSent", false);
  free(h.p);
  if (h.expect) send_cstr(o, "", NULL, NULL);
  return true;
}

static ScrStr *request_line(ScrOwn *o) {
  ScrDyn *m = field(o->st, "method");
  ScrStr *ms = m ? to_str(m) : scr_str_new("undefined", 9);
  ScrStr *ps = to_str(o->path);
  if (ms == NULL || ps == NULL) {
    if (ms) scr_str_release(ms);
    if (ps) scr_str_release(ps);
    return NULL;
  }
  ScrStr *sp = scr_str_new(" ", 1), *tail = scr_str_new(" HTTP/1.1\r\n", 11);
  ScrStr *line = scr_str_concat4(ms, sp, ps, tail);
  scr_str_release(ms);
  scr_str_release(ps);
  scr_str_release(sp);
  scr_str_release(tail);
  return line;
}

static bool implicit_header(ScrOwn *o) {
  if (truthy(o, "_header")) return headers_sent_error("render");
  ScrStr *line = request_line(o);
  if (line == NULL) return false;
  bool ok = store_headers(o, line, NULL);
  scr_str_release(line);
  return ok;
}

/* ── write, end ───────────────────────────────────────────────────────── */

static void on_error(ScrOwn *o, ScrDyn *err /*moves*/, const ScrDyn *cb) {
  if (truthy(o, "destroyed") || cb == NULL || cb->kind != SCR_DYN_FUNC) {
    scr_dyn_release(err);
    return;
  }
  later(o, JOB_ERROR_CB, scr_dyn_retain((ScrDyn *)cb), err);
}

static ScrDyn *noop_thunk_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo; (void)args; (void)argc;
  return undef();
}

static ScrDyn *noop_fn(const char *name) { return make_fn(&noop_thunk_call, undef(), NULL, 0, name); }

static double byte_length(const ScrDyn *chunk, const ScrDyn *enc) {
  if (chunk->kind == SCR_DYN_BYTES) return (double)chunk->v.bytes->len;
  if (enc != NULL && enc->kind == SCR_DYN_STR && strcmp(enc->v.str->data, "utf8") != 0 && strcmp(enc->v.str->data, "utf-8") != 0) {
    ScrBytes *b = scr_bytes_from_str(chunk->v.str, enc->v.str);
    if (b == NULL) return 0;
    double n = (double)b->len;
    scr_bytes_release(b);
    return n;
  }
  return (double)chunk->v.str->len;
}

/* write_(): the answer of write(), false with the exception pending on a throw. */
static bool write_chunk(ScrOwn *o, const ScrDyn *chunk, const ScrDyn *enc, const ScrDyn *cb, bool from_end) {
  ScrDyn *nop = NULL;
  if (cb == NULL || cb->kind != SCR_DYN_FUNC) cb = nop = noop_fn("nop");
  bool ret = false;
  if (chunk->kind == SCR_DYN_NULL) {
    throw_code(SCR_ERR_TYPE, "ERR_STREAM_NULL_VALUES", "May not write null values to stream");
    goto done;
  }
  if (chunk->kind != SCR_DYN_STR && chunk->kind != SCR_DYN_BYTES) {
    scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
    goto done;
  }
  if (truthy(o, "finished")) {
    on_error(o, error_value(SCR_ERR_ERROR, "ERR_STREAM_WRITE_AFTER_END", "write after end"), cb);
    goto done;
  }
  if (truthy(o, "destroyed")) {
    later(o, JOB_CALL, scr_dyn_retain((ScrDyn *)cb),
          error_value(SCR_ERR_ERROR, "ERR_STREAM_DESTROYED", "Cannot call write after a stream was destroyed"));
    goto done;
  }
  if (truthy(o, "strictContentLength")) {
    double len = byte_length(chunk, enc);
    ScrDyn *cl = field(o->st, "_contentLength");
    if (cl != NULL && !nullish(cl) && truthy(o, "_hasBody") && !truthy(o, "_removedContLen") && !truthy(o, "chunkedEncoding") &&
        !has_header_c(o, "transfer-encoding") &&
        (from_end ? o->bytes_written + len != cl->v.num : o->bytes_written + len > cl->v.num)) {
      char msg[160];
      snprintf(msg, sizeof msg, "Response body's content-length of %.0f byte(s) does not match the content-length of %.0f byte(s) set in header",
               len + o->bytes_written, cl->v.num);
      throw_code(SCR_ERR_ERROR, "ERR_HTTP_CONTENT_LENGTH_MISMATCH", msg);
      goto done;
    }
    o->bytes_written += len;
  }
  if (!truthy(o, "_header")) {
    if (from_end) put_num(o, "_contentLength", byte_length(chunk, enc));
    if (!implicit_header(o)) goto done;
  }
  if (!truthy(o, "_hasBody")) {
    later(o, JOB_CALL, scr_dyn_retain((ScrDyn *)cb), NULL);
    ret = true;
    goto done;
  }
  if (truthy(o, "chunkedEncoding") && data_length(chunk) != 0) {
    double len = byte_length(chunk, enc);
    if (o->corked && truthy(o, "_headerSent")) {
      if (o->chunks == NULL) o->chunks = scr_dyn_new_arr();
      scr_dyn_arr_push(o->chunks, scr_dyn_retain((ScrDyn *)chunk));
      scr_dyn_arr_push(o->chunks, enc ? scr_dyn_retain((ScrDyn *)enc) : undef());
      scr_dyn_arr_push(o->chunks, scr_dyn_retain((ScrDyn *)cb));
      o->chunk_len += len;
      ret = o->chunk_len < OWN_HWM;
    } else {
      char hex[32];
      snprintf(hex, sizeof hex, "%llx", (unsigned long long)len);
      send_cstr(o, hex, "latin1", NULL);
      send_cstr(o, "\r\n", NULL, NULL);
      send_data(o, chunk, enc, NULL);
      ret = send_cstr(o, "\r\n", NULL, cb);
    }
  } else {
    ret = send_data(o, chunk, enc, cb);
  }
done:
  if (nop) scr_dyn_release(nop);
  return ret;
}

static ScrDyn *all_callbacks_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *list = cap(clo, 0);
  for (size_t i = 0; i < list->v.arr.len && !scr_exc_pending(); i++) {
    ScrDyn *r = scr_dyn_call(list->v.arr.items[i], args, argc, "callback");
    scr_dyn_release(r);
  }
  scr_dyn_release(list);
  return undef();
}

static void uncork(ScrOwn *o) {
  o->corked--;
  if (o->corked || o->chunks == NULL || o->chunks->v.arr.len == 0) return;
  char hex[32];
  snprintf(hex, sizeof hex, "%llx", (unsigned long long)o->chunk_len);
  ScrDyn *buf = o->chunks;
  o->chunks = NULL;
  o->chunk_len = 0;
  ScrDyn *callbacks = scr_dyn_new_arr();
  send_cstr(o, hex, "latin1", NULL);
  send_cstr(o, "\r\n", NULL, NULL);
  for (size_t i = 0; i + 2 < buf->v.arr.len; i += 3) {
    send_data(o, buf->v.arr.items[i], buf->v.arr.items[i + 1], NULL);
    if (buf->v.arr.items[i + 2]->kind == SCR_DYN_FUNC) scr_dyn_arr_push(callbacks, scr_dyn_retain(buf->v.arr.items[i + 2]));
  }
  if (callbacks->v.arr.len > 0) {
    ScrDyn *all = make_fn(&all_callbacks_thunk, callbacks, NULL, 1, "");
    send_cstr(o, "\r\n", NULL, all);
    scr_dyn_release(all);
  } else {
    scr_dyn_release(callbacks);
    send_cstr(o, "\r\n", NULL, NULL);
  }
  scr_dyn_release(buf);
}

static ScrDyn *on_finish_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args; (void)argc;
  ScrDyn *req = cap(clo, 0);
  ScrOwn *o = own_of(req);
  if (o != NULL) {
    bool had_error = false;
    if (o->socket != NULL) {
      ScrDyn *h = scr_dyn_obj_key_get(o->socket, "errored", 7);
      had_error = h != NULL && scr_dyn_truthy(h);
      if (h) scr_dyn_release(h);
    }
    if (!had_error) own_emit(o, "finish", NULL, 0);
  }
  scr_dyn_release(req);
  return undef();
}

static double writable_length(ScrOwn *o) {
  return num(o, "outputSize") + o->chunk_len + sock_writable_length(o->socket);
}

static bool writable_finished(ScrOwn *o) {
  return truthy(o, "finished") && num(o, "outputSize") == 0 && sock_writable_length(o->socket) == 0;
}

static void finish(ScrOwn *o) { own_emit(o, "prefinish", NULL, 0); }

static bool own_end(ScrOwn *o, const ScrDyn *chunk, const ScrDyn *enc, const ScrDyn *cb) {
  if (chunk != NULL && chunk->kind == SCR_DYN_FUNC) {
    cb = chunk;
    chunk = NULL;
    enc = NULL;
  } else if (enc != NULL && enc->kind == SCR_DYN_FUNC) {
    cb = enc;
    enc = NULL;
  }
  bool has_chunk = chunk != NULL && scr_dyn_truthy(chunk);
  if (has_chunk) {
    if (truthy(o, "finished")) {
      on_error(o, error_value(SCR_ERR_ERROR, "ERR_STREAM_WRITE_AFTER_END", "write after end"), cb);
      return true;
    }
    write_chunk(o, chunk, enc, NULL, true);
    if (scr_exc_pending()) return false;
  } else if (truthy(o, "finished")) {
    if (cb != NULL && cb->kind == SCR_DYN_FUNC) {
      if (!writable_finished(o)) {
        own_listen_c(o, "finish", cb, false);
      } else {
        ScrDyn *args[1] = { error_value(SCR_ERR_ERROR, "ERR_STREAM_ALREADY_FINISHED",
                                        "Cannot call end after a stream was finished") };
        ScrDyn *r = scr_dyn_call(cb, args, 1, "callback");
        scr_dyn_release(r);
        scr_dyn_release(args[0]);
      }
    }
    return true;
  } else if (!truthy(o, "_header")) {
    put_num(o, "_contentLength", 0);
    if (!implicit_header(o)) return false;
  }
  if (cb != NULL && cb->kind == SCR_DYN_FUNC) own_listen_c(o, "finish", cb, true);
  if (truthy(o, "strictContentLength")) {
    ScrDyn *cl = field(o->st, "_contentLength");
    if (cl != NULL && !nullish(cl) && truthy(o, "_hasBody") && !truthy(o, "_removedContLen") && !truthy(o, "chunkedEncoding") &&
        !has_header_c(o, "transfer-encoding") && o->bytes_written != cl->v.num) {
      char msg[160];
      snprintf(msg, sizeof msg, "Response body's content-length of %.0f byte(s) does not match the content-length of %.0f byte(s) set in header",
               o->bytes_written, cl->v.num);
      throw_code(SCR_ERR_ERROR, "ERR_HTTP_CONTENT_LENGTH_MISMATCH", msg);
      return false;
    }
  }
  ScrDyn *fin = make_fn(&on_finish_thunk, own_box(o), NULL, 0, "bound onFinish");
  if (truthy(o, "_hasBody") && truthy(o, "chunkedEncoding")) {
    ScrDyn *t = field(o->st, "_trailer");
    ScrStr *ts = t ? to_str(t) : scr_str_new("", 0);
    ScrStr *a = scr_str_new("0\r\n", 3), *b = scr_str_new("\r\n", 2);
    ScrStr *all = scr_str_concat3(a, ts, b);
    ScrDyn *d = scr_dyn_new_str(all);
    ScrDyn *latin1 = cstr_dyn("latin1");
    send_data(o, d, latin1, fin);
    scr_dyn_release(d);
    scr_dyn_release(latin1);
    scr_str_release(a);
    scr_str_release(b);
    scr_str_release(all);
    scr_str_release(ts);
  } else if (!truthy(o, "_headerSent") || writable_length(o) != 0 || has_chunk) {
    send_cstr(o, "", "latin1", fin);
  } else {
    later_call(o, fin);
  }
  scr_dyn_release(fin);
  o->corked = 1;
  uncork(o);
  put_bool(o, "finished", true);
  scr_http_client_own_set_ended(o->c);
  ScrDyn *a = field(o->st, "outputData");
  if ((a == NULL || a->kind != SCR_DYN_ARR || a->v.arr.len == 0) && o->socket != NULL && o->assigned) finish(o);
  return !scr_exc_pending();
}

static void flush(ScrOwn *o) {
  ScrNetSocket *s = native_sock(o->socket);
  if (o->socket == NULL || (s != NULL && !scr_net_sock_writable(s))) return;
  bool ret = flush_output(o, o->socket);
  if (scr_exc_pending()) return;
  if (truthy(o, "finished")) {
    finish(o);
  } else if (ret && o->need_drain) {
    o->need_drain = false;
    own_emit(o, "drain", NULL, 0);
  }
}

/* ── destroy, abort ───────────────────────────────────────────────────── */

static void req_destroy(ScrOwn *o, const ScrDyn *err) {
  if (truthy(o, "destroyed")) return;
  if (err != NULL && !nullish(err)) {
    scr_dyn_release(o->error ? o->error : undef());
    o->error = scr_dyn_retain((ScrDyn *)err);
    ScrError *e = scr_dyn_instanceof_error(err) ? scr_error_from_dyn(err) : scr_error_wrap_nonerr(err);
    scr_http_client_destroy_err(o->c, e);
    scr_error_release(e);
  } else {
    scr_http_client_destroy(o->c);
  }
  put_bool(o, "destroyed", true);
}

/* ── timeouts and deferred socket calls ───────────────────────────────── */

static ScrDyn *request_timeout_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args; (void)argc;
  ScrDyn *req = cap(clo, 0);
  ScrOwn *o = own_of(req);
  if (o != NULL) own_emit(o, "timeout", NULL, 0);
  scr_dyn_release(req);
  return undef();
}

/* (socket) => socket[method](...args), once the socket is there and connected */
static ScrDyn *on_socket_call_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args; (void)argc;
  ScrDyn *req = cap(clo, 0);
  ScrDyn *pack = cap(clo, 1); /* [method, ...args] */
  ScrOwn *o = own_of(req);
  if (o != NULL && o->socket != NULL) {
    ScrStr *m = to_str(pack->v.arr.items[0]);
    ScrNetSocket *s = native_sock(o->socket);
    if (s != NULL && strcmp(m->data, "setTimeout") == 0) {
      if (pack->v.arr.len > 1 && pack->v.arr.items[1]->kind == SCR_DYN_NUM) scr_net_sock_set_timeout(s, pack->v.arr.items[1]->v.num);
    } else if (pack->v.arr.len >= 1) {
      ScrDyn *r = scr_dyn_invoke(o->socket, m->data, pack->v.arr.items + 1, pack->v.arr.len - 1, "socket method");
      scr_dyn_release(r);
    }
    scr_str_release(m);
  }
  scr_dyn_release(req);
  scr_dyn_release(pack);
  return undef();
}

static void socket_call(ScrOwn *o, const char *method, ScrDyn *const *args, size_t argc) {
  ScrDyn *pack = scr_dyn_new_arr();
  scr_dyn_arr_push(pack, cstr_dyn(method));
  for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(pack, scr_dyn_retain(args[i]));
  ScrDyn *fn = make_fn(&on_socket_call_thunk, own_box(o), pack, 1, "");
  if (o->socket != NULL) {
    ScrDyn *r = scr_dyn_call(fn, NULL, 0, "callback");
    scr_dyn_release(r);
  } else {
    own_listen_c(o, "socket", fn, true);
  }
  scr_dyn_release(fn);
}

static void listen_socket_timeout(ScrOwn *o) {
  if (truthy(o, "timeoutCb")) return;
  put(o->st, "timeoutCb", make_fn(&request_timeout_thunk, own_box(o), NULL, 0, "emitRequestTimeout"));
}

/* ClientRequest.setTimeout: the native socket raises 'timeout' on the request. */
static bool own_set_timeout(ScrOwn *o, const ScrDyn *msecs, const ScrDyn *cb) {
  if (truthy(o, "_ended")) return true;
  if (msecs->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail("msecs", "of type number", msecs);
    return false;
  }
  double v = msecs->v.num;
  if (!scr_net_timer_duration(&v, "msecs")) return false;
  listen_socket_timeout(o);
  if (cb != NULL && cb->kind == SCR_DYN_FUNC) own_listen_c(o, "timeout", cb, true);
  else if (cb != NULL && scr_dyn_truthy(cb)) {
    scr_dyn_check_listener(cb, "listener");
    return false;
  }
  ScrDyn *a = scr_dyn_new_num(v);
  ScrDyn *args[1] = { a };
  socket_call(o, "setTimeout", args, 1);
  scr_dyn_release(a);
  return true;
}

/* ── a plain request's own event names ────────────────────────────────── */

static void custom_drop(void *ee) { scr_emitter_release((ScrEmitter *)ee); }

static ScrDyn *custom_invoke(ScrHttpClientReq *c, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc) {
  void **slot = scr_http_client_custom_slot(c);
  if (*slot == NULL) *slot = scr_emitter_new();
  ScrEmitter *ee = (ScrEmitter *)*slot;
  ScrStr *name = args[0]->v.str;
  if (strcmp(method, "emit") == 0) {
    ScrDyn *items[8];
    ScrDyn **v = argc <= 8 ? items : malloc(argc * sizeof *v);
    if (!v) own_oom();
    memcpy(v, args, argc * sizeof *v);
    scr_http_client_retain(c);
    bool had = scr_emitter_emit_dyn_list(ee, self, v, argc);
    scr_http_client_release(c);
    if (v != items) free(v);
    return scr_exc_pending() ? NULL : scr_dyn_new_bool(had);
  }
  if (strcmp(method, "listenerCount") == 0) return scr_dyn_new_num(scr_emitter_listener_count(ee, name));
  const ScrDyn *fn = argc > 1 ? args[1] : scr_dyn_undefined();
  scr_dyn_check_listener(fn, "listener");
  if (scr_exc_pending()) return NULL;
  if (strcmp(method, "off") == 0 || strcmp(method, "removeListener") == 0) {
    scr_emitter_release(scr_emitter_off_dyn(ee, name, fn));
  } else {
    bool once = strcmp(method, "once") == 0 || strcmp(method, "prependOnceListener") == 0;
    bool prepend = method[0] == 'p';
    scr_emitter_release(scr_emitter_on_dyn(ee, name, fn, scr_closure_retain(scr_dyn_fn_clo(fn)), NULL, once, prepend));
  }
  return scr_dyn_retain(self);
}

ScrDyn *scr_http_client_events(ScrHttpClientReq *c) {
  scr_http_dyn_install();
  scr_http_client_custom_invoke = &custom_invoke;
  scr_http_client_custom_drop = &custom_drop;
  return scr_dyn_new_handle(c, SCR_DYNH_HTTP_CLIENT);
}

/* ── the member table ─────────────────────────────────────────────────── */

enum {
  M_NONE, M_FINISH, M_IMPLICIT_HEADER, M_ABORT, M_DESTROY, M_ON_SOCKET, M_DEFER, M_SET_TIMEOUT, M_SET_NO_DELAY,
  M_SET_KEEP_ALIVE, M_CLEAR_TIMEOUT, M_RENDER_HEADERS, M_CORK, M_UNCORK, M_SEND, M_WRITE_RAW, M_STORE_HEADER, M_SET_HEADER,
  M_SET_HEADERS, M_APPEND_HEADER, M_GET_HEADER, M_GET_HEADER_NAMES, M_GET_RAW_HEADER_NAMES, M_GET_HEADERS, M_HAS_HEADER,
  M_REMOVE_HEADER, M_WRITE, M_ADD_TRAILERS, M_END, M_FLUSH, M_FLUSH_OUTPUT, M_FLUSH_HEADERS, M_PIPE,
  M_ON, M_ONCE, M_OFF, M_PREPEND, M_PREPEND_ONCE, M_REMOVE_ALL, M_EMIT, M_LISTENER_COUNT, M_LISTENERS, M_EVENT_NAMES,
  M_SET_MAX, M_GET_MAX, M_TO_STRING, M_HAS_OWN, M_VALUE_OF,
};

static const struct { const char *name; int id; uint32_t arity; } MEMBERS[] = {
  { "_finish", M_FINISH, 0 }, { "_implicitHeader", M_IMPLICIT_HEADER, 0 }, { "abort", M_ABORT, 0 }, { "destroy", M_DESTROY, 1 },
  { "onSocket", M_ON_SOCKET, 2 }, { "_deferToConnect", M_DEFER, 2 }, { "setTimeout", M_SET_TIMEOUT, 2 },
  { "setNoDelay", M_SET_NO_DELAY, 1 }, { "setSocketKeepAlive", M_SET_KEEP_ALIVE, 2 }, { "clearTimeout", M_CLEAR_TIMEOUT, 1 },
  { "_renderHeaders", M_RENDER_HEADERS, 0 }, { "cork", M_CORK, 0 }, { "uncork", M_UNCORK, 0 }, { "_send", M_SEND, 4 },
  { "_writeRaw", M_WRITE_RAW, 4 }, { "_storeHeader", M_STORE_HEADER, 2 }, { "setHeader", M_SET_HEADER, 2 },
  { "setHeaders", M_SET_HEADERS, 1 }, { "appendHeader", M_APPEND_HEADER, 2 }, { "getHeader", M_GET_HEADER, 1 },
  { "getHeaderNames", M_GET_HEADER_NAMES, 0 }, { "getRawHeaderNames", M_GET_RAW_HEADER_NAMES, 0 },
  { "getHeaders", M_GET_HEADERS, 0 }, { "hasHeader", M_HAS_HEADER, 1 }, { "removeHeader", M_REMOVE_HEADER, 1 },
  { "write", M_WRITE, 3 }, { "addTrailers", M_ADD_TRAILERS, 1 }, { "end", M_END, 3 }, { "_flush", M_FLUSH, 0 },
  { "_flushOutput", M_FLUSH_OUTPUT, 1 }, { "flushHeaders", M_FLUSH_HEADERS, 0 }, { "pipe", M_PIPE, 0 },
  { "on", M_ON, 2 }, { "addListener", M_ON, 2 }, { "once", M_ONCE, 2 }, { "off", M_OFF, 2 }, { "removeListener", M_OFF, 2 },
  { "prependListener", M_PREPEND, 2 }, { "prependOnceListener", M_PREPEND_ONCE, 2 }, { "removeAllListeners", M_REMOVE_ALL, 1 },
  { "emit", M_EMIT, 1 }, { "listenerCount", M_LISTENER_COUNT, 2 }, { "listeners", M_LISTENERS, 1 }, { "rawListeners", M_LISTENERS, 1 },
  { "eventNames", M_EVENT_NAMES, 0 }, { "setMaxListeners", M_SET_MAX, 1 }, { "getMaxListeners", M_GET_MAX, 0 },
  { "toString", M_TO_STRING, 0 }, { "hasOwnProperty", M_HAS_OWN, 1 }, { "valueOf", M_VALUE_OF, 0 },
};

static int member_of(const char *name) {
  for (size_t i = 0; i < sizeof MEMBERS / sizeof MEMBERS[0]; i++)
    if (strcmp(MEMBERS[i].name, name) == 0) return (int)i;
  return -1;
}

#define ARG(i) ((i) < argc ? args[i] : scr_dyn_undefined())

static ScrDyn *self_of(ScrDyn *self) { return scr_dyn_retain(self); }

/* One member call. +1, or NULL with the exception pending. */
static ScrDyn *call_member(ScrOwn *o, ScrDyn *self, int id, ScrDyn *const *args, size_t argc) {
  switch (id) {
  case M_FINISH:
    finish(o);
    break;
  case M_IMPLICIT_HEADER:
    implicit_header(o);
    break;
  case M_ABORT:
    if (!truthy(o, "aborted")) {
      put_bool(o, "aborted", true);
      scr_http_client_own_set_aborted(o->c);
      later(o, JOB_EMIT, cstr_dyn("abort"), NULL);
      req_destroy(o, NULL);
    }
    break;
  case M_DESTROY:
    req_destroy(o, ARG(0));
    return self_of(self);
  case M_ON_SOCKET: {
    ScrDyn *s = ARG(0);
    ScrNetSocket *sock = native_sock(s);
    if (sock == NULL && !nullish(s)) {
      scr_dyn_arg_type_fail("socket", "an instance of net.Socket", s);
      return NULL;
    }
    ScrError *err = NULL;
    ScrDyn *e = ARG(1);
    if (!nullish(e)) err = scr_dyn_instanceof_error(e) ? scr_error_from_dyn(e) : scr_error_wrap_nonerr(e);
    scr_http_client_on_socket_assign(o->c, sock, err);
    if (err) scr_error_release(err);
    break;
  }
  case M_DEFER: {
    if (nullish(ARG(0))) break;
    ScrStr *m = to_str(ARG(0));
    if (m == NULL) return NULL;
    ScrDyn *list = ARG(1);
    if (list->kind == SCR_DYN_ARR) socket_call(o, m->data, list->v.arr.items, list->v.arr.len);
    else socket_call(o, m->data, NULL, 0);
    scr_str_release(m);
    break;
  }
  case M_SET_TIMEOUT:
    if (!own_set_timeout(o, ARG(0), ARG(1))) return NULL;
    return self_of(self);
  case M_CLEAR_TIMEOUT: {
    ScrDyn *zero = scr_dyn_new_num(0);
    bool ok = own_set_timeout(o, zero, ARG(0));
    scr_dyn_release(zero);
    if (!ok) return NULL;
    break;
  }
  case M_SET_NO_DELAY: {
    ScrDyn *a[1] = { ARG(0) };
    socket_call(o, "setNoDelay", a, 1);
    break;
  }
  case M_SET_KEEP_ALIVE: {
    ScrDyn *a[2] = { ARG(0), ARG(1) };
    socket_call(o, "setKeepAlive", a, 2);
    break;
  }
  case M_RENDER_HEADERS: {
    if (truthy(o, "_header")) return headers_sent_error("render"), NULL;
    ScrDyn *out = scr_dyn_new_obj();
    ScrDyn *entries = header_entries(o);
    for (size_t i = 0; i < entries->v.arr.len; i++) {
      ScrDyn *k = entries->v.arr.items[i]->v.arr.items[0];
      scr_dyn_obj_set(out, k->v.str->data, k->v.str->len, scr_dyn_retain(entries->v.arr.items[i]->v.arr.items[1]));
    }
    scr_dyn_release(entries);
    return out;
  }
  case M_CORK:
    o->corked++;
    break;
  case M_UNCORK:
    uncork(o);
    break;
  case M_SEND:
  case M_WRITE_RAW: {
    ScrDyn *data = ARG(0), *enc = ARG(1), *cb = ARG(2);
    if (enc->kind == SCR_DYN_FUNC) {
      cb = enc;
      enc = scr_dyn_undefined();
    }
    bool r = id == M_SEND ? send_data(o, data, enc, cb) : write_raw(o, data, enc, cb);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_bool(r);
  }
  case M_STORE_HEADER: {
    ScrStr *first = to_str(ARG(0));
    if (first == NULL) return NULL;
    ScrDyn *h = ARG(1);
    store_headers(o, first, nullish(h) ? scr_dyn_undefined() : h);
    scr_str_release(first);
    break;
  }
  case M_SET_HEADER:
    if (!set_header(o, ARG(0), ARG(1))) return NULL;
    return self_of(self);
  case M_SET_HEADERS: {
    if (truthy(o, "_header")) return headers_sent_error("set"), NULL;
    ScrDyn *h = ARG(0);
    bool map = false;
    if (!nullish(h) && h->kind != SCR_DYN_ARR) {
      ScrDyn *k = scr_dyn_obj_key_get(h, "keys", 4), *g = scr_dyn_obj_key_get(h, "get", 3);
      map = (h->kind == SCR_DYN_MAP) || (k != NULL && k->kind == SCR_DYN_FUNC && g != NULL && g->kind == SCR_DYN_FUNC);
      if (k) scr_dyn_release(k);
      if (g) scr_dyn_release(g);
    }
    if (!map) {
      scr_dyn_arg_type_fail("headers", "an instance of Headers or Map", h);
      return NULL;
    }
    ScrDyn *entries = scr_dyn_arr_from(h);
    ScrDyn *cookies = NULL;
    bool ok = entries != NULL;
    for (size_t i = 0; ok && i < entries->v.arr.len; i++) {
      ScrDyn *k = scr_dyn_arr_at(entries->v.arr.items[i], 0), *v = scr_dyn_arr_at(entries->v.arr.items[i], 1);
      if (k->kind == SCR_DYN_STR && strcmp(k->v.str->data, "set-cookie") == 0) {
        if (cookies == NULL) cookies = scr_dyn_new_arr();
        if (v->kind == SCR_DYN_ARR)
          for (size_t j = 0; j < v->v.arr.len; j++) scr_dyn_arr_push(cookies, scr_dyn_retain(v->v.arr.items[j]));
        else scr_dyn_arr_push(cookies, scr_dyn_retain(v));
      } else {
        ok = set_header(o, k, v);
      }
      scr_dyn_release(k);
      scr_dyn_release(v);
    }
    if (ok && cookies != NULL) ok = set_header_c(o, "set-cookie", scr_dyn_retain(cookies));
    if (cookies) scr_dyn_release(cookies);
    if (entries) scr_dyn_release(entries);
    if (!ok) return NULL;
    return self_of(self);
  }
  case M_APPEND_HEADER: {
    ScrDyn *name = ARG(0), *value = ARG(1);
    if (truthy(o, "_header")) return headers_sent_error("append"), NULL;
    if (!header_name_ok(name, "Header name") || !header_value_ok(name->v.str, value)) return NULL;
    ScrDyn *e = header_entry(o, name->v.str);
    if (e == NULL) {
      if (!set_header(o, name, value)) return NULL;
      return self_of(self);
    }
    if (e->v.arr.items[1]->kind != SCR_DYN_ARR) {
      ScrDyn *list = scr_dyn_new_arr();
      scr_dyn_arr_push(list, e->v.arr.items[1]);
      e->v.arr.items[1] = list;
    }
    ScrDyn *list = e->v.arr.items[1];
    if (value->kind == SCR_DYN_ARR)
      for (size_t i = 0; i < value->v.arr.len; i++) scr_dyn_arr_push(list, scr_dyn_retain(value->v.arr.items[i]));
    else scr_dyn_arr_push(list, scr_dyn_retain(value));
    return self_of(self);
  }
  case M_GET_HEADER:
    return get_header(o, ARG(0));
  case M_HAS_HEADER: {
    if (!require_name(ARG(0))) return NULL;
    return scr_dyn_new_bool(header_entry(o, ARG(0)->v.str) != NULL);
  }
  case M_GET_HEADER_NAMES:
    if (o->headers == NULL) return scr_dyn_new_arr();
    return scr_dyn_obj_keys(o->headers);
  case M_GET_RAW_HEADER_NAMES:
  case M_GET_HEADERS: {
    ScrDyn *entries = header_entries(o);
    ScrDyn *out = id == M_GET_HEADERS ? scr_dyn_new_obj_null_proto() : scr_dyn_new_arr();
    for (size_t i = 0; i < entries->v.arr.len; i++) {
      ScrDyn *e = entries->v.arr.items[i];
      if (id == M_GET_RAW_HEADER_NAMES) {
        scr_dyn_arr_push(out, scr_dyn_retain(e->v.arr.items[0]));
      } else {
        ScrStr *l = lower(e->v.arr.items[0]->v.str);
        scr_dyn_obj_set(out, l->data, l->len, scr_dyn_retain(e->v.arr.items[1]));
        scr_str_release(l);
      }
    }
    scr_dyn_release(entries);
    return out;
  }
  case M_REMOVE_HEADER: {
    if (!require_name(ARG(0))) return NULL;
    if (truthy(o, "_header")) return headers_sent_error("remove"), NULL;
    ScrStr *l = lower(ARG(0)->v.str);
    if (strcmp(l->data, "connection") == 0) put_bool(o, "_removedConnection", true);
    else if (strcmp(l->data, "content-length") == 0) put_bool(o, "_removedContLen", true);
    else if (strcmp(l->data, "transfer-encoding") == 0) put_bool(o, "_removedTE", true);
    else if (strcmp(l->data, "date") == 0) put_bool(o, "sendDate", false);
    if (o->headers != NULL) scr_dyn_key_delete_sloppy(o->headers, l);
    scr_str_release(l);
    break;
  }
  case M_WRITE: {
    ScrDyn *chunk = ARG(0), *enc = ARG(1), *cb = ARG(2);
    if (enc->kind == SCR_DYN_FUNC) {
      cb = enc;
      enc = scr_dyn_undefined();
    }
    bool r = write_chunk(o, chunk, enc->kind == SCR_DYN_STR ? enc : NULL, cb, false);
    if (scr_exc_pending()) return NULL;
    if (!r) o->need_drain = true;
    return scr_dyn_new_bool(r);
  }
  case M_ADD_TRAILERS: {
    ScrDyn *h = ARG(0);
    put(o->st, "_trailer", cstr_dyn(""));
    ScrDyn *keys = scr_dyn_obj_keys(h);
    bool is_arr = h->kind == SCR_DYN_ARR;
    ScrHead t = {0};
    bool ok = keys != NULL;
    for (size_t i = 0; ok && i < keys->v.arr.len; i++) {
      const ScrStr *key = keys->v.arr.items[i]->v.str;
      ScrDyn *name, *value;
      if (is_arr) {
        ScrDyn *pair = scr_dyn_arr_at(h, strtod(key->data, NULL));
        name = scr_dyn_arr_at(pair, 0);
        value = scr_dyn_arr_at(pair, 1);
        scr_dyn_release(pair);
      } else {
        name = scr_dyn_retain(keys->v.arr.items[i]);
        value = scr_dyn_obj_key_get(h, key->data, key->len);
        if (value == NULL) value = undef();
      }
      ok = header_name_ok(name, "Trailer name");
      if (ok) {
        bool many = value->kind == SCR_DYN_ARR && value->v.arr.len > 1 && !is_unique(o, name->v.str);
        size_t count = many ? value->v.arr.len : 1;
        for (size_t j = 0; ok && j < count; j++) {
          ScrDyn *one = many ? scr_dyn_retain(value->v.arr.items[j])
                             : value->kind == SCR_DYN_ARR ? join_values(value) : scr_dyn_retain(value);
          ScrStr *s = to_str(one);
          ok = s != NULL;
          if (ok && has_bad_char(s)) {
            char msg[256];
            snprintf(msg, sizeof msg, "Invalid character in trailer content [\"%.*s\"]",
                     (int)(name->v.str->len < 150 ? name->v.str->len : 150), name->v.str->data);
            throw_code(SCR_ERR_TYPE, "ERR_INVALID_CHAR", msg);
            ok = false;
          }
          if (ok) {
            head_add(&t, name->v.str->data, name->v.str->len);
            head_cstr(&t, ": ");
            head_add(&t, s->data, s->len);
            head_cstr(&t, "\r\n");
          }
          if (s) scr_str_release(s);
          scr_dyn_release(one);
        }
      }
      scr_dyn_release(name);
      scr_dyn_release(value);
    }
    put(o->st, "_trailer", str_dyn(t.p ? t.p : "", t.n));
    free(t.p);
    if (keys) scr_dyn_release(keys);
    if (!ok) return NULL;
    break;
  }
  case M_END:
    if (!own_end(o, argc > 0 ? args[0] : NULL, argc > 1 ? args[1] : NULL, argc > 2 ? args[2] : NULL)) return NULL;
    return self_of(self);
  case M_FLUSH:
    flush(o);
    break;
  case M_FLUSH_OUTPUT: {
    ScrDyn *a = field(o->st, "outputData");
    if (a == NULL || a->kind != SCR_DYN_ARR || a->v.arr.len == 0) break;
    flush_output(o, ARG(0));
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_bool(true);
  }
  case M_FLUSH_HEADERS:
    if (!truthy(o, "_header") && !implicit_header(o)) return NULL;
    send_cstr(o, "", NULL, NULL);
    break;
  case M_PIPE: {
    ScrDyn *e[1] = { error_value(SCR_ERR_ERROR, "ERR_STREAM_CANNOT_PIPE", "Cannot pipe, not readable") };
    own_emit(o, "error", e, 1);
    scr_dyn_release(e[0]);
    break;
  }
  case M_ON:
  case M_ONCE:
  case M_PREPEND:
  case M_PREPEND_ONCE: {
    scr_dyn_check_listener(ARG(1), "listener");
    if (scr_exc_pending()) return NULL;
    ScrStr *name = to_str(ARG(0));
    if (name == NULL) return NULL;
    own_listen(o, name, ARG(1), id == M_ONCE || id == M_PREPEND_ONCE, id == M_PREPEND || id == M_PREPEND_ONCE);
    scr_str_release(name);
    return self_of(self);
  }
  case M_OFF: {
    scr_dyn_check_listener(ARG(1), "listener");
    if (scr_exc_pending()) return NULL;
    ScrStr *name = to_str(ARG(0));
    if (name == NULL) return NULL;
    scr_emitter_release(scr_emitter_off_dyn(o->ee, name, ARG(1)));
    scr_str_release(name);
    return self_of(self);
  }
  case M_REMOVE_ALL: {
    ScrStr *name = argc > 0 ? to_str(args[0]) : NULL;
    if (argc > 0 && name == NULL) return NULL;
    scr_emitter_release(scr_emitter_remove_all(o->ee, name, argc == 0));
    if (name) scr_str_release(name);
    return self_of(self);
  }
  case M_EMIT: {
    bool had = own_emit_v(o, ARG(0), argc > 1 ? args + 1 : NULL, argc > 1 ? argc - 1 : 0);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_bool(had);
  }
  case M_LISTENER_COUNT: {
    ScrStr *name = to_str(ARG(0));
    if (name == NULL) return NULL;
    double n = argc > 1 && args[1]->kind == SCR_DYN_FUNC
                   ? scr_emitter_listener_count_fn(o->ee, name, scr_dyn_fn_clo(args[1]))
                   : scr_emitter_listener_count(o->ee, name);
    scr_str_release(name);
    return scr_dyn_new_num(n);
  }
  case M_LISTENERS: {
    ScrStr *name = to_str(ARG(0));
    if (name == NULL) return NULL;
    ScrDyn *out = scr_emitter_listener_boxes(o->ee, name);
    scr_str_release(name);
    return out;
  }
  case M_EVENT_NAMES: {
    ScrArr *names = scr_emitter_event_names(o->ee);
    ScrDyn *out = scr_dyn_new_arr();
    for (size_t i = 0; i < (size_t)scr_arr_len(names); i++) {
      ScrStr *s = (ScrStr *)scr_arr_get_ref(names, (double)i);
      scr_dyn_arr_push(out, scr_dyn_new_str(s));
      scr_str_release(s);
    }
    scr_arr_release(names);
    return out;
  }
  case M_SET_MAX:
    scr_emitter_release(scr_emitter_set_max_chk(o->ee, ARG(0)));
    if (scr_exc_pending()) return NULL;
    return self_of(self);
  case M_GET_MAX:
    return scr_dyn_new_num(scr_emitter_get_max(o->ee));
  case M_TO_STRING:
    return cstr_dyn("[object Object]");
  case M_HAS_OWN: {
    ScrStr *k = to_str(ARG(0));
    if (k == NULL) return NULL;
    bool has = scr_dyn_obj_get(o->st, k->data, k->len) != NULL;
    scr_str_release(k);
    return scr_dyn_new_bool(has);
  }
  case M_VALUE_OF:
    return self_of(self);
  default:
    break;
  }
  if (scr_exc_pending()) return NULL;
  return undef();
}

/* a member read as a value: the request's method, bound to it */
static ScrDyn *member_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *req = cap(clo, 0);
  ScrDyn *id = cap(clo, 1);
  ScrOwn *o = own_of(req);
  ScrDyn *r = o != NULL ? call_member(o, req, MEMBERS[(int)id->v.num].id, args, argc) : undef();
  scr_dyn_release(req);
  scr_dyn_release(id);
  return r;
}

static ScrDyn *own_invoke(ScrHttpClientReq *c, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                          const char *what) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  ScrDyn *mine = scr_dyn_obj_get(o->st, method, strlen(method));
  if (mine != NULL) {
    if (mine->kind != SCR_DYN_FUNC) {
      scr_http_dynh_not_fn(what);
      return NULL;
    }
    scr_dyn_retain(mine);
    scr_dyn_this_push_dyn(self);
    ScrDyn *r = scr_dyn_call(mine, (ScrDyn **)args, argc, what);
    scr_dyn_this_pop();
    scr_dyn_release(mine);
    return r;
  }
  int i = member_of(method);
  if (i < 0) {
    scr_http_dynh_not_fn(what);
    return NULL;
  }
  scr_http_client_retain(c);
  ScrDyn *r = call_member(o, self, MEMBERS[i].id, args, argc);
  scr_http_client_release(c);
  return r;
}

static const char *const GETTERS[] = { "errored", "closed", "writableFinished", "writableObjectMode", "writableLength",
  "writableHighWaterMark", "writableCorked", "headersSent", "writableEnded", "writableNeedDrain", NULL };

/* req.constructor: one function named ClientRequest for every such request. */
static ScrDyn *ctor_fn = NULL;

static void ctor_teardown(void) {
  scr_dyn_release(ctor_fn);
  ctor_fn = NULL;
}

static ScrDyn *own_ctor(void) {
  if (ctor_fn == NULL) {
    ctor_fn = make_fn(&noop_thunk_call, undef(), NULL, 3, "ClientRequest");
    atexit(&ctor_teardown);
  }
  return scr_dyn_retain(ctor_fn);
}

static ScrDyn *own_get(ScrHttpClientReq *c, const char *key, size_t key_len) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  if (strcmp(key, "path") == 0) return scr_dyn_retain(o->path);
  if (strcmp(key, "socket") == 0 || strcmp(key, "connection") == 0)
    return o->socket ? scr_dyn_retain(o->socket) : scr_dyn_new_null();
  /* Node: only OutgoingMessage.destroy records it, and ClientRequest overrides that */
  if (strcmp(key, "errored") == 0) return scr_dyn_new_null();
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(truthy(o, "_closed"));
  if (strcmp(key, "writableFinished") == 0) return scr_dyn_new_bool(writable_finished(o));
  if (strcmp(key, "writableObjectMode") == 0) return scr_dyn_new_bool(false);
  if (strcmp(key, "writableLength") == 0) return scr_dyn_new_num(writable_length(o));
  if (strcmp(key, "writableHighWaterMark") == 0) return scr_dyn_new_num(OWN_HWM);
  if (strcmp(key, "writableCorked") == 0) return scr_dyn_new_num(o->corked);
  if (strcmp(key, "headersSent") == 0) return scr_dyn_new_bool(truthy(o, "_header"));
  if (strcmp(key, "writableEnded") == 0) return scr_dyn_new_bool(truthy(o, "finished"));
  if (strcmp(key, "writableNeedDrain") == 0)
    return scr_dyn_new_bool(!truthy(o, "destroyed") && !truthy(o, "finished") && o->need_drain);
  if (strcmp(key, "_events") == 0) {
    ScrDyn *box = own_box(o);
    ScrDyn *view = scr_emitter_events_view(box, o->ee);
    scr_dyn_release(box);
    return view;
  }
  if (strcmp(key, "_eventsCount") == 0) return scr_dyn_new_num(scr_emitter_events_count(o->ee));
  if (strcmp(key, "_maxListeners") == 0) {
    ScrDyn *v = scr_emitter_max_value(o->ee);
    return v;
  }
  ScrDyn *v = scr_dyn_obj_get(o->st, key, key_len);
  /* req.res is read off the request, never stored: the response then has one owner (the collector's trace relies on it) */
  if (strcmp(key, "res") == 0 && (v == NULL || v->kind == SCR_DYN_NULL)) {
    ScrHttpReq *res = scr_http_client_response(c);
    if (res != NULL) return scr_dyn_new_handle(res, SCR_DYNH_HTTP_REQ);
  }
  if (v != NULL) return scr_dyn_retain(v);
  if (strcmp(key, "constructor") == 0) return own_ctor();
  int i = member_of(key);
  if (i < 0) return NULL;
  if (o->methods == NULL) o->methods = scr_dyn_new_obj_null_proto();
  ScrDyn *f = scr_dyn_obj_get(o->methods, key, key_len);
  if (f != NULL) return scr_dyn_retain(f);
  f = make_fn(&member_thunk, own_box(o), scr_dyn_new_num(i), MEMBERS[i].arity, MEMBERS[i].name);
  scr_dyn_obj_set(o->methods, key, key_len, scr_dyn_retain(f));
  return f;
}

/* true = written; a TypeError is pending for a getter-only member or an invalid path. */
static bool own_set(ScrHttpClientReq *c, const char *key, size_t key_len, const ScrDyn *value) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  if (strcmp(key, "path") == 0) {
    ScrStr *s = to_str(value);
    if (s == NULL) return true;
    bool bad = false;
    for (size_t i = 0; i < s->len; i++) {
      unsigned char ch = (unsigned char)s->data[i];
      if (ch < 0x21 || ch >= 0xc4) bad = true;
    }
    if (bad) {
      throw_code(SCR_ERR_TYPE, "ERR_UNESCAPED_CHARACTERS", "Request path contains unescaped characters");
    } else {
      scr_dyn_release(o->path);
      o->path = scr_dyn_new_str(s);
    }
    scr_str_release(s);
    return true;
  }
  if (strcmp(key, "socket") == 0 || strcmp(key, "connection") == 0) {
    if (o->socket) scr_dyn_release(o->socket);
    o->socket = nullish(value) ? NULL : scr_dyn_retain((ScrDyn *)value);
    return true;
  }
  for (size_t i = 0; GETTERS[i] != NULL; i++) {
    if (strcmp(key, GETTERS[i]) == 0) {
      char msg[160];
      snprintf(msg, sizeof msg, "Cannot set property %s of #<OutgoingMessage> which has only a getter", key);
      throw_code(SCR_ERR_TYPE, NULL, msg);
      return true;
    }
  }
  if (strcmp(key, "_maxListeners") == 0) {
    if (value->kind == SCR_DYN_NUM) scr_emitter_release(scr_emitter_set_max(o->ee, value->v.num));
    return true;
  }
  if (strcmp(key, "method") == 0) scr_http_client_own_set_method(c, value);
  scr_dyn_obj_set(o->st, key, key_len, scr_dyn_retain((ScrDyn *)value));
  return true;
}

/* ── what the native request calls ────────────────────────────────────── */

static void own_write(ScrHttpClientReq *c, const ScrDyn *chunk) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  if (!write_chunk(o, chunk, NULL, NULL, false) && !scr_exc_pending()) o->need_drain = true;
}

static void own_end_native(ScrHttpClientReq *c, const ScrDyn *chunk) {
  own_end((ScrOwn *)scr_http_client_own(c), chunk, NULL, NULL);
}

/* A statically typed listener as a function the request's emitter can hold. */
typedef struct ScrStatic {
  size_t rc;
  ScrClosure *cb;
  void *fn;
} ScrStatic;

static void *static_retain_v(void *p) {
  ((ScrStatic *)p)->rc++;
  return p;
}

static void static_release_v(void *p) {
  ScrStatic *s = (ScrStatic *)p;
  if (--s->rc == 0) {
    scr_closure_release(s->cb);
    free(s);
  }
}

static const char *const EVENT_NAMES[] = { "response", "error", "close", "timeout", "upgrade", "socket" };

static ScrDyn *static_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrStatic *s = (ScrStatic *)scr_box_get_ref(clo->caps[0]);
  ScrDyn *kind = (ScrDyn *)scr_box_get_ref(clo->caps[1]);
  switch ((int)kind->v.num) {
  case SCR_HTTP_EV_RESPONSE:
    if (argc > 0 && args[0]->kind == SCR_DYN_HANDLE)
      ((ScrHttpRespFn)s->fn)(s->cb, scr_http_req_retain((ScrHttpReq *)args[0]->v.handle.ptr));
    break;
  case SCR_HTTP_EV_ERROR: {
    ScrError *e = argc > 0 && scr_dyn_instanceof_error(args[0]) ? scr_error_from_dyn(args[0])
                                                                 : scr_error_wrap_nonerr(argc > 0 ? args[0] : scr_dyn_undefined());
    if (s->fn == (void *)&scr_child_err_thunk_error) {
      ((void (*)(ScrClosure *, ScrError *))s->cb->fn)(s->cb, scr_error_retain(e));
    } else {
      ((ScrChildErrFn)s->fn)(s->cb, e->message);
    }
    scr_error_release(e);
    break;
  }
  case SCR_HTTP_EV_UPGRADE:
    if (argc > 2 && args[0]->kind == SCR_DYN_HANDLE && args[1]->kind == SCR_DYN_HANDLE && args[2]->kind == SCR_DYN_BYTES)
      ((ScrHttpUpgradeFn)s->fn)(s->cb, scr_http_req_retain((ScrHttpReq *)args[0]->v.handle.ptr),
                                scr_net_sock_retain((ScrNetSocket *)args[1]->v.handle.ptr), scr_bytes_retain(args[2]->v.bytes));
    break;
  case SCR_HTTP_EV_SOCKET:
    if (argc > 0 && args[0]->kind == SCR_DYN_HANDLE)
      ((ScrNetConnFn)s->fn)(s->cb, scr_net_sock_retain((ScrNetSocket *)args[0]->v.handle.ptr));
    break;
  default:
    ((void (*)(ScrClosure *))s->cb->fn)(s->cb);
    break;
  }
  scr_dyn_release(kind);
  static_release_v(s);
  return undef();
}

/* req.on(event, cb) from typed code */
static void own_on(ScrHttpClientReq *c, int event, ScrClosure *cb /*moves*/, void *fn, bool once) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  ScrStatic *s = calloc(1, sizeof *s);
  if (!s) own_oom();
  s->rc = 1;
  s->cb = cb;
  s->fn = fn;
  ScrClosure *clo = scr_closure_new((void *)&static_thunk, 2);
  ScrBox *a = scr_box_new_obj(&static_retain_v, &static_release_v, NULL);
  scr_box_set_ref(a, s);
  clo->caps[0] = a;
  ScrBox *b = scr_box_new_dyn();
  scr_box_set_ref(b, scr_dyn_new_num(event));
  clo->caps[1] = b;
  ScrDyn *f = scr_dyn_new_func(clo, &static_thunk, 1, "()", "");
  own_listen_c(o, EVENT_NAMES[event], f, once);
  if (o->typed_ls == NULL) o->typed_ls = scr_dyn_new_arr();
  scr_dyn_arr_push(o->typed_ls, scr_dyn_new_num(event));
  scr_dyn_arr_push(o->typed_ls, f);
}

/* ── native events ────────────────────────────────────────────────────── */

static void own_response(ScrHttpClientReq *c, ScrHttpReq *res /* +1 */) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  ScrDyn *d = scr_dyn_new_handle(res, SCR_DYNH_HTTP_REQ);
  if (!own_emit(o, "response", &d, 1)) scr_http_req_resume(res); /* nobody to hand it to: Node dumps the body */
  scr_dyn_release(d);
  scr_http_req_release(res);
}

static void own_error(ScrHttpClientReq *c, ScrError *err /*borrowed*/) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  ScrDyn *d = o->error != NULL && !nullish(o->error) ? scr_dyn_retain(o->error) : scr_dyn_from_error(err);
  own_emit(o, "error", &d, 1);
  scr_dyn_release(d);
}

static void own_close(ScrHttpClientReq *c) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  put_bool(o, "destroyed", true);
  put_bool(o, "_closed", true);
  own_emit(o, "close", NULL, 0);
}

static void own_timeout(ScrHttpClientReq *c) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  ScrDyn *cb = field(o->st, "timeoutCb");
  if (cb != NULL && cb->kind == SCR_DYN_FUNC) own_emit(o, "timeout", NULL, 0);
}

static bool own_upgrade(ScrHttpClientReq *c, ScrHttpReq *res, ScrNetSocket *sock, ScrBytes *head) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  ScrStr *name = scr_str_new("upgrade", 7);
  bool listened = scr_emitter_listener_count(o->ee, name) > 0;
  scr_str_release(name);
  if (listened) {
    ScrDyn *args[3] = { scr_dyn_new_handle(res, SCR_DYNH_HTTP_REQ), scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET),
                        scr_dyn_new_bytes_ref(head) };
    args[2]->buffer = true;
    own_emit(o, "upgrade", args, 3);
    for (int i = 0; i < 3; i++) scr_dyn_release(args[i]);
  }
  return listened;
}

/* Node's tickOnSocket listens for the socket's timeout when the request has one or its agent was given one. */
static bool agent_times_out(ScrOwn *o) {
  ScrDyn *agent = field(o->st, "agent");
  if (agent == NULL || agent->kind != SCR_DYN_OBJINST) return false;
  ScrStr *key = scr_str_new("options", 7);
  ScrDyn *options = scr_dyn_objinst_member_get(agent, key);
  scr_str_release(key);
  if (options == NULL) return false;
  const ScrDyn *t = options->kind == SCR_DYN_OBJ ? field(options, "timeout") : NULL;
  bool set = t != NULL && scr_dyn_truthy(t);
  scr_dyn_release(options);
  return set;
}

/* the socket arrived: Node's tickOnSocket up to the 'socket' event */
static void own_socket(ScrHttpClientReq *c, ScrNetSocket *sock) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  if (o->socket) scr_dyn_release(o->socket);
  o->socket = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  o->assigned = true;
  if (truthy(o, "timeout") || agent_times_out(o)) listen_socket_timeout(o);
  ScrDyn *d = scr_dyn_retain(o->socket);
  own_emit(o, "socket", &d, 1);
  scr_dyn_release(d);
  if (!scr_exc_pending() && !truthy(o, "destroyed")) flush(o);
}

/* What the program stored on the request and the listeners it added stay, as
 * in Node: a cycle through them is the collector's. Only the typed listeners
 * go: typed code cannot emit, and their captures are not traced. */
static void own_settle(ScrHttpClientReq *c) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  if (o->typed_ls == NULL) return;
  for (size_t i = 0; i + 1 < o->typed_ls->v.arr.len; i += 2) {
    const char *event = EVENT_NAMES[(int)o->typed_ls->v.arr.items[i]->v.num];
    ScrStr *name = scr_str_new(event, strlen(event));
    scr_emitter_release(scr_emitter_off_dyn(o->ee, name, o->typed_ls->v.arr.items[i + 1]));
    scr_str_release(name);
  }
  ScrDyn *typed = o->typed_ls;
  o->typed_ls = NULL; /* unset before released: own_trace walks it */
  scr_dyn_release(typed);
}

static void own_trace(void *p, void (*visit)(void *, void *), void *ctx) {
  ScrOwn *o = (ScrOwn *)p;
  ScrDyn *const held[] = { o->st, o->methods, o->headers, o->chunks, o->path, o->error, o->unique, o->socket, o->typed_ls };
  for (size_t i = 0; i < sizeof held / sizeof held[0]; i++)
    if (held[i] != NULL) visit(held[i], ctx);
  if (o->ee != NULL) visit(o->ee, ctx);
}

static void own_free(void *p, bool collected) {
  ScrOwn *o = (ScrOwn *)p;
  if (!collected) {
    ScrDyn *const held[] = { o->st, o->methods, o->headers, o->chunks, o->path, o->error, o->unique, o->socket, o->typed_ls };
    for (size_t i = 0; i < sizeof held / sizeof held[0]; i++)
      if (held[i] != NULL) scr_dyn_release(held[i]);
    scr_emitter_release(o->ee);
  }
  free(o);
}

static ScrDyn *own_state(const ScrHttpClientReq *c) { return ((ScrOwn *)scr_http_client_own(c))->st; }

/* Node's parserOnIncomingClient: a response that ends the connection turns the request's shouldKeepAlive off. */
static void own_closes(ScrHttpClientReq *c) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  put_bool(o, "shouldKeepAlive", false);
}

/* Node's responseOnEnd: the socket goes back to the agent when the exchange may be followed by another. */
static bool own_keeps(ScrHttpClientReq *c) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  return o->socket != NULL && truthy(o, "shouldKeepAlive") && (!truthy(o, "destroyed") || scr_http_client_response_complete(c)) &&
         writable_finished(o);
}

/* Node's emitFreeNT, after the request's 'close'. */
static void own_freed(ScrHttpClientReq *c) {
  ScrOwn *o = (ScrOwn *)scr_http_client_own(c);
  ScrDyn *name = cstr_dyn("free");
  ScrDyn *r = scr_dyn_invoke(o->socket, "emit", &name, 1, "socket.emit");
  scr_dyn_release(r);
  scr_dyn_release(name);
}

static void own_unused(ScrHttpClientReq *c, ScrNetSocket *sock) {
  (void)c;
  ScrDyn *s = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  ScrDyn *name = cstr_dyn("free");
  ScrDyn *r = scr_dyn_invoke(s, "emit", &name, 1, "socket.emit");
  scr_dyn_release(r);
  scr_dyn_release(name);
  scr_dyn_release(s);
}

static const ScrHttpOwnOps OWN_OPS = {
  .write = &own_write,
  .end = &own_end_native,
  .on = &own_on,
  .response = &own_response,
  .error = &own_error,
  .close = &own_close,
  .timeout = &own_timeout,
  .upgrade = &own_upgrade,
  .socket = &own_socket,
  .closes = &own_closes,
  .keeps = &own_keeps,
  .freed = &own_freed,
  .unused = &own_unused,
  .settle = &own_settle,
  .invoke = &own_invoke,
  .get = &own_get,
  .set = &own_set,
  .free = &own_free,
  .trace = &own_trace,
  .state = &own_state,
};

/* ── the constructor ──────────────────────────────────────────────────── */

static ScrDyn *opt(const ScrDyn *opts, const char *key) {
  ScrDyn *v = scr_dyn_obj_key_get((ScrDyn *)opts, key, strlen(key));
  return v != NULL ? v : undef();
}

static void copy_opt(ScrOwn *o, const ScrDyn *opts, const char *key) { put(o->st, key, opt(opts, key)); }

/* The rest of Node's ClientRequest constructor, over the options addRequest receives. */
bool scr_http_own_new(ScrHttpClientReq *c, const ScrDyn *opts, const ScrDyn *agent, bool keep, const char *protocol,
                      double default_port /* 0 = none */) {
  ScrOwn *o = calloc(1, sizeof *o);
  if (!o) own_oom();
  o->c = c;
  o->st = scr_dyn_new_obj();
  o->ee = scr_emitter_new();
  scr_http_client_own_install(c, &OWN_OPS, o);

  put(o->st, "outputData", scr_dyn_new_arr());
  put_num(o, "outputSize", 0);
  put_bool(o, "writable", true);
  put_bool(o, "destroyed", false);
  put_bool(o, "_last", !keep);
  put_bool(o, "chunkedEncoding", false);
  put_bool(o, "shouldKeepAlive", keep);
  put_bool(o, "maxRequestsOnConnectionReached", false);
  put_bool(o, "_defaultKeepAlive", true);
  put_bool(o, "useChunkedEncodingByDefault", true);
  put_bool(o, "sendDate", false);
  ScrDyn *sdh = opt(opts, "setDefaultHeaders");
  bool no_defaults = sdh->kind == SCR_DYN_BOOL && !sdh->v.b;
  scr_dyn_release(sdh);
  put_bool(o, "_removedConnection", no_defaults);
  put_bool(o, "_removedContLen", no_defaults);
  put_bool(o, "_removedTE", no_defaults);
  put_bool(o, "strictContentLength", false);
  put(o->st, "_contentLength", scr_dyn_new_null());
  put_bool(o, "_hasBody", true);
  put(o->st, "_trailer", cstr_dyn(""));
  put_bool(o, "finished", false);
  put_bool(o, "_headerSent", false);
  put_bool(o, "_closed", false);
  put(o->st, "_header", scr_dyn_new_null());
  put_num(o, "_keepAliveTimeout", 0);
  put(o->st, "_onPendingData", noop_fn("nop"));
  put(o->st, "agent", scr_dyn_retain((ScrDyn *)agent));
  copy_opt(o, opts, "socketPath");
  ScrDyn *t = opt(opts, "timeout");
  if (t->kind != SCR_DYN_UNDEF) put(o->st, "timeout", scr_dyn_retain(t));
  scr_dyn_release(t);
  ScrDyn *m = opt(opts, "method");
  ScrStr *method = m->kind == SCR_DYN_STR && m->v.str->len > 0 ? ascii_case(m->v.str, 'a', -32) : scr_str_new("GET", 3);
  scr_dyn_release(m);
  put(o->st, "method", scr_dyn_new_str(method));
  copy_opt(o, opts, "maxHeaderSize");
  copy_opt(o, opts, "insecureHTTPParser");
  copy_opt(o, opts, "joinDuplicateHeaders");
  ScrDyn *path = opt(opts, "path");
  o->path = scr_dyn_truthy(path) ? scr_dyn_retain(path) : cstr_dyn("/");
  scr_dyn_release(path);
  ScrDyn *path_check = scr_dyn_retain(o->path);
  bool ok = own_set(c, "path", 4, path_check) && !scr_exc_pending();
  scr_dyn_release(path_check);
  const char *bodyless[] = { "GET", "HEAD", "DELETE", "OPTIONS", "TRACE", "CONNECT" };
  bool chunked_default = true;
  for (size_t i = 0; i < 6; i++)
    if (strcmp(method->data, bodyless[i]) == 0) chunked_default = false;
  scr_str_release(method);
  put_bool(o, "useChunkedEncodingByDefault", chunked_default);
  put_bool(o, "_ended", false);
  put(o->st, "res", scr_dyn_new_null());
  put_bool(o, "aborted", false);
  put(o->st, "timeoutCb", scr_dyn_new_null());
  put_bool(o, "upgradeOrConnect", false);
  put(o->st, "parser", scr_dyn_new_null());
  put(o->st, "maxHeadersCount", scr_dyn_new_null());
  put_bool(o, "reusedSocket", false);
  copy_opt(o, opts, "host");
  ScrDyn *proto = opt(opts, "protocol");
  put(o->st, "protocol", scr_dyn_truthy(proto) ? scr_dyn_retain(proto) : cstr_dyn(protocol));
  scr_dyn_release(proto);

  ScrDyn *uniq = opt(opts, "uniqueHeaders");
  if (uniq->kind == SCR_DYN_ARR) {
    o->unique = scr_dyn_new_obj_null_proto();
    for (size_t i = 0; i < uniq->v.arr.len; i++) {
      if (uniq->v.arr.items[i]->kind != SCR_DYN_STR) continue;
      ScrStr *l = lower(uniq->v.arr.items[i]->v.str);
      scr_dyn_obj_set(o->unique, l->data, l->len, scr_dyn_new_bool(true));
      scr_str_release(l);
    }
  }
  scr_dyn_release(uniq);

  ScrDyn *headers = opt(opts, "headers");
  if (ok && headers->kind != SCR_DYN_ARR) {
    if (headers->kind == SCR_DYN_OBJ) {
      ScrDyn *keys = scr_dyn_obj_keys(headers);
      for (size_t i = 0; ok && keys != NULL && i < keys->v.arr.len; i++) {
        const ScrStr *k = keys->v.arr.items[i]->v.str;
        ScrDyn *v = scr_dyn_obj_key_get(headers, k->data, k->len);
        if (v == NULL) v = undef();
        ok = set_header(o, keys->v.arr.items[i], v);
        scr_dyn_release(v);
      }
      if (keys) scr_dyn_release(keys);
    }
    ScrDyn *set_host = opt(opts, "setHost");
    bool want_host = set_host->kind != SCR_DYN_UNDEF ? scr_dyn_truthy(set_host) : !no_defaults;
    scr_dyn_release(set_host);
    ScrDyn *host = opt(opts, "host");
    if (ok && want_host && scr_dyn_truthy(host) && !has_header_c(o, "host") && host->kind == SCR_DYN_STR) {
      const ScrStr *h = host->v.str;
      ScrHead line = {0};
      const char *colon = memchr(h->data, ':', h->len);
      bool v6 = colon != NULL && memchr(colon + 1, ':', h->len - (size_t)(colon + 1 - h->data)) != NULL && h->data[0] != '[';
      if (v6) head_cstr(&line, "[");
      head_add(&line, h->data, h->len);
      if (v6) head_cstr(&line, "]");
      ScrDyn *port = opt(opts, "port");
      if (scr_dyn_truthy(port)) {
        ScrStr *ps = to_str(port);
        double pn = port->kind == SCR_DYN_NUM ? port->v.num : strtod(ps->data, NULL);
        if (default_port == 0 || pn != default_port) {
          head_cstr(&line, ":");
          head_add(&line, ps->data, ps->len);
        }
        scr_str_release(ps);
      }
      scr_dyn_release(port);
      ok = set_header_c(o, "Host", str_dyn(line.p, line.n));
      free(line.p);
    }
    scr_dyn_release(host);
    ScrDyn *auth = opt(opts, "auth");
    if (ok && scr_dyn_truthy(auth) && !has_header_c(o, "authorization")) {
      ScrStr *a = to_str(auth);
      ScrStr *b64 = scr_str_new("base64", 6);
      ScrStr *utf8 = scr_str_new("utf8", 4);
      ScrBytes *bytes = scr_bytes_from_str(a, utf8);
      scr_str_release(utf8);
      ScrStr *enc = bytes ? scr_bytes_to_str(bytes, b64) : NULL;
      if (enc != NULL) {
        ScrStr *basic = scr_str_new("Basic ", 6);
        ScrStr *value = scr_str_concat(basic, enc);
        ok = set_header_c(o, "Authorization", scr_dyn_new_str(value));
        scr_str_release(value);
        scr_str_release(basic);
        scr_str_release(enc);
      }
      if (bytes) scr_bytes_release(bytes);
      scr_str_release(b64);
      scr_str_release(a);
    }
    scr_dyn_release(auth);
    if (ok && o->headers != NULL && has_header_c(o, "expect")) {
      ScrStr *line = request_line(o);
      ok = line != NULL && store_headers(o, line, NULL);
      if (line) scr_str_release(line);
    }
  } else if (ok) {
    ScrStr *line = request_line(o);
    ok = line != NULL && store_headers(o, line, headers);
    if (line) scr_str_release(line);
  }
  scr_dyn_release(headers);
  return ok && !scr_exc_pending();
}
