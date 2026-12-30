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

/* The window: the last records that were stored. A loop whose arguments come round every few turns finds the next one right after the last one
 * it took. */
#define SCR_CR_WAYS 8u
/* After this many misses in a row, or when fewer than CR_BLOCK_HITS of a block hit, a loop stops looking for a number of calls and then looks
 * again: a statement may carry its differing values first and the repeating ones after. The pause starts at CR_GIVE_UP calls, doubles while
 * looking keeps failing, up to CR_PAUSE_MAX, and starts over after a hit. So a loop that never repeats looks at CR_GIVE_UP calls of every
 * CR_GIVE_UP + CR_PAUSE_MAX (under 6 in 100), and a repeating tail is met at most CR_PAUSE_MAX calls after it begins. */
#define SCR_CR_GIVE_UP 16u
#define SCR_CR_PAUSE_MAX 256u
#define SCR_CR_BLOCK 64u
#define SCR_CR_BLOCK_HITS 8u
/* Longer strings are compared by address alone: comparing them on every entry of the window would cost more than a call saves. */
#define SCR_CR_STR_CMP 1024u

typedef struct {
  uint64_t epoch, call_epoch, call_audit, call_births;
  uint32_t width, at, used, next, run, seen, hits, last;
  uint32_t skip, pause; /* calls still to pass without looking, and how many the next failure will pass */
  uint8_t bad, objskip;
  uint32_t finds, hit_n;
} ScrCrState;

uint64_t scr_cr_epoch;
/* closures made since the program started (scr_closure_new): unmoved across a call, every function in its result is older than the call */
uint64_t scr_cr_births;
/* SCRIPTC_CALLREUSE_AUDIT as the program was built: 0 none, 1 audit, 2 plant */
static int cr_audit_mode;
static const ScrCrFn *cr_fns;
/* SCRIPTC_CALLREUSE_AUDIT: entries of bodies that carry no mark, and the last one's name */
static unsigned long long cr_audit_n;
static const ScrStr *cr_audit_last;
static size_t cr_nfns;
static unsigned long long cr_n_find, cr_n_hit, cr_n_store, cr_n_flush, cr_n_door;
/* functions kept only because they are older than the call, and functions refused after a call that made a closure */
static unsigned long long cr_n_fn_old, cr_n_fn_born;
/* LAB: why a find did not hit, why a call was not kept, how long an entry is, and how far back its key was last seen */
static unsigned long long cr_l_bad, cr_l_width, cr_l_engine, cr_l_off, cr_l_miss, cr_l_pauses, cr_l_moved, cr_l_refused, cr_l_offstore, cr_l_entries, cr_l_argbad[16], cr_l_fieldbad;
static unsigned long long cr_r_builtins, cr_r_kind[16], cr_r_immortal, cr_r_ext, cr_r_member[16], cr_r_unsafe, cr_r_own, cr_r_unlisted, cr_r_impure, cr_r_caps;
static char cr_r_names[8][48];
#define LAB_HIST 2048u
static uint64_t lab_ring[LAB_HIST];
static uint32_t lab_n, lab_lead, lab_d[12], lab_dc[12];
static struct { uint32_t finds, lead, d; unsigned long long n, hits; } lab_shape[128];
static unsigned lab_shapes;
static const char *cr_stats_to; /* SCRIPTC_CALLREUSE_STATS: a path holding a '/' is a file, anything else stderr */

static void cr_line(FILE *o) {
  fprintf(o, "scriptc callreuse: find=%llu hit=%llu store=%llu flush=%llu door=%llu epoch=%llu audit=%llu fnold=%llu fnborn=%llu\n", cr_n_find, cr_n_hit, cr_n_store,
          cr_n_flush, cr_n_door, (unsigned long long)scr_cr_epoch, cr_audit_n,
          cr_n_fn_old, cr_n_fn_born);
}

