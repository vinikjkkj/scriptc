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
/* the run of hits: the operands it takes, their field names, the widest key, and the entries without one turn taken after which it is left alone */
#define SCR_CR_RUN_OPS 12u
#define SCR_CR_RUN_FIELDS 24u
#define SCR_CR_RUN_WIDTH (SCR_CR_RUN_OPS + SCR_CR_RUN_FIELDS)
#define SCR_CR_RUN_GIVE_UP 16u

typedef struct {
  uint64_t epoch, call_epoch, call_audit, call_births;
  uint32_t width, at, used, next, run, seen, hits, last;
  uint32_t skip, pause; /* calls still to pass without looking, and how many the next failure will pass */
  uint8_t bad, objskip;
  /* the run of hits: the operands as taken for this entry, and under the audit the entry it matched, plus one */
  uint8_t nop, nfield, idle, expect, planted;
  struct {
    uint8_t shape, np, nf, field;
  } op[SCR_CR_RUN_OPS];
  ScrStr *field[SCR_CR_RUN_FIELDS];
} ScrCrState;

uint64_t scr_cr_epoch;
/* closures made since the program started, and the last SCR_CR_BORN of them (scr_closure_new): a function that is not among the ones made
 * since a find is older than the call that find led to */
uint64_t scr_cr_births;
const ScrClosure *scr_cr_born[SCR_CR_BORN];
/* SCRIPTC_CALLREUSE_AUDIT as the program was built: 0 none, 1 audit, 2 plant */
static int cr_audit_mode;
static const ScrCrFn *cr_fns;
/* SCRIPTC_CALLREUSE_AUDIT: entries of bodies that carry no mark, and the last one's name */
static unsigned long long cr_audit_n;
static const ScrStr *cr_audit_last;
static size_t cr_nfns;
static unsigned long long cr_n_find, cr_n_hit, cr_n_store, cr_n_flush, cr_n_door;
/* functions in results: kept as older than their call, and refused as made by it */
static unsigned long long cr_n_fn_old, cr_n_fn_born, cr_n_fn_adapted; /* the last: judged old only by what an adapter wraps */
/* SCRIPTC_CALLREUSE_AUDIT: hits whose call was made again and compared, those that differed, and the control: comparisons with the result
 * kept under another key, and how many of them were told apart */
static unsigned long long cr_n_check, cr_n_differ, cr_n_plant, cr_n_caught, cr_n_moved;
/* records whose every member was compared, plants equal to the record handed out, and the plants made inside one captured cell */
static unsigned long long cr_n_full, cr_n_same, cr_n_capplant, cr_n_capcaught;
static char cr_why[256]; /* what told the last two results apart */
static struct { const ScrStr *fn; unsigned long long differ, moved; } cr_by[16];
static const char *cr_stats_to; /* SCRIPTC_CALLREUSE_STATS: a path holding a '/' is a file, anything else stderr */

enum { RUN_OFF, RUN_ARRAY, RUN_OPERAND, RUN_SLOT, RUN_ELEM, RUN_FIELD, RUN_MISS, RUN_PAUSE, RUN_END, RUN_WHY };
static const char *const run_why[RUN_WHY] = {"off", "array", "operand", "slot", "elem", "field", "miss", "pause", "end"};
static unsigned long long run_n_call, run_n_turn, run_n_audit, run_n[RUN_WHY];

