/* MBEDTLS_POLY1305_ALT: Poly1305 (RFC 8439) over 64x64->128 multiplications in limbs of 44, 44 and 42 bits, four blocks per reduction
 * with the powers of r, where mbedTLS does one block in 32-bit limbs; from 16 blocks on, where the CPU has AVX2, four lanes of five
 * 26-bit limbs. Constant time: no table and no secret-dependent branch. */
#define MBEDTLS_ALLOW_PRIVATE_ACCESS
#include "mbedtls/build_info.h"

#if defined(MBEDTLS_POLY1305_C) && defined(MBEDTLS_POLY1305_ALT)

#include "mbedtls/platform_util.h"
#include "mbedtls/poly1305.h"

#include <immintrin.h>
#include <string.h>

int scr_cc_width(void); /* scr_chacha_alt.c */

#define SCR_P_M44 0xfffffffffffULL
#define SCR_P_M42 0x3ffffffffffULL

typedef unsigned __int128 scr_u128;

static inline uint64_t scr_p_load(const unsigned char *p) {
  uint64_t v;
  memcpy(&v, p, 8); /* x86-64: little-endian as it lies */
  return v;
}

/* a * r added into the three unreduced columns; a limb of r above 2^130 comes back multiplied by 5 (and 4 for the limb offset). */
static inline void scr_p_mul(scr_u128 d[3], const uint64_t a[3], const uint64_t r[3]) {
  const uint64_t s1 = r[1] * 20, s2 = r[2] * 20;
  d[0] += (scr_u128)a[0] * r[0] + (scr_u128)a[1] * s2 + (scr_u128)a[2] * s1;
  d[1] += (scr_u128)a[0] * r[1] + (scr_u128)a[1] * r[0] + (scr_u128)a[2] * s2;
  d[2] += (scr_u128)a[0] * r[2] + (scr_u128)a[1] * r[1] + (scr_u128)a[2] * r[0];
}

static inline void scr_p_carry(uint64_t h[3], scr_u128 d[3]) {
  uint64_t c = (uint64_t)(d[0] >> 44);
  h[0] = (uint64_t)d[0] & SCR_P_M44;
  d[1] += c;
  c = (uint64_t)(d[1] >> 44);
  h[1] = (uint64_t)d[1] & SCR_P_M44;
  d[2] += c;
  c = (uint64_t)(d[2] >> 42);
  h[2] = (uint64_t)d[2] & SCR_P_M42;
  h[0] += c * 5;
  c = h[0] >> 44;
  h[0] &= SCR_P_M44;
  h[1] += c;
}

/* The three limbs of one 16-byte block; hibit is the 2^128 of a whole block. */
static inline void scr_p_limbs(uint64_t m[3], const unsigned char *p, uint64_t hibit) {
  const uint64_t t0 = scr_p_load(p), t1 = scr_p_load(p + 8);
  m[0] = t0 & SCR_P_M44;
  m[1] = ((t0 >> 44) | (t1 << 20)) & SCR_P_M44;
  m[2] = ((t1 >> 24) & SCR_P_M42) | hibit;
}

#define SCR_P_M26 0x3ffffffULL

/* 44-bit limbs to five of 26 bits; the value is carried first, the top limb may keep its excess. */
static inline void scr_p_to26(uint64_t l[5], const uint64_t h[3]) {
  const uint64_t h0 = h[0], h1 = h[1] & SCR_P_M44, h2 = h[2] + (h[1] >> 44);
  l[0] = h0 & SCR_P_M26;
  l[1] = ((h0 >> 26) | (h1 << 18)) & SCR_P_M26;
  l[2] = (h1 >> 8) & SCR_P_M26;
  l[3] = ((h1 >> 34) | (h2 << 10)) & SCR_P_M26;
  l[4] = h2 >> 16;
}

static inline void scr_p_from26(uint64_t h[3], const uint64_t l[5]) {
  uint64_t c, h0, h1, h2;
  h0 = l[0] + (l[1] << 26), c = h0 >> 44, h0 &= SCR_P_M44;
  h1 = c + (l[2] << 8) + (l[3] << 34), c = h1 >> 44, h1 &= SCR_P_M44;
  h2 = c + (l[4] << 16), c = h2 >> 42, h2 &= SCR_P_M42;
  h0 += c * 5, c = h0 >> 44, h0 &= SCR_P_M44;
  h[0] = h0, h[1] = h1 + c, h[2] = h2;
}