static void cr_lab_line(FILE *o) {
  fprintf(o, "scriptc callreuse lab: off=%llu bad=%llu width=%llu engine=%llu miss=%llu pauses=%llu moved=%llu refused=%llu offstore=%llu fieldbad=%llu entries=%llu argbadkind=", cr_l_off, cr_l_bad,
          cr_l_width, cr_l_engine, cr_l_miss, cr_l_pauses, cr_l_moved, cr_l_refused, cr_l_offstore, cr_l_fieldbad, cr_l_entries);
  for (int i = 0; i < 16; i++) fprintf(o, "%llu,", cr_l_argbad[i]);
  fprintf(o, "\n");
  fprintf(o, "scriptc callreuse refused: builtins=%llu immortal=%llu ext=%llu unsafe=%llu ownprops=%llu unlisted=%llu impure=%llu caps=%llu resultkind=", cr_r_builtins, cr_r_immortal, cr_r_ext,
          cr_r_unsafe, cr_r_own, cr_r_unlisted, cr_r_impure, cr_r_caps);
  for (int i = 0; i < 16; i++) fprintf(o, "%llu,", cr_r_kind[i]);
  fprintf(o, " memberkind=");
  for (int i = 0; i < 16; i++) fprintf(o, "%llu,", cr_r_member[i]);
  fprintf(o, " names=");
  for (int i = 0; i < 8; i++) fprintf(o, "%s;", cr_r_names[i]);
  fprintf(o, "\n");
  /* finds of the entry, finds before the first key seen before, commonest distance back to the same key (0: none), entries, hits */
  for (unsigned i = 0; i < lab_shapes; i++)
    fprintf(o, "scriptc callreuse shape: finds=%u lead=%u period=%u entries=%llu hits=%llu\n", lab_shape[i].finds, lab_shape[i].lead, lab_shape[i].d, lab_shape[i].n, lab_shape[i].hits);
}

static void lab_key(const ScrDyn *c, const ScrCrState *s) {
  if (s->bad || s->at != s->width) return;
  uint64_t h = 1469598103934665603ull;
  for (uint32_t j = 0; j < s->width; j++) {
    const ScrDyn *v = c->v.arr.items[1u + j];
    h = (h ^ (uint64_t)v->kind) * 1099511628211ull;
    if (v->kind == SCR_DYN_STR) {
      for (size_t k = 0; k < v->v.str->len && k < 1024; k++) h = (h ^ (unsigned char)v->v.str->data[k]) * 1099511628211ull;
    } else if (v->kind == SCR_DYN_NUM) {
      uint64_t b;
      memcpy(&b, &v->v.num, 8);
      h = (h ^ b) * 1099511628211ull;
    } else if (v->kind == SCR_DYN_BOOL) h = (h ^ (uint64_t)v->v.b) * 1099511628211ull;
  }
  uint32_t d = 0;
  for (uint32_t back = 1; back <= lab_n && back < LAB_HIST; back++)
    if (lab_ring[(lab_n - back) % LAB_HIST] == h) {
      d = back;
      break;
    }
  lab_ring[lab_n++ % LAB_HIST] = h;
  if (d == 0) return;
  if (lab_lead == 0) lab_lead = lab_n - 1;
  for (int i = 0; i < 12; i++)
    if (lab_dc[i] == 0 || lab_d[i] == d) {
      lab_d[i] = d;
      lab_dc[i]++;
      break;
    }
}

static void lab_entry(const ScrCrState *s) {
  uint32_t d = 0, best = 0;
  for (int i = 0; i < 12; i++)
    if (lab_dc[i] > best) {
      best = lab_dc[i];
      d = lab_d[i];
    }
  cr_l_entries++;
  unsigned i = 0;
  while (i < lab_shapes && !(lab_shape[i].finds == s->finds && lab_shape[i].lead == lab_lead && lab_shape[i].d == d)) i++;
  if (i == 128) return;
  if (i == lab_shapes) {
    lab_shapes++;
    lab_shape[i].finds = s->finds;
    lab_shape[i].lead = lab_lead;
    lab_shape[i].d = d;
  }
  lab_shape[i].n++;
  lab_shape[i].hits += s->hit_n;
}

static void cr_stats(void) {
  if (strchr(cr_stats_to, '/') == NULL) {
    cr_line(stderr);
    cr_lab_line(stderr);
    return;
  }
  FILE *o = fopen(cr_stats_to, "w");
  if (o == NULL) return;
  cr_line(o);
  cr_lab_line(o);
  fclose(o);
}

static int cr_by_fn(const void *a, const void *b) {
  const uintptr_t x = (uintptr_t)((const ScrCrFn *)a)->fn, y = (uintptr_t)((const ScrCrFn *)b)->fn;
  return x < y ? -1 : x > y;
}

