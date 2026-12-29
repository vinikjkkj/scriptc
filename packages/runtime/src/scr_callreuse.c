/* A LOOP THAT REUSES AN EARLIER CALL RESULT (ir/call-reuse.ts). Compiled only for a program with such a loop (-DSCR_CALLREUSE).
 *
 * The emitted site keeps a small cache that lives in one dyn array local, so it is released like any other local:
 *   [0] the state (bytes), [1 .. w] the key being built, then SCR_CR_WAYS entries of w key slots and one result.
 * Purity is judged by an epoch: every operation that may write older state or run code the compiler did not mark bumps it, and an
 * entry is valid only while the epoch is the one seen when it was stored. A call is stored only when the epoch did not move. */
#include "scr_runtime.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SCR_CR_WAYS 4u
#define SCR_CR_GIVE_UP 16u

typedef struct {
  uint64_t epoch, call_epoch;
  uint32_t width, at, used, next, misses, hits;
  uint8_t bad, objskip, off, pad;
} ScrCrState;

uint64_t scr_cr_epoch;
/* Set when the eval engine starts: its values and getters run code no mark covers. */
bool scr_cr_engine_live;
static const ScrCrFn *cr_fns;
static size_t cr_nfns;
static unsigned long long cr_n_find, cr_n_hit, cr_n_store, cr_n_flush, cr_n_door;
static const char *cr_stats_to; /* SCRIPTC_CALLREUSE_STATS: a path holding a '/' is a file, anything else stderr */

static void cr_line(FILE *o) {
  fprintf(o, "scriptc callreuse: find=%llu hit=%llu store=%llu flush=%llu door=%llu epoch=%llu\n", cr_n_find, cr_n_hit, cr_n_store,
          cr_n_flush, cr_n_door, (unsigned long long)scr_cr_epoch);
}

/* LAB ONLY: why each call kept nothing, counted by the kind of its first key value. */
typedef struct { char *key; unsigned long long n; } CrRow;
static CrRow cr_why[1024], cr_marks[1024];
static size_t cr_nwhy, cr_nmarks;
static const char *cr_first;
static char cr_reason[256];
static const ScrCrLabName *cr_names;
static size_t cr_nnames;
static int cr_more(const void *a, const void *b);
/* LAB ONLY: cumulative counters, rewritten to $SCR_CR_LAB_OUT every 500th lookup (the app is killed, atexit does not run). */
extern unsigned long long scr_cr_lab_dyncalls;
static const char *cr_lab_path;
/* LAB ONLY: the time the pass's own code takes, in timestamp ticks, per part; calibrated against the monotonic clock. */
#include <time.h>
#include <x86intrin.h>
static unsigned long long cr_t_key, cr_t_find, cr_t_store, cr_t_hit, cr_t_loop, cr_t_door, cr_t_begin;
static unsigned long long cr_cal_tsc, cr_cal_ns;
static unsigned long long cr_hk[4], cr_sk[4];
static unsigned long long cr_now_ns(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (unsigned long long)t.tv_sec * 1000000000ull + (unsigned long long)t.tv_nsec;
}
static int cr_kind_at(const char *k) {
  if (k == NULL) return 3;
  if (strcmp(k, "number") == 0) return 0;
  if (strcmp(k, "string") == 0) return 1;
  return strcmp(k, "null") == 0 || strcmp(k, "undefined") == 0 ? 2 : 3;
}
static void cr_lab_time(FILE *o) {
  unsigned long long empty = ~0ull;
  for (int i = 0; i < 1000; i++) {
    const unsigned long long a = __rdtsc(), b = __rdtsc();
    if (b - a < empty) empty = b - a;
  }
  const double per = (double)(__rdtsc() - cr_cal_tsc) / (double)(cr_now_ns() - cr_cal_ns);
  fprintf(o, "CRTIME ticks_per_ns=%.3f empty_pair=%llu key=%llu find=%llu store=%llu hit=%llu loop=%llu door=%llu\n", per, empty, cr_t_key, cr_t_find, cr_t_store,
          cr_t_hit, cr_t_loop, cr_t_door);
  fprintf(o, "CRKIND hit number=%llu string=%llu nullish=%llu other=%llu store number=%llu string=%llu nullish=%llu other=%llu\n", cr_hk[0], cr_hk[1], cr_hk[2], cr_hk[3], cr_sk[0], cr_sk[1], cr_sk[2], cr_sk[3]);
}
static void cr_lab_write(void) {
  FILE *o = fopen(cr_lab_path, "w");
  if (o == NULL) return;
  fprintf(o, "CRLAB find=%llu hit=%llu store=%llu flush=%llu door=%llu dyncalls=%llu epoch=%llu\n", cr_n_find, cr_n_hit, cr_n_store, cr_n_flush, cr_n_door,
          scr_cr_lab_dyncalls, (unsigned long long)scr_cr_epoch);
  qsort(cr_why, cr_nwhy, sizeof cr_why[0], cr_more);
  qsort(cr_marks, cr_nmarks, sizeof cr_marks[0], cr_more);
  cr_lab_time(o);
  for (size_t i = 0; i < cr_nwhy && i < 80; i++) fprintf(o, "CRWHY %llu %s\n", cr_why[i].n, cr_why[i].key);
  for (size_t i = 0; i < cr_nmarks && i < 80; i++) fprintf(o, "CRMARK %llu %s\n", cr_marks[i].n, cr_marks[i].key);
  fclose(o);
}

