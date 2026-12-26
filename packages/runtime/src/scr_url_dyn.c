/* URL as a checked-dynamic handle (SCR_DYNH_URL, SCR_DYNH_SEARCHPARAMS): a URL that enters an 'unknown' slot
 * (an untyped class field, a package's own JavaScript) keeps its identity, its getters and setters and its
 * methods. Linked only into programs that use both URL and the dynamic tree. */
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const char *const scr_url_member_names[11] = {
    "href", "origin", "protocol", "username", "password", "host", "hostname", "port", "pathname", "search", "hash",
};
typedef ScrStr *(*ScrUrlGetter)(ScrUrl *);
static const ScrUrlGetter scr_url_getters[11] = {
    scr_url_href, scr_url_origin, scr_url_protocol, scr_url_username, scr_url_password, scr_url_host,
    scr_url_hostname, scr_url_port, scr_url_pathname, scr_url_search, scr_url_hash,
};

static bool scr_url_name_is(const char *key, size_t key_len, const char *name) {
  return strlen(name) == key_len && memcmp(key, name, key_len) == 0;
}

static ScrDyn *scr_url_take_str(ScrStr *s /*moves*/) {
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

static void scr_url_not_a_function(const char *what) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "%s is not a function", what);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
}

static ScrDyn *scr_url_dynh_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                   const char *what) {
  (void)self;
  (void)args;
  (void)argc;
  if (strcmp(method, "toString") == 0 || strcmp(method, "toJSON") == 0) return scr_url_take_str(scr_url_href((ScrUrl *)h));
  scr_url_not_a_function(what);
  return NULL;
}

static ScrDyn *scr_url_dynh_get(void *h, const char *key, size_t key_len) {
  ScrUrl *u = (ScrUrl *)h;
  for (int i = 0; i < 11; i++) {
    if (scr_url_name_is(key, key_len, scr_url_member_names[i])) return scr_url_take_str(scr_url_getters[i](u));
  }
  if (scr_url_name_is(key, key_len, "searchParams")) {
    ScrSearchParams *sp = scr_url_search_params(u); /* +1, the URL's one live view */
    ScrDyn *b = scr_dyn_new_handle(sp, SCR_DYNH_SEARCHPARAMS);
    scr_sp_release(sp);
    return b;
  }
  if (scr_url_name_is(key, key_len, "toString")) return scr_dyn_method_value("toString");
  if (scr_url_name_is(key, key_len, "toJSON")) return scr_dyn_method_value("toJSON");
  return NULL;
}

static bool scr_url_dynh_has(void *h, const char *key, size_t key_len) {
  (void)h;
  for (int i = 0; i < 11; i++) {
    if (scr_url_name_is(key, key_len, scr_url_member_names[i])) return true;
  }
  return scr_url_name_is(key, key_len, "searchParams") || scr_url_name_is(key, key_len, "toString") ||
         scr_url_name_is(key, key_len, "toJSON");
}

static bool scr_url_dynh_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  /* scr_url_set_part's numbering */
  static const char *const parts[9] = {"pathname", "search", "hash", "port", "hostname", "host", "username",
                                       "password", "href"};
  int part = -1;
  for (int i = 0; i < 9; i++) {
    if (scr_url_name_is(key, key_len, parts[i])) part = i;
  }
  const bool protocol = scr_url_name_is(key, key_len, "protocol");
  if (part < 0 && !protocol) {
    if (scr_url_name_is(key, key_len, "origin") || scr_url_name_is(key, key_len, "searchParams")) {
      /* accessors without a setter: strict mode's TypeError */
      char msg[120];
      int n = snprintf(msg, sizeof msg, "Cannot set property %.*s of #<URL> which has only a getter", (int)key_len, key);
      scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
      return true;
    }
    return false;
  }
  ScrStr *s = scr_dyn_string_coerce_js(value);
  if (s == NULL || scr_exc_pending()) {
    if (s != NULL) scr_str_release(s);
    return true;
  }
  if (protocol) scr_url_set_protocol((ScrUrl *)h, s);
  else scr_url_set_part((ScrUrl *)h, (double)part, s);
  scr_str_release(s);
  return true;
}

