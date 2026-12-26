/* Node's built-in `node:sqlite` over the vendored SQLite amalgamation.
 *
 * The whole module lives in the checked-dynamic tree: the compiler maps
 * node:sqlite's classes to `dyn`, and every class, instance, method and
 * value below is an ordinary dyn value. Behaviour follows Node
 * v24.15.0's src/node_sqlite.cc; messages and codes are its own.
 *
 * Linked only into programs that load the module (the gate is the
 * `nodeSqlite.value` libCall). better-sqlite3's units are separate and
 * untouched; both share one copy of SQLite.
 *
 * Objects. An instance is a plain dyn object linked to its class's
 * prototype. Its native state is a hidden own property holding a dyn
 * function whose only capture is the refcounted C struct: no new dyn kind,
 * and the object's release drops the struct.
 *
 * Ownership. A statement, iterator, session or tag store retains its
 * database STRUCT, not the SQLite handle: close() finalizes every
 * statement and session of the database (they then report that they are
 * finalized), releases the program's callbacks and closes the handle. */
#include "scr_runtime.h"
/* The session API's declarations (the engine is built with both). */
#define SQLITE_ENABLE_SESSION 1
#define SQLITE_ENABLE_PREUPDATE_HOOK 1
#include "sqlite3.h"

#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define NS_MAX_SAFE 9007199254740991LL

enum { NS_LIMITS = 11 };
static const char *const ns_limit_names[NS_LIMITS] = {
  "length", "sqlLength", "column", "exprDepth", "compoundSelect", "vdbeOp",
  "functionArg", "attach", "likePatternLength", "variableNumber", "triggerDepth",
};

typedef struct NsStmt NsStmt;
typedef struct NsSession NsSession;

typedef struct NsDb {
  size_t rc;
  sqlite3 *h; /* NULL while closed */
  char *location;
  bool read_only, fkeys, dqs, big_ints, arrays, bare, unknown, defensive;
  bool allow_ext, enable_ext;
  int timeout;
  int limits[NS_LIMITS]; /* -1 = SQLite's own default */
  int busy;              /* depth of SQLite calls that may run program code */
  NsStmt *stmts;
  NsSession *sessions;
  ScrDyn *authorizer; /* owned, NULL when none */
} NsDb;

struct NsStmt {
  size_t rc;
  NsDb *db;           /* retained */
  sqlite3_stmt *h;    /* NULL once finalized */
  NsStmt *next, **prev;
  unsigned long gen;  /* bumped by every reset: live iterators go stale */
  bool big_ints, arrays, bare, unknown;
};

typedef struct NsIter {
  size_t rc;
  NsStmt *st; /* retained */
  unsigned long gen;
  bool done;
} NsIter;

struct NsSession {
  size_t rc;
  NsDb *db; /* retained */
  sqlite3_session *h;
  NsSession *next, **prev;
};

typedef struct NsTagEntry {
  char *sql;
  size_t len;
  NsStmt *st;
} NsTagEntry;

typedef struct NsTags {
  size_t rc;
  NsDb *db; /* retained */
  ScrDyn *db_obj; /* owned: `store.db` */
  NsTagEntry *items; /* most recently used first */
  size_t n, cap, capacity;
} NsTags;

/* ── small dyn helpers ────────────────────────────────────────────────*/

static ScrDyn *ns_undef(void) { return scr_dyn_retain(scr_dyn_undefined()); }

static ScrDyn *ns_cstr(const char *s) {
  ScrStr *t = scr_str_new(s, strlen(s));
  ScrDyn *d = scr_dyn_new_str(t);
  scr_str_release(t);
  return d;
}

static bool ns_utf8_ok(const unsigned char *s, size_t n) {
  size_t i = 0;
  while (i < n) {
    unsigned char c = s[i];
    size_t k;
    uint32_t cp, min;
    if (c < 0x80) { i++; continue; }
    if ((c & 0xe0) == 0xc0) { k = 1; cp = c & 0x1fu; min = 0x80; }
    else if ((c & 0xf0) == 0xe0) { k = 2; cp = c & 0x0fu; min = 0x800; }
    else if ((c & 0xf8) == 0xf0) { k = 3; cp = c & 0x07u; min = 0x10000; }
    else return false;
    if (n - i <= k) return false;
    for (size_t j = 1; j <= k; j++) {
      if ((s[i + j] & 0xc0) != 0x80) return false;
      cp = (cp << 6) | (s[i + j] & 0x3fu);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return false;
    i += k + 1;
  }
  return true;
}

/* A C string from SQLite as a JS string (V8 replaces malformed UTF-8). */
static ScrDyn *ns_text(const char *s) {
  size_t n = strlen(s);
  if (ns_utf8_ok((const unsigned char *)s, n)) {
    ScrStr *t = scr_str_new(s, n);
    ScrDyn *d = scr_dyn_new_str(t);
    scr_str_release(t);
    return d;
  }
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)n);
  memcpy(b->data, s, n);
  ScrStr *enc = scr_str_new("utf8", 4);
  ScrStr *t = scr_bytes_to_str(b, enc);
  scr_str_release(enc);
  scr_bytes_release(b);
  ScrDyn *d = scr_dyn_new_str(t);
  scr_str_release(t);
  return d;
}

static ScrDyn *ns_text_or_null(const char *s) { return s == NULL ? scr_dyn_new_null() : ns_text(s); }

/* Takes the caller's +1 on v. */
static void ns_set(ScrDyn *o, const char *k, ScrDyn *v) { scr_dyn_obj_set(o, k, strlen(k), v); }

static const ScrDyn *ns_arg(ScrDyn *const *args, size_t argc, size_t i) {
  return i < argc && args[i] != NULL ? args[i] : scr_dyn_undefined();
}

static bool ns_is_object(const ScrDyn *v) {
  return v->kind == SCR_DYN_FUNC || (v->kind != SCR_DYN_NULL && scr_dyn_typeof_is_object(v));
}

/* [[Get]] of a property of an object value, +1; NULL with the exception pending. */
static ScrDyn *ns_get(const ScrDyn *o, const char *key) {
  if (o->kind == SCR_DYN_OBJ) return scr_dyn_obj_key_get((ScrDyn *)o, key, strlen(key));
  if (o->kind == SCR_DYN_OBJINST) {
    ScrStr *k = scr_str_new(key, strlen(key));
    ScrDyn *r = scr_dyn_objinst_member_get((ScrDyn *)o, k);
    scr_str_release(k);
    return r;
  }
  return ns_undef();
}

/* ── throwing ─────────────────────────────────────────────────────────*/

static void ns_throw(int kind, const char *code, const char *msg) {
  scr_throw_error_msg_code(kind, msg, strlen(msg), code);
}

static void ns_type(const char *msg) { ns_throw(SCR_ERR_TYPE, "ERR_INVALID_ARG_TYPE", msg); }

static void ns_type_f(const char *fmt, const char *what) {
  char buf[256];
  snprintf(buf, sizeof buf, fmt, what);
  ns_type(buf);
}

static void ns_state(const char *msg) { ns_throw(SCR_ERR_ERROR, "ERR_INVALID_STATE", msg); }

/* ERR_SQLITE_ERROR with errcode/errstr, as a value or thrown. */
static ScrError *ns_sqlite_error(const char *message, int errcode, bool with_code) {
  ScrStr *m = scr_str_new(message, strlen(message));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  scr_error_set_code(e, "ERR_SQLITE_ERROR");
  if (with_code) {
    const char *es = sqlite3_errstr(errcode);
    ScrStr *k = scr_str_new("errcode", 7);
    ScrDyn *v = scr_dyn_new_num((double)errcode);
    scr_error_prop_set(e, k, v);
    scr_dyn_release(v);
    scr_str_release(k);
    k = scr_str_new("errstr", 6);
    v = ns_cstr(es);
    scr_error_prop_set(e, k, v);
    scr_dyn_release(v);
    scr_str_release(k);
  }
  return e;
}

static void ns_raise(ScrError *e) {
  scr_throw_obj(e, scr_error_retain_v, scr_error_release_v, scr_error_trace_arg());
}

/* The connection's last error — unless a program callback already threw:
 * its exception is the one that propagates. */
static void ns_throw_db(sqlite3 *h) {
  if (scr_exc_pending()) return;
  ns_raise(ns_sqlite_error(sqlite3_errmsg(h), sqlite3_extended_errcode(h), true));
}

static void ns_throw_code(int errcode) {
  if (scr_exc_pending()) return;
  ns_raise(ns_sqlite_error(sqlite3_errstr(errcode), errcode, true));
}

/* ── lifetimes ────────────────────────────────────────────────────────*/

static void *ns_db_retain(void *p) { ((NsDb *)p)->rc++; return p; }

static void ns_stmt_unlink(NsStmt *s) {
  if (s->prev == NULL) return;
  *s->prev = s->next;
  if (s->next != NULL) s->next->prev = s->prev;
  s->next = NULL;
  s->prev = NULL;
}

static void ns_stmt_finalize(NsStmt *s) {
  ns_stmt_unlink(s);
  if (s->h != NULL) {
    sqlite3_finalize(s->h);
    s->h = NULL;
  }
}

static void ns_session_delete(NsSession *s) {
  if (s->prev != NULL) {
    *s->prev = s->next;
    if (s->next != NULL) s->next->prev = s->prev;
    s->next = NULL;
    s->prev = NULL;
  }
  if (s->h != NULL) {
    sqlite3session_delete(s->h);
    s->h = NULL;
  }
}

/* Finalizes everything that hangs off the handle and closes it. Answers
 * sqlite3_close_v2's code. */
static int ns_db_shutdown(NsDb *d) {
  while (d->stmts != NULL) ns_stmt_finalize(d->stmts);
  while (d->sessions != NULL) ns_session_delete(d->sessions);
  int r = sqlite3_close_v2(d->h); /* runs the functions' destructors */
  if (r == SQLITE_OK) d->h = NULL;
  ScrDyn *a = d->authorizer;
  d->authorizer = NULL;
  if (a != NULL) scr_dyn_release(a);
  return r;
}

static void ns_db_release(void *p) {
  NsDb *d = (NsDb *)p;
  if (d == NULL || --d->rc != 0) return;
  if (d->h != NULL) ns_db_shutdown(d);
  free(d->location);
  free(d);
}

static void *ns_stmt_retain(void *p) { ((NsStmt *)p)->rc++; return p; }
static void ns_stmt_release(void *p) {
  NsStmt *s = (NsStmt *)p;
  if (s == NULL || --s->rc != 0) return;
  ns_stmt_finalize(s);
  ns_db_release(s->db);
  free(s);
}

static void *ns_iter_retain(void *p) { ((NsIter *)p)->rc++; return p; }
static void ns_iter_release(void *p) {
  NsIter *it = (NsIter *)p;
  if (it == NULL || --it->rc != 0) return;
  ns_stmt_release(it->st);
  free(it);
}

static void *ns_session_retain(void *p) { ((NsSession *)p)->rc++; return p; }
static void ns_session_release(void *p) {
  NsSession *s = (NsSession *)p;
  if (s == NULL || --s->rc != 0) return;
  ns_session_delete(s);
  ns_db_release(s->db);
  free(s);
}

static void *ns_tags_retain(void *p) { ((NsTags *)p)->rc++; return p; }
static void ns_tags_clear(NsTags *t) {
  for (size_t i = 0; i < t->n; i++) {
    free(t->items[i].sql);
    ns_stmt_release(t->items[i].st);
  }
  t->n = 0;
}
static void ns_tags_release(void *p) {
  NsTags *t = (NsTags *)p;
  if (t == NULL || --t->rc != 0) return;
  ns_tags_clear(t);
  free(t->items);
  if (t->db_obj != NULL) scr_dyn_release(t->db_obj);
  ns_db_release(t->db);
  free(t);
}

static void *ns_alloc(size_t n) {
  void *p = calloc(1, n);
  if (p == NULL) scr_trap("scriptc: out of memory in node:sqlite\n");
  return p;
}

/* ── native state on an object ────────────────────────────────────────
 * The key starts with NUL so no program property can collide with it. */
#define NS_KEY_DB "\0nsdb"
#define NS_KEY_STMT "\0nsst"
#define NS_KEY_ITER "\0nsit"
#define NS_KEY_SESSION "\0nsse"
#define NS_KEY_TAGS "\0nsts"
#define NS_KEYLEN 5

static ScrDyn *ns_carrier_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo; (void)args; (void)argc;
  return ns_undef();
}

/* Moves the caller's +1 on `p` into a new hidden property of `obj`. */
static void ns_attach(ScrDyn *obj, const char *key, void *p, void *(*retain)(void *), void (*release)(void *)) {
  ScrClosure *clo = scr_closure_new((void *)&ns_carrier_thunk, 1);
  ScrBox *b = scr_box_new_obj_rt(retain, release, NULL);
  scr_box_set_ref(b, p);
  clo->caps[0] = b;
  ScrDyn *f = scr_dyn_new_func(clo, &ns_carrier_thunk, 0, "()", "");
  scr_dyn_obj_define_hidden_data(obj, key, NS_KEYLEN, f, false, false);
  scr_dyn_release(f);
}

/* The struct behind `obj`, BORROWED (the object keeps it alive), or NULL. */
static void *ns_state_of(const ScrDyn *obj, const char *key) {
  if (obj == NULL || obj->kind != SCR_DYN_OBJ) return NULL;
  const ScrDyn *f = scr_dyn_obj_own_data(obj, key, NS_KEYLEN);
  if (f == NULL || f->kind != SCR_DYN_FUNC) return NULL;
  void *p;
  memcpy(&p, &scr_dyn_fn_clo(f)->caps[0]->slot, sizeof p);
  return p;
}

/* `this` of a method, with its native struct. The +1 on *self is the
 * caller's to release; NULL means the TypeError is pending. */
static void *ns_this(ScrDyn **self, const char *key) {
  *self = scr_dyn_this_get();
  void *p = ns_state_of(*self, key);
  if (p == NULL) {
    scr_dyn_release(*self);
    *self = NULL;
    static const char m[] = "Illegal invocation";
    scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
  }
  return p;
}

/* Declares a method `name(args...)` of native class state `T`: `self` is
 * the receiver (borrowed for the body), `s` its struct. */