void scr_cr_set_table(const ScrCrFn *tab, size_t n, int audit) {
  cr_audit_mode = audit;
  /* the door looks a function up on every call of a function value: sorted by address once, a search by halves after */
  ScrCrFn *own = malloc(n * sizeof *own + 1);
  if (own == NULL) abort();
  if (n != 0) memcpy(own, tab, n * sizeof *own);
  qsort(own, n, sizeof *own, cr_by_fn);
  cr_fns = own;
  cr_nfns = n;
  cr_stats_to = getenv("SCRIPTC_CALLREUSE_STATS");
  if (cr_stats_to != NULL) atexit(cr_stats);
}

static const ScrCrFn *cr_lookup(const void *fn) {
  size_t lo = 0, hi = cr_nfns;
  while (lo < hi) {
    const size_t mid = lo + (hi - lo) / 2;
    if ((uintptr_t)cr_fns[mid].fn < (uintptr_t)fn) lo = mid + 1;
    else hi = mid;
  }
  return lo < cr_nfns && cr_fns[lo].fn == fn ? &cr_fns[lo] : NULL;
}

/* A function value entered while a loop with a cache runs (scr_dyn_call): a body that carries no marks bumps for itself. */
void scr_cr_door(const ScrClosure *c) {
  cr_n_door++;
  if (c != NULL) {
    const ScrCrFn *f = cr_lookup(c->fn);
    if (f != NULL && (f->flags & SCR_CR_MARKS) != 0) return;
  }
  scr_cr_epoch++;
}

ScrClosure *scr_cr_door_fn(ScrClosure *c) {
  if (scr_cr_watch) scr_cr_door(c);
  return scr_closure_retain(c);
}

/* JavaScript is about to run in the engine (quickjs.c's entry hook): it may write what a kept result came from, so it is a door. Under the
 * audit it also counts as a body that carries no mark; the planted form leaves the door shut to show the audit sees that. */
void scr_cr_engine_enter(void) {
  static const struct {
    size_t rc, len;
    uint64_t pad;
    char data[16];
  } name = {0, 13, 0, "(engine code)"};
  if (cr_audit_mode != 0) {
    cr_audit_n++;
    cr_audit_last = (const ScrStr *)(const void *)&name;
  }
  if (cr_audit_mode != 2) scr_cr_epoch++;
}

void scr_cr_audit(ScrStr *name) {
  cr_audit_n++;
  cr_audit_last = name;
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
  if (old == v) return; /* an operand that does not change from turn to turn */
  c->v.arr.items[i] = scr_dyn_retain(v);
  scr_dyn_release(old);
}

ScrDyn *scr_cr_new(double width) {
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
  lab_n = lab_lead = 0;
  memset(lab_d, 0, sizeof lab_d);
  memset(lab_dc, 0, sizeof lab_dc);
  s->epoch = scr_cr_epoch;
  return c;
}

static void cr_flush(ScrDyn *c, ScrCrState *s) {
  if (s->used != 0) {
    cr_n_flush++;
    ScrDyn *u = scr_dyn_undefined();
    for (size_t i = 1u + s->width; i < (size_t)c->v.arr.len; i++) cr_set(c, i, u); /* the key being built stays */
    s->used = s->next = s->last = 0;
  }
  s->epoch = scr_cr_epoch;
}

void scr_cr_end(ScrDyn *c) {
  ScrCrState *s = cr_state(c);
  lab_entry(s);
  cr_flush(c, s);
}

void scr_cr_begin(ScrDyn *c) {
  ScrCrState *s = cr_state(c);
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
  if (cr_primitive(v)) cr_push(c, s, v);
  else {
    s->bad = 1;
    cr_l_argbad[(unsigned)v->kind & 15u]++;
  }
}

/* An argument the callee only tests and reads by constant names: a primitive stands for itself, an object for the values read. */
void scr_cr_obj(ScrDyn *c, ScrDyn *v) {
  ScrCrState *s = cr_state(c);
  if (cr_primitive(v)) {
    s->objskip = 1;
    cr_push(c, s, v);
  } else if (v->kind == SCR_DYN_OBJ || v->kind == SCR_DYN_OBJINST) {
    s->objskip = 0;
    cr_push(c, s, c->v.arr.items[0]); /* the state cell: no argument can be it */
  } else s->bad = 1;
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
    cr_l_fieldbad++;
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
  case SCR_DYN_STR: return a->v.str == b->v.str || (a->v.str->len <= SCR_CR_STR_CMP && scr_str_eq(a->v.str, b->v.str));
  default: return a == b;
  }
}