static void cr_line(FILE *o) {
  fprintf(o, "scriptc callreuse: find=%llu hit=%llu store=%llu flush=%llu door=%llu epoch=%llu audit=%llu fnold=%llu fnborn=%llu births=%llu checked=%llu full=%llu differ=%llu epochmoved=%llu planted=%llu caught=%llu equal=%llu capplant=%llu capcaught=%llu fnadapted=%llu\n", cr_n_find, cr_n_hit, cr_n_store,
          cr_n_flush, cr_n_door, (unsigned long long)scr_cr_epoch, cr_audit_n,
          cr_n_fn_old, cr_n_fn_born, (unsigned long long)scr_cr_births, cr_n_check, cr_n_full, cr_n_differ, cr_n_moved, cr_n_plant, cr_n_caught, cr_n_same, cr_n_capplant, cr_n_capcaught, cr_n_fn_adapted);
  if (run_n_call != 0) {
    fprintf(o, "scriptc callreuse run: call=%llu turn=%llu audited=%llu", run_n_call, run_n_turn, run_n_audit);
    for (int i = 0; i < RUN_WHY; i++) fprintf(o, " %s=%llu", run_why[i], run_n[i]);
    fputc('\n', o);
  }
  for (unsigned i = 0; i < 16 && cr_by[i].fn != NULL; i++)
    if (cr_by[i].differ || cr_by[i].moved)
      fprintf(o, "scriptc callreuse audit: %.*s differ=%llu epochmoved=%llu\n", (int)cr_by[i].fn->len, cr_by[i].fn->data, cr_by[i].differ, cr_by[i].moved);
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
    uint32_t rc, len, cap;
    char data[16];
  } name = {UINT32_MAX, 13, 13, "(engine code)"};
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
  const size_t slots = w + SCR_CR_WAYS * (w + 1u);
  scr_dyn_arr_reserve(c, 1 + slots);
  scr_dyn_arr_push(c, scr_dyn_new_bytes_ref(b));
  scr_bytes_release(b);
  for (size_t i = 0; i < slots; i++) scr_dyn_arr_push(c, scr_dyn_retain(scr_dyn_undefined()));
  ScrCrState *s = cr_state(c);
  memset(s, 0, sizeof *s);
  s->width = w;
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
  else s->bad = 1;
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
  else s->bad = 1;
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
  return 0.0;
}

double scr_cr_find(ScrDyn *c) {
  ScrCrState *s = cr_state(c);
  cr_n_find++;
  /* a server is often killed and runs no atexit: a file is rewritten on the way */
  if (cr_stats_to != NULL && cr_n_find % 500 == 0 && strchr(cr_stats_to, '/') != NULL) cr_stats();
  if (s->epoch != scr_cr_epoch) cr_flush(c, s);
  s->call_epoch = scr_cr_epoch;
  s->call_audit = cr_audit_n;
  s->call_births = scr_cr_births;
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
      return (double)e;
    }
  }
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

/* The function an adapter stands for, NULL for any other closure. Both kinds are written once, when made: the checked adapter of the
 * dyn boundary (capture 0 the function, capture 1 its thunk) and the lowerer's %fn.adapt (the one capture). A bound function is neither. */
static const ScrClosure *cr_adapted(const ScrClosure *c) {
  if ((c->w & SCR_CLO_W_ALIAS) != 0) return scr_closure_alias_origin(c);
  const ScrCrFn *row = cr_lookup(c->fn);
  if (row == NULL || (row->flags & SCR_CR_ADAPTER) == 0 || scr_closure_ncaps(c) != 1) return NULL;
  ScrBox *cap = c->caps[0];
  if (scr_cap_tag(cap) == SCR_CAP_TAG_CLO) return (const ScrClosure *)scr_cap_raw_ptr(cap);
  if (scr_cap_tag(cap) != 0) return NULL;
  ScrClosure *in = (ScrClosure *)scr_box_get_ref(cap);
  if (in != NULL) scr_closure_release(in); /* the box holds it for as long as the adapter lives */
  return in;
}

/* Made before the call that began at `since` births: not one of those made after it (too many to know: taken as made by the call). A function
 * made and freed inside the call whose address another then took is among them, and errs the safe way. An adapter made by the call over an
 * older function counts as that function: Node has no adapter there, both calls hold the one function. */
static bool cr_fn_old(const ScrClosure *f, uint64_t since) {
  if (scr_cr_births - since > SCR_CR_BORN) return false;
  for (int depth = 0; f != NULL && depth < 4; depth++, f = cr_adapted(f)) {
    uint64_t i = since;
    while (i != scr_cr_births && scr_cr_born[i % SCR_CR_BORN] != f) i++;
    if (i == scr_cr_births) {
      if (depth > 0) cr_n_fn_adapted++;
      return true;
    }
  }
  return false;
}

/* A function in a result that is handed out again. One that existed before the call is the very object a second call would put there: its
 * identity, properties and captures are the ones Node would show, under any name. One made by the call may be new at every call, and is kept
 * only where nothing can tell two of them apart. */