static void cr_stats(void) {
  if (strchr(cr_stats_to, '/') == NULL) {
    cr_line(stderr);
    return;
  }
  FILE *o = fopen(cr_stats_to, "w");
  if (o == NULL) return;
  cr_line(o);
  fclose(o);
}

void scr_cr_set_table(const ScrCrFn *tab, size_t n) {
  cr_fns = tab;
  cr_nfns = n;
  cr_lab_path = getenv("SCR_CR_LAB_OUT");
  cr_cal_tsc = __rdtsc();
  cr_cal_ns = cr_now_ns();
  cr_stats_to = getenv("SCRIPTC_CALLREUSE_STATS");
  if (cr_stats_to != NULL) atexit(cr_stats);
}

void scr_cr_lab_names(const ScrCrLabName *t, size_t n) {
  cr_names = t;
  cr_nnames = n;
}
static void cr_count(CrRow *t, size_t *n, const char *key) {
  for (size_t i = 0; i < *n; i++)
    if (strcmp(t[i].key, key) == 0) {
      t[i].n++;
      return;
    }
  if (*n == 1024) return;
  t[*n].key = strdup(key);
  t[(*n)++].n = 1;
}
static void cr_bumped(const char *why) {
  if (cr_first == NULL) cr_first = why;
  cr_count(cr_marks, &cr_nmarks, why);
}
void scr_cr_lab_mark(const ScrStr *why) {
  cr_bumped((const char *)why->data);
  scr_cr_epoch++;
}
void scr_cr_lab_row(const char *why) {
  cr_bumped(why);
  scr_cr_epoch++;
}
static int cr_more(const void *a, const void *b) {
  const unsigned long long x = ((const CrRow *)a)->n, y = ((const CrRow *)b)->n;
  return x < y ? 1 : x > y ? -1 : 0;
}

static const ScrCrFn *cr_lookup(const void *fn) {
  for (size_t i = 0; i < cr_nfns; i++) if (cr_fns[i].fn == fn) return &cr_fns[i];
  return NULL;
}