static void cr_pause(ScrCrState *s) {
  s->skip = s->pause == 0 ? SCR_CR_GIVE_UP : s->pause;
  cr_l_pauses++;
  s->pause = s->skip < SCR_CR_PAUSE_MAX ? s->skip * 2u : SCR_CR_PAUSE_MAX;
  s->run = s->seen = s->hits = 0;
}

static void cr_count(ScrCrState *s, uint32_t hit) {
  s->hits += hit;
  if (++s->seen < SCR_CR_BLOCK) return;
  if (s->hits < SCR_CR_BLOCK_HITS) cr_pause(s);
  s->seen = s->hits = 0;
}

/* Asked before the key: false while the loop passes calls without looking. */
double scr_cr_on(ScrDyn *c) {
  ScrCrState *s = cr_state(c);
  if (s->skip == 0) return 1.0;
  s->skip--;
  s->finds++;
  cr_l_off++;
  return 0.0;
}

double scr_cr_find(ScrDyn *c) {
  ScrCrState *s = cr_state(c);
  cr_n_find++;
  /* a server is often killed and runs no atexit: a file is rewritten on the way */
  if (cr_stats_to != NULL && cr_n_find % 500 == 0 && strchr(cr_stats_to, '/') != NULL) cr_stats();
  if (s->epoch != scr_cr_epoch) cr_flush(c, s);
  s->finds++;
  lab_key(c, s);
  s->call_epoch = scr_cr_epoch;
  s->call_audit = cr_audit_n;
  s->call_births = scr_cr_births;
  if (s->bad) cr_l_bad++;
  else if (s->at != s->width) cr_l_width++;
  if (s->bad || s->at != s->width) return -1.0;
  const size_t w = s->width;
  ScrDyn *const *it = c->v.arr.items;
  for (uint32_t n = 0, e = s->last + 1u; n < s->used; n++, e++) {
    if (e >= s->used) e = 0;
    const size_t base = 1u + w + (size_t)e * (w + 1u);
    size_t j = 0;
    while (j < w && cr_same(it[1u + j], it[base + j])) j++;
    if (j == w) {
      s->last = e;
      s->run = 0;
      s->pause = 0;
      cr_count(s, 1);
      cr_n_hit++;
      s->hit_n++;
      return (double)e;
    }
  }
  cr_l_miss++;
  cr_count(s, 0);
  if (s->skip == 0 && ++s->run >= SCR_CR_GIVE_UP) cr_pause(s);
  return -1.0;
}

ScrDyn *scr_cr_hit(ScrDyn *c, double e) {
  const ScrCrState *s = cr_state(c);
  const size_t w = s->width;
  return scr_dyn_retain(c->v.arr.items[1u + w + (size_t)e * (w + 1u) + w]);
}