static bool cr_fn_kept(const ScrDyn *v, const ScrDynEntry *e, const ScrStr *unsafe, uint64_t since) {
  const ScrClosure *f = scr_dyn_fn_clo(v);
  /* (audit plant: every function counts as older, the control of the rows whose callee makes one at each call) */
  if (cr_audit_mode == 2 || cr_fn_old(f, since)) {
    cr_n_fn_old++;
    return true;
  }
  if (!cr_listed(unsafe, e->key, e->key_len) && cr_fn_reusable(f)) return true;
  cr_n_fn_born++;
  return false;
}

static bool cr_storable(const ScrDyn *r, const ScrStr *unsafe, uint64_t since) {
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
    if (v->kind != SCR_DYN_FUNC || !cr_fn_kept(v, e, unsafe, since)) return false;
  }
  return true;
}

static void cr_show(FILE *o, const ScrDyn *v) {
  switch (v->kind) {
  case SCR_DYN_UNDEF: fputs("undefined", o); break;
  case SCR_DYN_NULL: fputs("null", o); break;
  case SCR_DYN_BOOL: fputs(v->v.b ? "true" : "false", o); break;
  case SCR_DYN_NUM: fprintf(o, "%.17g", v->v.num); break;
  case SCR_DYN_STR: fprintf(o, "\"%.*s\"(%zu)", (int)(v->v.str->len > 40 ? 40 : v->v.str->len), v->v.str->data, (size_t)v->v.str->len); break;
  case SCR_DYN_FUNC: {
    const ScrClosure *f = scr_dyn_fn_clo(v);
    fprintf(o, "function(fn %p w %u caps %zu)", f->fn, (unsigned)(f->w & 3u), scr_closure_ncaps(f));
    break;
  }
  default: fprintf(o, "kind %d at %p", (int)v->kind, (const void *)v); break;
  }
}

/* the record and the fresh result, member by member */
static void cr_show_result(FILE *o, const ScrDyn *v) {
  if (v->kind != SCR_DYN_OBJ) {
    cr_show(o, v);
    return;
  }
  fputc('{', o);
  for (uint32_t i = 0; i < v->v.obj.len; i++) {
    const ScrDynEntry *m = &v->v.obj.entries[i];
    fprintf(o, "%s%.*s: ", i ? ", " : "", (int)m->key_len, m->key);
    cr_show(o, m->value);
  }
  fputc('}', o);
}

static void cr_report(const char *what, const ScrStr *fn, ScrDyn *const *key, size_t width, const ScrDyn *kept, const ScrDyn *fresh, const char *why) {
  fprintf(stderr, "scriptc callreuse audit: %s in %.*s (check %llu): %s; key [", what, (int)fn->len, fn->data, cr_n_check, why);
  for (size_t j = 0; j < width; j++) {
    if (j) fputs(", ", stderr);
    cr_show(stderr, key[j]);
  }
  fputs("] kept ", stderr);
  cr_show_result(stderr, kept);
  fputs(" again ", stderr);
  cr_show_result(stderr, fresh);
  fputc('\n', stderr);
  fflush(stderr);
}

static bool cr_value_equal(const ScrDyn *a, const ScrDyn *b) {
  if (a->kind != b->kind) return false;
  if (a->kind == SCR_DYN_NUM) return memcmp(&a->v.num, &b->v.num, sizeof a->v.num) == 0;
  return (cr_primitive(a) || a->kind == SCR_DYN_BIG) && scr_dyn_strict_eq(a, b);
}

/* One function to the program: the same one behind the adapters, or two made alike with no property and the same captured values. */
/* Two captured slots of one function's twins: the same cell, or two cells that hold the same value. A number, boolean or string captured
 * from a parameter sits in a cell each call makes anew, so the cells are compared by what they hold; anything else must be the same cell. */
static bool cr_cap_equal(const ScrBox *x, const ScrBox *y) {
  if (x == y) return true;
  if (scr_cap_tag(x) != scr_cap_tag(y)) return false;
  if (scr_cap_tag(x) == SCR_CAP_TAG_DYN) return cr_value_equal((const ScrDyn *)scr_cap_raw_ptr(x), (const ScrDyn *)scr_cap_raw_ptr(y));
  if (scr_cap_tag(x) != 0 || x->kind != y->kind) return false;
  if (x->kind == SCR_BOX_F64 || x->kind == SCR_BOX_BOOL) return x->slot == y->slot;
  if (x->kind == SCR_BOX_STR) {
    const ScrStr *s = (const ScrStr *)(uintptr_t)x->slot, *t = (const ScrStr *)(uintptr_t)y->slot;
    return s == t || (s != NULL && t != NULL && s->len == t->len && memcmp(s->data, t->data, s->len) == 0);
  }
  return x->slot == y->slot;
}