/* A function value entered while a loop with a cache runs (scr_dyn_call): a body that carries no marks bumps for itself. */
void scr_cr_door(const ScrClosure *c) {
  const unsigned long long t0 = __rdtsc();
  cr_n_door++;
  if (c != NULL) {
    const ScrCrFn *f = cr_lookup(c->fn);
    if (f != NULL && (f->flags & SCR_CR_MARKS) != 0) { cr_t_door += __rdtsc() - t0; return; }
  }
  {
    static char buf[1024][96];
    static const void *seen[1024];
    static size_t ns;
    const char *why = c == NULL ? "door: proxy, engine or not a function value" : "door: a body not in any table";
    if (c != NULL) {
      size_t i = 0;
      while (i < ns && seen[i] != c->fn) i++;
      if (i == ns && ns < 1024) {
        const char *name = "?";
        for (size_t k = 0; k < cr_nnames; k++)
          if (cr_names[k].fn == c->fn) name = cr_names[k].name;
        seen[ns] = c->fn;
        snprintf(buf[ns++], sizeof buf[0], "door: %s", name);
      }
      if (i < ns) why = buf[i];
    }
    cr_bumped(why);
  }
  scr_cr_epoch++;
  cr_t_door += __rdtsc() - t0;
}

ScrClosure *scr_cr_door_fn(ScrClosure *c) {
  if (scr_cr_watch) scr_cr_door(c);
  return scr_closure_retain(c);
}

double scr_cr_enter(void) {
  const bool was = scr_cr_watch;
  scr_cr_watch = true;
  return was ? 1.0 : 0.0;
}

void scr_cr_leave(double was) { scr_cr_watch = was != 0.0; }

static ScrCrState *cr_state(const ScrDyn *c) { return (ScrCrState *)(void *)c->v.arr.items[0]->v.bytes->data; }

static void cr_set(ScrDyn *c, size_t i, ScrDyn *v) {
  ScrDyn *old = c->v.arr.items[i];
  c->v.arr.items[i] = scr_dyn_retain(v);
  scr_dyn_release(old);
}

ScrDyn *scr_cr_new(double width) {
  const unsigned long long t0 = __rdtsc();
  const uint32_t w = (uint32_t)width;
  ScrDyn *c = scr_dyn_new_arr();
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)sizeof(ScrCrState));
  scr_dyn_arr_push(c, scr_dyn_new_bytes_ref(b));
  scr_bytes_release(b);
  const size_t slots = w + SCR_CR_WAYS * (w + 1u);
  for (size_t i = 0; i < slots; i++) scr_dyn_arr_push(c, scr_dyn_retain(scr_dyn_undefined()));
  ScrCrState *s = cr_state(c);
  memset(s, 0, sizeof *s);
  s->width = w;
  s->epoch = scr_cr_epoch;
  cr_t_loop += __rdtsc() - t0;
  return c;
}

static void cr_flush(ScrDyn *c, ScrCrState *s) {
  if (s->used != 0) {
    cr_n_flush++;
    ScrDyn *u = scr_dyn_undefined();
    for (size_t i = 1u + s->width; i < (size_t)c->v.arr.len; i++) cr_set(c, i, u); /* the key being built stays */
    s->used = s->next = 0;
  }
  s->epoch = scr_cr_epoch;
}

void scr_cr_end(ScrDyn *c) {
  const unsigned long long t0 = __rdtsc();
  ScrCrState *s = cr_state(c);
  cr_flush(c, s);
  cr_t_loop += __rdtsc() - t0;
}

static char cr_bad_why[200];
static const char *cr_bad_kind;
static unsigned cr_argn;
void scr_cr_begin(ScrDyn *c) {
  cr_t_begin = __rdtsc();
  ScrCrState *s = cr_state(c);
  cr_bad_why[0] = 0;
  cr_argn = 0;
  cr_bad_kind = NULL;
  s->at = 0;
  s->bad = 0;
  s->objskip = 0;
}

static bool cr_primitive(const ScrDyn *v) {
  switch (v->kind) {
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF:
  case SCR_DYN_BOOL:
  case SCR_DYN_STR: return true;
  case SCR_DYN_NUM: return v->v.num == v->v.num;
  default: return false;
  }
}