/* The captured values of a closure whose body writes none of them: each must be a primitive for a second use to be the first one's equal. */
static bool cr_fn_reusable(const ScrClosure *c) {
  /* One object for the whole run: a second call would put this very function there, whatever its properties are by then. A call that
   * puts another one under the same name reads it from state someone wrote, and that write bumps the epoch. */
  if (c->rc == SIZE_MAX) return true;
  if ((c->w & 3u) != 0) { cr_r_own++; return false; } /* own properties, a prototype, or an adapter's shared table */
  const ScrCrFn *f = cr_lookup(c->fn);
  if (f == NULL) { cr_r_unlisted++; return false; }
  if ((f->flags & SCR_CR_PURE) == 0) { cr_r_impure++; return false; }
  const size_t n = scr_closure_ncaps(c);
  if (n > 64) return false;
  for (size_t i = 0; i < n; i++) {
    if ((f->dynmask & ((uint64_t)1 << i)) == 0) continue;
    const ScrBox *slot = c->caps[i];
    if (scr_cap_tag(slot) != SCR_CAP_TAG_DYN) { cr_r_caps++; return false; }
    const ScrDyn *v = (const ScrDyn *)((uintptr_t)slot & ~(uintptr_t)7);
    if (!cr_primitive(v) && v->kind != SCR_DYN_BIG) { cr_r_caps++; return false; }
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

/* LAB: which test refuses a result */
static void lab_name(const char *p, size_t n) {
  if (n > 47) n = 47;
  for (int i = 0; i < 8; i++) {
    if (cr_r_names[i][0] == 0) {
      memcpy(cr_r_names[i], p, n);
      return;
    }
    if (strncmp(cr_r_names[i], p, n) == 0 && cr_r_names[i][n] == 0) return;
  }
}

/* A function in a result that is handed out again. `old`: the call made no closure, so this one existed before it and a second call would put
 * this very object there: its identity, properties and captures are the ones Node would show, under any name. Otherwise it may be new at every
 * call, and is kept only where nothing can tell two of them apart. */
static bool cr_fn_kept(const ScrDyn *v, const ScrDynEntry *e, const ScrStr *unsafe, bool old) {
  const bool fresh_ok = !cr_listed(unsafe, e->key, e->key_len) && cr_fn_reusable(scr_dyn_fn_clo(v));
  if (old) {
    if (!fresh_ok) cr_n_fn_old++;
    return true;
  }
  if (!fresh_ok) cr_n_fn_born++;
  return fresh_ok;
}

static bool cr_storable(const ScrDyn *r, const ScrStr *unsafe, bool old) {
  switch (r->kind) {
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF:
  case SCR_DYN_BOOL:
  case SCR_DYN_NUM:
  case SCR_DYN_STR:
  case SCR_DYN_BIG: return true;
  case SCR_DYN_OBJ: break;
  default: cr_r_kind[(unsigned)r->kind & 15u]++; return false;
  }
  if (r->rc == SIZE_MAX || r->null_proto) { cr_r_immortal++; return false; }
  const ScrDynObjExt *x = r->v.obj.ext;
  if (x != NULL && (x->proto != NULL || x->hidden != NULL || x->slots != NULL || x->cname != NULL)) { cr_r_ext++; return false; }
  for (uint32_t i = 0; i < r->v.obj.len; i++) {
    const ScrDynEntry *e = &r->v.obj.entries[i];
    const ScrDyn *v = e->value;
    if (cr_primitive(v) || v->kind == SCR_DYN_BIG || v->kind == SCR_DYN_NUM) continue;
    if (v->kind != SCR_DYN_FUNC) { cr_r_member[(unsigned)v->kind & 15u]++; lab_name(e->key, e->key_len); return false; }
    if (!cr_fn_kept(v, e, unsafe, old)) { if (cr_listed(unsafe, e->key, e->key_len)) cr_r_unsafe++; else (void)cr_fn_reusable(scr_dyn_fn_clo(v)); lab_name(e->key, e->key_len); return false; }
  }
  return true;
}

void scr_cr_store(ScrDyn *c, ScrDyn *r, ScrStr *unsafe) {
  ScrCrState *s = cr_state(c);
  if (scr_cr_epoch != s->call_epoch) {
    cr_l_moved++;
    cr_flush(c, s);
    return;
  }
  /* no door saw this call, yet a body without a mark ran in it (checked before anything that would not keep the result anyway) */
  if (cr_audit_n != s->call_audit) {
    fprintf(stderr, "scriptc callreuse audit: a body entered without a door: %.*s\n", (int)cr_audit_last->len, cr_audit_last->data);
    fflush(stderr);
    abort();
  }
  if (s->skip != 0 || s->bad) cr_l_offstore++;
  if (s->skip != 0 || s->bad || s->at != s->width || r == NULL) return;
  const bool old = scr_cr_births == s->call_births || cr_audit_mode == 2;
  if (!scr_cr_builtins_original()) cr_r_builtins++;
  if (!scr_cr_builtins_original() || !cr_storable(r, unsafe, old)) {
    cr_l_refused++;
    return;
  }
  uint32_t e;
  if (s->used < SCR_CR_WAYS) e = s->used++;
  else {
    e = s->next;
    s->next = (s->next + 1u) % SCR_CR_WAYS;
  }
  cr_n_store++;
  const size_t w = s->width;
  const size_t base = 1u + w + (size_t)e * (w + 1u);
  for (size_t j = 0; j < w; j++) cr_set(c, base + j, c->v.arr.items[1u + j]);
  cr_set(c, base + w, r);
}