static bool cr_fn_equal(const ScrClosure *a, const ScrClosure *b) {
  for (const ScrClosure *in = cr_adapted(a); in != NULL; in = cr_adapted(a)) a = in;
  for (const ScrClosure *in = cr_adapted(b); in != NULL; in = cr_adapted(b)) b = in;
  if (a == b) return true;
  snprintf(cr_why, sizeof cr_why, "functions: fn %p w %u caps %zu / fn %p w %u caps %zu", a->fn, (unsigned)(a->w & 3u), scr_closure_ncaps(a), b->fn, (unsigned)(b->w & 3u),
           scr_closure_ncaps(b));
  if (a->fn != b->fn || (a->w & 3u) != 0 || (b->w & 3u) != 0 || scr_closure_ncaps(a) != scr_closure_ncaps(b)) return false;
  const ScrCrFn *row = cr_lookup(a->fn);
  if (row == NULL || (row->flags & SCR_CR_PURE) == 0) return false;
  for (size_t i = 0; i < scr_closure_ncaps(a); i++) {
    const ScrBox *x = a->caps[i], *y = b->caps[i];
    if (cr_cap_equal(x, y)) continue;
    snprintf(cr_why, sizeof cr_why, "capture %zu of fn %p: tags %u / %u, kinds %d / %d", i, a->fn, scr_cap_tag(x), scr_cap_tag(y), scr_cap_tag(x) == 0 ? (int)x->kind : -1,
             scr_cap_tag(y) == 0 ? (int)y->kind : -1);
    return false;
  }
  return true;
}

/* Every member is compared, past the first that differs: cr_why keeps that first one, and `full` says the two had the same members. */
static bool cr_result_compare(const ScrDyn *a, const ScrDyn *b, bool *full) {
  *full = true;
  snprintf(cr_why, sizeof cr_why, "results of kind %d / %d", (int)a->kind, (int)b->kind);
  if (a->kind != SCR_DYN_OBJ || b->kind != SCR_DYN_OBJ) {
    if (a->kind == SCR_DYN_OBJ || b->kind == SCR_DYN_OBJ) *full = false;
    return cr_value_equal(a, b);
  }
  snprintf(cr_why, sizeof cr_why, "objects of %u / %u members", (unsigned)a->v.obj.len, (unsigned)b->v.obj.len);
  if (a->v.obj.len != b->v.obj.len) {
    *full = false;
    return false;
  }
  char first[sizeof cr_why];
  first[0] = 0;
  for (uint32_t i = 0; i < a->v.obj.len; i++) {
    const ScrDynEntry *x = &a->v.obj.entries[i], *y = &b->v.obj.entries[i];
    bool same = false;
    if (x->key_len != y->key_len || memcmp(x->key, y->key, x->key_len) != 0) {
      *full = false;
      snprintf(cr_why, sizeof cr_why, "member %u is %.*s / %.*s", (unsigned)i, (int)x->key_len, x->key, (int)y->key_len, y->key);
    } else if (x->value->kind == SCR_DYN_FUNC && y->value->kind == SCR_DYN_FUNC) {
      same = cr_fn_equal(scr_dyn_fn_clo(x->value), scr_dyn_fn_clo(y->value));
      if (!same) {
        char t[200];
        snprintf(t, sizeof t, "%.190s", cr_why);
        snprintf(cr_why, sizeof cr_why, "member %.*s: %s", (int)x->key_len, x->key, t);
      }
    } else {
      same = cr_value_equal(x->value, y->value);
      if (!same) snprintf(cr_why, sizeof cr_why, "member %.*s: kinds %d / %d", (int)x->key_len, x->key, (int)x->value->kind, (int)y->value->kind);
    }
    if (!same && first[0] == 0) memcpy(first, cr_why, sizeof first);
  }
  if (first[0] == 0) return true;
  memcpy(cr_why, first, sizeof first);
  return false;
}

static bool cr_result_equal(const ScrDyn *a, const ScrDyn *b) {
  bool full;
  return cr_result_compare(a, b, &full);
}

/* The control of the comparison of captures: the first captured value of a function of `fresh` that sits in a cell of its own is changed,
 * nothing else, and the two records must then differ. The cell is put back. */