static const char *cr_kindname(int k) {
  switch (k) {
  case SCR_DYN_NULL: return "null";
  case SCR_DYN_UNDEF: return "undefined";
  case SCR_DYN_BOOL: return "boolean";
  case SCR_DYN_STR: return "string";
  case SCR_DYN_NUM: return "number";
  case SCR_DYN_BIG: return "bigint";
  case SCR_DYN_BYTES: return "bytes";
  case SCR_DYN_OBJ: return "object";
  case SCR_DYN_ARR: return "array";
  case SCR_DYN_FUNC: return "function";
  case SCR_DYN_OBJINST: return "instance";
  default: return "other";
  }
}
static void cr_why_bad(const char *a, const char *b, const char *c) {
  if (cr_bad_why[0] == 0) snprintf(cr_bad_why, sizeof cr_bad_why, "%s %s: %s (argument %u)", a, b, c, cr_argn);
}

static void cr_push(ScrDyn *c, ScrCrState *s, ScrDyn *v) {
  if (s->at >= s->width) {
    s->bad = 1;
    return;
  }
  cr_set(c, 1u + s->at++, v);
}

/* An argument the callee uses as a value: only a primitive can stand in a key. */
void scr_cr_arg(ScrDyn *c, ScrDyn *v) {
  ScrCrState *s = cr_state(c);
  cr_argn++;
  if (cr_argn == 1) cr_bad_kind = cr_kindname(v->kind);
  if (cr_primitive(v)) cr_push(c, s, v);
  else {
    s->bad = 1;
    cr_why_bad("value argument", cr_kindname(v->kind), "not a key value");
  }
}

/* An argument the callee only tests and reads by constant names: a primitive stands for itself, an object for the values read. */
void scr_cr_obj(ScrDyn *c, ScrDyn *v) {
  ScrCrState *s = cr_state(c);
  cr_argn++;
  if (cr_primitive(v)) {
    s->objskip = 1;
    cr_push(c, s, v);
  } else if (v->kind == SCR_DYN_OBJ || v->kind == SCR_DYN_OBJINST) {
    s->objskip = 0;
    cr_push(c, s, c->v.arr.items[0]); /* the state cell: no argument can be it */
  } else {
    s->bad = 1;
    cr_why_bad("object argument", cr_kindname(v->kind), "not readable by name");
  }
}

/* The one data row of `cls` under `name`, NULL when there is none, more than one, or it is no plain field. A key names its fields by
 * literals and a class descriptor never changes, so the last few answers are kept: a class of dozens of members is scanned once. */
static const ScrDynClassMember *cr_row(const ScrDynClass *cls, const ScrStr *name) {
  static struct {
    const ScrDynClass *cls;
    const ScrStr *name;
    const ScrDynClassMember *row;
  } memo[8];
  static unsigned next;
  for (unsigned i = 0; i < 8; i++)
    if (memo[i].cls == cls && memo[i].name == name) return memo[i].row;
  const ScrDynClassMember *row = NULL;
  for (size_t i = 0; i < cls->nmembers; i++) {
    const ScrDynClassMember *m = &cls->members[i];
    if (m->len != name->len || memcmp(m->name, name->data, name->len) != 0) continue;
    if (row != NULL) {
      row = NULL;
      break;
    }
    row = m;
  }
  if (row != NULL && (row->get == NULL || row->call != NULL || row->value != NULL || (row->accl & 1) != 0)) row = NULL;
  if (name->rc == SCR_STR_IMMORTAL) {
    memo[next].cls = cls;
    memo[next].name = name;
    memo[next].row = row;
    next = (next + 1) & 7;
  }
  return row;
}

/* v[name] when it is plain data, +1; NULL when reading it could run code, or answers something this unit does not judge. */
static ScrDyn *cr_plain(const ScrDyn *v, const ScrStr *name) {
  if (v->kind == SCR_DYN_OBJ) {
    if (v->rc == SIZE_MAX) return NULL;
    ScrDyn *m = scr_dyn_obj_get(v, name->data, name->len);
    return m != NULL ? scr_dyn_retain(m) : NULL;
  }
  if (v->kind != SCR_DYN_OBJINST) return NULL;
  const ScrDynClass *cls = v->v.inst.cls;
  if (cls->vt) return NULL; /* a hierarchy: the row of the static class need not be the one a read finds */
  /* A read looks in the instance's property table first. The marker a declared field leaves there (its place in the key order) is no value;
   * any other row under the name would answer the read, so it is not judged here. */
  const ScrDyn *props = scr_dyn_objinst_props_table(v);
  if (props != NULL) {
    const ScrDynEntry *p = scr_dyn_props_find(props, name->data, name->len);
    if (p != NULL && (p->plain_prop || p->value->kind != SCR_DYN_ARR || p->value->v.arr.len != 6)) return NULL;
  }
  const ScrDynClassMember *row = cr_row(cls, name);
  if (row == NULL) return NULL;
  ScrDyn *got = row->get(v->v.inst.o);
  /* a field `delete` removed: what a read answers then is not judged here */
  if (got == scr_dyn_absent()) {
    scr_dyn_release(got);
    return NULL;
  }
  return got;
}

