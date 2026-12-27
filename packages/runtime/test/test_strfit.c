/* The two string cuts of strfit1 (scr_string.c), each with a positive control.
 *
 *  S1  A one-ASCII-byte string is the shared immortal static, from every creator that reaches scr_str_new or the binary concat, and it is never
 *      mutated, grown or freed: concat onto it copies.
 *  S2  A spare block far bigger than a string is not reused for it (the 32 KiB block a JSON builder hands back used to become an 11 KB SQL
 *      string's capacity). Compiled WITHOUT -DSCR_RC_AUDIT: the spare slot does not exist in the audit lane. */
#include "../src/scr_runtime.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef SCR_RC_AUDIT
extern long scr_str_live_count(void);   /* drains the intern table first */
extern long scr_str_live_objects(void); /* does not */
#endif

static int failures = 0;
#define CHECK(cond)                                                            \
  do {                                                                         \
    if (!(cond)) {                                                             \
      failures++;                                                              \
      fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);          \
    }                                                                          \
  } while (0)

static void t_one_byte(void) {
  ScrStr *q = scr_str_new("?", 1);
  ScrStr *q2 = scr_str_new("?", 1);
  ScrStr *e = scr_str_new("", 0);
  ScrStr *c1 = scr_str_concat(e, q);
  ScrStr *c2 = scr_str_concat(q, e);
  ScrStr *a = scr_str_new("a", 1);
  ScrStr *ca = scr_str_concat(e, a);
  int i;
  CHECK(q == q2);
  CHECK(q->rc == SCR_STR_IMMORTAL);
  CHECK(c1 == q && c2 == q);
  CHECK(ca != q && ca->rc == SCR_STR_IMMORTAL && ca->data[0] == 'a');
  /* 10,000 creations: one object, and the live count does not move (the positive control: the same loop through a two-byte string allocates). */
  {
#ifdef SCR_RC_AUDIT
    long before = scr_str_live_objects();
#endif
    ScrStr *keep[16];
    for (i = 0; i < 10000; i++) {
      ScrStr *x = scr_str_concat(e, q);
      CHECK(x == q);
      scr_str_release(x);
    }
#ifdef SCR_RC_AUDIT
    CHECK(scr_str_live_objects() == before);
#endif
    for (i = 0; i < 16; i++) keep[i] = scr_str_new("??", 2);
#ifdef SCR_RC_AUDIT
    CHECK(scr_str_live_objects() == before + 16);
#endif
    for (i = 0; i < 16; i++) scr_str_release(keep[i]);
  }
  /* A multi-byte code point is NOT a one-byte string: a 2-byte sequence stays a fresh string. */
  {
    ScrStr *u = scr_str_new("\xC3\xA9", 2);
    CHECK(u->rc == 1 && u->len == 2);
    scr_str_release(u);
  }
  /* Never mutated: appending to the shared string copies, whatever its capacity says. */
  {
    ScrStr *z = scr_str_new("z", 1);
    ScrStr *y = scr_str_concat(q, z);
    CHECK(y != q && y->len == 2 && memcmp(y->data, "?z", 2) == 0);
    CHECK(q->len == 1 && q->data[0] == '?' && q->data[1] == '\0' && q->rc == SCR_STR_IMMORTAL);
    scr_str_release(y);
    scr_str_release(z);
  }
  scr_str_release(c1);
  scr_str_release(c2);
  scr_str_release(ca);
  scr_str_release(q);
  scr_str_release(q2);
  scr_str_release(a);
  scr_str_release(e);
}

#ifndef SCR_RC_AUDIT
static void t_spare(void) {
  /* PLANT a 32 KiB block in the spare slot: a builder-sized string, filled and released. */
  ScrStr *big = scr_str_alloc_raw(0, 32768);
  ScrStr *a, *b, *r;
  char *buf = (char *)malloc(6000);
  memset(big->data, 'x', 30000);
  big->len = 30000;
  big->data[30000] = '\0';
  scr_str_release(big);
  memset(buf, 'a', 6000);
  a = scr_str_new(buf, 6000);
  b = scr_str_new(buf, 5000);
  r = scr_str_concat(a, b); /* 11,000 bytes: the old rule took the 32 KiB block (32768 / 4 <= 11000) */
  CHECK(r->len == 11000);
  CHECK(r->cap < 20000);
  fprintf(stderr, "spare: len=%u cap=%u\n", r->len, r->cap);
  scr_str_release(r);
  scr_str_release(a);
  scr_str_release(b);
  free(buf);
  /* The reuse that is still wanted: an append loop's blocks of nearly the same size ping-pong. */
  {
    ScrStr *acc = scr_str_new("", 0), *piece = scr_str_new("0123456789abcdef", 16);
    int i;
    for (i = 0; i < 2000; i++) {
      ScrStr *n = scr_str_concat(acc, piece);
      scr_str_release(acc);
      acc = n;
    }
    CHECK(acc->len == 2000u * 16u);
    CHECK(acc->cap < 2u * acc->len + 64u);
    scr_str_release(acc);
    scr_str_release(piece);
  }
}
#endif

