/* LAB ONLY. ns per member read by literal name on a hot untyped object of N members, one layout: (a) the runtime as it is
 * (scr_dyn_obj_key_get + release), (b) the least a site cache could cost: a position kept at the site, a pointer compare of the key
 * with the entry's key (the objects here are built with the same literals, as an interned key would be), retain, release; (c) the
 * loop alone, subtracted from both. */
#include "scr_runtime.h"
#include <stdio.h>
#include <time.h>

static double now_ns(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return 1e9 * (double)t.tv_sec + (double)t.tv_nsec;
}

static char names[64][16];
static size_t lens[64];

__attribute__((noinline)) static ScrDyn *cached_get(ScrDyn *o, const char *key, size_t len, uint32_t *at) {
  if (__builtin_expect(o->kind == SCR_DYN_OBJ, 1)) {
    const uint32_t p = *at;
    if (__builtin_expect(p < o->v.obj.len && o->v.obj.entries[p].key == key, 1)) return scr_dyn_retain(o->v.obj.entries[p].value);
    ScrDyn *v = scr_dyn_obj_key_get(o, key, len);
    for (uint32_t i = 0; i < o->v.obj.len; i++)
      if (o->v.obj.entries[i].key == key) { *at = i; break; }
    return v;
  }
  return scr_dyn_obj_key_get(o, key, len);
}

int main(void) {
  scr_init();
  for (int i = 0; i < 64; i++) lens[i] = (size_t)snprintf(names[i], sizeof names[i], "columnName%02d", i);
  const int sizes[] = {4, 8, 16, 31, 47};
  const long reads = 100000000;
  for (int rep = 0; rep < 3; rep++)
    for (unsigned s = 0; s < sizeof sizes / sizeof *sizes; s++) {
      const int n = sizes[s];
      ScrDyn *o = scr_dyn_new_obj();
      for (int i = 0; i < n; i++) scr_dyn_obj_set_lit(o, names[i], lens[i], scr_dyn_new_num(1000 + i));
      /* eight sites, each with its own key spread over the object: a loop over them is what a function with eight reads does */
      int k[8];
      for (int i = 0; i < 8; i++) k[i] = (i * n / 8 + n / 3) % n;
      uint32_t at[8] = {0};
      ScrDyn *volatile holder = o;
      double t0 = now_ns();
      for (long r = 0; r < reads; r++) {
        ScrDyn *x = holder;
        __asm__ volatile("" : "+r"(x) : : "memory");
      }
      double t1 = now_ns();
      for (long r = 0; r < reads; r++) {
        const int j = k[r & 7];
        ScrDyn *v = scr_dyn_obj_key_get(holder, names[j], lens[j]);
        scr_dyn_release(v);
      }
      double t2 = now_ns();
      for (long r = 0; r < reads; r++) {
        const int j = k[r & 7];
        ScrDyn *v = cached_get(holder, names[j], lens[j], &at[r & 7]);
        scr_dyn_release(v);
      }
      double t3 = now_ns();
      const double base = (t1 - t0) / (double)reads;
      printf("rep %d members %2d: as it is %.2f ns, site cache %.2f ns, loop alone %.2f ns, difference %.2f ns\n", rep, n,
             (t2 - t1) / (double)reads - base, (t3 - t2) / (double)reads - base, base, (t2 - t3) / (double)reads);
      scr_dyn_release(o);
    }
  return 0;
}