#define NS_METHOD(fn, T, key)                                                   \
  static ScrDyn *fn##_body(T *s, ScrDyn *self, ScrDyn *const *args, size_t argc); \
  static ScrDyn *fn(ScrClosure *clo, ScrDyn *const *args, size_t argc) {        \
    (void)clo;                                                                  \
    ScrDyn *self;                                                               \
    T *s = (T *)ns_this(&self, key);                                            \
    if (s == NULL) return NULL;                                                 \
    ScrDyn *r = fn##_body(s, self, args, argc);                                 \
    scr_dyn_release(self);                                                      \
    return r;                                                                   \
  }                                                                             \
  static ScrDyn *fn##_body(T *s, ScrDyn *self, ScrDyn *const *args, size_t argc)

#define NS_OPEN_DB(d)                        \
  do {                                       \
    if ((d)->h == NULL) {                    \
      ns_state("database is not open");      \
      return NULL;                           \
    }                                        \
  } while (0)

#define NS_LIVE_STMT(s)                             \
  do {                                              \
    if ((s)->h == NULL) {                           \
      ns_state("statement has been finalized");     \
      return NULL;                                  \
    }                                               \
  } while (0)

/* ── classes and prototypes (process singletons) ──────────────────────*/

enum {
  NS_P_DB, NS_P_STMT, NS_P_SESSION, NS_P_TAGS, NS_P_ITER, NS_P_ITERPROTO, NS_P_HELPER,
  NS_C_DB, NS_C_STMT, NS_C_SESSION, NS_C_BACKUP,
  NS_EXPORTS, NS_NAMESPACE, NS_CONSTANTS,
  NS_G_ISOPEN, NS_G_ISTX, NS_G_LIMITS, NS_G_SOURCESQL, NS_G_EXPANDEDSQL,
  NS_G_CAPACITY, NS_G_TAGDB, NS_G_SIZE,
  NS_SINGLETONS
};
static ScrDyn *ns_one[NS_SINGLETONS];
static bool ns_booted;

static void ns_teardown(void) {
  for (int i = 0; i < NS_SINGLETONS; i++) {
    ScrDyn *d = ns_one[i];
    ns_one[i] = NULL;
    if (d != NULL) scr_dyn_release(d);
  }
  ns_booted = false;
}

static ScrDyn *ns_fn(const char *name, ScrDynThunk thunk, uint32_t arity) {
  return scr_dyn_new_func(scr_closure_new((void *)thunk, 0), thunk, arity, "()", name);
}

static void ns_method(ScrDyn *proto, const char *name, ScrDynThunk thunk) {
  ScrDyn *f = ns_fn(name, thunk, 0);
  scr_dyn_obj_define_hidden_data(proto, name, strlen(name), f, true, true);
  scr_dyn_release(f);
}

static void ns_accessor(ScrDyn *obj, const char *name, int getter) {
  scr_dyn_obj_define_accessor(obj, name, strlen(name), ns_one[getter], scr_dyn_undefined(), false, true);
}

static void ns_symbol_prop(ScrDyn *o, const char *wellknown, const char *registry, ScrDyn *v /*moves*/) {
  const char *text = wellknown != NULL ? wellknown : registry;
  ScrStr *n = scr_str_new(text, strlen(text));
  ScrSym *k = wellknown != NULL ? scr_sym_wellknown(n) : scr_sym_for(n);
  scr_str_release(n);
  scr_dyn_sym_set(o, k, v);
  scr_dyn_release(v);
  scr_sym_release(k);
}

/* ── JS value → SQLite ────────────────────────────────────────────────*/

static void ns_str_unref(void *data) { scr_str_release((ScrStr *)((char *)data - offsetof(ScrStr, data))); }

static bool ns_big_to_i64(const ScrBigInt *b, sqlite3_int64 *out) {
  sqlite3_int64 v = (sqlite3_int64)scr_big_low_u64(b);
  char buf[32];
  int n = snprintf(buf, sizeof buf, "%lld", (long long)v);
  ScrBigInt *back = scr_big_parse(buf, (size_t)n);
  bool ok = scr_big_eq(back, b);
  scr_big_release(back);
  if (ok) *out = v;
  return ok;
}

static ScrDyn *ns_big(sqlite3_int64 v) {
  char buf[32];
  int n = snprintf(buf, sizeof buf, "%lld", (long long)v);
  ScrBigInt *b = scr_big_parse(buf, (size_t)n);
  ScrDyn *d = scr_dyn_from_big(b);
  scr_big_release(b);
  return d;
}

static bool ns_bind_value(NsStmt *s, const ScrDyn *v, int index) {
  int r;
  switch (v->kind) {
    case SCR_DYN_NUM:
      r = sqlite3_bind_double(s->h, index, v->v.num);
      break;
    case SCR_DYN_STR: {
      /* The bound text is the program's immutable string, retained until
       * SQLite drops the binding: no copy. */
      ScrStr *t = scr_str_retain(v->v.str);
      r = sqlite3_bind_text64(s->h, index, t->data, (sqlite3_uint64)t->len, ns_str_unref, SQLITE_UTF8);
      break;
    }
    case SCR_DYN_NULL:
      r = sqlite3_bind_null(s->h, index);
      break;
    case SCR_DYN_BYTES:
    case SCR_DYN_ARRBUF: {
      /* ArrayBufferView only: a bare ArrayBuffer is not one. */
      if (v->kind == SCR_DYN_ARRBUF) goto invalid;
      ScrBytes *b = v->v.bytes;
      size_t n = scr_bytes_byte_len(b);
      r = sqlite3_bind_blob64(s->h, index, n == 0 ? (const void *)"" : (const void *)b->data,
                              (sqlite3_uint64)n, SQLITE_TRANSIENT);
      break;
    }
    case SCR_DYN_BIG: {
      sqlite3_int64 i64;
      ScrBigInt *b = scr_dyn_big_of(v);
      if (!ns_big_to_i64(b, &i64)) {
        ns_throw(SCR_ERR_TYPE, "ERR_INVALID_ARG_VALUE", "BigInt value is too large to bind.");
        return false;
      }
      r = sqlite3_bind_int64(s->h, index, i64);
      break;
    }
    default:
    invalid: {
      char buf[96];
      snprintf(buf, sizeof buf, "Provided value cannot be bound to SQLite parameter %d.", index);
      ns_type(buf);
      return false;
    }
  }
  if (r != SQLITE_OK) {
    ns_throw_db(s->db->h);
    return false;
  }
  return true;
}

/* The full name of the parameter a bare `key` stands for, or 0. Sets
 * *bad when two parameters share the bare name. */
static int ns_bare_index(NsStmt *s, const char *key, size_t klen, bool *bad) {
  int n = sqlite3_bind_parameter_count(s->h), found = 0;
  const char *first = NULL;
  for (int i = 1; i <= n; i++) {
    const char *name = sqlite3_bind_parameter_name(s->h, i);
    if (name == NULL || strlen(name + 1) != klen || memcmp(name + 1, key, klen) != 0) continue;
    if (first == NULL) { first = name; found = i; }
    else if (strcmp(first, name) != 0) {
      char buf[512];
      snprintf(buf, sizeof buf,
               "Cannot create bare named parameter '%.100s' because of conflicting names '%.100s' and '%.100s'.",
               name + 1, first, name);
      ns_state(buf);
      *bad = true;
      return 0;
    }
  }
  return found;
}

/* Node checks every parameter pair for a bare-name conflict the first time
 * a named object is bound, whether or not the object uses the name. */
static bool ns_bare_check(NsStmt *s) {
  int n = sqlite3_bind_parameter_count(s->h);
  for (int i = 1; i <= n; i++) {
    const char *name = sqlite3_bind_parameter_name(s->h, i);
    if (name == NULL) continue;
    bool bad = false;
    ns_bare_index(s, name + 1, strlen(name + 1), &bad);
    if (bad) return false;
  }
  return true;
}

static bool ns_bind_named(NsStmt *s, const ScrDyn *obj) {
  ScrDyn *keys = scr_dyn_obj_keys(obj);
  if (keys == NULL) return false;
  bool ok = true;
  if (s->bare && !ns_bare_check(s)) ok = false;
  for (size_t j = 0; ok && j < keys->v.arr.len; j++) {
    const ScrStr *key = keys->v.arr.items[j]->v.str;
    int r = sqlite3_bind_parameter_index(s->h, key->data);
    if (r == 0 && s->bare) {
      bool bad = false;
      r = ns_bare_index(s, key->data, key->len, &bad);
      if (bad) { ok = false; break; }
    }
    if (r == 0) {
      if (s->unknown) continue;
      char buf[320];
      snprintf(buf, sizeof buf, "Unknown named parameter '%.256s'", key->data);
      ns_state(buf);
      ok = false;
      break;
    }
    ScrDyn *v = ns_get(obj, key->data);
    if (v == NULL) { ok = false; break; }
    ok = ns_bind_value(s, v, r);
    scr_dyn_release(v);
  }
  scr_dyn_release(keys);
  return ok;
}

static bool ns_bind(NsStmt *s, ScrDyn *const *args, size_t argc) {
  if (sqlite3_clear_bindings(s->h) != SQLITE_OK) {
    ns_throw_db(s->db->h);
    return false;
  }
  int anon = 1;
  size_t i = 0;
  if (argc > 0) {
    const ScrDyn *a = args[0];
    if (ns_is_object(a) && a->kind != SCR_DYN_BYTES) {
      if (!ns_bind_named(s, a)) return false;
      i = 1;
    }
  }
  for (; i < argc; i++) {
    for (;;) {
      const char *p = sqlite3_bind_parameter_name(s->h, anon);
      if (p == NULL || p[0] == '?') break;
      anon++;
    }
    if (!ns_bind_value(s, args[i], anon)) return false;
    anon++;
  }
  return true;
}

/* ── SQLite → JS value ────────────────────────────────────────────────*/

static ScrDyn *ns_int(sqlite3_int64 v, bool big) {
  if (big) return ns_big(v);
  if (v >= -NS_MAX_SAFE && v <= NS_MAX_SAFE) return scr_dyn_new_num((double)v);
  char buf[128];
  snprintf(buf, sizeof buf, "Value is too large to be represented as a JavaScript number: %lld", (long long)v);
  ns_throw(SCR_ERR_RANGE, "ERR_OUT_OF_RANGE", buf);
  return NULL;
}

static ScrDyn *ns_blob(const void *p, int n) {
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)(n < 0 ? 0 : n));
  if (b == NULL) return NULL;
  if (n > 0 && p != NULL) memcpy(b->data, p, (size_t)n);
  scr_bytes_stamp_plain(b); /* Node: a Uint8Array, never a Buffer */
  ScrDyn *d = scr_dyn_new_bytes_ref(b);
  scr_bytes_release(b);
  return d;
}

static ScrDyn *ns_column(sqlite3_stmt *h, int i, bool big) {
  switch (sqlite3_column_type(h, i)) {
    case SQLITE_INTEGER:
      return ns_int(sqlite3_column_int64(h, i), big);
    case SQLITE_FLOAT:
      return scr_dyn_new_num(sqlite3_column_double(h, i));
    case SQLITE_TEXT:
      return ns_text((const char *)sqlite3_column_text(h, i));
    case SQLITE_BLOB: {
      const void *p = sqlite3_column_blob(h, i);
      return ns_blob(p, sqlite3_column_bytes(h, i));
    }
    default:
      return scr_dyn_new_null();
  }
}

static ScrDyn *ns_value(sqlite3_value *v, bool big) {
  switch (sqlite3_value_type(v)) {
    case SQLITE_INTEGER:
      return ns_int(sqlite3_value_int64(v), big);
    case SQLITE_FLOAT:
      return scr_dyn_new_num(sqlite3_value_double(v));
    case SQLITE_TEXT:
      return ns_text((const char *)sqlite3_value_text(v));
    case SQLITE_BLOB: {
      const void *p = sqlite3_value_blob(v);
      return ns_blob(p, sqlite3_value_bytes(v));
    }
    default:
      return scr_dyn_new_null();
  }
}

static ScrDyn *ns_row(sqlite3_stmt *h, bool big, bool arrays) {
  int n = sqlite3_column_count(h);
  ScrDyn *row = arrays ? scr_dyn_new_arr() : scr_dyn_new_obj_null_proto();
  for (int i = 0; i < n; i++) {
    ScrDyn *v = ns_column(h, i, big);
    if (v == NULL) {
      scr_dyn_release(row);
      return NULL;
    }
    if (arrays) {
      scr_dyn_arr_push(row, v);
      continue;
    }
    const char *name = sqlite3_column_name(h, i);
    if (name == NULL) {
      char buf[64];
      snprintf(buf, sizeof buf, "Cannot get name of column %d", i);
      scr_dyn_release(v);
      scr_dyn_release(row);
      ns_state(buf);
      return NULL;
    }
    scr_dyn_obj_set(row, name, strlen(name), v);
  }
  return row;
}

/* ── executing a prepared statement ───────────────────────────────────*/

/* SQLite calls that can run program code keep the database `busy`, so the
 * program cannot close it from under them. */
static int ns_step(NsStmt *s) {
  s->db->busy++;
  int r = sqlite3_step(s->h);
  s->db->busy--;
  return r;
}

static int ns_reset(NsStmt *s) {
  s->db->busy++;
  int r = sqlite3_reset(s->h);
  s->db->busy--;
  return r;
}

/* The reset every run/get/all/iterate starts with. */
static bool ns_restart(NsStmt *s) {
  s->gen++;
  if (ns_reset(s) != SQLITE_OK) {
    ns_throw_db(s->db->h);
    return false;
  }
  return true;
}

static ScrDyn *ns_do_run(NsStmt *s) {
  sqlite3 *h = s->db->h;
  ns_step(s);
  if (ns_reset(s) != SQLITE_OK) {
    ns_throw_db(h);
    return NULL;
  }
  if (scr_exc_pending()) return NULL;
  sqlite3_int64 id = sqlite3_last_insert_rowid(h);
  sqlite3_int64 changes = sqlite3_changes64(h);
  ScrDyn *info = scr_dyn_new_obj();
  ns_set(info, "changes", s->big_ints ? ns_big(changes) : scr_dyn_new_num((double)changes));
  ns_set(info, "lastInsertRowid", s->big_ints ? ns_big(id) : scr_dyn_new_num((double)id));
  return info;
}

