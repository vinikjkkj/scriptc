/* LAB ONLY (lab/counts). ns per object operation: the runtime as it is against a SHARED SHAPE prototype (one descriptor per key
 * sequence; the object is the same OBJ node, its recycled entry buffer holding [shape, v0, v1, ...] with len 0). Values are shared
 * small integers, so value retain/release costs the same on both sides. "warm": one object; "cold": 200k live objects visited in a
 * shuffled order (the cost of the walk's loop alone over the same order is subtracted from both). */
#include "scr_runtime.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static double now_ns(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return 1e9 * (double)t.tv_sec + (double)t.tv_nsec;
}

#define MAXN 64
static char names[MAXN][16];
static size_t lens[MAXN];
static ScrStr *strs[MAXN];
static ScrDyn *num;

typedef struct Shape { uint32_t n; const char *key[MAXN]; size_t len[MAXN]; struct Shape *kid; } Shape;
static Shape chain[MAXN + 1];

static void chain_init(void) {
  for (int i = 0; i <= MAXN; i++) {
    chain[i].n = (uint32_t)i;
    for (int j = 0; j < i; j++) { chain[i].key[j] = names[j]; chain[i].len[j] = lens[j]; }
    chain[i].kid = i < MAXN ? &chain[i + 1] : NULL;
  }
}

#define SLOTS(o) ((void **)(o)->v.obj.entries)
static void room(ScrDyn *o, int n) {
  const uint32_t need = (uint32_t)(((size_t)(n + 1) * sizeof(void *) + sizeof(ScrDynEntry) - 1) / sizeof(ScrDynEntry));
  if (o->v.obj.cap < need) { o->v.obj.entries = realloc(o->v.obj.entries, need * sizeof(ScrDynEntry)); o->v.obj.cap = need; }
}

__attribute__((noinline)) static ScrDyn *sh_literal(Shape *s, int n) {
  ScrDyn *o = scr_dyn_new_obj();
  room(o, n);
  SLOTS(o)[0] = s;
  for (int i = 0; i < n; i++) SLOTS(o)[i + 1] = scr_dyn_retain(num);
  return o;
}

/* runtime-built keys: one transition per key, the key compared with the one the transition was made with */
__attribute__((noinline)) static void sh_add(ScrDyn *o, ScrStr *key, ScrDyn *v) {
  Shape *s = (Shape *)SLOTS(o)[0];
  Shape *k = s->kid;
  if (__builtin_expect(k == NULL || k->len[s->n] != key->len || memcmp(k->key[s->n], key->data, key->len) != 0, 0)) abort();
  room(o, (int)k->n);
  SLOTS(o)[0] = k;
  SLOTS(o)[k->n] = scr_dyn_retain(v);
}

__attribute__((noinline)) static void sh_free(ScrDyn *o) {
  const Shape *s = (const Shape *)SLOTS(o)[0];
  for (uint32_t i = 1; i <= s->n; i++) scr_dyn_release((ScrDyn *)SLOTS(o)[i]);
  scr_dyn_release(o);
}

__attribute__((noinline)) static ScrDyn *lookup_shaped(ScrDyn *o, const char *key, size_t len) {
  const Shape *s = (const Shape *)SLOTS(o)[0];
  for (uint32_t i = 0; i < s->n; i++)
    if (s->len[i] == len && memcmp(s->key[i], key, len) == 0) return scr_dyn_retain((ScrDyn *)SLOTS(o)[i + 1]);
  return NULL;
}

static inline ScrDyn *sh_read(ScrDyn *o, const Shape *site, uint32_t slot, const char *key, size_t len) {
  if (__builtin_expect(o->kind == SCR_DYN_OBJ && SLOTS(o)[0] == (const void *)site, 1)) return scr_dyn_retain((ScrDyn *)SLOTS(o)[slot + 1]);
  return lookup_shaped(o, key, len);
}

static inline void sh_write(ScrDyn *o, const Shape *site, uint32_t slot, ScrDyn *v) {
  if (__builtin_expect(o->kind != SCR_DYN_OBJ || SLOTS(o)[0] != (const void *)site, 0)) abort();
  ScrDyn *old = (ScrDyn *)SLOTS(o)[slot + 1];
  SLOTS(o)[slot + 1] = scr_dyn_retain(v);
  scr_dyn_release(old);
}

#define SINK(p) __asm__ volatile("" : "+r"(p) : : "memory")