/* h = h * r mod 2^130-5 in every lane; s is 5r, the fold of the limbs above 2^130. */
__attribute__((target("avx2"), always_inline)) static inline void scr_p_mul4(__m256i h[5], const __m256i r[5], const __m256i s[5]) {
#define SCR_P_T(a, b) _mm256_mul_epu32(a, b)
#define SCR_P_SUM(a, b, c, d, e) _mm256_add_epi64(_mm256_add_epi64(_mm256_add_epi64(a, b), _mm256_add_epi64(c, d)), e)
  __m256i d0 = SCR_P_SUM(SCR_P_T(h[0], r[0]), SCR_P_T(h[1], s[4]), SCR_P_T(h[2], s[3]), SCR_P_T(h[3], s[2]), SCR_P_T(h[4], s[1]));
  __m256i d1 = SCR_P_SUM(SCR_P_T(h[0], r[1]), SCR_P_T(h[1], r[0]), SCR_P_T(h[2], s[4]), SCR_P_T(h[3], s[3]), SCR_P_T(h[4], s[2]));
  __m256i d2 = SCR_P_SUM(SCR_P_T(h[0], r[2]), SCR_P_T(h[1], r[1]), SCR_P_T(h[2], r[0]), SCR_P_T(h[3], s[4]), SCR_P_T(h[4], s[3]));
  __m256i d3 = SCR_P_SUM(SCR_P_T(h[0], r[3]), SCR_P_T(h[1], r[2]), SCR_P_T(h[2], r[1]), SCR_P_T(h[3], r[0]), SCR_P_T(h[4], s[4]));
  __m256i d4 = SCR_P_SUM(SCR_P_T(h[0], r[4]), SCR_P_T(h[1], r[3]), SCR_P_T(h[2], r[2]), SCR_P_T(h[3], r[1]), SCR_P_T(h[4], r[0]));
  const __m256i m = _mm256_set1_epi64x((long long)SCR_P_M26);
  __m256i c;
#define SCR_P_CARRY(from, to) (c = _mm256_srli_epi64(from, 26), from = _mm256_and_si256(from, m), to = _mm256_add_epi64(to, c))
  SCR_P_CARRY(d0, d1);
  SCR_P_CARRY(d1, d2);
  SCR_P_CARRY(d2, d3);
  SCR_P_CARRY(d3, d4);
  c = _mm256_srli_epi64(d4, 26), d4 = _mm256_and_si256(d4, m);
  d0 = _mm256_add_epi64(d0, _mm256_add_epi64(c, _mm256_slli_epi64(c, 2)));
  SCR_P_CARRY(d0, d1);
  h[0] = d0, h[1] = d1, h[2] = d2, h[3] = d3, h[4] = d4;
}

/* Four whole blocks added to h, a block a lane. The lanes hold blocks 0, 2, 1, 3, which the last multiplication's powers follow. */
__attribute__((target("avx2"), always_inline)) static inline void scr_p_add4(__m256i h[5], const unsigned char *p) {
  const __m256i a = _mm256_loadu_si256((const __m256i *)(const void *)p);
  const __m256i b = _mm256_loadu_si256((const __m256i *)(const void *)(p + 32));
  const __m256i lo = _mm256_unpacklo_epi64(a, b), hi = _mm256_unpackhi_epi64(a, b);
  const __m256i m = _mm256_set1_epi64x((long long)SCR_P_M26);
  h[0] = _mm256_add_epi64(h[0], _mm256_and_si256(lo, m));
  h[1] = _mm256_add_epi64(h[1], _mm256_and_si256(_mm256_srli_epi64(lo, 26), m));
  h[2] = _mm256_add_epi64(h[2], _mm256_and_si256(_mm256_or_si256(_mm256_srli_epi64(lo, 52), _mm256_slli_epi64(hi, 12)), m));
  h[3] = _mm256_add_epi64(h[3], _mm256_and_si256(_mm256_srli_epi64(hi, 14), m));
  h[4] = _mm256_add_epi64(h[4], _mm256_or_si256(_mm256_srli_epi64(hi, 40), _mm256_set1_epi64x(1 << 24)));
}

/* Whole blocks, a multiple of four: each lane takes every fourth block and is multiplied by r^4; at the end the lanes are multiplied by
 * r^4, r^3, r^2 and r as their blocks stand, and summed. */