static ScrDyn *ns_do_get(NsStmt *s) {
  ScrDyn *out = NULL;
  int r = ns_step(s);
  if (scr_exc_pending()) {
  } else if (r == SQLITE_DONE) {
    out = ns_undef();
  } else if (r != SQLITE_ROW) {
    ns_throw_db(s->db->h);
  } else if (sqlite3_column_count(s->h) == 0) {
    out = ns_undef();
  } else {
    out = ns_row(s->h, s->big_ints, s->arrays);
  }
  ns_reset(s);
  return out;
}

static ScrDyn *ns_do_all(NsStmt *s) {
  ScrDyn *rows = scr_dyn_new_arr();
  int r;
  while ((r = ns_step(s)) == SQLITE_ROW && !scr_exc_pending()) {
    ScrDyn *row = ns_row(s->h, s->big_ints, s->arrays);
    if (row == NULL) {
      scr_dyn_release(rows);
      ns_reset(s);
      return NULL;
    }
    scr_dyn_arr_push(rows, row);
  }
  if (r != SQLITE_DONE || scr_exc_pending()) {
    ns_throw_db(s->db->h);
    scr_dyn_release(rows);
    ns_reset(s);
    return NULL;
  }
  ns_reset(s);
  return rows;
}

NS_METHOD(ns_stmt_run, NsStmt, NS_KEY_STMT) {
  (void)self;
  NS_LIVE_STMT(s);
  if (!ns_restart(s) || !ns_bind(s, args, argc)) return NULL;
  return ns_do_run(s);
}

NS_METHOD(ns_stmt_get, NsStmt, NS_KEY_STMT) {
  (void)self;
  NS_LIVE_STMT(s);
  if (!ns_restart(s) || !ns_bind(s, args, argc)) return NULL;
  return ns_do_get(s);
}

NS_METHOD(ns_stmt_all, NsStmt, NS_KEY_STMT) {
  (void)self;
  NS_LIVE_STMT(s);
  if (!ns_restart(s) || !ns_bind(s, args, argc)) return NULL;
  return ns_do_all(s);
}

/* ── iteration ────────────────────────────────────────────────────────*/

static ScrDyn *ns_iter_result(bool done, ScrDyn *value /*moves*/) {
  ScrDyn *r = scr_dyn_new_obj_null_proto();
  ns_set(r, "done", scr_dyn_new_bool(done));
  ns_set(r, "value", value);
  return r;
}

static ScrDyn *ns_iter_new(NsStmt *s) {
  NsIter *it = (NsIter *)ns_alloc(sizeof *it);
  it->rc = 1;
  it->st = (NsStmt *)ns_stmt_retain(s);
  it->gen = s->gen;
  ScrDyn *o = scr_dyn_new_obj();
  scr_dyn_obj_set_proto(o, ns_one[NS_P_ITER]);
  ns_attach(o, NS_KEY_ITER, it, ns_iter_retain, ns_iter_release);
  return o;
}

NS_METHOD(ns_stmt_iterate, NsStmt, NS_KEY_STMT) {
  (void)self;
  NS_LIVE_STMT(s);
  if (!ns_restart(s) || !ns_bind(s, args, argc)) return NULL;
  return ns_iter_new(s);
}

NS_METHOD(ns_iter_next, NsIter, NS_KEY_ITER) {
  (void)self; (void)args; (void)argc;
  NsStmt *st = s->st;
  NS_LIVE_STMT(st);
  if (s->done) return ns_iter_result(true, scr_dyn_new_null());
  if (s->gen != st->gen) {
    ns_state("iterator was invalidated");
    return NULL;
  }
  int r = ns_step(st);
  if (scr_exc_pending()) return NULL;
  if (r != SQLITE_ROW) {
    if (r != SQLITE_DONE) {
      ns_throw_db(st->db->h);
      return NULL;
    }
    ns_reset(st);
    return ns_iter_result(true, scr_dyn_new_null());
  }
  ScrDyn *row = ns_row(st->h, st->big_ints, st->arrays);
  if (row == NULL) return NULL;
  return ns_iter_result(false, row);
}

NS_METHOD(ns_iter_return, NsIter, NS_KEY_ITER) {
  (void)self; (void)args; (void)argc;
  NsStmt *st = s->st;
  NS_LIVE_STMT(st);
  ns_reset(st);
  s->done = true;
  return ns_iter_result(true, scr_dyn_new_null());
}

static ScrDyn *ns_return_this(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo; (void)args; (void)argc;
  return scr_dyn_this_get();
}

/* ── the iterator helpers (%Iterator.prototype%) ──────────────────────
 * Node gives the statement iterator the global Iterator prototype, so
 * map/filter/toArray and the rest are part of its surface. */

enum { NS_H_MAP, NS_H_FILTER, NS_H_TAKE, NS_H_DROP, NS_H_FLATMAP, NS_H_ARRAY };

#define NS_KEY_SRC "\0nssr"
#define NS_KEY_FN "\0nsfn"
#define NS_KEY_INNER "\0nsin"
#define NS_KEY_HELP "\0nshp"

typedef struct NsHelp {
  size_t rc;
  int kind;
  double left, count;
  bool done, running;
} NsHelp;

static void *ns_help_retain(void *p) { ((NsHelp *)p)->rc++; return p; }
static void ns_help_release(void *p) {
  NsHelp *h = (NsHelp *)p;
  if (h != NULL && --h->rc == 0) free(h);
}

/* it.next(): true = a value (+1 in *out), false with *out NULL = done;
 * false with a pending exception = failure. */
static bool ns_pull(ScrDyn *it, ScrDyn **out) {
  *out = NULL;
  ScrDyn *r = scr_dyn_invoke(it, "next", NULL, 0, "iterator.next");
  if (r == NULL) return false;
  if (!ns_is_object(r)) {
    static const char m[] = "Iterator result is not an object";
    scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
    scr_dyn_release(r);
    return false;
  }
  ScrDyn *d = ns_get(r, "done");
  bool done = d != NULL && scr_dyn_truthy(d);
  if (d != NULL) scr_dyn_release(d);
  if (d == NULL || done) {
    scr_dyn_release(r);
    return false;
  }
  *out = ns_get(r, "value");
  scr_dyn_release(r);
  return *out != NULL;
}

static void ns_close_iter(ScrDyn *it) {
  ScrDyn *f = ns_get(it, "return");
  if (f == NULL) return;
  bool has = f->kind == SCR_DYN_FUNC;
  scr_dyn_release(f);
  if (!has) return;
  ScrDyn *r = scr_dyn_invoke(it, "return", NULL, 0, "iterator.return");
  if (r != NULL) scr_dyn_release(r);
}

/* Closes the source after a failure, keeping the first exception. */
static void ns_abort_iter(ScrDyn *it) {
  ScrCaught *c = scr_exc_pending() ? scr_exc_take() : NULL;
  ns_close_iter(it);
  if (c != NULL) {
    if (scr_exc_pending()) scr_exc_clear();
    scr_rethrow(c);
    scr_caught_release(c);
  }
}

static ScrDyn *ns_callback(const ScrDyn *fn, ScrDyn *a, ScrDyn *b, ScrDyn *c, size_t n) {
  ScrDyn *argv[3] = { a, b, c };
  scr_dyn_this_push(NULL, SCR_DYNH_COUNT);
  ScrDyn *r = scr_dyn_call(fn, argv, n, "function");
  scr_dyn_this_pop();
  return r;
}

static bool ns_need_fn(ScrDyn *const *args, size_t argc) {
  const ScrDyn *f = ns_arg(args, argc, 0);
  if (f->kind == SCR_DYN_FUNC) return true;
  static const char m[] = "argument is not a function";
  scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
  return false;
}

static ScrDyn *ns_helper_new(int kind, ScrDyn *const *args, size_t argc) {
  double limit = 0;
  if (kind == NS_H_TAKE || kind == NS_H_DROP) {
    limit = scr_dyn_to_number(ns_arg(args, argc, 0));
    if (scr_exc_pending()) return NULL;
    if (limit != limit) {
      static const char m[] = "NaN must be positive";
      scr_throw_error_msg(SCR_ERR_RANGE, m, sizeof m - 1);
      return NULL;
    }
    limit = trunc(limit);
    if (limit < 0) {
      static const char m[] = "-1 must be positive";
      scr_throw_error_msg(SCR_ERR_RANGE, m, sizeof m - 1);
      return NULL;
    }
  } else if (!ns_need_fn(args, argc)) {
    return NULL;
  }
  NsHelp *h = (NsHelp *)ns_alloc(sizeof *h);
  h->rc = 1;
  h->kind = kind;
  h->left = limit;
  ScrDyn *o = scr_dyn_new_obj();
  scr_dyn_obj_set_proto(o, ns_one[NS_P_HELPER]);
  ns_attach(o, NS_KEY_HELP, h, ns_help_retain, ns_help_release);
  ScrDyn *self = scr_dyn_this_get();
  scr_dyn_obj_define_hidden_data(o, NS_KEY_SRC, NS_KEYLEN, self, true, true);
  scr_dyn_release(self);
  if (argc > 0) scr_dyn_obj_define_hidden_data(o, NS_KEY_FN, NS_KEYLEN, (ScrDyn *)args[0], true, true);
  return o;
}

#define NS_LAZY(fn, kind)                                                   \
  static ScrDyn *fn(ScrClosure *clo, ScrDyn *const *args, size_t argc) {    \
    (void)clo;                                                              \
    return ns_helper_new(kind, args, argc);                                 \
  }
NS_LAZY(ns_it_map, NS_H_MAP)
NS_LAZY(ns_it_filter, NS_H_FILTER)
NS_LAZY(ns_it_take, NS_H_TAKE)
NS_LAZY(ns_it_drop, NS_H_DROP)
NS_LAZY(ns_it_flatmap, NS_H_FLATMAP)

/* GetIteratorFlattenable for flatMap's result (+1), NULL with the error. */
static ScrDyn *ns_flat_iter(ScrDyn *r) {
  if (r->kind == SCR_DYN_ARR) {
    NsHelp *h = (NsHelp *)ns_alloc(sizeof *h);
    h->rc = 1;
    h->kind = NS_H_ARRAY;
    ScrDyn *o = scr_dyn_new_obj();
    scr_dyn_obj_set_proto(o, ns_one[NS_P_HELPER]);
    ns_attach(o, NS_KEY_HELP, h, ns_help_retain, ns_help_release);
    scr_dyn_obj_define_hidden_data(o, NS_KEY_SRC, NS_KEYLEN, r, true, true);
    return o;
  }
  if (!ns_is_object(r)) {
    static const char m[] = "flatMap's mapper must return an iterable or iterator object";
    scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
    return NULL;
  }
  ScrStr *n = scr_str_new("iterator", 8);
  ScrSym *k = scr_sym_wellknown(n);
  scr_str_release(n);
  ScrDyn *m = scr_dyn_sym_get(r, k);
  scr_sym_release(k);
  if (m == NULL) return NULL;
  if (m->kind != SCR_DYN_FUNC) {
    scr_dyn_release(m);
    return scr_dyn_retain(r);
  }
  scr_dyn_this_push_dyn(r);
  ScrDyn *it = scr_dyn_call(m, NULL, 0, "[Symbol.iterator]");
  scr_dyn_this_pop();
  scr_dyn_release(m);
  return it;
}

NS_METHOD(ns_help_next, NsHelp, NS_KEY_HELP) {
  (void)args; (void)argc;
  if (s->done) return ns_iter_result(true, ns_undef());
  if (s->running) {
    static const char m[] = "Generator is already running";
    scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
    return NULL;
  }
  ScrDyn *src = scr_dyn_retain(scr_dyn_obj_own_data(self, NS_KEY_SRC, NS_KEYLEN));
  ScrDyn *fn = (ScrDyn *)scr_dyn_obj_own_data(self, NS_KEY_FN, NS_KEYLEN);
  if (fn != NULL) scr_dyn_retain(fn);
  ScrDyn *out = NULL, *v = NULL;
  s->running = true;
  for (;;) {
    if (s->kind == NS_H_ARRAY) {
      if (s->count < (double)src->v.arr.len) {
        out = ns_iter_result(false, scr_dyn_retain(src->v.arr.items[(size_t)s->count]));
        s->count += 1;
      } else {
        s->done = true;
        out = ns_iter_result(true, ns_undef());
      }
      break;
    }
    if (s->kind == NS_H_FLATMAP) {
      ScrDyn *inner = (ScrDyn *)scr_dyn_obj_own_data(self, NS_KEY_INNER, NS_KEYLEN);
      if (inner != NULL && inner->kind != SCR_DYN_UNDEF) {
        scr_dyn_retain(inner);
        if (ns_pull(inner, &v)) {
          scr_dyn_release(inner);
          out = ns_iter_result(false, v);
          break;
        }
        scr_dyn_release(inner);
        scr_dyn_obj_define_hidden_data(self, NS_KEY_INNER, NS_KEYLEN, scr_dyn_undefined(), true, true);
        if (scr_exc_pending()) { ns_abort_iter(src); s->done = true; break; }
      }
    }
    if (s->kind == NS_H_TAKE && s->left <= 0) {
      s->done = true;
      ns_close_iter(src);
      if (!scr_exc_pending()) out = ns_iter_result(true, ns_undef());
      break;
    }
    if (!ns_pull(src, &v)) {
      s->done = true;
      if (!scr_exc_pending()) out = ns_iter_result(true, ns_undef());
      break;
    }
    if (s->kind == NS_H_TAKE) {
      s->left -= 1;
      out = ns_iter_result(false, v);
      break;
    }
    if (s->kind == NS_H_DROP) {
      if (s->left > 0) {
        s->left -= 1;
        scr_dyn_release(v);
        continue;
      }
      out = ns_iter_result(false, v);
      break;
    }
    ScrDyn *n = scr_dyn_new_num(s->count);
    s->count += 1;
    ScrDyn *r = ns_callback(fn, v, n, NULL, 2);
    scr_dyn_release(n);
    if (r == NULL) {
      scr_dyn_release(v);
      ns_abort_iter(src);
      s->done = true;
      break;
    }
    if (s->kind == NS_H_MAP) {
      scr_dyn_release(v);
      out = ns_iter_result(false, r);
      break;
    }
    if (s->kind == NS_H_FILTER) {
      bool keep = scr_dyn_truthy(r);
      scr_dyn_release(r);
      if (keep) {
        out = ns_iter_result(false, v);
        break;
      }
      scr_dyn_release(v);
      continue;
    }
    /* flatMap: an iterable or an iterator; a string is not flattened. */
    scr_dyn_release(v);
    ScrDyn *inner = ns_flat_iter(r);
    scr_dyn_release(r);
    if (inner == NULL) {
      ns_abort_iter(src);
      s->done = true;
      break;
    }
    scr_dyn_obj_define_hidden_data(self, NS_KEY_INNER, NS_KEYLEN, inner, true, true);
    scr_dyn_release(inner);
  }
  s->running = false;
  scr_dyn_release(src);
  if (fn != NULL) scr_dyn_release(fn);
  return out;
}

