/* Unit tests for the struct view registry (scr_json.c): a lost entry is a view that stops following its source, so the
 * cases are about never losing one. Built with ASan + -DSCR_RC_AUDIT by recsrc.test.ts.
 *
 *   - deletion inside one probe cluster, in every order, including a cluster that wraps the end of the table: after each
 *     removal every entry left is still found and every removed one is not;
 *   - churn: many views registered and released at a constant live count leave the table at its size. */
#include "../src/scr_runtime.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

static long total = 0, failed = 0;

static void check(bool ok, const char *what) {
  total++;
  if (!ok) {
    failed++;
    fprintf(stderr, "FAIL: %s\n", what);
  }
}

static void *keep(void *p) { return p; }
static void drop(void *p) { (void)p; }
static const ScrRecSrcMap map = {.own_off = -1, .retain = keep, .release = drop};

/* The registry's hash (scr_json.c recsrc_hash), so the test can choose where an address lands. */
static size_t home(const void *src, size_t cap) {
  uintptr_t x = (uintptr_t)src * 0x9E3779B97F4A7C15ull;
  return (size_t)((x >> 17) ^ x) & (cap - 1);
}

#define KEYS 8
#define POOL (1 << 16)
static char pool[POOL][8];
static size_t taken = 0;

/* An address not handed out before whose home in a 64-slot table is `h`. */
static void *at_home(size_t h) {
  while (taken < POOL) {
    void *p = pool[taken++];
    if (home(p, 64) == h) return p;
  }
  fprintf(stderr, "FAIL: address pool exhausted\n");
  exit(1);
}

static void cluster(const size_t homes[KEYS], const char *what) {
  void *src[KEYS];
  static int recs[KEYS];
  taken = 0;
  for (int i = 0; i < KEYS; i++) src[i] = at_home(homes[i]);
  int order[KEYS], c[KEYS] = {0};
  for (int i = 0; i < KEYS; i++) order[i] = i;
  bool ok = true;
  long rounds = 0;
  /* Heap's algorithm: every permutation of the removal order. */
  for (int i = 1;;) {
    ScrDyn *box[KEYS];
    for (int k = 0; k < KEYS; k++) {
      box[k] = scr_recsrc_box(src[k], &map);
      scr_recsrc_register(&recs[k], src[k], &map);
    }
    for (int gone = 0; gone < KEYS; gone++) {
      scr_dyn_release(box[order[gone]]);
      for (int k = 0; k < KEYS; k++) {
        bool removed = false;
        for (int g = 0; g <= gone; g++) removed = removed || order[g] == k;
        if (scr_recsrc_find(src[k], &map) != (removed ? NULL : (void *)&recs[k])) ok = false;
      }
    }
    rounds++;
    while (i < KEYS && c[i] >= i) c[i++] = 0;
    if (i >= KEYS) break;
    int j = (i % 2) ? c[i] : 0, t = order[j];
    order[j] = order[i];
    order[i] = t;
    c[i]++;
    i = 1;
  }
  check(ok, what);
  check(rounds == 40320, "every order of eight removals was walked");
  check(scr_recsrc_live() == 0, "no entry is left behind");
}

static void churn(void) {
  enum { LIVE = 30, TIMES = 100000 };
  static char srcs[LIVE + TIMES][8];
  static int rec;
  ScrDyn *box[LIVE];
  for (int i = 0; i < LIVE; i++) {
    box[i] = scr_recsrc_box(srcs[i], &map);
    scr_recsrc_register(&rec, srcs[i], &map);
  }
  size_t slots = scr_recsrc_slots();
  bool ok = true;
  for (int n = 0; n < TIMES; n++) {
    int i = n % LIVE;
    scr_dyn_release(box[i]);
    box[i] = scr_recsrc_box(srcs[LIVE + n], &map);
    scr_recsrc_register(&rec, srcs[LIVE + n], &map);
    if (scr_recsrc_find(srcs[LIVE + n], &map) != &rec) ok = false;
  }
  check(ok, "a view registered during churn is found");
  check(scr_recsrc_slots() == slots, "churn at a constant live count does not grow the table");
  check(scr_recsrc_live() == LIVE, "the live count is the number of views");
  fprintf(stderr, "churn: %zu slots for %d live views after %d replacements\n", scr_recsrc_slots(), LIVE, TIMES);
  for (int i = 0; i < LIVE; i++) scr_dyn_release(box[i]);
  check(scr_recsrc_live() == 0, "every released view leaves the table");
}

int main(void) {
  /* One registration makes the table; 64 slots until more than 40 views are alive. */
  static int rec;
  static char first[8];
  ScrDyn *b = scr_recsrc_box(first, &map);
  scr_recsrc_register(&rec, first, &map);
  check(scr_recsrc_slots() == 64, "the table starts at 64 slots");
  scr_dyn_release(b);

  const size_t one[KEYS] = {5, 5, 5, 5, 5, 5, 5, 5};
  const size_t mixed[KEYS] = {5, 5, 6, 5, 7, 6, 9, 5};
  const size_t wrap[KEYS] = {62, 63, 62, 0, 63, 1, 62, 0};
  cluster(one, "removals inside one home's cluster lose nothing");
  cluster(mixed, "removals inside a cluster of several homes lose nothing");
  cluster(wrap, "removals inside a cluster that wraps the table lose nothing");
  churn();
  fprintf(stderr, "%ld/%ld cases passed\n", total - failed, total);
  return failed == 0 ? 0 : 1;
}