__attribute__((target("avx2"))) static void scr_p_blocks_avx2(const uint64_t pow[4][3], uint64_t acc[3], const unsigned char *in,
                                                              size_t blocks) {
  uint64_t l[4][5], a[5];
  __m256i h[5], r[5], s[5];
  for (int k = 0; k < 4; k++) scr_p_to26(l[k], pow[k]);
  scr_p_to26(a, acc);
  for (int i = 0; i < 5; i++) {
    r[i] = _mm256_set1_epi64x((long long)l[3][i]);
    s[i] = _mm256_add_epi64(r[i], _mm256_slli_epi64(r[i], 2));
    h[i] = _mm256_setr_epi64x((long long)a[i], 0, 0, 0);
  }
  scr_p_add4(h, in);
  for (in += 64, blocks -= 4; blocks > 0; in += 64, blocks -= 4) {
    scr_p_mul4(h, r, s);
    scr_p_add4(h, in);
  }
  for (int i = 0; i < 5; i++) {
    r[i] = _mm256_setr_epi64x((long long)l[3][i], (long long)l[1][i], (long long)l[2][i], (long long)l[0][i]);
    s[i] = _mm256_add_epi64(r[i], _mm256_slli_epi64(r[i], 2));
  }
  scr_p_mul4(h, r, s);
  for (int i = 0; i < 5; i++) {
    const __m128i x = _mm_add_epi64(_mm256_castsi256_si128(h[i]), _mm256_extracti128_si256(h[i], 1));
    a[i] = (uint64_t)_mm_cvtsi128_si64(x) + (uint64_t)_mm_cvtsi128_si64(_mm_unpackhi_epi64(x, x));
  }
  for (int i = 0; i < 4; i++) a[i + 1] += a[i] >> 26, a[i] &= SCR_P_M26;
  a[0] += (a[4] >> 26) * 5, a[4] &= SCR_P_M26;
  scr_p_from26(acc, a);
  mbedtls_platform_zeroize(l, sizeof l);
  mbedtls_platform_zeroize(r, sizeof r);
  mbedtls_platform_zeroize(s, sizeof s);
  _mm256_zeroupper();
}

static void scr_p_blocks(mbedtls_poly1305_context *ctx, const unsigned char *in, size_t blocks, uint64_t hibit) {
  uint64_t h[3] = {ctx->h[0], ctx->h[1], ctx->h[2]};
  uint64_t m[3];
  if (blocks >= 16 && hibit != 0 && scr_cc_width() >= 256) {
    const size_t n = blocks & ~(size_t)3;
    scr_p_blocks_avx2((const uint64_t (*)[3])ctx->r, h, in, n);
    in += 16 * n, blocks -= n;
  }
  for (; blocks >= 4; blocks -= 4, in += 64) {
    scr_u128 d[3] = {0, 0, 0};
    scr_p_limbs(m, in, hibit);
    h[0] += m[0], h[1] += m[1], h[2] += m[2];
    scr_p_mul(d, h, ctx->r[3]);
    scr_p_limbs(m, in + 16, hibit);
    scr_p_mul(d, m, ctx->r[2]);
    scr_p_limbs(m, in + 32, hibit);
    scr_p_mul(d, m, ctx->r[1]);
    scr_p_limbs(m, in + 48, hibit);
    scr_p_mul(d, m, ctx->r[0]);
    scr_p_carry(h, d);
  }
  for (; blocks > 0; blocks--, in += 16) {
    scr_u128 d[3] = {0, 0, 0};
    scr_p_limbs(m, in, hibit);
    h[0] += m[0], h[1] += m[1], h[2] += m[2];
    scr_p_mul(d, h, ctx->r[0]);
    scr_p_carry(h, d);
  }
  ctx->h[0] = h[0], ctx->h[1] = h[1], ctx->h[2] = h[2];
}

#define SCR_P_HIBIT (1ULL << 40)

void mbedtls_poly1305_init(mbedtls_poly1305_context *ctx) { memset(ctx, 0, sizeof *ctx); }

void mbedtls_poly1305_free(mbedtls_poly1305_context *ctx) {
  if (ctx != NULL) mbedtls_platform_zeroize(ctx, sizeof *ctx);
}