NS_METHOD(ns_help_return, NsHelp, NS_KEY_HELP) {
  (void)args; (void)argc;
  if (!s->done) {
    s->done = true;
    ScrDyn *src = scr_dyn_retain(scr_dyn_obj_own_data(self, NS_KEY_SRC, NS_KEYLEN));
    ns_close_iter(src);
    scr_dyn_release(src);
    if (scr_exc_pending()) return NULL;
  }
  return ns_iter_result(true, ns_undef());
}

enum { NS_E_TOARRAY, NS_E_FOREACH, NS_E_SOME, NS_E_EVERY, NS_E_FIND, NS_E_REDUCE };

static ScrDyn *ns_eager(int kind, ScrDyn *const *args, size_t argc) {
  if (kind != NS_E_TOARRAY && !ns_need_fn(args, argc)) return NULL;
  ScrDyn *src = scr_dyn_this_get();
  ScrDyn *acc = NULL, *v, *out = NULL;
  double i = 0;
  if (kind == NS_E_TOARRAY) acc = scr_dyn_new_arr();
  if (kind == NS_E_REDUCE) {
    if (argc > 1) acc = scr_dyn_retain((ScrDyn *)args[1]);
    else if (ns_pull(src, &acc)) i = 1;
    else {
      if (!scr_exc_pending()) {
        static const char m[] = "Reduce of empty iterator with no initial value";
        scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
      }
      scr_dyn_release(src);
      return NULL;
    }
  }
  bool stopped = false;
  while (ns_pull(src, &v)) {
    if (kind == NS_E_TOARRAY) {
      scr_dyn_arr_push(acc, v);
      continue;
    }
    ScrDyn *n = scr_dyn_new_num(i);
    i += 1;
    ScrDyn *r = kind == NS_E_REDUCE ? ns_callback(args[0], acc, v, n, 3) : ns_callback(args[0], v, n, NULL, 2);
    scr_dyn_release(n);
    if (r == NULL) {
      scr_dyn_release(v);
      ns_abort_iter(src);
      break;
    }
    if (kind == NS_E_REDUCE) {
      scr_dyn_release(acc);
      acc = r;
      scr_dyn_release(v);
      continue;
    }
    bool t = scr_dyn_truthy(r);
    scr_dyn_release(r);
    if ((kind == NS_E_SOME && t) || (kind == NS_E_EVERY && !t) || (kind == NS_E_FIND && t)) {
      out = kind == NS_E_FIND ? scr_dyn_retain(v) : scr_dyn_new_bool(t);
      scr_dyn_release(v);
      stopped = true;
      ns_close_iter(src);
      break;
    }
    scr_dyn_release(v);
  }
  if (scr_exc_pending()) {
    if (out != NULL) scr_dyn_release(out);
    out = NULL;
  } else if (!stopped) {
    if (kind == NS_E_TOARRAY || kind == NS_E_REDUCE) out = scr_dyn_retain(acc);
    else if (kind == NS_E_SOME) out = scr_dyn_new_bool(false);
    else if (kind == NS_E_EVERY) out = scr_dyn_new_bool(true);
    else out = ns_undef();
  }
  if (acc != NULL) scr_dyn_release(acc);
  scr_dyn_release(src);
  return out;
}

#define NS_EAGER(fn, kind)                                                  \
  static ScrDyn *fn(ScrClosure *clo, ScrDyn *const *args, size_t argc) {    \
    (void)clo;                                                              \
    return ns_eager(kind, args, argc);                                      \
  }
NS_EAGER(ns_it_toarray, NS_E_TOARRAY)
NS_EAGER(ns_it_foreach, NS_E_FOREACH)
NS_EAGER(ns_it_some, NS_E_SOME)
NS_EAGER(ns_it_every, NS_E_EVERY)
NS_EAGER(ns_it_find, NS_E_FIND)
NS_EAGER(ns_it_reduce, NS_E_REDUCE)

/* ── StatementSync, the rest ──────────────────────────────────────────*/

NS_METHOD(ns_stmt_columns, NsStmt, NS_KEY_STMT) {
  (void)self; (void)args; (void)argc;
  NS_LIVE_STMT(s);
  int n = sqlite3_column_count(s->h);
  ScrDyn *arr = scr_dyn_new_arr();
  for (int i = 0; i < n; i++) {
    ScrDyn *col = scr_dyn_new_obj_null_proto();
    ns_set(col, "column", ns_text_or_null(sqlite3_column_origin_name(s->h, i)));
    ns_set(col, "database", ns_text_or_null(sqlite3_column_database_name(s->h, i)));
    ns_set(col, "name", ns_text_or_null(sqlite3_column_name(s->h, i)));
    ns_set(col, "table", ns_text_or_null(sqlite3_column_table_name(s->h, i)));
    ns_set(col, "type", ns_text_or_null(sqlite3_column_decltype(s->h, i)));
    scr_dyn_arr_push(arr, col);
  }
  return arr;
}

#define NS_TOGGLE(fn, field, name)                                               \
  NS_METHOD(fn, NsStmt, NS_KEY_STMT) {                                           \
    (void)self;                                                                  \
    NS_LIVE_STMT(s);                                                             \
    const ScrDyn *v = ns_arg(args, argc, 0);                                     \
    if (v->kind != SCR_DYN_BOOL) {                                               \
      ns_type("The \"" name "\" argument must be a boolean.");                   \
      return NULL;                                                               \
    }                                                                            \
    s->field = v->v.b;                                                           \
    return ns_undef();                                                           \
  }
NS_TOGGLE(ns_stmt_set_bare, bare, "allowBareNamedParameters")
NS_TOGGLE(ns_stmt_set_unknown, unknown, "enabled")
NS_TOGGLE(ns_stmt_set_big, big_ints, "readBigInts")
NS_TOGGLE(ns_stmt_set_arrays, arrays, "returnArrays")

NS_METHOD(ns_stmt_source_sql, NsStmt, NS_KEY_STMT) {
  (void)self; (void)args; (void)argc;
  NS_LIVE_STMT(s);
  return ns_text(sqlite3_sql(s->h));
}

NS_METHOD(ns_stmt_expanded_sql, NsStmt, NS_KEY_STMT) {
  (void)self; (void)args; (void)argc;
  NS_LIVE_STMT(s);
  char *x = sqlite3_expanded_sql(s->h);
  if (x == NULL) {
    ns_raise(ns_sqlite_error("Expanded SQL text would exceed configured limits", 0, false));
    return NULL;
  }
  ScrDyn *r = ns_text(x);
  sqlite3_free(x);
  return r;
}

/* Wraps a prepared handle as a StatementSync instance (+1). A NULL handle
 * (an empty statement) is a finalized statement, as in Node. */
static NsStmt *ns_stmt_new(NsDb *d, sqlite3_stmt *h) {
  NsStmt *s = (NsStmt *)ns_alloc(sizeof *s);
  s->rc = 1;
  s->db = (NsDb *)ns_db_retain(d);
  s->h = h;
  s->big_ints = d->big_ints;
  s->arrays = d->arrays;
  s->bare = d->bare;
  s->unknown = d->unknown;
  if (h != NULL) {
    s->next = d->stmts;
    s->prev = &d->stmts;
    if (s->next != NULL) s->next->prev = &s->next;
    d->stmts = s;
  }
  return s;
}

static ScrDyn *ns_stmt_value(NsStmt *s /*moves*/) {
  ScrDyn *o = scr_dyn_new_obj();
  scr_dyn_obj_set_proto(o, ns_one[NS_P_STMT]);
  scr_dyn_obj_set_ctor_name(o, "StatementSync");
  ns_attach(o, NS_KEY_STMT, s, ns_stmt_retain, ns_stmt_release);
  ns_accessor(o, "sourceSQL", NS_G_SOURCESQL);
  ns_accessor(o, "expandedSQL", NS_G_EXPANDEDSQL);
  return o;
}

/* ── options ──────────────────────────────────────────────────────────*/

/* options.<key> as a boolean: leaves *out alone when undefined. */
static bool ns_opt_bool(const ScrDyn *o, const char *key, bool *out) {
  ScrDyn *v = ns_get(o, key);
  if (v == NULL) return false;
  bool ok = true;
  if (v->kind == SCR_DYN_BOOL) *out = v->v.b;
  else if (v->kind != SCR_DYN_UNDEF) {
    ns_type_f("The \"options.%s\" argument must be a boolean.", key);
    ok = false;
  }
  scr_dyn_release(v);
  return ok;
}

static bool ns_is_int32(const ScrDyn *v, int *out) {
  if (v->kind != SCR_DYN_NUM) return false;
  double n = v->v.num;
  if (!(n >= -2147483648.0 && n <= 2147483647.0) || trunc(n) != n || (n == 0 && signbit(n))) return false;
  *out = (int)n;
  return true;
}

static bool ns_opt_int(const ScrDyn *o, const char *key, int *out) {
  ScrDyn *v = ns_get(o, key);
  if (v == NULL) return false;
  bool ok = true;
  if (v->kind != SCR_DYN_UNDEF && !ns_is_int32(v, out)) {
    ns_type_f("The \"options.%s\" argument must be an integer.", key);
    ok = false;
  }
  scr_dyn_release(v);
  return ok;
}

/* options.<key> as a string (+1 in *out, NULL when undefined). */
static bool ns_opt_str(const ScrDyn *o, const char *key, ScrStr **out) {
  ScrDyn *v = ns_get(o, key);
  if (v == NULL) return false;
  bool ok = true;
  if (v->kind == SCR_DYN_STR) *out = scr_str_retain(v->v.str);
  else if (v->kind != SCR_DYN_UNDEF) {
    ns_type_f("The \"options.%s\" argument must be a string.", key);
    ok = false;
  }
  scr_dyn_release(v);
  return ok;
}

/* options.<key> as a function (+1 in *out, NULL when undefined). */
static bool ns_opt_fn(const ScrDyn *o, const char *key, ScrDyn **out) {
  ScrDyn *v = ns_get(o, key);
  if (v == NULL) return false;
  if (v->kind == SCR_DYN_FUNC) {
    *out = v;
    return true;
  }
  bool ok = v->kind == SCR_DYN_UNDEF;
  if (!ok) ns_type_f("The \"options.%s\" argument must be a function.", key);
  scr_dyn_release(v);
  return ok;
}

/* A path argument: string, Uint8Array or file: URL without NUL bytes.
 * Answers a malloc'd C string, or NULL with the exception pending. */
static char *ns_path(const ScrDyn *v, const char *field) {
  const char *p = NULL;
  size_t n = 0;
  ScrDyn *href = NULL;
  if (v->kind == SCR_DYN_STR) {
    p = v->v.str->data;
    n = v->v.str->len;
  } else if (v->kind == SCR_DYN_BYTES && v->v.bytes->elem == SCR_BYTES_U8) {
    p = (const char *)v->v.bytes->data;
    n = v->v.bytes->len;
  } else if (ns_is_object(v)) {
    href = ns_get(v, "href");
    if (href == NULL) return NULL;
    if (href->kind == SCR_DYN_STR) {
      p = href->v.str->data;
      n = href->v.str->len;
      if (memchr(p, 0, n) == NULL && strncmp(p, "file:", 5) != 0) {
        ns_throw(SCR_ERR_TYPE, "ERR_INVALID_URL_SCHEME", "The URL must be of scheme file:");
        scr_dyn_release(href);
        return NULL;
      }
    }
  }
  char *out = NULL;
  if (p != NULL && memchr(p, 0, n) == NULL) {
    out = (char *)ns_alloc(n + 1);
    memcpy(out, p, n);
  } else {
    ns_type_f("The \"%s\" argument must be a string, Uint8Array, or URL without null bytes.", field);
  }
  if (href != NULL) scr_dyn_release(href);
  return out;
}

/* ── DatabaseSync ─────────────────────────────────────────────────────*/

static bool ns_db_open(NsDb *d) {
  if (d->h != NULL) {
    ns_state("database is already open");
    return false;
  }
  int flags = d->read_only ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE;
  sqlite3 *h = NULL;
  int r = sqlite3_open_v2(d->location, &h, flags | SQLITE_OPEN_URI, NULL);
  if (r != SQLITE_OK) {
    if (h == NULL) ns_throw_code(r);
    else {
      ns_throw_db(h);
      sqlite3_close_v2(h);
    }
    return false;
  }
  d->h = h;
  if (sqlite3_db_config(h, SQLITE_DBCONFIG_DQS_DML, (int)d->dqs, (int *)NULL) != SQLITE_OK ||
      sqlite3_db_config(h, SQLITE_DBCONFIG_DQS_DDL, (int)d->dqs, (int *)NULL) != SQLITE_OK ||
      sqlite3_db_config(h, SQLITE_DBCONFIG_ENABLE_FKEY, (int)d->fkeys, (int *)NULL) != SQLITE_OK ||
      sqlite3_db_config(h, SQLITE_DBCONFIG_DEFENSIVE, (int)d->defensive, (int *)NULL) != SQLITE_OK) {
    ns_throw_db(h);
    return false;
  }
  sqlite3_busy_timeout(h, d->timeout);
  /* A program that also uses better-sqlite3 links one engine, built with
   * that package's defaults; this connection gets Node's. */
  if (sqlite3_compileoption_used("DEFAULT_CACHE_SIZE=-16000"))
    sqlite3_exec(h, "PRAGMA cache_size=-2000; PRAGMA recursive_triggers=0; PRAGMA synchronous=FULL", NULL, NULL, NULL);
  for (int i = 0; i < NS_LIMITS; i++)
    if (d->limits[i] >= 0) sqlite3_limit(h, i, d->limits[i]);
  if (d->allow_ext) {
    if (sqlite3_db_config(h, SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 1, (int *)NULL) != SQLITE_OK) {
      ns_throw_db(h);
      return false;
    }
  }
  return true;
}