static void cr_plant_capture(const ScrDyn *kept, ScrDyn *fresh) {
  if (kept->kind != SCR_DYN_OBJ || fresh->kind != SCR_DYN_OBJ || kept->v.obj.len != fresh->v.obj.len) return;
  for (uint32_t i = 0; i < fresh->v.obj.len; i++) {
    const ScrDyn *u = kept->v.obj.entries[i].value, *v = fresh->v.obj.entries[i].value;
    if (u->kind != SCR_DYN_FUNC || v->kind != SCR_DYN_FUNC) continue;
    const ScrClosure *a = scr_dyn_fn_clo(u), *b = scr_dyn_fn_clo(v);
    for (const ScrClosure *in = cr_adapted(a); in != NULL; in = cr_adapted(a)) a = in;
    for (const ScrClosure *in = cr_adapted(b); in != NULL; in = cr_adapted(b)) b = in;
    if (a == b) continue;
    for (size_t k = 0; k < scr_closure_ncaps(b); k++) {
      ScrBox **slot = (ScrBox **)&b->caps[k];
      ScrBox *cell = *slot;
      /* a cell both share cannot be written for one alone; a slot that holds its value directly is this closure's own and can be swapped */
      if (scr_cap_tag(cell) == 0 && cell == a->caps[k]) continue;
      bool caught;
      if (scr_cap_tag(cell) == SCR_CAP_TAG_DYN) {
        const ScrDyn *was = (const ScrDyn *)scr_cap_raw_ptr(cell);
        ScrDyn other;
        memset(&other, 0, sizeof other);
        other.rc = SIZE_MAX;
        other.kind = SCR_DYN_NUM;
        other.v.num = was->kind == SCR_DYN_NUM ? was->v.num + 1 : 12345;
        *slot = (ScrBox *)((uintptr_t)&other | SCR_CAP_TAG_DYN);
        caught = !cr_result_equal(kept, fresh);
        *slot = cell;
      } else if (scr_cap_tag(cell) == 0 && (cell->kind == SCR_BOX_F64 || cell->kind == SCR_BOX_BOOL)) {
        cell->slot ^= 1u;
        caught = !cr_result_equal(kept, fresh);
        cell->slot ^= 1u;
      } else if (scr_cap_tag(cell) == 0 && cell->kind == SCR_BOX_STR && cell->slot != 0) {
        const uint64_t was = cell->slot;
        const ScrStr *t = (const ScrStr *)(uintptr_t)was;
        ScrStr *other = (ScrStr *)malloc(sizeof *other + t->len + 2u);
        if (other == NULL) return;
        memcpy(other, t, sizeof *other);
        memcpy(other->data, t->data, t->len);
        other->data[t->len] = 'x';
        other->len = t->len + 1;
        cell->slot = (uint64_t)(uintptr_t)other;
        caught = !cr_result_equal(kept, fresh);
        cell->slot = was;
        free(other);
      } else continue;
      cr_n_capplant++;
      if (caught) cr_n_capcaught++;
      return;
    }
  }
}

/* A hit under the audit: `fresh` is what the call answers now, `e` the record about to be handed out. A call that moves the epoch writes
 * something, which a reused one would not have done: that counts as a difference too. */