int mbedtls_poly1305_starts(mbedtls_poly1305_context *ctx, const unsigned char key[32]) {
  const uint64_t t0 = scr_p_load(key), t1 = scr_p_load(key + 8);
  ctx->r[0][0] = t0 & 0xffc0fffffffULL;
  ctx->r[0][1] = ((t0 >> 44) | (t1 << 20)) & 0xfffffc0ffffULL;
  ctx->r[0][2] = (t1 >> 24) & 0x00ffffffc0fULL;
  for (int k = 1; k < 4; k++) {
    scr_u128 d[3] = {0, 0, 0};
    scr_p_mul(d, ctx->r[k - 1], ctx->r[0]);
    scr_p_carry(ctx->r[k], d);
  }
  ctx->h[0] = ctx->h[1] = ctx->h[2] = 0;
  ctx->pad[0] = scr_p_load(key + 16);
  ctx->pad[1] = scr_p_load(key + 24);
  ctx->queue_len = 0;
  return 0;
}

int mbedtls_poly1305_update(mbedtls_poly1305_context *ctx, const unsigned char *input, size_t ilen) {
  if (ctx->queue_len > 0) {
    size_t take = 16 - ctx->queue_len;
    if (take > ilen) take = ilen;
    memcpy(ctx->queue + ctx->queue_len, input, take);
    ctx->queue_len += take;
    input += take, ilen -= take;
    if (ctx->queue_len < 16) return 0;
    scr_p_blocks(ctx, ctx->queue, 1, SCR_P_HIBIT);
    ctx->queue_len = 0;
  }
  if (ilen >= 16) {
    scr_p_blocks(ctx, input, ilen / 16, SCR_P_HIBIT);
    input += ilen & ~(size_t)15, ilen &= 15;
  }
  if (ilen > 0) {
    memcpy(ctx->queue, input, ilen);
    ctx->queue_len = ilen;
  }
  return 0;
}

int mbedtls_poly1305_finish(mbedtls_poly1305_context *ctx, unsigned char mac[16]) {
  if (ctx->queue_len > 0) {
    ctx->queue[ctx->queue_len] = 1;
    memset(ctx->queue + ctx->queue_len + 1, 0, 15 - ctx->queue_len);
    scr_p_blocks(ctx, ctx->queue, 1, 0);
  }
  uint64_t h0 = ctx->h[0], h1 = ctx->h[1], h2 = ctx->h[2], c;
  c = h1 >> 44, h1 &= SCR_P_M44;
  h2 += c, c = h2 >> 42, h2 &= SCR_P_M42;
  h0 += c * 5, c = h0 >> 44, h0 &= SCR_P_M44;
  h1 += c, c = h1 >> 44, h1 &= SCR_P_M44;
  h2 += c, c = h2 >> 42, h2 &= SCR_P_M42;
  h0 += c * 5, c = h0 >> 44, h0 &= SCR_P_M44;
  h1 += c;
  /* h - p, taken when it does not borrow */
  uint64_t g0 = h0 + 5, g1, g2;
  c = g0 >> 44, g0 &= SCR_P_M44;
  g1 = h1 + c, c = g1 >> 44, g1 &= SCR_P_M44;
  g2 = h2 + c - (1ULL << 42);
  const uint64_t take = (g2 >> 63) - 1;
  h0 = (h0 & ~take) | (g0 & take);
  h1 = (h1 & ~take) | (g1 & take);
  h2 = (h2 & ~take) | (g2 & take);
  const uint64_t t0 = ctx->pad[0], t1 = ctx->pad[1];
  h0 += t0 & SCR_P_M44, c = h0 >> 44, h0 &= SCR_P_M44;
  h1 += (((t0 >> 44) | (t1 << 20)) & SCR_P_M44) + c, c = h1 >> 44, h1 &= SCR_P_M44;
  h2 += ((t1 >> 24) & SCR_P_M42) + c, h2 &= SCR_P_M42;
  const uint64_t lo = h0 | (h1 << 44), hi = (h1 >> 20) | (h2 << 24);
  memcpy(mac, &lo, 8);
  memcpy(mac + 8, &hi, 8);
  return 0;
}

int mbedtls_poly1305_mac(const unsigned char key[32], const unsigned char *input, size_t ilen, unsigned char mac[16]) {
  mbedtls_poly1305_context ctx;
  mbedtls_poly1305_init(&ctx);
  int ret = mbedtls_poly1305_starts(&ctx, key);
  if (ret == 0) ret = mbedtls_poly1305_update(&ctx, input, ilen);
  if (ret == 0) ret = mbedtls_poly1305_finish(&ctx, mac);
  mbedtls_poly1305_free(&ctx);
  return ret;
}

#else
typedef int scr_poly1305_alt_empty;
#endif