static bool ns_constructing; /* see scr_node_sqlite_constructing */

/* DatabaseSync's constructor body over an instance whose prototype is set. */
static bool ns_db_init(ScrDyn *obj, ScrDyn *const *args, size_t argc) {
  char *location = ns_path(ns_arg(args, argc, 0), "path");
  if (location == NULL) return false;
  NsDb *d = (NsDb *)ns_alloc(sizeof *d);
  d->rc = 1;
  d->location = location;
  d->fkeys = true;
  d->bare = true;
  d->defensive = true;
  for (int i = 0; i < NS_LIMITS; i++) d->limits[i] = -1;
  bool open = true, ok = true;
  if (argc > 1) {
    const ScrDyn *o = args[1];
    if (!ns_is_object(o)) {
      ns_type("The \"options\" argument must be an object.");
      ns_db_release(d);
      return false;
    }
    ok = ns_opt_bool(o, "open", &open) && ns_opt_bool(o, "readOnly", &d->read_only) &&
         ns_opt_bool(o, "enableForeignKeyConstraints", &d->fkeys) &&
         ns_opt_bool(o, "enableDoubleQuotedStringLiterals", &d->dqs) &&
         ns_opt_bool(o, "allowExtension", &d->allow_ext) && ns_opt_int(o, "timeout", &d->timeout) &&
         ns_opt_bool(o, "readBigInts", &d->big_ints) && ns_opt_bool(o, "returnArrays", &d->arrays) &&
         ns_opt_bool(o, "allowBareNamedParameters", &d->bare) &&
         ns_opt_bool(o, "allowUnknownNamedParameters", &d->unknown) &&
         ns_opt_bool(o, "defensive", &d->defensive);
    if (ok) {
      ScrDyn *lim = ns_get(o, "limits");
      if (lim == NULL) ok = false;
      else if (lim->kind != SCR_DYN_UNDEF) {
        if (!ns_is_object(lim)) {
          ns_type("The \"options.limits\" argument must be an object.");
          ok = false;
        }
        for (int i = 0; ok && i < NS_LIMITS; i++) {
          ScrDyn *v = ns_get(lim, ns_limit_names[i]);
          if (v == NULL) { ok = false; break; }
          if (v->kind != SCR_DYN_UNDEF) {
            char buf[128];
            if (!ns_is_int32(v, &d->limits[i])) {
              snprintf(buf, sizeof buf, "The \"options.limits.%s\" argument must be an integer.", ns_limit_names[i]);
              ns_type(buf);
              ok = false;
            } else if (d->limits[i] < 0) {
              snprintf(buf, sizeof buf, "The \"options.limits.%s\" argument must be non-negative.", ns_limit_names[i]);
              ns_throw(SCR_ERR_RANGE, "ERR_OUT_OF_RANGE", buf);
              ok = false;
            }
          }
          scr_dyn_release(v);
        }
      }
      if (lim != NULL) scr_dyn_release(lim);
    }
  }
  d->enable_ext = d->allow_ext;
  if (ok && open) ok = ns_db_open(d);
  if (!ok) {
    ns_db_release(d);
    return false;
  }
  scr_dyn_obj_set_ctor_name(obj, "DatabaseSync");
  ns_attach(obj, NS_KEY_DB, d, ns_db_retain, ns_db_release);
  ns_accessor(obj, "isOpen", NS_G_ISOPEN);
  ns_accessor(obj, "isTransaction", NS_G_ISTX);
  ns_accessor(obj, "limits", NS_G_LIMITS);
  ns_symbol_prop(obj, NULL, "sqlite-type", ns_cstr("node:sqlite"));
  return true;
}

/* `new` through a function-typed slot reaches the constructor as a plain
 * call; the compiler marks it. */
void scr_node_sqlite_constructing(double on) { ns_constructing = on != 0; }

static ScrDyn *ns_database_ctor(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  if (ns_constructing) {
    ns_constructing = false;
    ScrDyn *made = scr_dyn_new_obj();
    scr_dyn_obj_set_proto(made, ns_one[NS_P_DB]);
    if (ns_db_init(made, args, argc)) return made;
    scr_dyn_release(made);
    return NULL;
  }
  ScrDyn *self = scr_dyn_this_get();
  /* `new` hands the constructor a fresh object on the class's prototype
   * chain; a plain call does not. */
  if (self->kind != SCR_DYN_OBJ || ns_state_of(self, NS_KEY_DB) != NULL ||
      !scr_dyn_instance_of(self, ns_one[NS_C_DB])) {
    scr_dyn_release(self);
    ns_throw(SCR_ERR_TYPE, "ERR_CONSTRUCT_CALL_REQUIRED", "Cannot call constructor without `new`");
    return NULL;
  }
  bool ok = ns_db_init(self, args, argc);
  scr_dyn_release(self);
  return ok ? ns_undef() : NULL;
}

static ScrDyn *ns_illegal_ctor(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo; (void)args; (void)argc;
  ns_constructing = false;
  ns_throw(SCR_ERR_ERROR, "ERR_ILLEGAL_CONSTRUCTOR", "Illegal constructor");
  return NULL;
}

NS_METHOD(ns_db_m_open, NsDb, NS_KEY_DB) {
  (void)self; (void)args; (void)argc;
  return ns_db_open(s) ? ns_undef() : NULL;
}

static bool ns_db_close(NsDb *d) {
  if (d->busy > 0) {
    ns_state("database is busy running a user callback");
    return false;
  }
  sqlite3 *h = d->h;
  if (ns_db_shutdown(d) != SQLITE_OK) {
    ns_throw_db(h);
    return false;
  }
  return true;
}

NS_METHOD(ns_db_m_close, NsDb, NS_KEY_DB) {
  (void)self; (void)args; (void)argc;
  NS_OPEN_DB(s);
  return ns_db_close(s) ? ns_undef() : NULL;
}

/* [Symbol.dispose]: close() with its exception swallowed. */
NS_METHOD(ns_db_m_dispose, NsDb, NS_KEY_DB) {
  (void)self; (void)args; (void)argc;
  if (s->h != NULL && !ns_db_close(s)) scr_exc_clear();
  return ns_undef();
}

static bool ns_sql_arg(ScrDyn *const *args, size_t argc) {
  if (ns_arg(args, argc, 0)->kind == SCR_DYN_STR) return true;
  ns_type("The \"sql\" argument must be a string.");
  return false;
}

NS_METHOD(ns_db_m_prepare, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  if (!ns_sql_arg(args, argc)) return NULL;
  bool arrays = s->arrays, big = s->big_ints, bare = s->bare, unknown = s->unknown;
  const ScrDyn *o = ns_arg(args, argc, 1);
  if (o->kind != SCR_DYN_UNDEF) {
    if (!ns_is_object(o)) {
      ns_type("The \"options\" argument must be an object.");
      return NULL;
    }
    if (!ns_opt_bool(o, "returnArrays", &arrays) || !ns_opt_bool(o, "readBigInts", &big) ||
        !ns_opt_bool(o, "allowBareNamedParameters", &bare) ||
        !ns_opt_bool(o, "allowUnknownNamedParameters", &unknown))
      return NULL;
    NS_OPEN_DB(s);
  }
  sqlite3_stmt *h = NULL;
  s->busy++;
  int r = sqlite3_prepare_v2(s->h, args[0]->v.str->data, -1, &h, NULL);
  s->busy--;
  if (r != SQLITE_OK || scr_exc_pending()) {
    ns_throw_db(s->h);
    sqlite3_finalize(h);
    return NULL;
  }
  NsStmt *st = ns_stmt_new(s, h);
  st->arrays = arrays;
  st->big_ints = big;
  st->bare = bare;
  st->unknown = unknown;
  return ns_stmt_value(st);
}

NS_METHOD(ns_db_m_exec, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  if (!ns_sql_arg(args, argc)) return NULL;
  s->busy++;
  int r = sqlite3_exec(s->h, args[0]->v.str->data, NULL, NULL, NULL);
  s->busy--;
  if (r != SQLITE_OK || scr_exc_pending()) {
    ns_throw_db(s->h);
    return NULL;
  }
  return ns_undef();
}

NS_METHOD(ns_db_m_location, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  const char *name = "main";
  const ScrDyn *a = ns_arg(args, argc, 0);
  if (a->kind != SCR_DYN_UNDEF) {
    if (a->kind != SCR_DYN_STR) {
      ns_type("The \"dbName\" argument must be a string.");
      return NULL;
    }
    name = a->v.str->data;
  }
  const char *f = sqlite3_db_filename(s->h, name);
  if (f == NULL || f[0] == '\0') return scr_dyn_new_null();
  return ns_text(f);
}

/* ── user-defined functions ───────────────────────────────────────────*/

typedef struct NsFunc {
  ScrDyn *fn, *start, *inverse, *result;
  bool big;
} NsFunc;

static void ns_func_destroy(void *p) {
  NsFunc *f = (NsFunc *)p;
  if (f->fn != NULL) scr_dyn_release(f->fn);
  if (f->start != NULL) scr_dyn_release(f->start);
  if (f->inverse != NULL) scr_dyn_release(f->inverse);
  if (f->result != NULL) scr_dyn_release(f->result);
  free(f);
}

/* The exception a callback left pending is the one the program sees. */
static void ns_fail(sqlite3_context *ctx) { sqlite3_result_error(ctx, "", 0); }

static void ns_result(sqlite3_context *ctx, const ScrDyn *v) {
  switch (v->kind) {
    case SCR_DYN_NULL:
    case SCR_DYN_UNDEF:
      sqlite3_result_null(ctx);
      return;
    case SCR_DYN_NUM:
      sqlite3_result_double(ctx, v->v.num);
      return;
    case SCR_DYN_STR:
      sqlite3_result_text64(ctx, v->v.str->data, (sqlite3_uint64)v->v.str->len, SQLITE_TRANSIENT, SQLITE_UTF8);
      return;
    case SCR_DYN_BYTES: {
      size_t n = scr_bytes_byte_len(v->v.bytes);
      sqlite3_result_blob64(ctx, n == 0 ? (const void *)"" : (const void *)v->v.bytes->data, (sqlite3_uint64)n,
                            SQLITE_TRANSIENT);
      return;
    }
    case SCR_DYN_BIG: {
      sqlite3_int64 i64;
      if (!ns_big_to_i64(scr_dyn_big_of(v), &i64)) {
        sqlite3_result_error(ctx, "BigInt value is too large for SQLite", -1);
        return;
      }
      sqlite3_result_int64(ctx, i64);
      return;
    }
    case SCR_DYN_PROMISE:
      sqlite3_result_error(ctx, "Asynchronous user-defined functions are not supported", -1);
      return;
    default:
      sqlite3_result_error(ctx, "Returned JavaScript value cannot be converted to a SQLite value", -1);
  }
}

/* Calls `fn(lead?, ...sqlite values)`; NULL with the exception pending. */
static ScrDyn *ns_call_sql(const ScrDyn *fn, ScrDyn *lead, int argc, sqlite3_value **argv, bool big) {
  ScrDyn *small[8];
  size_t extra = lead != NULL ? 1 : 0, n = extra + (size_t)argc, made = extra;
  ScrDyn **js = n <= 8 ? small : (ScrDyn **)ns_alloc(n * sizeof *js);
  if (lead != NULL) js[0] = lead;
  ScrDyn *r = NULL;
  for (int i = 0; i < argc; i++, made++) {
    js[made] = ns_value(argv[i], big);
    if (js[made] == NULL) goto done;
  }
  scr_dyn_this_push(NULL, SCR_DYNH_COUNT);
  r = scr_dyn_call(fn, js, n, "function");
  scr_dyn_this_pop();
done:
  for (size_t i = extra; i < made; i++) scr_dyn_release(js[i]);
  if (js != small) free(js);
  return r;
}

static void ns_xfunc(sqlite3_context *ctx, int argc, sqlite3_value **argv) {
  NsFunc *f = (NsFunc *)sqlite3_user_data(ctx);
  if (scr_exc_pending()) { ns_fail(ctx); return; }
  ScrDyn *r = ns_call_sql(f->fn, NULL, argc, argv, f->big);
  if (r == NULL) { ns_fail(ctx); return; }
  ns_result(ctx, r);
  scr_dyn_release(r);
}

typedef struct NsAgg {
  ScrDyn *value;
  bool init, window;
} NsAgg;

static NsAgg *ns_agg(sqlite3_context *ctx) {
  NsAgg *a = (NsAgg *)sqlite3_aggregate_context(ctx, (int)sizeof *a);
  if (a == NULL) return NULL;
  if (!a->init) {
    NsFunc *f = (NsFunc *)sqlite3_user_data(ctx);
    ScrDyn *v = f->start->kind == SCR_DYN_FUNC ? ns_callback(f->start, NULL, NULL, NULL, 0) : scr_dyn_retain(f->start);
    if (v == NULL) { ns_fail(ctx); return NULL; }
    a->value = v;
    a->init = true;
  }
  return a;
}

static void ns_agg_step(sqlite3_context *ctx, int argc, sqlite3_value **argv, const ScrDyn *fn) {
  NsFunc *f = (NsFunc *)sqlite3_user_data(ctx);
  if (scr_exc_pending()) { ns_fail(ctx); return; }
  NsAgg *a = ns_agg(ctx);
  if (a == NULL) return;
  ScrDyn *r = ns_call_sql(fn, a->value, argc, argv, f->big);
  if (r == NULL) { ns_fail(ctx); return; }
  scr_dyn_release(a->value);
  a->value = r;
}

static void ns_xstep(sqlite3_context *ctx, int argc, sqlite3_value **argv) {
  ns_agg_step(ctx, argc, argv, ((NsFunc *)sqlite3_user_data(ctx))->fn);
}

static void ns_xinverse(sqlite3_context *ctx, int argc, sqlite3_value **argv) {
  ns_agg_step(ctx, argc, argv, ((NsFunc *)sqlite3_user_data(ctx))->inverse);
}

static void ns_agg_value(sqlite3_context *ctx, bool is_final) {
  NsFunc *f = (NsFunc *)sqlite3_user_data(ctx);
  NsAgg *a = scr_exc_pending() ? (NsAgg *)sqlite3_aggregate_context(ctx, 0) : ns_agg(ctx);
  if (a == NULL || !a->init) return;
  if (!is_final) a->window = true;
  /* A window aggregate already answered through xValue. */
  if (!(is_final && a->window) && !scr_exc_pending()) {
    ScrDyn *r = f->result != NULL ? ns_callback(f->result, a->value, NULL, NULL, 1) : scr_dyn_retain(a->value);
    if (r == NULL) ns_fail(ctx);
    else {
      ns_result(ctx, r);
      scr_dyn_release(r);
    }
  }
  if (is_final) {
    scr_dyn_release(a->value);
    a->value = NULL;
    a->init = false;
  }
}

