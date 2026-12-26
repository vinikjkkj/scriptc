/* Tagged unions — immutable refcounted boxes: tag + one payload slot (see
 * scr_runtime.h). Ref arms own their payload and carry its RC entry points
 * as function pointers (mirroring ScrBox's SCR_BOX_OBJ mechanism), so this
 * file needs to know nothing about per-class/per-record struct layouts.
 *
 * Every union carries a cycle header: an arm can hold a class/record/
 * promise payload that points back (the compiler passes arm_trace for
 * exactly those arm types), and instances of one union type must be
 * uniform, scalar-armed values included. */
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>

/* Live union count for the RC audit lane (-DSCR_RC_AUDIT); same contract
 * as scr_str_live_count in scr_string.c. */
#ifdef SCR_RC_AUDIT
static long scr_live_unions = 0;
long scr_union_live_count(void) { return scr_live_unions; }
#endif

static void scr_union_trace(void *o, ScrTraceVisit visit, void *ctx) {
  ScrUnion *u = (ScrUnion *)o;
  if (u->vt & 1u) visit(scr_union_peek(u), ctx);
}

/* Teardown for the collector: release the payload only when the trace does
 * NOT visit it (the complement — see the contract in scr_runtime.h). */
static void scr_union_gcfree(void *o) {
  ScrUnion *u = (ScrUnion *)o;
  if (u->vt != 0 && !(u->vt & 1u)) scr_armvt_dec(u->vt)->release(scr_union_peek(u));
#ifdef SCR_RC_AUDIT
  scr_live_unions--;
#endif
  scr_cyc_free(u);
}

static ScrUnion *scr_union_alloc(uint32_t tag) {
  static uint16_t union_ck;
  if (__builtin_expect(union_ck == 0, 0)) union_ck = scr_cyc_kind_fixed(SCR_CYC_KIND_UNION, &scr_union_trace, &scr_union_gcfree);
  ScrUnion *u = scr_cyc_alloc_k(sizeof(ScrUnion), union_ck);
  u->rc = 1;
  u->tag = tag;
#ifdef SCR_RC_AUDIT
  scr_live_unions++;
#endif
  return u;
}

/* SHARED IMMORTAL SCALAR BOXES. A union box is immutable, so two boxes with the same tag and payload are interchangeable, and a program that
 * builds a few hundred thousand of them (a padded parameter list, a table of flags) pays 40 bytes each for a handful of distinct values. The
 * values that dominate are -1, 0, 1 and the two bools, so those get one static box per arm tag (tags 0..15; a larger tag allocates as before):
 * rc == SIZE_MAX, which every retain and release already skips, and no cycle header, like the emitted immortal unit arms (vt 0: nothing to
 * release, nothing to trace). Matching is on the exact bit pattern, so -0.0 and NaN allocate. Static, not heap: nothing to free, nothing for
 * the RC audit to count. */
#define SCR_UK_TAGS 16u
#define SCR_UK_F64(t) {SIZE_MAX, t, 0u, 0xBFF0000000000000ull}, {SIZE_MAX, t, 0u, 0ull}, {SIZE_MAX, t, 0u, 0x3FF0000000000000ull}
#define SCR_UK_BOOL(t) {SIZE_MAX, t, 0u, 0ull}, {SIZE_MAX, t, 0u, 1ull}
#define SCR_UK_ROW(M) M(0), M(1), M(2), M(3), M(4), M(5), M(6), M(7), M(8), M(9), M(10), M(11), M(12), M(13), M(14), M(15)
static ScrUnion scr_uk_f64[SCR_UK_TAGS * 3u] = {SCR_UK_ROW(SCR_UK_F64)};
static ScrUnion scr_uk_bool[SCR_UK_TAGS * 2u] = {SCR_UK_ROW(SCR_UK_BOOL)};
/* The empty string as a ref arm: one box per tag, built on first use (its payload is an address). */
static ScrUnion scr_uk_empty[SCR_UK_TAGS];
static const ScrArmVt scr_vt_str = {&scr_str_retain_v, &scr_str_release_v};

ScrUnion *scr_union_new_f64(uint32_t tag, double v) {
  if (tag < SCR_UK_TAGS) {
    uint64_t b;
    memcpy(&b, &v, sizeof b);
    if (b == 0ull) return &scr_uk_f64[tag * 3u + 1u];
    if (b == 0x3FF0000000000000ull) return &scr_uk_f64[tag * 3u + 2u];
    if (b == 0xBFF0000000000000ull) return &scr_uk_f64[tag * 3u];
  }
  ScrUnion *u = scr_union_alloc(tag);
  memcpy(&u->slot, &v, sizeof v);
  return u;
}

ScrUnion *scr_union_new_bool(uint32_t tag, bool v) {
  if (tag < SCR_UK_TAGS) return &scr_uk_bool[tag * 2u + (v ? 1u : 0u)];
  ScrUnion *u = scr_union_alloc(tag);
  u->slot = v ? 1 : 0;
  return u;
}