int main(void) {
  scr_init();
  for (int i = 0; i < MAXN; i++) {
    lens[i] = (size_t)snprintf(names[i], sizeof names[i], "columnName%02d", i);
    strs[i] = scr_str_new(names[i], lens[i]);
  }
  chain_init();
  num = scr_dyn_new_num(7);
  const int sizes[] = {4, 6, 8, 16, 31, 47};
  for (int rep = 0; rep < 3; rep++)
    for (unsigned z = 0; z < sizeof sizes / sizeof *sizes; z++) {
      const int n = sizes[z];
      const long objs = 2000000, ops = 50000000;
      double t0 = now_ns();
      for (long r = 0; r < objs; r++) {
        ScrDyn *o = scr_dyn_new_obj();
        for (int i = 0; i < n; i++) scr_dyn_obj_set_lit(o, names[i], lens[i], scr_dyn_retain(num));
        SINK(o);
        scr_dyn_release(o);
      }
      double t1 = now_ns();
      for (long r = 0; r < objs; r++) {
        ScrDyn *o = sh_literal(&chain[n], n);
        SINK(o);
        sh_free(o);
      }
      double t2 = now_ns();
      for (long r = 0; r < objs; r++) {
        ScrDyn *o = scr_dyn_new_obj();
        for (int i = 0; i < n; i++) scr_dyn_key_set(o, strs[i], num);
        SINK(o);
        scr_dyn_release(o);
      }
      double t3 = now_ns();
      for (long r = 0; r < objs; r++) {
        ScrDyn *o = sh_literal(&chain[0], 0);
        for (int i = 0; i < n; i++) sh_add(o, strs[i], num);
        SINK(o);
        sh_free(o);
      }
      double t4 = now_ns();
      printf("rep %d n %2d create+free literal: now %.1f ns shape %.1f ns | runtime keys: now %.1f ns shape %.1f ns\n", rep, n, (t1 - t0) / objs, (t2 - t1) / objs, (t3 - t2) / objs, (t4 - t3) / objs);

      for (int cold = 0; cold < 2; cold++) {
        const long count = cold ? 200000 : 1;
        ScrDyn **a = malloc((size_t)count * sizeof *a), **b = malloc((size_t)count * sizeof *b);
        long *ord = malloc((size_t)count * sizeof *ord);
        for (long i = 0; i < count; i++) {
          a[i] = scr_dyn_new_obj();
          for (int j = 0; j < n; j++) scr_dyn_obj_set_lit(a[i], names[j], lens[j], scr_dyn_retain(num));
          b[i] = sh_literal(&chain[n], n);
          ord[i] = i;
        }
        uint64_t x = 0x9E3779B97F4A7C15u;
        for (long i = count - 1; i > 0; i--) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; long j = (long)(x % (uint64_t)(i + 1)); long t = ord[i]; ord[i] = ord[j]; ord[j] = t; }
        int k[8];
        for (int i = 0; i < 8; i++) k[i] = (i * n / 8 + n / 3) % n;
        long at = 0;
#define NEXT (ord[at == count ? (at = 0, at++) : at++])
        double u0 = now_ns();
        for (long r = 0; r < ops; r++) { const long i = NEXT; ScrDyn *o = a[i]; SINK(o); }
        double u1 = now_ns();
        for (long r = 0; r < ops; r++) { const long i = NEXT; const int j = k[r & 7]; ScrDyn *v = scr_dyn_obj_key_get(a[i], names[j], lens[j]); scr_dyn_release(v); }
        double u2 = now_ns();
        for (long r = 0; r < ops; r++) { const long i = NEXT; const int j = k[r & 7]; ScrDyn *v = sh_read(b[i], &chain[n], (uint32_t)j, names[j], lens[j]); SINK(v); scr_dyn_release(v); }
        double u3 = now_ns();
        for (long r = 0; r < ops; r++) { const long i = NEXT; const int j = k[r & 7]; ScrDyn *v = sh_read(b[i], &chain[0], (uint32_t)j, names[j], lens[j]); SINK(v); scr_dyn_release(v); }
        double u4 = now_ns();
        for (long r = 0; r < ops; r++) { const long i = NEXT; scr_dyn_key_set(a[i], strs[k[r & 7]], num); }
        double u5 = now_ns();
        for (long r = 0; r < ops; r++) { const long i = NEXT; const int j = k[r & 7]; sh_write(b[i], &chain[n], (uint32_t)j, num); }
        double u6 = now_ns();
        const double base = (u1 - u0) / ops;
        printf("rep %d n %2d %s read: now %.2f ns shape hit %.2f ns shape miss %.2f ns | write existing: now %.2f ns shape hit %.2f ns (loop %.2f)\n", rep, n, cold ? "cold" : "warm",
               (u2 - u1) / ops - base, (u3 - u2) / ops - base, (u4 - u3) / ops - base, (u5 - u4) / ops - base, (u6 - u5) / ops - base, base);
        for (long i = 0; i < count; i++) { scr_dyn_release(a[i]); sh_free(b[i]); }
        free(a); free(b); free(ord);
      }
    }
  return 0;
}
