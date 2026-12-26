#include <time.h>
#include <stdio.h>
#include "monocypher.c"
typedef void __attribute__((sysv_abi)) mulfn(uint64_t *, const uint64_t *, const uint64_t *);
typedef void __attribute__((sysv_abi)) sqfn(uint64_t *, const uint64_t *);
extern mulfn ossl_fe64_mul; extern sqfn ossl_fe64_sqr;
static double now(void) { struct timespec t; clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
#define N 2000000
#define T(name, n, body) do { double best = 1e18; for (int r = 0; r < 9; r++) { double t0 = now(); for (int i = 0; i < (n); i++) { body; __asm__ volatile("" : : "r"(&h), "r"(&g) : "memory"); } double d = (now() - t0) / (n); if (d < best) best = d; } printf("%-22s %8.2f ns\n", name, best); } while (0)
int main(void) {
  x4fe h = {{0x123456789abcdefULL, 0xfedcba987654321ULL, 0x1111111111111111ULL, 0x2222222222222222ULL}}, g = h;
  T("ours mul (bmi2)", N, x4_mul_bmi2(&h, &h, &g));
  T("openssl mul (adx)", N, ossl_fe64_mul(h.v, h.v, g.v));
  T("ours sq (bmi2)", N, x4_sq_bmi2(&h, &h));
  T("openssl sq (adx)", N, ossl_fe64_sqr(h.v, h.v));
  T("ours add (inline)", N, x4_add_bmi2(&h, &h, &g));
  T("ours sub (inline)", N, x4_sub_bmi2(&h, &h, &g));
  T("ours mul121666", N, x4_mul_small_bmi2(&h, &h, 121666));
  T("ours cswap", N, x4_cswap_bmi2(&h, &g, (uint64_t)i & 1));
  unsigned char k[32] = {1, 2, 3}, p[32] = {9}, q[32];
  T("ours ladder", 2000, { x4_ladder_bmi2(q, k, p); k[0] = q[0]; });
  /* same ladder, field operations counted: 1286 mul + 1274 sq */
  x4fe a = h, b = g; x4fe c = h, d = g;
  for (int w = 0; w < 4; w++) { c.v[w] ^= w; d.v[w] += w; }
  T("ours 2 indep muls", N, { x4_mul_bmi2(&a, &a, &b); x4_mul_bmi2(&c, &c, &d); });
  T("openssl 2 indep muls", N, { ossl_fe64_mul(a.v, a.v, b.v); ossl_fe64_mul(c.v, c.v, d.v); });
  /* both implementations agree */
  x4fe x = h, y = h;
  for (int i = 0; i < 100000; i++) { x4_mul_bmi2(&x, &x, &g); x4_sq_bmi2(&x, &x); ossl_fe64_mul(y.v, y.v, g.v); ossl_fe64_sqr(y.v, y.v); }
  unsigned char ex[32], ey[32]; x4_tobytes_bmi2(ex, &x); x4_tobytes_bmi2(ey, &y);
  printf("agree=%d\n", memcmp(ex, ey, 32) == 0);
  return 0;
}