static void ns_xfinal(sqlite3_context *ctx) { ns_agg_value(ctx, true); }
static void ns_xvalue(sqlite3_context *ctx) { ns_agg_value(ctx, false); }

NS_METHOD(ns_db_m_function, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  if (ns_arg(args, argc, 0)->kind != SCR_DYN_STR) {
    ns_type("The \"name\" argument must be a string.");
    return NULL;
  }
  size_t fi = argc < 3 ? 1 : 2;
  bool big = false, varargs = false, det = false, direct = false;
  if (fi > 1) {
    const ScrDyn *o = args[1];
    if (!ns_is_object(o)) {
      ns_type("The \"options\" argument must be an object.");
      return NULL;
    }
    if (!ns_opt_bool(o, "useBigIntArguments", &big) || !ns_opt_bool(o, "varargs", &varargs) ||
        !ns_opt_bool(o, "deterministic", &det) || !ns_opt_bool(o, "directOnly", &direct))
      return NULL;
    NS_OPEN_DB(s);
  }
  const ScrDyn *fn = ns_arg(args, argc, fi);
  if (fn->kind != SCR_DYN_FUNC) {
    ns_type("The \"function\" argument must be a function.");
    return NULL;
  }
  NsFunc *f = (NsFunc *)ns_alloc(sizeof *f);
  f->fn = scr_dyn_retain((ScrDyn *)fn);
  f->big = big;
  int rep = SQLITE_UTF8 | (det ? SQLITE_DETERMINISTIC : 0) | (direct ? SQLITE_DIRECTONLY : 0);
  int r = sqlite3_create_function_v2(s->h, args[0]->v.str->data, varargs ? -1 : (int)scr_dyn_fn_len(fn), rep, f,
                                     ns_xfunc, NULL, NULL, ns_func_destroy);
  if (r != SQLITE_OK) {
    ns_throw_db(s->h);
    return NULL;
  }
  return ns_undef();
}

NS_METHOD(ns_db_m_aggregate, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  if (ns_arg(args, argc, 0)->kind != SCR_DYN_STR) {
    ns_type("The \"name\" argument must be a string.");
    return NULL;
  }
  const ScrDyn *o = ns_arg(args, argc, 1);
  if (!ns_is_object(o)) {
    ns_type("The \"options\" argument must be an object.");
    return NULL;
  }
  NsFunc *f = (NsFunc *)ns_alloc(sizeof *f);
  bool big = false, varargs = false, direct = false;
  f->start = ns_get(o, "start");
  if (f->start == NULL) goto fail;
  if (f->start->kind == SCR_DYN_UNDEF) {
    ns_type("The \"options.start\" argument must be a function or a primitive value.");
    goto fail;
  }
  f->fn = ns_get(o, "step");
  if (f->fn == NULL) goto fail;
  if (f->fn->kind != SCR_DYN_FUNC) {
    ns_type("The \"options.step\" argument must be a function.");
    goto fail;
  }
  f->result = ns_get(o, "result");
  if (f->result == NULL) goto fail;
  if (f->result->kind != SCR_DYN_FUNC) {
    scr_dyn_release(f->result);
    f->result = NULL;
  }
  if (!ns_opt_bool(o, "useBigIntArguments", &big) || !ns_opt_bool(o, "varargs", &varargs) ||
      !ns_opt_bool(o, "directOnly", &direct) || !ns_opt_fn(o, "inverse", &f->inverse))
    goto fail;
  f->big = big;
  if (s->h == NULL) {
    ns_state("database is not open");
    goto fail;
  }
  int n = -1;
  if (!varargs) {
    n = (int)scr_dyn_fn_len(f->fn) - 1;
    if (f->inverse != NULL && (int)scr_dyn_fn_len(f->inverse) - 1 > n) n = (int)scr_dyn_fn_len(f->inverse) - 1;
    if (n < 0) n = 0;
  }
  int rep = SQLITE_UTF8 | (direct ? SQLITE_DIRECTONLY : 0);
  bool inv = f->inverse != NULL;
  int r = sqlite3_create_window_function(s->h, args[0]->v.str->data, n, rep, f, ns_xstep, ns_xfinal,
                                         inv ? ns_xvalue : NULL, inv ? ns_xinverse : NULL, ns_func_destroy);
  if (r != SQLITE_OK) {
    ns_throw_db(s->h);
    return NULL;
  }
  return ns_undef();
fail:
  ns_func_destroy(f);
  return NULL;
}

/* ── authorizer ───────────────────────────────────────────────────────*/

static int ns_authorize(void *p, int action, const char *a, const char *b, const char *c, const char *e) {
  NsDb *d = (NsDb *)p;
  if (d->authorizer == NULL) return SQLITE_OK;
  if (scr_exc_pending()) return SQLITE_DENY;
  ScrDyn *js[5] = { scr_dyn_new_num((double)action), ns_text_or_null(a), ns_text_or_null(b), ns_text_or_null(c),
                    ns_text_or_null(e) };
  ScrDyn *fn = scr_dyn_retain(d->authorizer);
  scr_dyn_this_push(NULL, SCR_DYNH_COUNT);
  ScrDyn *r = scr_dyn_call(fn, js, 5, "function");
  scr_dyn_this_pop();
  scr_dyn_release(fn);
  for (int i = 0; i < 5; i++) scr_dyn_release(js[i]);
  if (r == NULL) return SQLITE_DENY;
  int v = 0;
  if (!ns_is_int32(r, &v)) {
    static const char m[] = "Authorizer callback must return an integer authorization code";
    scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
    v = SQLITE_DENY;
  } else if (v != SQLITE_OK && v != SQLITE_DENY && v != SQLITE_IGNORE) {
    static const char m[] = "Authorizer callback returned a invalid authorization code";
    scr_throw_error_msg(SCR_ERR_RANGE, m, sizeof m - 1);
    v = SQLITE_DENY;
  }
  scr_dyn_release(r);
  return v;
}

NS_METHOD(ns_db_m_set_authorizer, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  const ScrDyn *a = ns_arg(args, argc, 0);
  if (a->kind != SCR_DYN_NULL && a->kind != SCR_DYN_FUNC) {
    ns_type("The \"callback\" argument must be a function or null.");
    return NULL;
  }
  ScrDyn *old = s->authorizer;
  s->authorizer = a->kind == SCR_DYN_FUNC ? scr_dyn_retain((ScrDyn *)a) : NULL;
  if (old != NULL) scr_dyn_release(old);
  int r = sqlite3_set_authorizer(s->h, s->authorizer != NULL ? ns_authorize : NULL, s);
  if (r != SQLITE_OK) {
    ns_throw_db(s->h);
    return NULL;
  }
  return ns_undef();
}

/* ── extensions, defensive ────────────────────────────────────────────*/

NS_METHOD(ns_db_m_enable_load_extension, NsDb, NS_KEY_DB) {
  (void)self;
  const ScrDyn *a = ns_arg(args, argc, 0);
  if (a->kind != SCR_DYN_BOOL) {
    ns_type("The \"allow\" argument must be a boolean.");
    return NULL;
  }
  if (!s->allow_ext && a->v.b) {
    ns_state("Cannot enable extension loading because it was disabled at database creation.");
    return NULL;
  }
  s->enable_ext = a->v.b;
  NS_OPEN_DB(s);
  if (sqlite3_db_config(s->h, SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, (int)a->v.b, (int *)NULL) != SQLITE_OK) {
    ns_throw_db(s->h);
    return NULL;
  }
  return ns_undef();
}

NS_METHOD(ns_db_m_enable_defensive, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  const ScrDyn *a = ns_arg(args, argc, 0);
  if (a->kind != SCR_DYN_BOOL) {
    ns_type("The \"active\" argument must be a boolean.");
    return NULL;
  }
  if (sqlite3_db_config(s->h, SQLITE_DBCONFIG_DEFENSIVE, (int)a->v.b, (int *)NULL) != SQLITE_OK) {
    ns_throw_db(s->h);
    return NULL;
  }
  return ns_undef();
}

NS_METHOD(ns_db_m_load_extension, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  if (!s->allow_ext || !s->enable_ext) {
    ns_state("extension loading is not allowed");
    return NULL;
  }
  if (ns_arg(args, argc, 0)->kind != SCR_DYN_STR) {
    ns_type("The \"path\" argument must be a string.");
    return NULL;
  }
  const ScrDyn *entry = ns_arg(args, argc, 1);
  char *msg = NULL;
  int r = sqlite3_load_extension(s->h, args[0]->v.str->data,
                                 entry->kind == SCR_DYN_STR ? entry->v.str->data : NULL, &msg);
  if (r != SQLITE_OK) {
    const char *m = msg != NULL ? msg : "";
    ns_throw(SCR_ERR_ERROR, "ERR_LOAD_SQLITE_EXTENSION", m);
    sqlite3_free(msg);
    return NULL;
  }
  return ns_undef();
}

/* ── sessions and changesets ──────────────────────────────────────────*/

NS_METHOD(ns_db_m_create_session, NsDb, NS_KEY_DB) {
  (void)self;
  ScrStr *table = NULL, *dbname = NULL;
  if (argc > 0) {
    const ScrDyn *o = args[0];
    if (!ns_is_object(o)) {
      ns_type("The \"options\" argument must be an object.");
      return NULL;
    }
    if (o->kind == SCR_DYN_OBJ && scr_dyn_obj_has_own_prop(o, "table", 5)) {
      ScrDyn *v = ns_get(o, "table");
      if (v == NULL) return NULL;
      if (v->kind != SCR_DYN_STR) {
        ns_type("The \"options.table\" argument must be a string.");
        scr_dyn_release(v);
        return NULL;
      }
      table = scr_str_retain(v->v.str);
      scr_dyn_release(v);
    }
    if (o->kind == SCR_DYN_OBJ && scr_dyn_obj_has_own_prop(o, "db", 2)) {
      ScrDyn *v = ns_get(o, "db");
      if (v != NULL && v->kind == SCR_DYN_STR) dbname = scr_str_retain(v->v.str);
      else if (v != NULL) ns_type("The \"options.db\" argument must be a string.");
      if (v != NULL) scr_dyn_release(v);
      if (dbname == NULL) {
        if (table != NULL) scr_str_release(table);
        return NULL;
      }
    }
  }
  ScrDyn *out = NULL;
  sqlite3_session *h = NULL;
  if (s->h == NULL) {
    ns_state("database is not open");
    goto done;
  }
  if (sqlite3session_create(s->h, dbname != NULL ? dbname->data : "main", &h) != SQLITE_OK) {
    ns_throw_db(s->h);
    goto done;
  }
  NsSession *se = (NsSession *)ns_alloc(sizeof *se);
  se->rc = 1;
  se->db = (NsDb *)ns_db_retain(s);
  se->h = h;
  se->next = s->sessions;
  se->prev = &s->sessions;
  if (se->next != NULL) se->next->prev = &se->next;
  s->sessions = se;
  if (sqlite3session_attach(h, table != NULL && table->len > 0 ? table->data : NULL) != SQLITE_OK) {
    ns_throw_db(s->h);
    ns_session_release(se);
    goto done;
  }
  out = scr_dyn_new_obj();
  scr_dyn_obj_set_proto(out, ns_one[NS_P_SESSION]);
  scr_dyn_obj_set_ctor_name(out, "Session");
  ns_attach(out, NS_KEY_SESSION, se, ns_session_retain, ns_session_release);
done:
  if (table != NULL) scr_str_release(table);
  if (dbname != NULL) scr_str_release(dbname);
  return out;
}

static ScrDyn *ns_changes(NsSession *s, int (*gen)(sqlite3_session *, int *, void **)) {
  NS_OPEN_DB(s->db);
  if (s->h == NULL) {
    ns_state("session is not open");
    return NULL;
  }
  int n = 0;
  void *p = NULL;
  if (gen(s->h, &n, &p) != SQLITE_OK) {
    ns_throw_db(s->db->h);
    return NULL;
  }
  ScrDyn *r = ns_blob(p, n);
  sqlite3_free(p);
  return r;
}

NS_METHOD(ns_session_changeset, NsSession, NS_KEY_SESSION) {
  (void)self; (void)args; (void)argc;
  return ns_changes(s, sqlite3session_changeset);
}

NS_METHOD(ns_session_patchset, NsSession, NS_KEY_SESSION) {
  (void)self; (void)args; (void)argc;
  return ns_changes(s, sqlite3session_patchset);
}

NS_METHOD(ns_session_close, NsSession, NS_KEY_SESSION) {
  (void)self; (void)args; (void)argc;
  NS_OPEN_DB(s->db);
  if (s->h == NULL) {
    ns_state("session is not open");
    return NULL;
  }
  ns_session_delete(s);
  return ns_undef();
}

NS_METHOD(ns_session_dispose, NsSession, NS_KEY_SESSION) {
  (void)self; (void)args; (void)argc;
  ns_session_delete(s);
  return ns_undef();
}

typedef struct NsApply {
  const ScrDyn *filter, *conflict;
} NsApply;

static int ns_apply_filter(void *p, const char *table) {
  NsApply *a = (NsApply *)p;
  if (a->filter == NULL) return 1;
  if (scr_exc_pending()) return 0;
  ScrDyn *t = ns_text(table);
  ScrDyn *r = ns_callback(a->filter, t, NULL, NULL, 1);
  scr_dyn_release(t);
  if (r == NULL) return 0;
  int keep = scr_dyn_truthy(r) ? 1 : 0;
  scr_dyn_release(r);
  return keep;
}

static int ns_apply_conflict(void *p, int kind, sqlite3_changeset_iter *it) {
  (void)it;
  NsApply *a = (NsApply *)p;
  if (a->conflict == NULL || scr_exc_pending()) return SQLITE_CHANGESET_ABORT;
  ScrDyn *k = scr_dyn_new_num((double)kind);
  ScrDyn *r = ns_callback(a->conflict, k, NULL, NULL, 1);
  scr_dyn_release(k);
  if (r == NULL) return SQLITE_CHANGESET_ABORT;
  int v;
  if (!ns_is_int32(r, &v)) v = -1;
  scr_dyn_release(r);
  return v;
}