void scr_cr_field(ScrDyn *c, ScrDyn *v, ScrStr *name) {
  ScrCrState *s = cr_state(c);
  if (s->bad) return;
  if (s->objskip) {
    cr_push(c, s, scr_dyn_undefined());
    return;
  }
  ScrDyn *got = cr_plain(v, name);
  if (got != NULL && cr_primitive(got)) cr_push(c, s, got);
  else {
    s->bad = 1;
    static char fact[160];
    const char *why = "absent or not data";
    if (got != NULL) why = cr_kindname(got->kind);
    else if (v->kind == SCR_DYN_OBJINST) {
      const ScrDynClass *cls = v->v.inst.cls;
      const ScrDyn *tab = scr_dyn_objinst_props_table(v);
      const ScrDynEntry *p = tab != NULL ? scr_dyn_props_find(tab, name->data, name->len) : NULL;
      unsigned rows = 0;
      int flags = 0;
      for (size_t i = 0; i < cls->nmembers; i++)
        if (cls->members[i].len == name->len && memcmp(cls->members[i].name, name->data, name->len) == 0) {
          const ScrDynClassMember *m = &cls->members[i];
          rows++;
          flags = (m->get != NULL) | (m->call != NULL) << 1 | (m->value != NULL) << 2 | (m->accl & 1) << 3 | (m->enumerable == 4) << 4;
        }
      snprintf(fact, sizeof fact, "vt=%d table=%d len=%zu entry=%s/%s rows=%u flags=%d members=%zu", cls->vt ? 1 : 0, tab != NULL, tab != NULL ? tab->v.obj.len : 0,
               p == NULL ? "none" : p->plain_prop ? "plain" : "row", p == NULL ? "-" : cr_kindname(p->value->kind), rows, flags, cls->nmembers);
      why = fact;
    }
    cr_why_bad("field", (const char *)name->data, why);
  }
  scr_dyn_release(got);
}

static bool cr_same(const ScrDyn *a, const ScrDyn *b) {
  if (a->kind != b->kind) return false;
  switch (a->kind) {
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF: return true;
  case SCR_DYN_BOOL: return a->v.b == b->v.b;
  case SCR_DYN_NUM: return memcmp(&a->v.num, &b->v.num, sizeof a->v.num) == 0;
  case SCR_DYN_STR: return scr_str_eq(a->v.str, b->v.str);
  default: return a == b;
  }
}

double scr_cr_find(ScrDyn *c) {
  ScrCrState *s = cr_state(c);
  cr_n_find++;
  /* a server is often killed and runs no atexit: a file is rewritten on the way */
  if (cr_stats_to != NULL && cr_n_find % 500 == 0 && strchr(cr_stats_to, '/') != NULL) cr_stats();
  cr_t_key += __rdtsc() - cr_t_begin;
  if (cr_lab_path != NULL && cr_n_find % 500 == 0) cr_lab_write();
  const unsigned long long t0 = __rdtsc();
  if (s->epoch != scr_cr_epoch) cr_flush(c, s);
  s->call_epoch = scr_cr_epoch;
  cr_first = NULL;
  if (s->off || s->bad || s->at != s->width || scr_cr_engine_live) {
    cr_t_find += __rdtsc() - t0;
    return -1.0;
  }
  const size_t w = s->width;
  ScrDyn *const *it = c->v.arr.items;
  for (uint32_t e = 0; e < s->used; e++) {
    const size_t base = 1u + w + (size_t)e * (w + 1u);
    size_t j = 0;
    while (j < w && cr_same(it[1u + j], it[base + j])) j++;
    if (j == w) {
      s->hits++;
      cr_n_hit++;
      cr_hk[cr_kind_at(cr_bad_kind)]++;
      cr_t_find += __rdtsc() - t0;
      return (double)e;
    }
  }
  s->misses++;
  cr_t_find += __rdtsc() - t0;
  return -1.0;
}