/* The n-ary join answers what the pairwise fold answers: every length around the interning band, and the edges the fold handled. */
static ScrStr *fold_ref(ScrStr *const *ops, int n) {
  ScrStr *acc = scr_str_concat(ops[0], ops[1]);
  for (int i = 2; i < n; i++) {
    ScrStr *next = scr_str_concat(acc, ops[i]);
    scr_str_release(acc);
    acc = next;
  }
  return acc;
}

static ScrStr *filled(size_t len, char c) {
  char buf[256];
  memset(buf, c, len);
  return scr_str_new(buf, len);
}

static void same_text(ScrStr *const *ops) {
  ScrStr *got = scr_str_concat3(ops[0], ops[1], ops[2]);
  ScrStr *ref = fold_ref(ops, 3);
  CHECK(got->len == ref->len);
  CHECK(memcmp(got->data, ref->data, (size_t)ref->len + 1) == 0);
  scr_str_release(got);
  scr_str_release(ref);
}

static void t_concat_n(void) {
  static const size_t lens[] = {0, 1, 2, 7, 8, 9, 15, 16, 17, 63, 111, 112, 126, 127, 128, 129, 130};
  const size_t count = sizeof lens / sizeof lens[0];
  for (size_t i = 0; i < count; i++)
    for (size_t j = 0; j < count; j++)
      for (size_t k = 0; k < count; k += 4) {
        ScrStr *ops[3] = {filled(lens[i], 'a'), filled(lens[j], 'b'), filled(lens[k], 'c')};
        same_text(ops);
        for (int x = 0; x < 3; x++) scr_str_release(ops[x]);
      }
  /* One non-empty part is the answer itself. */
  {
    ScrStr *e = scr_str_new("", 0);
    ScrStr *w = scr_str_new("only this part has bytes in it", 30);
    ScrStr *r = scr_str_concat3(e, w, e);
    CHECK(r == w);
    scr_str_release(r);
    scr_str_release(w);
    scr_str_release(e);
  }
  /* Two builds of one key are one object while the first is alive, and the program's two references are what hold it. */
  {
    ScrStr *u = scr_str_new("5511999999999", 13), *bar = scr_str_new("|", 1), *srv = scr_str_new("s.whatsapp.net", 14);
    ScrStr *k1 = scr_str_concat3(u, bar, srv);
    ScrStr *k2 = scr_str_concat3(u, bar, srv);
    CHECK(k1 == k2);
    CHECK(k1->rc == 2);
    scr_str_release(k2);
    CHECK(k1->rc == 1 && k1->cap >= k1->len);
    scr_str_release(k1);
    scr_str_release(u);
    scr_str_release(bar);
    scr_str_release(srv);
  }
  /* The destination is also a later operand: the bytes read are the ones it had. */
  {
    ScrStr *head = filled(20, 's'), *dot = filled(1, '.');
    ScrStr *s = scr_str_concat(head, dot);
    ScrStr *x = filled(3, 'x');
    ScrStr *r = scr_str_concat3(s, s, x);
    CHECK(r->len == 45);
    CHECK(r->data[20] == '.' && r->data[21] == 's' && r->data[41] == '.' && r->data[42] == 'x');
    scr_str_release(r);
    scr_str_release(x);
    scr_str_release(s);
    scr_str_release(head);
    scr_str_release(dot);
  }
  /* A high and a low half join into one 4-byte sequence, across an empty part too. */
  {
    ScrStr *hi = scr_str_half(0xD83Du), *lo = scr_str_half(0xDE00u), *e = scr_str_new("", 0);
    ScrStr *a = scr_str_concat3(hi, e, lo);
    CHECK(a->len == 4 && memcmp(a->data, "\xF0\x9F\x98\x80", 4) == 0);
    ScrStr *t = scr_str_new("0123456789abcdef", 16);
    ScrStr *b = scr_str_concat3(t, hi, lo);
    CHECK(b->len == 20 && memcmp(b->data + 16, "\xF0\x9F\x98\x80", 4) == 0);
    scr_str_release(a);
    scr_str_release(b);
    scr_str_release(t);
    scr_str_release(e);
  }
}

int main(void) {
  t_one_byte();
  t_concat_n();
#ifndef SCR_RC_AUDIT
  t_spare();
#endif
#ifdef SCR_RC_AUDIT
  CHECK(scr_str_live_count() == 0);
#endif
  fprintf(stderr, "%s\n", failures ? "FAILED" : "all strfit tests passed");
  return failures ? 1 : 0;
}