static const ScrDynHandleOps scr_url_dynh_ops = {
    .cls = "URL",
    .retain = &scr_url_retain_v,
    .release = &scr_url_release_v,
    .invoke = &scr_url_dynh_invoke,
    .get = &scr_url_dynh_get,
    .set = &scr_url_dynh_set,
    .builtin = &scr_url_dynh_invoke,
    .has = &scr_url_dynh_has,
};

/* ── URLSearchParams ─────────────────────────────────────────────────── */

static const char *const scr_sp_method_names[12] = {
    "append", "delete", "get", "getAll", "has", "set", "sort", "toString", "forEach", "entries", "keys", "values",
};

/* entries()/keys()/values(): live over the list, as Node's (an index into it; nothing is latched at the end). */
enum { SCR_SPIT_ENTRIES, SCR_SPIT_KEYS, SCR_SPIT_VALUES };
typedef struct ScrSpIter {
  size_t rc;
  ScrSearchParams *sp; /* +1 */
  double at;
  int what;
} ScrSpIter;

static void *scr_spit_retain(void *h) {
  ((ScrSpIter *)h)->rc++;
  return h;
}
static void scr_spit_release(void *h) {
  ScrSpIter *it = (ScrSpIter *)h;
  if (--it->rc != 0) return;
  scr_sp_release(it->sp);
  free(it);
}

static ScrDyn *scr_spit_new(ScrSearchParams *sp, int what) {
  ScrSpIter *it = (ScrSpIter *)calloc(1, sizeof *it);
  if (it == NULL) scr_trap("scriptc: out of memory\n");
  it->rc = 1;
  it->sp = (ScrSearchParams *)scr_sp_retain_v(sp);
  it->what = what;
  ScrDyn *d = scr_dyn_new_handle(it, SCR_DYNH_SPITER); /* retains */
  scr_spit_release(it);
  return d;
}

/* The value at index i, as next() and util.inspect answer it. */
static ScrDyn *scr_spit_item(const ScrSpIter *it, double i) {
  if (it->what == SCR_SPIT_KEYS) return scr_url_take_str(scr_sp_key_at(it->sp, i));
  if (it->what == SCR_SPIT_VALUES) return scr_url_take_str(scr_sp_val_at(it->sp, i));
  ScrDyn *pair = scr_dyn_new_arr();
  scr_dyn_arr_push(pair, scr_url_take_str(scr_sp_key_at(it->sp, i)));
  scr_dyn_arr_push(pair, scr_url_take_str(scr_sp_val_at(it->sp, i)));
  return pair;
}

static bool scr_sp_is_iterator_key(const char *name) { return strncmp(name, "__@iterator@", 12) == 0; }

static ScrDyn *scr_spit_iterate(void *h, ScrDyn *self) {
  (void)h;
  return scr_dyn_retain(self);
}

static ScrDyn *scr_spit_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                               const char *what) {
  (void)args;
  (void)argc;
  ScrSpIter *it = (ScrSpIter *)h;
  if (scr_sp_is_iterator_key(method)) return scr_dyn_retain(self);
  if (strcmp(method, "%rest") == 0) {
    ScrDyn *out = scr_dyn_new_arr();
    for (double i = it->at; i < scr_sp_size(it->sp); i++) scr_dyn_arr_push(out, scr_spit_item(it, i));
    return out;
  }
  if (strcmp(method, "next") != 0) {
    scr_url_not_a_function(what);
    return NULL;
  }
  const bool done = it->at >= scr_sp_size(it->sp);
  ScrDyn *out = scr_dyn_new_obj();
  scr_dyn_obj_set(out, "value", 5, done ? scr_dyn_retain(scr_dyn_undefined()) : scr_spit_item(it, it->at++));
  scr_dyn_obj_set(out, "done", 4, scr_dyn_new_bool(done));
  return out;
}