ScrDyn *scr_cr_hit(ScrDyn *c, double e) {
  const unsigned long long t0 = __rdtsc();
  const ScrCrState *s = cr_state(c);
  const size_t w = s->width;
  ScrDyn *r = scr_dyn_retain(c->v.arr.items[1u + w + (size_t)e * (w + 1u) + w]);
  cr_t_hit += __rdtsc() - t0;
  return r;
}

/* The captured values of a closure whose body writes none of them: each must be a primitive for a second use to be the first one's equal. */
static bool cr_fn_reusable(const ScrClosure *c) {
  /* One object for the whole run: a second call would put this very function there, whatever its properties are by then. A call that
   * puts another one under the same name reads it from state someone wrote, and that write bumps the epoch. */
  if (c->rc == SIZE_MAX) return true;
  if ((c->w & 3u) != 0) return false; /* own properties, a prototype, or an adapter's shared table */
  const ScrCrFn *f = cr_lookup(c->fn);
  if (f == NULL || (f->flags & SCR_CR_PURE) == 0) return false;
  const size_t n = scr_closure_ncaps(c);
  if (n > 64) return false;
  for (size_t i = 0; i < n; i++) {
    if ((f->dynmask & ((uint64_t)1 << i)) == 0) continue;
    const ScrBox *slot = c->caps[i];
    if (scr_cap_tag(slot) != SCR_CAP_TAG_DYN) return false;
    const ScrDyn *v = (const ScrDyn *)((uintptr_t)slot & ~(uintptr_t)7);
    if (!cr_primitive(v) && v->kind != SCR_DYN_BIG) return false;
  }
  return true;
}

static bool cr_listed(const ScrStr *list, const char *name, size_t len) {
  /* the list is '\1'-separated with a separator at both ends */
  for (size_t i = 0; i + len + 1 < list->len; i++) {
    if (list->data[i] != '\1') continue;
    if (memcmp(list->data + i + 1, name, len) == 0 && list->data[i + 1 + len] == '\1') return true;
  }
  return false;
}

static bool cr_storable(const ScrDyn *r, const ScrStr *unsafe) {
  switch (r->kind) {
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF:
  case SCR_DYN_BOOL:
  case SCR_DYN_NUM:
  case SCR_DYN_STR:
  case SCR_DYN_BIG: return true;
  case SCR_DYN_OBJ: break;
  default: return false;
  }
  if (r->rc == SIZE_MAX || r->null_proto) return false;
  const ScrDynObjExt *x = r->v.obj.ext;
  if (x != NULL && (x->proto != NULL || x->hidden != NULL || x->slots != NULL || x->cname != NULL)) return false;
  for (uint32_t i = 0; i < r->v.obj.len; i++) {
    const ScrDynEntry *e = &r->v.obj.entries[i];
    const ScrDyn *v = e->value;
    if (cr_primitive(v) || v->kind == SCR_DYN_BIG || v->kind == SCR_DYN_NUM) continue;
    if (v->kind != SCR_DYN_FUNC || cr_listed(unsafe, e->key, e->key_len) || !cr_fn_reusable(scr_dyn_fn_clo(v))) return false;
  }
  return true;
}