NS_METHOD(ns_db_m_apply_changeset, NsDb, NS_KEY_DB) {
  (void)self;
  NS_OPEN_DB(s);
  const ScrDyn *set = ns_arg(args, argc, 0);
  if (set->kind != SCR_DYN_BYTES || set->v.bytes->elem != SCR_BYTES_U8) {
    ns_type("The \"changeset\" argument must be a Uint8Array.");
    return NULL;
  }
  ScrDyn *filter = NULL, *conflict = NULL, *out = NULL;
  const ScrDyn *o = ns_arg(args, argc, 1);
  if (o->kind != SCR_DYN_UNDEF) {
    if (!ns_is_object(o)) {
      ns_type("The \"options\" argument must be an object.");
      return NULL;
    }
    if (!ns_opt_fn(o, "onConflict", &conflict)) goto done;
    if (o->kind == SCR_DYN_OBJ && scr_dyn_obj_has_own_prop(o, "filter", 6)) {
      filter = ns_get(o, "filter");
      if (filter == NULL) goto done;
      if (filter->kind != SCR_DYN_FUNC) {
        ns_type("The \"options.filter\" argument must be a function.");
        goto done;
      }
    }
  }
  if (s->h == NULL) {
    ns_state("database is not open");
    goto done;
  }
  {
    NsApply a = { filter, conflict };
    s->busy++;
    int r = sqlite3changeset_apply(s->h, (int)set->v.bytes->len, set->v.bytes->data, ns_apply_filter,
                                   ns_apply_conflict, &a);
    s->busy--;
    if (scr_exc_pending()) goto done;
    if (r == SQLITE_OK) out = scr_dyn_new_bool(true);
    else if (r == SQLITE_ABORT) out = scr_dyn_new_bool(false);
    else ns_throw_code(r);
  }
done:
  if (filter != NULL) scr_dyn_release(filter);
  if (conflict != NULL) scr_dyn_release(conflict);
  return out;
}

/* ── SQLTagStore ──────────────────────────────────────────────────────*/

NS_METHOD(ns_db_m_create_tag_store, NsDb, NS_KEY_DB) {
  NS_OPEN_DB(s);
  int capacity = 1000;
  if (argc > 0 && args[0]->kind == SCR_DYN_NUM) capacity = (int)args[0]->v.num;
  NsTags *t = (NsTags *)ns_alloc(sizeof *t);
  t->rc = 1;
  t->db = (NsDb *)ns_db_retain(s);
  t->db_obj = scr_dyn_retain(self);
  t->capacity = (size_t)capacity;
  ScrDyn *o = scr_dyn_new_obj();
  scr_dyn_obj_set_proto(o, ns_one[NS_P_TAGS]);
  scr_dyn_obj_set_ctor_name(o, "SQLTagStore");
  ns_attach(o, NS_KEY_TAGS, t, ns_tags_retain, ns_tags_release);
  ns_accessor(o, "capacity", NS_G_CAPACITY);
  ns_accessor(o, "db", NS_G_TAGDB);
  ns_accessor(o, "size", NS_G_SIZE);
  return o;
}

/* The cached statement for a template call (retained), or NULL. */
static NsStmt *ns_tag_stmt(NsTags *t, ScrDyn *const *args, size_t argc) {
  if (t->db->h == NULL) {
    ns_state("database is not open");
    return NULL;
  }
  if (argc < 1 || args[0]->kind != SCR_DYN_ARR) {
    ns_type("First argument must be an array of strings (template literal).");
    return NULL;
  }
  const ScrDyn *strings = args[0];
  size_t ns = strings->v.arr.len, np = argc - 1, len = 0;
  for (size_t i = 0; i < ns; i++) {
    if (strings->v.arr.items[i]->kind != SCR_DYN_STR) {
      ns_type("Template literal parts must be strings.");
      return NULL;
    }
    len += strings->v.arr.items[i]->v.str->len + (i < np ? 1 : 0);
  }
  char *sql = (char *)ns_alloc(len + 1);
  size_t at = 0;
  for (size_t i = 0; i < ns; i++) {
    const ScrStr *p = strings->v.arr.items[i]->v.str;
    memcpy(sql + at, p->data, p->len);
    at += p->len;
    if (i < np) sql[at++] = '?';
  }
  for (size_t i = 0; i < t->n; i++) {
    if (t->items[i].len != len || memcmp(t->items[i].sql, sql, len) != 0) continue;
    NsTagEntry e = t->items[i];
    memmove(t->items + i, t->items + i + 1, (t->n - i - 1) * sizeof e);
    t->n--;
    if (e.st->h == NULL) {
      free(e.sql);
      ns_stmt_release(e.st);
      break;
    }
    memmove(t->items + 1, t->items, t->n * sizeof e);
    t->items[0] = e;
    t->n++;
    free(sql);
    return (NsStmt *)ns_stmt_retain(e.st);
  }
  sqlite3_stmt *h = NULL;
  t->db->busy++;
  int r = sqlite3_prepare_v2(t->db->h, sql, (int)len, &h, NULL);
  t->db->busy--;
  if (r != SQLITE_OK || scr_exc_pending()) {
    ns_throw_db(t->db->h);
    sqlite3_finalize(h);
    free(sql);
    return NULL;
  }
  NsStmt *st = ns_stmt_new(t->db, h);
  if (t->capacity == 0) {
    free(sql);
    return st;
  }
  if (t->n == t->capacity) {
    t->n--;
    free(t->items[t->n].sql);
    ns_stmt_release(t->items[t->n].st);
  }
  if (t->n == t->cap) {
    t->cap = t->cap ? t->cap * 2 : 8;
    t->items = (NsTagEntry *)realloc(t->items, t->cap * sizeof *t->items);
    if (t->items == NULL) scr_trap("scriptc: out of memory in node:sqlite\n");
  }
  memmove(t->items + 1, t->items, t->n * sizeof *t->items);
  t->items[0].sql = sql;
  t->items[0].len = len;
  t->items[0].st = (NsStmt *)ns_stmt_retain(st);
  t->n++;
  return st;
}

enum { NS_T_RUN, NS_T_GET, NS_T_ALL, NS_T_ITERATE };

static ScrDyn *ns_tag_exec(NsTags *t, ScrDyn *const *args, size_t argc, int kind) {
  NsStmt *st = ns_tag_stmt(t, args, argc);
  if (st == NULL) return NULL;
  ScrDyn *out = NULL;
  if (st->h == NULL) {
    ns_state("statement has been finalized");
    goto done;
  }
  if (!ns_restart(st)) goto done;
  {
    int np = (int)argc - 1, count = sqlite3_bind_parameter_count(st->h);
    for (int i = 0; i < np && i < count; i++)
      if (!ns_bind_value(st, args[i + 1], i + 1)) goto done;
  }
  out = kind == NS_T_RUN ? ns_do_run(st)
        : kind == NS_T_GET ? ns_do_get(st)
        : kind == NS_T_ALL ? ns_do_all(st)
                           : ns_iter_new(st);
done:
  ns_stmt_release(st);
  return out;
}

#define NS_TAG(fn, kind)                        \
  NS_METHOD(fn, NsTags, NS_KEY_TAGS) {          \
    (void)self;                                 \
    return ns_tag_exec(s, args, argc, kind);    \
  }
NS_TAG(ns_tags_run, NS_T_RUN)
NS_TAG(ns_tags_get, NS_T_GET)
NS_TAG(ns_tags_all, NS_T_ALL)
NS_TAG(ns_tags_iterate, NS_T_ITERATE)

NS_METHOD(ns_tags_m_clear, NsTags, NS_KEY_TAGS) {
  (void)self; (void)args; (void)argc;
  ns_tags_clear(s);
  return ns_undef();
}

NS_METHOD(ns_tags_capacity, NsTags, NS_KEY_TAGS) {
  (void)self; (void)args; (void)argc;
  return scr_dyn_new_num((double)s->capacity);
}

NS_METHOD(ns_tags_db, NsTags, NS_KEY_TAGS) {
  (void)self; (void)args; (void)argc;
  return scr_dyn_retain(s->db_obj);
}

NS_METHOD(ns_tags_size, NsTags, NS_KEY_TAGS) {
  (void)self; (void)args; (void)argc;
  return scr_dyn_new_num((double)s->n);
}

/* ── database getters and limits ──────────────────────────────────────*/

NS_METHOD(ns_db_g_is_open, NsDb, NS_KEY_DB) {
  (void)self; (void)args; (void)argc;
  return scr_dyn_new_bool(s->h != NULL);
}

NS_METHOD(ns_db_g_is_tx, NsDb, NS_KEY_DB) {
  (void)self; (void)args; (void)argc;
  NS_OPEN_DB(s);
  return scr_dyn_new_bool(sqlite3_get_autocommit(s->h) == 0);
}

static ScrDyn *ns_limit_get(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args; (void)argc;
  int id = (int)scr_box_get_f64(clo->caps[0]);
  ScrDyn *self;
  NsDb *d = (NsDb *)ns_this(&self, NS_KEY_DB);
  if (d == NULL) return NULL;
  scr_dyn_release(self);
  NS_OPEN_DB(d);
  return scr_dyn_new_num((double)sqlite3_limit(d->h, id, -1));
}

static ScrDyn *ns_limit_set(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  int id = (int)scr_box_get_f64(clo->caps[0]);
  ScrDyn *self;
  NsDb *d = (NsDb *)ns_this(&self, NS_KEY_DB);
  if (d == NULL) return NULL;
  scr_dyn_release(self);
  NS_OPEN_DB(d);
  const ScrDyn *v = ns_arg(args, argc, 0);
  int n;
  if (v->kind == SCR_DYN_NUM && isinf(v->v.num) && v->v.num > 0) n = 2147483647;
  else if (!ns_is_int32(v, &n)) {
    ns_type("Limit value must be a non-negative integer or Infinity.");
    return NULL;
  } else if (n < 0) {
    ns_throw(SCR_ERR_RANGE, "ERR_OUT_OF_RANGE", "Limit value must be non-negative.");
    return NULL;
  }
  sqlite3_limit(d->h, id, n);
  return ns_undef();
}

static ScrDyn *ns_limit_fn(ScrDynThunk thunk, int id) {
  ScrClosure *clo = scr_closure_new((void *)thunk, 1);
  clo->caps[0] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(clo->caps[0], (double)id);
  return scr_dyn_new_func(clo, thunk, 0, "()", "");
}

/* `db.limits`: one object per instance, kept on the instance itself (it
 * retains the database struct, which holds no reference back). */
#define NS_KEY_LIMITS "\0nslm"

NS_METHOD(ns_db_g_limits, NsDb, NS_KEY_DB) {
  (void)args; (void)argc;
  const ScrDyn *have = scr_dyn_obj_own_data(self, NS_KEY_LIMITS, NS_KEYLEN);
  if (have != NULL) return scr_dyn_retain((ScrDyn *)have);
  ScrDyn *o = scr_dyn_new_obj();
  ns_attach(o, NS_KEY_DB, ns_db_retain(s), ns_db_retain, ns_db_release);
  for (int i = 0; i < NS_LIMITS; i++) {
    ScrDyn *g = ns_limit_fn(ns_limit_get, i);
    ScrDyn *w = ns_limit_fn(ns_limit_set, i);
    scr_dyn_obj_define_accessor(o, ns_limit_names[i], strlen(ns_limit_names[i]), g, w, false, true);
    scr_dyn_release(g);
    scr_dyn_release(w);
  }
  scr_dyn_obj_define_hidden_data(self, NS_KEY_LIMITS, NS_KEYLEN, o, false, false);
  return o;
}

/* ── backup ───────────────────────────────────────────────────────────
 * Node runs the page copy on its thread pool; here each batch of `rate`
 * pages is one event-loop turn, so progress() and other callbacks
 * interleave the same way. */

typedef struct NsBackup {
  size_t rc;
  NsDb *db; /* retained */
  sqlite3 *dest;
  sqlite3_backup *b;
  ScrPromise *p;
  ScrDyn *progress;
  int pages;
} NsBackup;

static void *ns_backup_retain(void *p) { ((NsBackup *)p)->rc++; return p; }
static void ns_backup_cleanup(NsBackup *j) {
  if (j->b != NULL) sqlite3_backup_finish(j->b);
  j->b = NULL;
  if (j->dest != NULL) sqlite3_close_v2(j->dest);
  j->dest = NULL;
}
static void ns_backup_release(void *p) {
  NsBackup *j = (NsBackup *)p;
  if (j == NULL || --j->rc != 0) return;
  ns_backup_cleanup(j);
  if (j->progress != NULL) scr_dyn_release(j->progress);
  if (j->p != NULL) scr_promise_release(j->p);
  ns_db_release(j->db);
  free(j);
}

static void ns_backup_reject(NsBackup *j, ScrError *e /*moves*/) {
  ns_backup_cleanup(j);
  ns_raise(e);
  scr_promise_reject_pending(j->p);
}

static void ns_backup_turn(ScrClosure *self);

static void ns_backup_schedule(NsBackup *j) {
  ScrClosure *c = scr_closure_new((void *)ns_backup_turn, 1);
  ScrBox *b = scr_box_new_obj_rt(ns_backup_retain, ns_backup_release, NULL);
  scr_box_set_ref(b, ns_backup_retain(j));
  c->caps[0] = b;
  scr_set_immediate(c);
}

static void ns_backup_step(NsBackup *j) {
  if (j->b == NULL) {
    /* The database was closed under the job: Node's close() ends it. */
    return;
  }
  int r = j->db->h == NULL ? SQLITE_MISUSE : sqlite3_backup_step(j->b, j->pages);
  if (!(r == SQLITE_OK || r == SQLITE_DONE || r == SQLITE_BUSY || r == SQLITE_LOCKED)) {
    ns_backup_reject(j, ns_sqlite_error(sqlite3_errstr(r), r, true));
    return;
  }
  int total = sqlite3_backup_pagecount(j->b), left = sqlite3_backup_remaining(j->b);
  if (left != 0) {
    if (j->progress != NULL) {
      ScrDyn *info = scr_dyn_new_obj();
      ns_set(info, "totalPages", scr_dyn_new_num((double)total));
      ns_set(info, "remainingPages", scr_dyn_new_num((double)left));
      ScrDyn *x = ns_callback(j->progress, info, NULL, NULL, 1);
      scr_dyn_release(info);
      if (x == NULL) {
        ns_backup_cleanup(j);
        scr_promise_reject_pending(j->p);
        return;
      }
      scr_dyn_release(x);
    }
    ns_backup_schedule(j);
    return;
  }
  if (r != SQLITE_DONE) {
    ns_backup_reject(j, ns_sqlite_error(sqlite3_errmsg(j->dest), sqlite3_extended_errcode(j->dest), true));
    return;
  }
  ns_backup_cleanup(j);
  ScrDyn *v = scr_dyn_new_num((double)total);
  scr_promise_fulfill_ref(j->p, v, scr_dyn_retain_v, scr_dyn_release_v, &scr_dyn_trace_v);
}