static ScrDyn *scr_spit_get(void *h, const char *key, size_t key_len) {
  (void)h;
  if (scr_url_name_is(key, key_len, "next")) return scr_dyn_method_value("next");
  return NULL;
}

static bool scr_spit_has(void *h, const char *key, size_t key_len) {
  (void)h;
  return scr_url_name_is(key, key_len, "next");
}

static bool scr_spit_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h;
  (void)key;
  (void)key_len;
  (void)value;
  return false;
}

static const ScrDynHandleOps scr_spit_ops = {
    .cls = "URLSearchParams Iterator",
    .retain = &scr_spit_retain,
    .release = &scr_spit_release,
    .invoke = &scr_spit_invoke,
    .get = &scr_spit_get,
    .set = &scr_spit_set,
    .builtin = &scr_spit_invoke,
    .has = &scr_spit_has,
    .iterate = &scr_spit_iterate,
};

static ScrDyn *scr_sp_iterate(void *h, ScrDyn *self) {
  (void)self;
  return scr_spit_new((ScrSearchParams *)h, SCR_SPIT_ENTRIES);
}

static ScrStr *scr_sp_arg(ScrDyn *const *args, size_t argc, size_t i) {
  if (i < argc) return scr_dyn_string_coerce_js(args[i]);
  return scr_str_new("undefined", 9);
}

/* [name, value] pairs, the form util.inspect walks. */
static ScrDyn *scr_sp_pairs(ScrSearchParams *sp) {
  ScrDyn *out = scr_dyn_new_arr();
  for (double i = 0; i < scr_sp_size(sp); i++) {
    ScrDyn *pair = scr_dyn_new_arr();
    scr_dyn_arr_push(pair, scr_url_take_str(scr_sp_key_at(sp, i)));
    scr_dyn_arr_push(pair, scr_url_take_str(scr_sp_val_at(sp, i)));
    scr_dyn_arr_push(out, pair);
  }
  return out;
}