void scr_cr_check(ScrDyn *c, double e, ScrDyn *fresh, ScrStr *fn) {
  ScrCrState *s = cr_state(c);
  const size_t w = s->width;
  ScrDyn *const *it = c->v.arr.items;
  const ScrDyn *kept = it[1u + w + (size_t)e * (w + 1u) + w];
  cr_n_check++;
  unsigned by = 0;
  while (by < 15 && cr_by[by].fn != NULL && cr_by[by].fn != fn) by++;
  cr_by[by].fn = fn;
  /* two counts: a result that differs is a wrong hit; an epoch moved by the call made again is a write the kept call was not seen to make */
  if (scr_cr_epoch != s->call_epoch) {
    cr_n_moved++;
    cr_by[by].moved++;
    if (cr_n_moved <= 20) cr_report("the epoch moved during the call made again", fn, it + 1, w, kept, fresh, "epoch");
  }
  /* the run matched this turn first: it would have stored what that entry keeps */
  if (s->expect != 0) {
    if ((size_t)e != (size_t)s->expect - 1u) {
      cr_n_differ++;
      cr_by[by].differ++;
      if (cr_n_differ <= 20) cr_report("the run matched another entry", fn, it + 1, w, it[1u + w + (size_t)(s->expect - 1u) * (w + 1u) + w], fresh, "run");
    }
    s->expect = 0;
  }
  bool full;
  const bool same = cr_result_compare(kept, fresh, &full);
  if (full) cr_n_full++;
  if (!same) {
    cr_n_differ++;
    cr_by[by].differ++;
    if (cr_n_differ <= 20) cr_report("RESULT differs", fn, it + 1, w, kept, fresh, cr_why);
  }
  if (same) cr_plant_capture(kept, fresh);
  /* the control: the record of another key is what a wrong match would hand out; one equal to the record handed out is no control */
  if (s->used > 1) {
    const size_t other = ((size_t)e + 1u) % s->used;
    const ScrDyn *wrong = it[1u + w + other * (w + 1u) + w];
    cr_n_plant++;
    if (!cr_result_equal(wrong, fresh)) cr_n_caught++;
    else if (cr_result_equal(wrong, kept)) cr_n_same++;
    else cr_report("plant neither caught nor equal to the record handed out", fn, it + 1, w, wrong, fresh, "planted");
  }
}

