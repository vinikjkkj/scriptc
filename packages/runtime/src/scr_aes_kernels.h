/* AES-NI kernels shared by scr_cipher.c (node:crypto) and mbedtls-alt/scr_gcm_alt.c (the TLS records). The round count is a parameter
 * and every kernel is always inlined, so a caller that passes a constant gets the unrolled rounds. Include only where <immintrin.h>
 * exists, and call only on a CPU with AES. */
#ifndef SCR_AES_KERNELS_H
#define SCR_AES_KERNELS_H

#include <immintrin.h>
#include <stddef.h>
#include <stdint.h>

#define SCR_AES_MAX_ROUNDS 14
#define SCR_AES_WIDE 8

#define SCR_AES_LOAD(p) _mm_loadu_si128((const __m128i *)(const void *)(p))
#define SCR_AES_STORE(p, v) _mm_storeu_si128((__m128i *)(void *)(p), (v))
#define SCR_AES_ALL(stmt) \
  do { stmt(0) stmt(1) stmt(2) stmt(3) stmt(4) stmt(5) stmt(6) stmt(7) } while (0)

/* All fifteen round keys, whatever the key size (every schedule buffer is that large), one statement each: written as a loop the
 * compiler turns it into a call to memcpy. */
__attribute__((target("aes,sse2"), always_inline)) static inline void scr_aes_schedule(__m128i *rk, const unsigned char *bytes) {
  rk[0] = SCR_AES_LOAD(bytes + 0);
  rk[1] = SCR_AES_LOAD(bytes + 16);
  rk[2] = SCR_AES_LOAD(bytes + 32);
  rk[3] = SCR_AES_LOAD(bytes + 48);
  rk[4] = SCR_AES_LOAD(bytes + 64);
  rk[5] = SCR_AES_LOAD(bytes + 80);
  rk[6] = SCR_AES_LOAD(bytes + 96);
  rk[7] = SCR_AES_LOAD(bytes + 112);
  rk[8] = SCR_AES_LOAD(bytes + 128);
  rk[9] = SCR_AES_LOAD(bytes + 144);
  rk[10] = SCR_AES_LOAD(bytes + 160);
  rk[11] = SCR_AES_LOAD(bytes + 176);
  rk[12] = SCR_AES_LOAD(bytes + 192);
  rk[13] = SCR_AES_LOAD(bytes + 208);
  rk[14] = SCR_AES_LOAD(bytes + 224);
}

__attribute__((target("aes,sse2"), always_inline)) static inline __m128i scr_aes_enc1(const __m128i *rk, const int rounds, __m128i b) {
  b = _mm_xor_si128(b, rk[0]);
  for (int r = 1; r < rounds; r++) b = _mm_aesenc_si128(b, rk[r]);
  return _mm_aesenclast_si128(b, rk[rounds]);
}

/* Whole blocks of keystream xored over `in`, the counter advanced past them. */
__attribute__((target("aes,sse2"), always_inline)) static inline void scr_aes_ctr_blocks(const __m128i *rk, const int rounds, unsigned char counter[16],
                                                                              int bits, const unsigned char *in, size_t blocks,
                                                                              unsigned char *out) {
  /* the counter as two native words, rebuilt in byte order per block: no byte-wise carry and no trip through memory */
  uint64_t hi = 0, lo = 0;
  for (int i = 0; i < 8; i++) {
    hi = (hi << 8) | counter[i];
    lo = (lo << 8) | counter[8 + i];
  }
  const uint64_t keep = bits == 32 ? ~(uint64_t)0xffffffffu : 0; /* GCM's inc32 wraps within the low word */
#define SCR_CTR_NEXT(v)                                                                                                        \
  do {                                                                                                                         \
    (v) = _mm_set_epi64x((long long)__builtin_bswap64(lo), (long long)__builtin_bswap64(hi));                                  \
    const uint64_t next = (lo & keep) | ((lo + 1) & ~keep);                                                                    \
    hi += (uint64_t)(next == 0 && keep == 0);                                                                                  \
    lo = next;                                                                                                                 \
  } while (0)
  while (blocks >= SCR_AES_WIDE) {
    __m128i b[SCR_AES_WIDE];
#define SCR_STEP(i) SCR_CTR_NEXT(b[i]); b[i] = _mm_xor_si128(b[i], rk[0]);
    SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    for (int r = 1; r < rounds; r++) {
#define SCR_STEP(i) b[i] = _mm_aesenc_si128(b[i], rk[r]);
      SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    }
#define SCR_STEP(i) SCR_AES_STORE(out + 16 * i, _mm_xor_si128(_mm_aesenclast_si128(b[i], rk[rounds]), SCR_AES_LOAD(in + 16 * i)));
    SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    in += SCR_AES_WIDE * 16;
    out += SCR_AES_WIDE * 16;
    blocks -= SCR_AES_WIDE;
  }
  for (; blocks > 0; blocks--, in += 16, out += 16) {
    __m128i b;
    SCR_CTR_NEXT(b);
    SCR_AES_STORE(out, _mm_xor_si128(scr_aes_enc1(rk, rounds, b), SCR_AES_LOAD(in)));
  }
#undef SCR_CTR_NEXT
  for (int i = 0; i < 8; i++) {
    counter[i] = (unsigned char)(hi >> (56 - 8 * i));
    counter[8 + i] = (unsigned char)(lo >> (56 - 8 * i));
  }
}

#endif /* SCR_AES_KERNELS_H */
