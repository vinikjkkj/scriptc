/* LAB: the collector and a record registered as a leaf. A ring is planted through each of its two slots after a pass has skipped the record. */
#include "scr_runtime.h"
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct { size_t rc; double z0, z1; void *s1, *s2; } Rec;
typedef struct { size_t rc; void *ref; } Node;
static int rec_freed, node_freed;
static void rec_trace(void *o, ScrTraceVisit visit, void *ctx) { visit(((Rec *)o)->s1, ctx); visit(((Rec *)o)->s2, ctx); }
static void rec_free(void *o) { rec_freed++; scr_cyc_free(o); }
static void node_trace(void *o, ScrTraceVisit visit, void *ctx) { visit(((Node *)o)->ref, ctx); }
static void node_free(void *o) { node_freed++; scr_cyc_free(o); }
static void pair_trace(void *o, ScrTraceVisit visit, void *ctx) { visit(((void **)o)[1], ctx); visit(((void **)o)[2], ctx); }
static void pair_free(void *o) { node_freed++; scr_cyc_free(o); }
static uint16_t rec_kind, node_kind;
static Rec *rec_new(void) { Rec *r = scr_cyc_alloc_k(sizeof *r, rec_kind); r->rc = 1; return r; }
static Node *node_new(void) { Node *n = scr_cyc_alloc_k(sizeof *n, node_kind); n->rc = 1; return n; }
static void retain(void *o) { (*(size_t *)o)++; scr_cyc_mark_live(o); }
/* a release that leaves the count above zero: a possible cycle root */
static void release_shared(void *o) { (*(size_t *)o)--; scr_cyc_on_release(o); }
static int failed;
#define CHECK(c) do { if (!(c)) { failed = 1; printf("RING FAIL line %d: %s\n", __LINE__, #c); } } while (0)

/* holder -> record (empty slots). One pass skips it. Then slot -> node -> record, the holder dies, and the node is the only root. */
static void scenario(int slot, int broken) {
  rec_freed = node_freed = 0;
  Node *holder = node_new();
  Rec *r = rec_new();
  holder->ref = r;
  retain(holder); release_shared(holder);
  scr_collect_cycles();
  CHECK(r->rc == 1 && rec_freed == 0);
  Node *n = node_new();
  if (slot == 1) r->s1 = n; else r->s2 = n;
  n->ref = r; retain(r);
  retain(n); /* the outside reference that keeps the ring alive */
  /* the holder dies */
  scr_cyc_on_dead(holder);
  release_shared(r);
  scr_cyc_free(holder);
  retain(n); release_shared(n);
  scr_collect_cycles();
  CHECK(rec_freed == 0 && node_freed == 0);
  CHECK(r->rc == 1 && n->rc == 2);
  release_shared(n); /* now garbage */
  scr_collect_cycles();
  CHECK(rec_freed == 1 && node_freed == 1);
  printf("RING slot=%d %s: rec_freed=%d node_freed=%d\n", slot, broken ? "control(predicate reads the wrong offsets, FAIL lines above are expected)" : "leaf", rec_freed, node_freed);
}

/* a garbage ring of two nodes that also holds a record with empty slots: the skipped record must die with it */
static void garbage(void) {
  rec_freed = node_freed = 0;
  Node *a = node_new(), *b = node_new();
  Rec *r = rec_new();
  typedef struct { size_t rc; void *x, *y; } Pair;
  uint16_t pk = scr_cyc_kind_of(&pair_trace, &pair_free);
  Pair *c = scr_cyc_alloc_k(sizeof *c, pk); c->rc = 1;
  a->ref = b; b->ref = c; c->x = a; c->y = r;
  retain(a); retain(a); release_shared(a); /* two left: c->x and ours */
  scr_collect_cycles();
  CHECK(rec_freed == 0 && node_freed == 0 && r->rc == 1);
  release_shared(a);
  scr_collect_cycles();
  CHECK(rec_freed == 1 && node_freed == 3);
  printf("RING garbage holding a leaf: rec_freed=%d node_freed=%d\n", rec_freed, node_freed);
}

int main(void) {
  rec_kind = scr_cyc_kind_of(&rec_trace, &rec_free);
  node_kind = scr_cyc_kind_of(&node_trace, &node_free);
  scr_cyc_leaf[rec_kind] = (uint32_t)offsetof(Rec, s1) | ((uint32_t)offsetof(Rec, s2) << 16);
  scenario(1, 0);
  scenario(2, 0);
  garbage();
  /* positive control: offsets of two words that stay empty, so a record holding a ring still counts as a leaf and the ring must be missed */
  scr_cyc_leaf[rec_kind] = (uint32_t)offsetof(Rec, z0) | ((uint32_t)offsetof(Rec, z1) << 16);
  int real = failed;
  failed = 0;
  scenario(1, 1);
  if (!failed) printf("RING control did not fire\n");
  failed = real || !failed;
  printf(failed ? "RING RESULT FAILED\n" : "RING RESULT OK\n");
  return failed;
}
