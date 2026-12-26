/* PCLMULQDQ GHASH kernels (Gueron and Kounavis) shared by scr_cipher.c and mbedtls-alt/scr_gcm_alt.c. A field element is the two
 * big-endian words of its block. Include only where <immintrin.h> exists, and call only on a CPU with PCLMULQDQ and SSSE3. */
#ifndef SCR_GHASH_KERNELS_H
#define SCR_GHASH_KERNELS_H

#include <immintrin.h>
#include <stddef.h>
#include <stdint.h>

#ifndef SCR_GHASH_WIDE
#define SCR_GHASH_WIDE 8
#endif

/* The 256-bit carry-less product a*b, XORed into (lo, hi). Sums of products reduce like one product, so several blocks share a reduction. */
__attribute__((target("pclmul,sse2"))) static inline void scr_clmul_add(__m128i a, __m128i b, __m128i *lo, __m128i *hi) {
  __m128i t3 = _mm_clmulepi64_si128(a, b, 0x00);
  __m128i t4 = _mm_clmulepi64_si128(a, b, 0x10);
  __m128i t5 = _mm_clmulepi64_si128(a, b, 0x01);
  __m128i t6 = _mm_clmulepi64_si128(a, b, 0x11);
  t4 = _mm_xor_si128(t4, t5);
  t5 = _mm_slli_si128(t4, 8);
  t4 = _mm_srli_si128(t4, 8);
  *lo = _mm_xor_si128(*lo, _mm_xor_si128(t3, t5));
  *hi = _mm_xor_si128(*hi, _mm_xor_si128(t6, t4));
}

__attribute__((target("pclmul,sse2"))) static inline __m128i scr_ghash_reduce(__m128i t3, __m128i t6) {
  /* shift the 256-bit product left by one: the reflected form's extra bit */
  __m128i t7 = _mm_srli_epi32(t3, 31);
  __m128i t8 = _mm_srli_epi32(t6, 31);
  t3 = _mm_slli_epi32(t3, 1);
  t6 = _mm_slli_epi32(t6, 1);
  const __m128i t9 = _mm_srli_si128(t7, 12);
  t8 = _mm_slli_si128(t8, 4);
  t7 = _mm_slli_si128(t7, 4);
  t3 = _mm_or_si128(t3, t7);
  t6 = _mm_or_si128(t6, t8);
  t6 = _mm_or_si128(t6, t9);
  /* reduce modulo x^128 + x^7 + x^2 + x + 1 */
  t7 = _mm_slli_epi32(t3, 31);
  t8 = _mm_slli_epi32(t3, 30);
  __m128i t10 = _mm_slli_epi32(t3, 25);
  t7 = _mm_xor_si128(t7, t8);
  t7 = _mm_xor_si128(t7, t10);
  t8 = _mm_srli_si128(t7, 4);
  t7 = _mm_slli_si128(t7, 12);
  t3 = _mm_xor_si128(t3, t7);
  __m128i r2 = _mm_srli_epi32(t3, 1);
  __m128i r4 = _mm_srli_epi32(t3, 2);
  __m128i r5 = _mm_srli_epi32(t3, 7);
  r2 = _mm_xor_si128(r2, r4);
  r2 = _mm_xor_si128(r2, r5);
  r2 = _mm_xor_si128(r2, t8);
  t3 = _mm_xor_si128(t3, r2);
  t6 = _mm_xor_si128(t6, t3);
#ifdef SCR_GHASH_TEST_MUTATE
  t6 = _mm_xor_si128(t6, _mm_set_epi64x(0, 1)); /* the mutation control: one wrong bit */
#endif
  return t6;
}

/* The field element (hi, lo) = (w[0], w[1]) in a register, and back. */
__attribute__((target("sse2"))) static inline __m128i scr_ghash_reg(const uint64_t w[2]) { return _mm_set_epi64x((long long)w[0], (long long)w[1]); }

__attribute__((target("sse2"))) static inline void scr_ghash_words(__m128i v, uint64_t w[2]) {
  w[0] = (uint64_t)_mm_cvtsi128_si64(_mm_srli_si128(v, 8));
  w[1] = (uint64_t)_mm_cvtsi128_si64(v);
}

/* Y = (..((Y + X1)H + X2)H..)H over whole blocks, eight at a time as (Y + X1)H^8 + X2 H^7 + .. + X8 H with one reduction. */
__attribute__((target("pclmul,ssse3"))) static void scr_ghash_blocks_clmul(uint64_t y[2], const uint64_t hpow[SCR_GHASH_WIDE][2], const unsigned char *p,
                                                                          size_t blocks) {
  const __m128i rev = _mm_set_epi8(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
  __m128i acc = scr_ghash_reg(y);
  __m128i h[SCR_GHASH_WIDE];
  for (int i = 0; i < SCR_GHASH_WIDE; i++) h[i] = scr_ghash_reg(hpow[i]);
  while (blocks > 0) {
    const int k = blocks < SCR_GHASH_WIDE ? (int)blocks : SCR_GHASH_WIDE;
    __m128i lo = _mm_setzero_si128(), hi = _mm_setzero_si128();
    for (int i = 0; i < k; i++) {
      __m128i x = _mm_shuffle_epi8(_mm_loadu_si128((const __m128i *)(const void *)(p + 16 * i)), rev);
      if (i == 0) x = _mm_xor_si128(x, acc);
      scr_clmul_add(x, h[k - 1 - i], &lo, &hi);
    }
    acc = scr_ghash_reduce(lo, hi);
    p += 16 * (size_t)k;
    blocks -= (size_t)k;
  }
  scr_ghash_words(acc, y);
}

#endif /* SCR_GHASH_KERNELS_H */