static ScrDyn *scr_sp_dynh_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                  const char *what) {
  ScrSearchParams *sp = (ScrSearchParams *)h;
  if (strcmp(method, "sort") == 0) {
    scr_sp_sort(sp);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "toString") == 0) return scr_url_take_str(scr_sp_to_string(sp));
  if (strcmp(method, "%pairs") == 0) return scr_sp_pairs(sp);
  if (strcmp(method, "forEach") == 0) {
    if (argc == 0 || args[0]->kind != SCR_DYN_FUNC) {
      static const char msg[] = "The \"callback\" argument must be of type function";
      scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
      return NULL;
    }
    for (double i = 0; i < scr_sp_size(sp); i++) {
      ScrDyn *call[3];
      call[0] = scr_url_take_str(scr_sp_val_at(sp, i));
      call[1] = scr_url_take_str(scr_sp_key_at(sp, i));
      call[2] = scr_dyn_retain(self);
      scr_dyn_this_push_dyn(argc > 1 ? args[1] : scr_dyn_undefined());
      ScrDyn *r = scr_dyn_call(args[0], call, 3, "callback");
      scr_dyn_this_pop();
      for (int k = 0; k < 3; k++) scr_dyn_release(call[k]);
      if (r == NULL) return NULL;
      scr_dyn_release(r);
    }
    return scr_dyn_retain(scr_dyn_undefined());
  }
  const bool named = strcmp(method, "get") == 0 || strcmp(method, "getAll") == 0 || strcmp(method, "has") == 0 ||
                     strcmp(method, "delete") == 0;
  const bool paired = strcmp(method, "append") == 0 || strcmp(method, "set") == 0;
  if (strcmp(method, "entries") == 0 || scr_sp_is_iterator_key(method)) return scr_spit_new(sp, SCR_SPIT_ENTRIES);
  if (strcmp(method, "keys") == 0) return scr_spit_new(sp, SCR_SPIT_KEYS);
  if (strcmp(method, "values") == 0) return scr_spit_new(sp, SCR_SPIT_VALUES);
  if (!named && !paired) {
    scr_url_not_a_function(what);
    return NULL;
  }
  if (argc < (paired ? 2u : 1u)) {
    static const char one[] = "The \"name\" argument must be specified";
    static const char two[] = "The \"name\" and \"value\" arguments must be specified";
    const char *m = paired ? two : one;
    scr_throw_error_msg(SCR_ERR_TYPE, m, strlen(m));
    return NULL;
  }
  ScrStr *name = scr_sp_arg(args, argc, 0);
  if (name == NULL || scr_exc_pending()) {
    if (name != NULL) scr_str_release(name);
    return NULL;
  }
  /* has/delete take an optional value; undefined means none */
  const bool with_value = paired || ((strcmp(method, "has") == 0 || strcmp(method, "delete") == 0) && argc > 1 &&
                                     args[1]->kind != SCR_DYN_UNDEF);
  ScrStr *value = NULL;
  if (with_value) {
    value = scr_sp_arg(args, argc, 1);
    if (value == NULL || scr_exc_pending()) {
      if (value != NULL) scr_str_release(value);
      scr_str_release(name);
      return NULL;
    }
  }
  ScrDyn *out = NULL;
  if (strcmp(method, "get") == 0) {
    ScrStr *v = scr_sp_get(sp, name);
    out = v != NULL ? scr_url_take_str(v) : scr_dyn_new_null();
  } else if (strcmp(method, "getAll") == 0) {
    out = scr_dyn_new_arr();
    for (double i = 0; i < scr_sp_size(sp); i++) {
      ScrStr *k = scr_sp_key_at(sp, i);
      if (scr_str_eq(k, name)) scr_dyn_arr_push(out, scr_url_take_str(scr_sp_val_at(sp, i)));
      scr_str_release(k);
    }
  } else if (strcmp(method, "has") == 0) {
    out = scr_dyn_new_bool(value != NULL ? scr_sp_has_value(sp, name, value) : scr_sp_has(sp, name));
  } else {
    if (strcmp(method, "append") == 0) scr_sp_append(sp, name, value);
    else if (strcmp(method, "set") == 0) scr_sp_set(sp, name, value);
    else if (value != NULL) scr_sp_delete_value(sp, name, value);
    else scr_sp_delete(sp, name);
    out = scr_dyn_retain(scr_dyn_undefined());
  }
  if (value != NULL) scr_str_release(value);
  scr_str_release(name);
  return out;
}

static ScrDyn *scr_sp_dynh_get(void *h, const char *key, size_t key_len) {
  if (scr_url_name_is(key, key_len, "size")) return scr_dyn_new_num(scr_sp_size((ScrSearchParams *)h));
  for (int i = 0; i < 12; i++) {
    if (scr_url_name_is(key, key_len, scr_sp_method_names[i])) return scr_dyn_method_value(scr_sp_method_names[i]);
  }
  return NULL;
}

static bool scr_sp_dynh_has(void *h, const char *key, size_t key_len) {
  (void)h;
  for (int i = 0; i < 12; i++) {
    if (scr_url_name_is(key, key_len, scr_sp_method_names[i])) return true;
  }
  return scr_url_name_is(key, key_len, "size");
}

static bool scr_sp_dynh_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h;
  (void)key;
  (void)key_len;
  (void)value;
  return false;
}

static const ScrDynHandleOps scr_sp_dynh_ops = {
    .cls = "URLSearchParams",
    .retain = &scr_sp_retain_v,
    .release = &scr_sp_release_v,
    .invoke = &scr_sp_dynh_invoke,
    .get = &scr_sp_dynh_get,
    .set = &scr_sp_dynh_set,
    .builtin = &scr_sp_dynh_invoke,
    .has = &scr_sp_dynh_has,
    .iterate = &scr_sp_iterate,
};

void scr_url_dyn_install(void) {
  scr_dyn_handle_install(SCR_DYNH_URL, &scr_url_dynh_ops);
  scr_dyn_handle_install(SCR_DYNH_SEARCHPARAMS, &scr_sp_dynh_ops);
  scr_dyn_handle_install(SCR_DYNH_SPITER, &scr_spit_ops);
}