ScrUnion *scr_union_new_refd(uint32_t tag, void *v, const ScrArmVt *vt, bool trace) {
  ScrUnion *u = scr_union_alloc(tag);
  memcpy(&u->slot, &v, sizeof v); /* ownership of v moves in (+1 arrived) */
  u->vt = scr_armvt_enc(vt, trace);
  return u;
}

/* A string arm: the empty string is one shared immortal box per tag. Compared by content, not address: the program's own "" literal is a
 * different object from the runtime's, and a heap-built empty string is a third. The absent marker is an empty string too but means undefined.
 * Reached only for string arms (the header macro routes a call whose release entry is scr_str_release_v here, folded at compile time in
 * emitted code; the LLVM lane rewrites the same call), so no other ref arm pays the length test. */
ScrUnion *scr_union_new_str(uint32_t tag, ScrStr *s) {
  if (s->len == 0 && tag < SCR_UK_TAGS && !scr_str_is_absent(s)) {
    ScrUnion *e = &scr_uk_empty[tag];
    if (e->rc != SIZE_MAX) { /* first use: the box holds the runtime's immortal empty string, never the caller's (it may be a counted heap string) */
      ScrStr *imm = scr_str_empty_obj();
      e->rc = SIZE_MAX;
      e->tag = tag;
      e->vt = scr_armvt_enc(&scr_vt_str, false);
      memcpy(&e->slot, &imm, sizeof imm);
    }
    scr_str_release(s); /* the +1 that arrived is not needed: the box holds its own, immortal, empty string */
    return e;
  }
  return scr_union_new_refd(tag, s, &scr_vt_str, false);
}

ScrUnion *scr_union_new_ref_rt(uint32_t tag, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace) {
  return scr_union_new_refd(tag, v, scr_armvt_rt_intern(retain, release), trace != NULL);
}

/* The function behind the header macro of the same name, for a caller that takes its address or links it by name (the LLVM declare table
 * still lists it, and llvm-runtime-abi.test.ts holds every declare to a prototype). The macro is what emitted C calls. */
#undef scr_union_new_ref
ScrUnion *scr_union_new_ref(uint32_t tag, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace) {
  return scr_union_new_ref_rt(tag, v, retain, release, trace);
}

void scr_union_release(ScrUnion *u) {
  if (!u || u->rc == SIZE_MAX) return; /* NULL: an uninitialized `let` local */
  if (--u->rc == 0) {
    scr_cyc_on_dead(u);
    if (u->vt != 0) scr_armvt_dec(u->vt)->release(scr_union_peek(u));
#ifdef SCR_RC_AUDIT
    scr_live_unions--;
#endif
    scr_cyc_free(u);
  } else if (u->vt & 1u) {
    /* A possible cycle root only when its arm carries a cycle header: arm_trace is NULL for f64, bool, string and bytes arms (and
     * for every scalar union), so scr_union_trace visits nothing from such a box and it cannot be a member of a cycle. The field is
     * fixed when the box is built (a union never changes arm), so no store can invalidate this. MEASURED on the zapobench mysql arm:
     * 9.4 M of the 11.4 M union releases and 1.9 M of the 2.3 M new buffer entries were such boxes. */
    scr_cyc_on_release(u); /* may collect — u is done */
  }
}

double scr_union_get_f64(ScrUnion *u) {
  double v;
  memcpy(&v, &u->slot, sizeof v);
  return v;
}

bool scr_union_get_bool(ScrUnion *u) { return u->slot != 0; }

/* ── void*-signature RC adapters (stored in ScrUnion / ScrBox) ─────────── */

void *scr_str_retain_v(void *s) { return scr_str_retain((ScrStr *)s); }
void scr_str_release_v(void *s) { scr_str_release((ScrStr *)s); }
void *scr_arr_retain_v(void *a) { return scr_arr_retain((ScrArr *)a); }
void scr_arr_release_v(void *a) { scr_arr_release((ScrArr *)a); }
void *scr_closure_retain_v(void *c) { return scr_closure_retain((ScrClosure *)c); }
void scr_closure_release_v(void *c) { scr_closure_release((ScrClosure *)c); }
void *scr_union_retain_v(void *u) { return scr_union_retain((ScrUnion *)u); }
void scr_union_release_v(void *u) { scr_union_release((ScrUnion *)u); }

void scr_union_trace_v(void *u, ScrTraceVisit visit, void *ctx) {
  scr_union_trace(u, visit, ctx);
}