static const char *cr_kind(const ScrDyn *v) {
  switch (v->kind) {
  case SCR_DYN_NULL: return "null";
  case SCR_DYN_UNDEF: return "undefined";
  case SCR_DYN_BOOL: return "boolean";
  case SCR_DYN_STR: return "string";
  case SCR_DYN_NUM: return v->v.num == (double)(long long)v->v.num ? "integer" : "number";
  case SCR_DYN_BIG: return "bigint";
  case SCR_DYN_BYTES: return "bytes";
  case SCR_DYN_OBJ: return "object";
  default: return "other";
  }
}
static void cr_explain(ScrDyn *c, const ScrCrState *s, ScrDyn *r, const ScrStr *unsafe) {
  const char *why = "stored";
  if (scr_cr_epoch != s->call_epoch) why = cr_first != NULL ? cr_first : "epoch moved, no mark seen";
  else if (s->bad) why = cr_bad_why;
  else if (s->at != s->width) why = "key incomplete";
  else if (r == NULL) why = "no result";
  else if (scr_cr_engine_live) why = "engine";
  else if (!scr_cr_builtins_original()) why = "a builtin prototype was written";
  else if (!cr_storable(r, unsafe)) {
    why = "result kind";
    if (r->kind == SCR_DYN_OBJ) {
      const ScrDynObjExt *x = r->v.obj.ext;
      if (r->rc == SIZE_MAX || r->null_proto) why = "result is immortal or null prototype";
      else if (x != NULL && (x->proto != NULL || x->hidden != NULL || x->slots != NULL || x->cname != NULL)) why = "result object has extras";
      else
        for (uint32_t i = 0; i < r->v.obj.len; i++) {
          const ScrDynEntry *e = &r->v.obj.entries[i];
          const ScrDyn *v = e->value;
          if (cr_primitive(v) || v->kind == SCR_DYN_BIG || v->kind == SCR_DYN_NUM) continue;
          const char *bad = NULL;
          if (v->kind != SCR_DYN_FUNC) bad = "not primitive";
          else if (cr_listed(unsafe, e->key, e->key_len)) bad = "function under an observed name";
          else if (!cr_fn_reusable(scr_dyn_fn_clo(v))) {
            const ScrClosure *k = scr_dyn_fn_clo(v);
            const ScrCrFn *f = cr_lookup(k->fn);
            bad = (k->w & 3u) != 0 ? "function with properties" : f == NULL ? "function not in the table" : (f->flags & SCR_CR_PURE) == 0 ? "function writes captures" : "function captures an object";
          }
          if (bad != NULL) {
            snprintf(cr_reason, sizeof cr_reason, "field %.*s (%s): %s", (int)e->key_len, e->key, cr_kind(v), bad);
            why = cr_reason;
            break;
          }
        }
    }
  }
  char line[512];
  snprintf(line, sizeof line, "%s | %s", cr_bad_kind != NULL ? cr_bad_kind : "?", why);
  cr_count(cr_why, &cr_nwhy, line);
}

void scr_cr_store(ScrDyn *c, ScrDyn *r, ScrStr *unsafe) {
  ScrCrState *s = cr_state(c);
  cr_explain(c, s, r, unsafe);
  const unsigned long long t0 = __rdtsc();
  if (scr_cr_epoch != s->call_epoch) {
    cr_flush(c, s);
    { cr_t_store += __rdtsc() - t0; return; }
  }
  if (s->off || s->bad || s->at != s->width || r == NULL || scr_cr_engine_live) { cr_t_store += __rdtsc() - t0; return; }
  if (!scr_cr_builtins_original() || !cr_storable(r, unsafe)) { cr_t_store += __rdtsc() - t0; return; }
  uint32_t e;
  if (s->used < SCR_CR_WAYS) e = s->used++;
  else {
    e = s->next;
    s->next = (s->next + 1u) % SCR_CR_WAYS;
  }
  cr_n_store++;
  cr_sk[cr_kind_at(cr_bad_kind)]++;
  const size_t w = s->width;
  const size_t base = 1u + w + (size_t)e * (w + 1u);
  for (size_t j = 0; j < w; j++) cr_set(c, base + j, c->v.arr.items[1u + j]);
  cr_set(c, base + w, r);
  cr_t_store += __rdtsc() - t0;
}