static void ns_backup_turn(ScrClosure *self) {
  NsBackup *j = (NsBackup *)scr_box_get_ref(self->caps[0]); /* +1 */
  ns_backup_step(j);
  ns_backup_release(j);
}

static ScrDyn *ns_backup_fn(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  const ScrDyn *src = ns_arg(args, argc, 0);
  if (!ns_is_object(src)) {
    ns_type("The \"sourceDb\" argument must be an object.");
    return NULL;
  }
  NsDb *d = (NsDb *)ns_state_of(src, NS_KEY_DB);
  if (d == NULL) {
    static const char m[] = "Illegal invocation";
    scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
    return NULL;
  }
  NS_OPEN_DB(d);
  char *path = ns_path(ns_arg(args, argc, 1), "path");
  if (path == NULL) return NULL;
  int rate = 100;
  ScrStr *source = NULL, *target = NULL;
  ScrDyn *progress = NULL, *out = NULL;
  if (argc > 2) {
    const ScrDyn *o = args[2];
    if (!ns_is_object(o)) {
      ns_type("The \"options\" argument must be an object.");
      goto done;
    }
    if (!ns_opt_int(o, "rate", &rate) || !ns_opt_str(o, "source", &source) || !ns_opt_str(o, "target", &target) ||
        !ns_opt_fn(o, "progress", &progress))
      goto done;
  }
  if (d->h == NULL) {
    ns_state("database is not open");
    goto done;
  }
  {
    NsBackup *j = (NsBackup *)ns_alloc(sizeof *j);
    j->rc = 1;
    j->db = (NsDb *)ns_db_retain(d);
    j->p = scr_promise_new();
    j->pages = rate;
    j->progress = progress;
    progress = NULL;
    out = scr_dyn_new_promise(j->p);
    int r = sqlite3_open_v2(path, &j->dest, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_URI, NULL);
    if (r == SQLITE_OK)
      j->b = sqlite3_backup_init(j->dest, target != NULL ? target->data : "main", d->h,
                                 source != NULL ? source->data : "main");
    if (r != SQLITE_OK || j->b == NULL) {
      ns_backup_reject(j, ns_sqlite_error(sqlite3_errmsg(j->dest), sqlite3_extended_errcode(j->dest), true));
    } else {
      ns_backup_schedule(j);
    }
    ns_backup_release(j);
  }
done:
  free(path);
  if (source != NULL) scr_str_release(source);
  if (target != NULL) scr_str_release(target);
  if (progress != NULL) scr_dyn_release(progress);
  return out;
}

/* ── the module ───────────────────────────────────────────────────────*/

static const struct { const char *name; int value; } ns_constants[] = {
  {"SQLITE_CHANGESET_OMIT", 0}, {"SQLITE_CHANGESET_REPLACE", 1}, {"SQLITE_CHANGESET_ABORT", 2},
  {"SQLITE_CHANGESET_DATA", 1}, {"SQLITE_CHANGESET_NOTFOUND", 2}, {"SQLITE_CHANGESET_CONFLICT", 3},
  {"SQLITE_CHANGESET_CONSTRAINT", 4}, {"SQLITE_CHANGESET_FOREIGN_KEY", 5}, {"SQLITE_OK", 0},
  {"SQLITE_DENY", 1}, {"SQLITE_IGNORE", 2}, {"SQLITE_CREATE_INDEX", 1}, {"SQLITE_CREATE_TABLE", 2},
  {"SQLITE_CREATE_TEMP_INDEX", 3}, {"SQLITE_CREATE_TEMP_TABLE", 4}, {"SQLITE_CREATE_TEMP_TRIGGER", 5},
  {"SQLITE_CREATE_TEMP_VIEW", 6}, {"SQLITE_CREATE_TRIGGER", 7}, {"SQLITE_CREATE_VIEW", 8},
  {"SQLITE_DELETE", 9}, {"SQLITE_DROP_INDEX", 10}, {"SQLITE_DROP_TABLE", 11}, {"SQLITE_DROP_TEMP_INDEX", 12},
  {"SQLITE_DROP_TEMP_TABLE", 13}, {"SQLITE_DROP_TEMP_TRIGGER", 14}, {"SQLITE_DROP_TEMP_VIEW", 15},
  {"SQLITE_DROP_TRIGGER", 16}, {"SQLITE_DROP_VIEW", 17}, {"SQLITE_INSERT", 18}, {"SQLITE_PRAGMA", 19},
  {"SQLITE_READ", 20}, {"SQLITE_SELECT", 21}, {"SQLITE_TRANSACTION", 22}, {"SQLITE_UPDATE", 23},
  {"SQLITE_ATTACH", 24}, {"SQLITE_DETACH", 25}, {"SQLITE_ALTER_TABLE", 26}, {"SQLITE_REINDEX", 27},
  {"SQLITE_ANALYZE", 28}, {"SQLITE_CREATE_VTABLE", 29}, {"SQLITE_DROP_VTABLE", 30}, {"SQLITE_FUNCTION", 31},
  {"SQLITE_SAVEPOINT", 32}, {"SQLITE_COPY", 0}, {"SQLITE_RECURSIVE", 33},
};

/* A class value: `prototype`, `constructor` and the prototype's name. */
static ScrDyn *ns_class(const char *name, ScrDynThunk thunk, ScrDyn *proto) {
  ScrDyn *c = ns_fn(name, thunk, 0);
  ScrDyn *table = scr_dyn_fn_props(c);
  scr_dyn_obj_set(table, "prototype", 9, scr_dyn_retain(proto));
  scr_dyn_release(table);
  scr_dyn_obj_define_hidden_data(proto, "constructor", 11, c, true, true);
  scr_dyn_obj_set_ctor_name(proto, name);
  return c;
}

static void ns_boot(void) {
  if (ns_booted) return;
  ns_booted = true;
  scr_sym_dyn_install();
  scr_atexit(ns_teardown);

  static const struct { int slot; const char *name; ScrDynThunk thunk; } getters[] = {
    {NS_G_ISOPEN, "isOpen", ns_db_g_is_open},       {NS_G_ISTX, "isTransaction", ns_db_g_is_tx},
    {NS_G_LIMITS, "limits", ns_db_g_limits},        {NS_G_SOURCESQL, "sourceSQL", ns_stmt_source_sql},
    {NS_G_EXPANDEDSQL, "expandedSQL", ns_stmt_expanded_sql},
    {NS_G_CAPACITY, "capacity", ns_tags_capacity},  {NS_G_TAGDB, "db", ns_tags_db},
    {NS_G_SIZE, "size", ns_tags_size},
  };
  for (size_t i = 0; i < sizeof getters / sizeof getters[0]; i++)
    ns_one[getters[i].slot] = ns_fn(getters[i].name, getters[i].thunk, 0);

  ScrDyn *p = ns_one[NS_P_DB] = scr_dyn_new_obj();
  ns_method(p, "open", ns_db_m_open);
  ns_method(p, "close", ns_db_m_close);
  ns_method(p, "prepare", ns_db_m_prepare);
  ns_method(p, "exec", ns_db_m_exec);
  ns_method(p, "function", ns_db_m_function);
  ns_method(p, "createTagStore", ns_db_m_create_tag_store);
  ns_method(p, "location", ns_db_m_location);
  ns_method(p, "aggregate", ns_db_m_aggregate);
  ns_method(p, "createSession", ns_db_m_create_session);
  ns_method(p, "applyChangeset", ns_db_m_apply_changeset);
  ns_method(p, "enableLoadExtension", ns_db_m_enable_load_extension);
  ns_method(p, "enableDefensive", ns_db_m_enable_defensive);
  ns_method(p, "loadExtension", ns_db_m_load_extension);
  ns_method(p, "setAuthorizer", ns_db_m_set_authorizer);
  ns_symbol_prop(p, "dispose", NULL, ns_fn("[Symbol.dispose]", ns_db_m_dispose, 0));

  p = ns_one[NS_P_STMT] = scr_dyn_new_obj();
  ns_method(p, "iterate", ns_stmt_iterate);
  ns_method(p, "all", ns_stmt_all);
  ns_method(p, "get", ns_stmt_get);
  ns_method(p, "run", ns_stmt_run);
  ns_method(p, "columns", ns_stmt_columns);
  ns_method(p, "setAllowBareNamedParameters", ns_stmt_set_bare);
  ns_method(p, "setAllowUnknownNamedParameters", ns_stmt_set_unknown);
  ns_method(p, "setReadBigInts", ns_stmt_set_big);
  ns_method(p, "setReturnArrays", ns_stmt_set_arrays);

  p = ns_one[NS_P_SESSION] = scr_dyn_new_obj();
  ns_method(p, "changeset", ns_session_changeset);
  ns_method(p, "patchset", ns_session_patchset);
  ns_method(p, "close", ns_session_close);
  ns_symbol_prop(p, "dispose", NULL, ns_fn("[Symbol.dispose]", ns_session_dispose, 0));

  p = ns_one[NS_P_TAGS] = scr_dyn_new_obj();
  ns_method(p, "get", ns_tags_get);
  ns_method(p, "all", ns_tags_all);
  ns_method(p, "iterate", ns_tags_iterate);
  ns_method(p, "run", ns_tags_run);
  ns_method(p, "clear", ns_tags_m_clear);

  ScrDyn *ip = ns_one[NS_P_ITERPROTO] = scr_dyn_new_obj();
  ns_method(ip, "map", ns_it_map);
  ns_method(ip, "filter", ns_it_filter);
  ns_method(ip, "take", ns_it_take);
  ns_method(ip, "drop", ns_it_drop);
  ns_method(ip, "flatMap", ns_it_flatmap);
  ns_method(ip, "reduce", ns_it_reduce);
  ns_method(ip, "toArray", ns_it_toarray);
  ns_method(ip, "forEach", ns_it_foreach);
  ns_method(ip, "some", ns_it_some);
  ns_method(ip, "every", ns_it_every);
  ns_method(ip, "find", ns_it_find);
  ns_symbol_prop(ip, "iterator", NULL, ns_fn("[Symbol.iterator]", ns_return_this, 0));
  /* for-of and spread look the method up under the checker's name for it. */
  ns_method(ip, "__@iterator@0", ns_return_this);

  p = ns_one[NS_P_ITER] = scr_dyn_new_obj();
  scr_dyn_obj_set_proto(p, ip);
  scr_dyn_obj_set_ctor_name(p, "StatementSyncIterator");
  ns_method(p, "next", ns_iter_next);
  ns_method(p, "return", ns_iter_return);

  p = ns_one[NS_P_HELPER] = scr_dyn_new_obj();
  scr_dyn_obj_set_proto(p, ip);
  ns_method(p, "next", ns_help_next);
  ns_method(p, "return", ns_help_return);

  ns_one[NS_C_DB] = ns_class("DatabaseSync", ns_database_ctor, ns_one[NS_P_DB]);
  ns_one[NS_C_STMT] = ns_class("StatementSync", ns_illegal_ctor, ns_one[NS_P_STMT]);
  ns_one[NS_C_SESSION] = ns_class("Session", ns_illegal_ctor, ns_one[NS_P_SESSION]);
  ns_one[NS_C_BACKUP] = ns_fn("backup", ns_backup_fn, 2);

  ScrDyn *k = ns_one[NS_CONSTANTS] = scr_dyn_new_obj();
  for (size_t i = 0; i < sizeof ns_constants / sizeof ns_constants[0]; i++)
    ns_set(k, ns_constants[i].name, scr_dyn_new_num((double)ns_constants[i].value));
}

/* 0 the CommonJS exports (require, and the default export), 1 the ESM
 * namespace, 2 DatabaseSync, 3 StatementSync, 4 Session, 5 constants,
 * 6 backup. +1. */
ScrDyn *scr_node_sqlite_value(double which) {
  static const int slots[] = { NS_EXPORTS, NS_NAMESPACE, NS_C_DB, NS_C_STMT, NS_C_SESSION, NS_CONSTANTS, NS_C_BACKUP };
  ns_boot();
  int i = (int)which;
  if (i == 0 && ns_one[NS_EXPORTS] == NULL) {
    ScrDyn *o = ns_one[NS_EXPORTS] = scr_dyn_new_obj();
    ns_set(o, "DatabaseSync", scr_dyn_retain(ns_one[NS_C_DB]));
    ns_set(o, "StatementSync", scr_dyn_retain(ns_one[NS_C_STMT]));
    ns_set(o, "Session", scr_dyn_retain(ns_one[NS_C_SESSION]));
    ns_set(o, "constants", scr_dyn_retain(ns_one[NS_CONSTANTS]));
    ns_set(o, "backup", scr_dyn_retain(ns_one[NS_C_BACKUP]));
  }
  if (i == 1 && ns_one[NS_NAMESPACE] == NULL) {
    ScrDyn *exports = scr_node_sqlite_value(0);
    ScrDyn *o = scr_dyn_new_obj_null_proto();
    ns_set(o, "DatabaseSync", scr_dyn_retain(ns_one[NS_C_DB]));
    ns_set(o, "Session", scr_dyn_retain(ns_one[NS_C_SESSION]));
    ns_set(o, "StatementSync", scr_dyn_retain(ns_one[NS_C_STMT]));
    ns_set(o, "backup", scr_dyn_retain(ns_one[NS_C_BACKUP]));
    ns_set(o, "constants", scr_dyn_retain(ns_one[NS_CONSTANTS]));
    ns_set(o, "default", exports);
    scr_dyn_mark_module_ns(o);
    ns_one[NS_NAMESPACE] = o;
  }
  return scr_dyn_retain(ns_one[slots[i]]);
}