/* LAB (ram10 parked temporaries): bytes held only by temporaries of parked frames that the resumed code merely releases. Dumped at exit. */
#include <stdio.h>
#define LP_SLOTS (1u << 16)
#define LP_SITES 4096
typedef struct { void *fr; unsigned site; int n; void *p[8]; char code[8]; unsigned long sz[8]; } LpEnt;
static LpEnt *lp;
static unsigned long lp_live, lp_next, lp_events;
static unsigned long long lp_best[2], lp_site_best[2][LP_SITES];
static unsigned long lp_best_parked;
static unsigned long long lp_one(void *p, char code, unsigned long sz, int *shared) {
  if (p == NULL) return 0;
  if (code == 's') { ScrStr *s = p; if (s->rc == (uint32_t)-1) return 0; *shared = s->rc > 1; return sizeof *s + s->cap + 1; }
  if (*(size_t *)p == SIZE_MAX) return 0;
  *shared = *(size_t *)p > 1;
  if (code == 'a') {
    ScrArr *a = p;
    unsigned long long b = sizeof *a + a->cap * 8ull;
    for (size_t i = 0; i < a->len; i++) {
      void *e = (void *)(uintptr_t)a->data[i];
      if (e == NULL) continue;
      if (a->elem == SCR_ELEM_STR) { ScrStr *s = e; if (s->rc == 1) b += sizeof *s + s->cap + 1; }
      else if (a->elem_release == scr_union_release_v && *(size_t *)e == 1) b += 32;
    }
    return b;
  }
  if (code == 'd') {
    ScrDyn *d = p;
    unsigned long long b = sizeof *d;
    if (d->kind == SCR_DYN_ARR) {
      b += d->v.arr.cap * 8ull;
      for (uint32_t i = 0; i < d->v.arr.len; i++) { ScrDyn *e = d->v.arr.items[i]; if (e != NULL && e->rc == 1) b += sizeof *e; }
    }
    return b;
  }
  if (code == 'b') return 40 + ((ScrBytes *)p)->len;
  if (code == 'u') return 32;
  return sz + 8;
}
static unsigned long long lp_sum(unsigned long long *site, int which) {
  unsigned long long total = 0;
  for (unsigned i = 0; i < LP_SLOTS; i++) {
    LpEnt *e = &lp[i];
    if (!e->fr) continue;
    for (int k = 0; k < e->n; k++) {
      int shared = 0;
      unsigned long long b = lp_one(e->p[k], e->code[k], e->sz[k], &shared);
      if (b && shared == which) { total += b; if (site && e->site < LP_SITES) site[e->site] += b; }
    }
  }
  return total;
}
static void lp_dump(void) {
  static int done;
  if (done) return;
  done = 1;
  fprintf(stderr, "PARK-TOTAL only %llu shared %llu parked %lu\n", lp_best[0], lp_best[1], lp_best_parked);
  for (int w = 0; w < 2; w++)
    for (int s = 0; s < LP_SITES; s++)
      if (lp_site_best[w][s] >= 4096) fprintf(stderr, "PSUM %d %d %llu\n", w, s, lp_site_best[w][s]);
}
void scr_lab_flush(void) { if (lp) lp_dump(); }
static void lp_sample(void) {
  static unsigned long long tmp[LP_SITES];
  for (int w = 0; w < 2; w++) {
    memset(tmp, 0, sizeof tmp);
    unsigned long long t = lp_sum(tmp, w);
    if (t > lp_best[w]) { lp_best[w] = t; memcpy(lp_site_best[w], tmp, sizeof tmp); if (w == 0) lp_best_parked = lp_live; }
  }
}
static unsigned lp_at(void *fr) { return (unsigned)((((uintptr_t)fr >> 4) * 0x9E3779B97F4A7C15ull) >> 48); }
void scr_lab_park(void *fr, unsigned site, int n, void *const *p, const char *code, const unsigned long *sz) {
  if (!lp) { lp = calloc(LP_SLOTS, sizeof *lp); if (!lp) return; atexit(scr_lab_flush); }
  unsigned i = lp_at(fr);
  while (lp[i].fr && lp[i].fr != fr && lp[i].fr != (void *)1) i = (i + 1) & (LP_SLOTS - 1);
  if (!lp[i].fr || lp[i].fr == (void *)1) lp_live++;
  lp[i].fr = fr; lp[i].site = site; lp[i].n = n > 8 ? 8 : n;
  for (int k = 0; k < lp[i].n; k++) { lp[i].p[k] = p[k]; lp[i].code[k] = code[k]; lp[i].sz[k] = sz[k]; }
  if (lp_live >= lp_next + 64 || lp_events++ % 8192 == 0) { if (lp_live > lp_next) lp_next = lp_live; lp_sample(); }
}
void scr_lab_unpark(void *fr) {
  if (!lp) return;
  unsigned i = lp_at(fr);
  for (unsigned n = 0; n < LP_SLOTS && lp[i].fr; n++, i = (i + 1) & (LP_SLOTS - 1))
    if (lp[i].fr == fr) { lp[i].fr = (void *)1; lp[i].n = 0; lp_live--; return; }
}