void scr_cr_store(ScrDyn *c, ScrDyn *r, ScrStr *unsafe) {
  ScrCrState *s = cr_state(c);
  if (s->expect != 0) { /* audit: a turn the run matched and the look did not find */
    s->expect = 0;
    cr_n_differ++;
    fprintf(stderr, "scriptc callreuse audit: the run matched a turn that misses\n");
  }
  if (scr_cr_epoch != s->call_epoch) {
    cr_flush(c, s);
    return;
  }
  /* no door saw this call, yet a body without a mark ran in it (checked before anything that would not keep the result anyway) */
  if (cr_audit_n != s->call_audit) {
    fprintf(stderr, "scriptc callreuse audit: a body entered without a door: %.*s\n", (int)cr_audit_last->len, cr_audit_last->data);
    fflush(stderr);
    abort();
  }
  if (s->skip != 0 || s->bad || s->at != s->width || r == NULL) return;
  if (!scr_cr_builtins_original() || !cr_storable(r, unsafe, s->call_births)) return;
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

/* THE RUN OF HITS (ir/call-reuse.ts). The operands of the loop's call are handed over before each entry (cr_run_op, cr_run_field), kept in
 * slots past the window, and the run stores the result of every turn from the counter on that is plainly a hit. It leaves before any effect of
 * the first turn that is not. Nothing of the program runs in here: it reads plain data and moves references, and drops none but a hole or a
 * primitive, so what was true at its entry stays true until it leaves. */

static size_t cr_run_slot(const ScrCrState *s, size_t i) { return 1u + s->width + (size_t)SCR_CR_WAYS * (s->width + 1u) + i; }

/* Whether a run is worth taking the operands for. */
double scr_cr_run_ready(ScrDyn *c) {
  ScrCrState *s = cr_state(c);
  if (s->used == 0 || s->skip != 0 || s->epoch != scr_cr_epoch || s->idle >= SCR_CR_RUN_GIVE_UP || s->width > SCR_CR_RUN_WIDTH) return 0;
  s->nop = s->nfield = 0;
  return 1;
}

/* `shape`: 1 = the key holds values read from the operand, 2 = the operand is the element at the counter, and 4 times the number of property
 * names read from `v` on the way to it (the first names given after) */
void scr_cr_run_op(ScrDyn *c, ScrDyn *v, double shape) {
  ScrCrState *s = cr_state(c);
  if (s->nop >= SCR_CR_RUN_OPS) return;
  const size_t at = cr_run_slot(s, s->nop);
  while ((size_t)c->v.arr.len <= at) scr_dyn_arr_push(c, scr_dyn_retain(scr_dyn_undefined()));
  cr_set(c, at, v);
  s->op[s->nop].shape = (uint8_t)((unsigned)shape & 3u);
  s->op[s->nop].np = (uint8_t)((unsigned)shape >> 2);
  s->op[s->nop].nf = 0;
  s->op[s->nop].field = s->nfield;
  s->nop++;
}

void scr_cr_run_field(ScrDyn *c, ScrStr *name) {
  ScrCrState *s = cr_state(c);
  if (s->nop == 0 || s->nfield >= SCR_CR_RUN_FIELDS) return;
  s->field[s->nfield++] = name; /* a literal: immortal */
  if ((size_t)(s->nfield - s->op[s->nop - 1u].field) > s->op[s->nop - 1u].np) s->op[s->nop - 1u].nf++;
}

/* d[idx] as the read of the turn answers it: borrowed from a plain array (or a static copy that is no live view), and from a live view the
 * reference its own read hands out, left in *own for the caller to release; NULL where the read is another one */
static const ScrDyn *cr_run_elem(ScrDyn *d, size_t idx, ScrDyn **own) {
  if (d->kind != SCR_DYN_ARR || d->v.arr.ext != NULL) return NULL;
  if (d->static_copy && scr_dyn_view_live(d)) return *own = scr_dyn_view_ops->at(d, idx);
  if (idx >= d->v.arr.len) return NULL;
  const ScrDyn *it = d->v.arr.items[idx];
  return it == NULL || scr_dyn_is_hole(it) ? NULL : it;
}

/* The part of the key one operand makes, as scr_cr_arg / scr_cr_obj / scr_cr_field build it: its slots in `key`, the references to drop
 * afterwards in `own`. Answers RUN_END, or why there is no key. */
static int cr_run_part(const ScrCrState *s, const ScrDyn *marker, size_t op, const ScrDyn *v, const ScrDyn **key, ScrDyn **own) {
  const size_t nf = s->op[op].nf;
  if ((s->op[op].shape & 1u) == 0) {
    if (!cr_primitive(v)) return RUN_ELEM;
    key[0] = v;
    return RUN_END;
  }
  if (cr_primitive(v)) {
    key[0] = v;
    for (size_t f = 0; f < nf; f++) key[1u + f] = scr_dyn_undefined();
    return RUN_END;
  }
  if (v->kind != SCR_DYN_OBJ && v->kind != SCR_DYN_OBJINST) return RUN_ELEM;
  key[0] = marker;
  for (size_t f = 0; f < nf; f++) {
    ScrDyn *got = cr_plain(v, s->field[s->op[op].field + s->op[op].np + f]);
    own[f] = got;
    if (got == NULL || !cr_primitive(got)) return RUN_FIELD;
    key[1u + f] = got;
  }
  return RUN_END;
}

static void cr_run_drop(ScrDyn **own, size_t n) {
  for (size_t j = 0; j < n; j++)
    if (own[j] != NULL) {
      scr_dyn_release(own[j]);
      own[j] = NULL;
    }
}

/* Stores dest[k] for every k from `i` below the bound whose call is a hit; answers the first k not taken. */
double scr_cr_run(ScrDyn *c, double i, ScrDyn *bound, double length, ScrDyn *dest) {
  ScrCrState *s = cr_state(c);
  run_n_call++;
  const size_t w = s->width;
  const ScrDyn *key[SCR_CR_RUN_WIDTH];
  /* fields read for the operands that do not move, and for one turn; and what the element reads of one turn handed out */
  ScrDyn *kept[SCR_CR_RUN_FIELDS] = {0}, *own[SCR_CR_RUN_FIELDS] = {0}, *elem[SCR_CR_RUN_OPS] = {0};
  size_t part[SCR_CR_RUN_OPS];
  /* each operand's base after its path: borrowed, or held here where the path was read */
  ScrDyn *at[SCR_CR_RUN_OPS], *held[SCR_CR_RUN_OPS] = {0};
  double end = 0;
  int why = RUN_END;
  bool matched = false; /* under an audit: a turn was matched and left to run as written */
  if (length != 0) {
    if (bound->kind == SCR_DYN_ARR && !bound->static_copy && bound->v.arr.ext == NULL) end = (double)bound->v.arr.len;
    else why = RUN_ARRAY;
  } else if (bound->kind == SCR_DYN_NUM) end = bound->v.num;
  else why = RUN_ARRAY;
  if (dest->kind != SCR_DYN_ARR || dest->static_copy || dest->v.arr.ext != NULL || dest->null_proto /* frozen */ || !(i >= 0 && i < 4294967295.0) || (double)(size_t)i != i)
    why = RUN_ARRAY;
  ScrDyn *const *it = c->v.arr.items;
  const ScrDyn *marker = it[0];
  size_t off = 0;
  for (size_t o = 0; o < s->nop && why == RUN_END; o++) {
    ScrDyn *v = it[cr_run_slot(s, o)];
    for (size_t p = 0; p < s->op[o].np; p++) {
      ScrDyn *got = cr_plain(v, s->field[s->op[o].field + p]);
      if (held[o] != NULL) scr_dyn_release(held[o]);
      held[o] = got;
      if (got == NULL) break;
      v = got;
    }
    if (s->op[o].np != 0 && held[o] == NULL) {
      why = RUN_OPERAND;
      break;
    }
    at[o] = v;
    const size_t n = 1u + s->op[o].nf;
    part[o] = off;
    if (off + n > w) why = RUN_OPERAND;
    else if ((s->op[o].shape & 2u) != 0) {
      if (v == dest) why = RUN_ARRAY; /* the source is the destination */
    } else if (cr_run_part(s, marker, o, v, key + off, kept + s->op[o].field) != RUN_END) why = RUN_OPERAND;
    off += n;
  }
  if (why == RUN_END && off != w) why = RUN_OPERAND;
  if (why != RUN_END) {
    cr_run_drop(kept, SCR_CR_RUN_FIELDS);
    cr_run_drop(held, SCR_CR_RUN_OPS);
    run_n[why]++;
    s->idle++;
    return i;
  }
  size_t k = (size_t)i;
  for (; (double)k < end && k < dest->v.arr.len; k++) {
    ScrDyn *old = dest->v.arr.items[k];
    /* dropping what is there must run nothing */
    if (old != NULL && !scr_dyn_is_hole(old) && !(old->kind == SCR_DYN_NULL || old->kind == SCR_DYN_UNDEF || old->kind == SCR_DYN_BOOL || old->kind == SCR_DYN_NUM || old->kind == SCR_DYN_STR || old->kind == SCR_DYN_BIG)) {
      why = RUN_SLOT;
      break;
    }
    for (size_t o = 0; o < s->nop && why == RUN_END; o++) {
      if ((s->op[o].shape & 2u) == 0) continue;
      const ScrDyn *v = cr_run_elem(at[o], k, &elem[o]);
      why = v == NULL ? RUN_ELEM : cr_run_part(s, marker, o, v, key + part[o], own + s->op[o].field);
    }
    uint32_t e = s->last + 1u, n = 0;
    size_t base = 0;
    if (why == RUN_END) {
      for (; n < s->used; n++, e++) {
        if (e >= s->used) e = 0;
        base = 1u + w + (size_t)e * (w + 1u);
        size_t j = 0;
        while (j < w && cr_same(key[j], it[base + j])) j++;
        if (j == w) break;
      }
      if (n == s->used) why = RUN_MISS;
    }
    cr_run_drop(own, SCR_CR_RUN_FIELDS);
    cr_run_drop(elem, SCR_CR_RUN_OPS);
    if (why != RUN_END) break;
    if (cr_audit_mode != 0) {
      /* no turn is stored here under an audit: it runs as written. In modes 1 and 3 scr_cr_check compares it with the entry matched here,
       * and mode 3 plants one: another entry's result put in it */
      if (cr_audit_mode == 3 && !s->planted) {
        for (uint32_t x = 0; x < s->used; x++) {
          ScrDyn *other = it[1u + w + (size_t)x * (w + 1u) + w];
          if (cr_result_equal(other, it[base + w])) continue;
          cr_set(c, base + w, other);
          s->planted = 1;
          break;
        }
      }
      if (cr_audit_mode != 2) {
        s->expect = (uint8_t)(e + 1u);
        run_n_audit++;
        matched = true;
      }
      break;
    }
    s->last = e;
    s->run = 0;
    s->pause = 0;
    cr_count(s, 1);
    cr_n_find++;
    cr_n_hit++;
    run_n_turn++;
    dest->v.arr.items[k] = scr_dyn_retain(it[base + w]);
    scr_dyn_release(old);
    if (s->skip != 0) {
      k++;
      why = RUN_PAUSE;
      break;
    }
  }
  cr_run_drop(kept, SCR_CR_RUN_FIELDS);
  cr_run_drop(held, SCR_CR_RUN_OPS);
  run_n[why]++;
  if ((double)k > i || matched) s->idle = 0;
  else s->idle++;
  return (double)k;
}
