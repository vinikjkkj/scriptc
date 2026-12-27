/* MBEDTLS_CHACHA20_ALT: ChaCha20 (RFC 8439) sixteen blocks at once with AVX-512 or eight with AVX2 where the CPU has them, else four
 * at once with SSSE3 (inside the x86-64-v2 baseline). The argument checks, the partial blocks and the counter exhaustion follow mbedTLS 3.6's chacha20.c. Constant
 * time: additions, XORs and fixed rotations, no table and no secret-dependent branch. */
#define MBEDTLS_ALLOW_PRIVATE_ACCESS
#include "mbedtls/build_info.h"

#if defined(MBEDTLS_CHACHA20_C) && defined(MBEDTLS_CHACHA20_ALT)

#include "mbedtls/chacha20.h"
#include "mbedtls/platform_util.h"

#include <immintrin.h>
#include <string.h>

#define SCR_CC_EXHAUSTED (64u + 1u)

void mbedtls_chacha20_init(mbedtls_chacha20_context *ctx) {
  memset(ctx, 0, sizeof *ctx);
  ctx->keystream_bytes_used = 64;
}

void mbedtls_chacha20_free(mbedtls_chacha20_context *ctx) {
  if (ctx != NULL) mbedtls_platform_zeroize(ctx, sizeof *ctx);
}

int mbedtls_chacha20_setkey(mbedtls_chacha20_context *ctx, const unsigned char key[32]) {
  ctx->state[0] = 0x61707865;
  ctx->state[1] = 0x3320646e;
  ctx->state[2] = 0x79622d32;
  ctx->state[3] = 0x6b206574;
  memcpy(&ctx->state[4], key, 32); /* x86-64: the key words are little-endian as they lie */
  return 0;
}

int mbedtls_chacha20_starts(mbedtls_chacha20_context *ctx, const unsigned char nonce[12], uint32_t counter) {
  ctx->state[12] = counter;
  memcpy(&ctx->state[13], nonce, 12);
  mbedtls_platform_zeroize(ctx->keystream8, sizeof ctx->keystream8);
  ctx->keystream_bytes_used = 64;
  return 0;
}

#define SCR_CC_QR(ADD, XOR, R16, R12, R8, R7, a, b, c, d) \
  do {                                                    \
    a = ADD(a, b); d = R16(XOR(d, a));                    \
    c = ADD(c, d); b = R12(XOR(b, c));                    \
    a = ADD(a, b); d = R8(XOR(d, a));                     \
    c = ADD(c, d); b = R7(XOR(b, c));                     \
  } while (0)
#define SCR_CC_ROUNDS(QR, x)                                                                                                    \
  for (int r = 0; r < 10; r++) {                                                                                                \
    QR(x[0], x[4], x[8], x[12]); QR(x[1], x[5], x[9], x[13]); QR(x[2], x[6], x[10], x[14]); QR(x[3], x[7], x[11], x[15]);       \
    QR(x[0], x[5], x[10], x[15]); QR(x[1], x[6], x[11], x[12]); QR(x[2], x[7], x[8], x[13]); QR(x[3], x[4], x[9], x[14]);       \
  }

/* One block of keystream, the counter advanced. */
static void scr_cc_block1(uint32_t state[16], unsigned char out[64]) {
  uint32_t x[16];
  memcpy(x, state, sizeof x);
#define A1(a, b) ((a) + (b))
#define X1(a, b) ((a) ^ (b))
#define L16(v) (((v) << 16) | ((v) >> 16))
#define L12(v) (((v) << 12) | ((v) >> 20))
#define L8(v) (((v) << 8) | ((v) >> 24))
#define L7(v) (((v) << 7) | ((v) >> 25))
#define QR1(a, b, c, d) SCR_CC_QR(A1, X1, L16, L12, L8, L7, a, b, c, d)
  SCR_CC_ROUNDS(QR1, x)
  for (int i = 0; i < 16; i++) x[i] += state[i];
  memcpy(out, x, 64);
  state[12]++;
  mbedtls_platform_zeroize(x, sizeof x);
}

/* Words 4g..4g+3 of four blocks, XORed over the input and stored: the 4x4 transpose of the word-sliced state. */
__attribute__((target("ssse3"), always_inline)) static inline void scr_cc_out4(__m128i a, __m128i b, __m128i c, __m128i d,
                                                                             const unsigned char *in, unsigned char *out) {
  const __m128i ab0 = _mm_unpacklo_epi32(a, b), ab1 = _mm_unpackhi_epi32(a, b);
  const __m128i cd0 = _mm_unpacklo_epi32(c, d), cd1 = _mm_unpackhi_epi32(c, d);
  const __m128i blk[4] = {_mm_unpacklo_epi64(ab0, cd0), _mm_unpackhi_epi64(ab0, cd0), _mm_unpacklo_epi64(ab1, cd1),
                          _mm_unpackhi_epi64(ab1, cd1)};
  for (int i = 0; i < 4; i++) {
    const __m128i p = _mm_loadu_si128((const __m128i *)(const void *)(in + 64 * i));
    _mm_storeu_si128((__m128i *)(void *)(out + 64 * i), _mm_xor_si128(p, blk[i]));
  }
}

__attribute__((target("ssse3"))) static void scr_cc_blocks4(uint32_t state[16], const unsigned char *in, unsigned char *out, size_t groups) {
  const __m128i s16 = _mm_setr_epi8(2, 3, 0, 1, 6, 7, 4, 5, 10, 11, 8, 9, 14, 15, 12, 13);
  const __m128i s8 = _mm_setr_epi8(3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10, 15, 12, 13, 14);
#define A4(a, b) _mm_add_epi32(a, b)
#define X4(a, b) _mm_xor_si128(a, b)
#define V16(v) _mm_shuffle_epi8(v, s16)
#define V8(v) _mm_shuffle_epi8(v, s8)
#define V12(v) _mm_or_si128(_mm_slli_epi32(v, 12), _mm_srli_epi32(v, 20))
#define V7(v) _mm_or_si128(_mm_slli_epi32(v, 7), _mm_srli_epi32(v, 25))
#define QR4(a, b, c, d) SCR_CC_QR(A4, X4, V16, V12, V8, V7, a, b, c, d)
  __m128i x[16], s[16];
  for (; groups > 0; groups--, in += 256, out += 256, state[12] += 4) {
    for (int i = 0; i < 16; i++) s[i] = _mm_set1_epi32((int)state[i]);
    s[12] = _mm_add_epi32(s[12], _mm_setr_epi32(0, 1, 2, 3));
    for (int i = 0; i < 16; i++) x[i] = s[i];
    SCR_CC_ROUNDS(QR4, x)
    for (int i = 0; i < 16; i++) x[i] = _mm_add_epi32(x[i], s[i]);
    for (int g = 0; g < 4; g++) scr_cc_out4(x[4 * g], x[4 * g + 1], x[4 * g + 2], x[4 * g + 3], in + 16 * g, out + 16 * g);
  }
  mbedtls_platform_zeroize(x, sizeof x);
  mbedtls_platform_zeroize(s, sizeof s);
}

__attribute__((target("avx2"))) static void scr_cc_blocks8(uint32_t state[16], const unsigned char *in, unsigned char *out, size_t groups) {
  const __m256i s16 = _mm256_setr_epi8(2, 3, 0, 1, 6, 7, 4, 5, 10, 11, 8, 9, 14, 15, 12, 13, 2, 3, 0, 1, 6, 7, 4, 5, 10, 11, 8, 9, 14,
                                       15, 12, 13);
  const __m256i s8 = _mm256_setr_epi8(3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10, 15, 12, 13, 14, 3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10, 15, 12,
                                      13, 14);
#define A8(a, b) _mm256_add_epi32(a, b)
#define X8(a, b) _mm256_xor_si256(a, b)
#define W16(v) _mm256_shuffle_epi8(v, s16)
#define W8(v) _mm256_shuffle_epi8(v, s8)
#define W12(v) _mm256_or_si256(_mm256_slli_epi32(v, 12), _mm256_srli_epi32(v, 20))
#define W7(v) _mm256_or_si256(_mm256_slli_epi32(v, 7), _mm256_srli_epi32(v, 25))
#define QR8(a, b, c, d) SCR_CC_QR(A8, X8, W16, W12, W8, W7, a, b, c, d)
  __m256i x[16], s[16];
  for (; groups > 0; groups--, in += 512, out += 512, state[12] += 8) {
    for (int i = 0; i < 16; i++) s[i] = _mm256_set1_epi32((int)state[i]);
    s[12] = _mm256_add_epi32(s[12], _mm256_setr_epi32(0, 1, 2, 3, 4, 5, 6, 7));
    for (int i = 0; i < 16; i++) x[i] = s[i];
    SCR_CC_ROUNDS(QR8, x)
    for (int i = 0; i < 16; i++) x[i] = _mm256_add_epi32(x[i], s[i]);
    /* each half of a vector is one of the two groups of four blocks */
    for (int g = 0; g < 4; g++) {
      const __m256i *q = &x[4 * g];
      scr_cc_out4(_mm256_castsi256_si128(q[0]), _mm256_castsi256_si128(q[1]), _mm256_castsi256_si128(q[2]), _mm256_castsi256_si128(q[3]),
                  in + 16 * g, out + 16 * g);
      scr_cc_out4(_mm256_extracti128_si256(q[0], 1), _mm256_extracti128_si256(q[1], 1), _mm256_extracti128_si256(q[2], 1),
                  _mm256_extracti128_si256(q[3], 1), in + 256 + 16 * g, out + 256 + 16 * g);
    }
  }
  mbedtls_platform_zeroize(x, sizeof x);
  mbedtls_platform_zeroize(s, sizeof s);
  _mm256_zeroupper();
}

/* clang 18 and later split the 512-bit registers into their own feature, which the releases up to 21 want named when the target CPU lacks it */
#if defined(__clang__) && __clang_major__ >= 18 && __clang_major__ < 22
#define SCR_CC_AVX512 __attribute__((target("avx512f,evex512")))
#else
#define SCR_CC_AVX512 __attribute__((target("avx512f")))
#endif

SCR_CC_AVX512 static void scr_cc_blocks16(uint32_t state[16], const unsigned char *in, unsigned char *out, size_t groups) {
  __m512i x[16], s[16];
#define A16(a, b) _mm512_add_epi32(a, b)
#define X16(a, b) _mm512_xor_si512(a, b)
#define Z16(v) _mm512_rol_epi32(v, 16)
#define Z12(v) _mm512_rol_epi32(v, 12)
#define Z8(v) _mm512_rol_epi32(v, 8)
#define Z7(v) _mm512_rol_epi32(v, 7)
#define QR16(a, b, c, d) SCR_CC_QR(A16, X16, Z16, Z12, Z8, Z7, a, b, c, d)
  for (; groups > 0; groups--, in += 1024, out += 1024, state[12] += 16) {
    for (int i = 0; i < 16; i++) s[i] = _mm512_set1_epi32((int)state[i]);
    s[12] = _mm512_add_epi32(s[12], _mm512_setr_epi32(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15));
    for (int i = 0; i < 16; i++) x[i] = s[i];
    SCR_CC_ROUNDS(QR16, x)
    for (int i = 0; i < 16; i++) x[i] = _mm512_add_epi32(x[i], s[i]);
    /* transposed within the 128-bit lanes: q[g][j] holds in lane l the words 4g..4g+3 of block 4l+j */
    __m512i q[4][4];
    for (int g = 0; g < 4; g++) {
      const __m512i ab0 = _mm512_unpacklo_epi32(x[4 * g], x[4 * g + 1]), ab1 = _mm512_unpackhi_epi32(x[4 * g], x[4 * g + 1]);
      const __m512i cd0 = _mm512_unpacklo_epi32(x[4 * g + 2], x[4 * g + 3]), cd1 = _mm512_unpackhi_epi32(x[4 * g + 2], x[4 * g + 3]);
      q[g][0] = _mm512_unpacklo_epi64(ab0, cd0), q[g][1] = _mm512_unpackhi_epi64(ab0, cd0);
      q[g][2] = _mm512_unpacklo_epi64(ab1, cd1), q[g][3] = _mm512_unpackhi_epi64(ab1, cd1);
    }
    /* and the lanes transposed: whole blocks */
    for (int j = 0; j < 4; j++) {
      const __m512i t0 = _mm512_shuffle_i32x4(q[0][j], q[1][j], 0x44), t1 = _mm512_shuffle_i32x4(q[0][j], q[1][j], 0xee);
      const __m512i t2 = _mm512_shuffle_i32x4(q[2][j], q[3][j], 0x44), t3 = _mm512_shuffle_i32x4(q[2][j], q[3][j], 0xee);
      const __m512i blk[4] = {_mm512_shuffle_i32x4(t0, t2, 0x88), _mm512_shuffle_i32x4(t0, t2, 0xdd),
                              _mm512_shuffle_i32x4(t1, t3, 0x88), _mm512_shuffle_i32x4(t1, t3, 0xdd)};
      for (int l = 0; l < 4; l++) {
        const size_t at = 64 * (size_t)(4 * l + j);
        _mm512_storeu_si512((void *)(out + at), _mm512_xor_si512(_mm512_loadu_si512((const void *)(in + at)), blk[l]));
      }
    }
  }
  mbedtls_platform_zeroize(x, sizeof x);
  mbedtls_platform_zeroize(s, sizeof s);
  _mm256_zeroupper();
}

/* AVX2 with the OS saving the ymm registers. SCR_CHACHA_NO_AVX2 builds the four-block path alone, for its test. */
/* The widest path: 512, 256 or 128. AVX-512 needs the OS to save the opmask and all of the zmm state (XCR0 bits 5..7), not only the
 * CPUID bit. */
static int scr_cc_probe(void) {
#if defined(SCR_CHACHA_NO_AVX2)
  return 128;
#else
  unsigned a = 0, b = 0, c = 0, d = 0;
  __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(0u), "c"(0u));
  if (a < 7) return 128;
  __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(1u), "c"(0u));
  if (((c >> 27) & 1) == 0 || ((c >> 28) & 1) == 0) return 128; /* OSXSAVE, AVX */
  unsigned lo = 0, hi = 0;
  __asm__ volatile("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0u));
  if ((lo & 6u) != 6u) return 128;
  __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(7u), "c"(0u));
  if (((b >> 5) & 1) == 0) return 128;
#if !defined(SCR_CHACHA_NO_AVX512)
  if (((b >> 16) & 1) != 0 && (lo & 0xe0u) == 0xe0u) return 512;
#endif
  return 256;
#endif
}

/* Asked once; scr_poly1305_alt.c and the test ask too. */
int scr_cc_width(void) {
  static int width = 0;
  if (width == 0) width = scr_cc_probe();
  return width;
}

/* From this many bytes the sixteen-block path is taken. */
#define SCR_CC_WIDE_MIN 1024

int mbedtls_chacha20_update(mbedtls_chacha20_context *ctx, size_t size, const unsigned char *input, unsigned char *output) {
  /* mbedtls_chacha20_check_counter_wrap, which chachapoly.c leaves to the replacement */
  if (ctx->keystream_bytes_used >= SCR_CC_EXHAUSTED) return size == 0 ? 0 : MBEDTLS_ERR_CHACHA20_BAD_INPUT_DATA;
  if (size > UINT64_MAX / 2) return MBEDTLS_ERR_CHACHA20_BAD_INPUT_DATA;
  {
    size_t rest = size;
    if (ctx->keystream_bytes_used < 64) {
      const size_t avail = 64 - ctx->keystream_bytes_used;
      if (rest <= avail) rest = 0;
      else if (ctx->state[12] == 0) return MBEDTLS_ERR_CHACHA20_BAD_INPUT_DATA;
      else rest -= avail;
    }
    if (rest / 64 + (rest % 64 != 0) > (uint64_t)UINT32_MAX + 1u - ctx->state[12]) return MBEDTLS_ERR_CHACHA20_BAD_INPUT_DATA;
  }
  while (size > 0 && ctx->keystream_bytes_used < 64) {
    *output++ = (unsigned char)(*input++ ^ ctx->keystream8[ctx->keystream_bytes_used++]);
    size--;
    if (ctx->keystream_bytes_used == 64 && ctx->state[12] == 0) ctx->keystream_bytes_used = SCR_CC_EXHAUSTED;
  }
  if (size >= 256) {
    if (size >= SCR_CC_WIDE_MIN && scr_cc_width() == 512) {
      const size_t g = size / 1024;
      scr_cc_blocks16(ctx->state, input, output, g);
      input += 1024 * g, output += 1024 * g, size -= 1024 * g;
    }
    if (size >= 512 && scr_cc_width() >= 256) {
      const size_t g = size / 512;
      scr_cc_blocks8(ctx->state, input, output, g);
      input += 512 * g, output += 512 * g, size -= 512 * g;
    }
    if (size >= 256) {
      const size_t g = size / 256;
      scr_cc_blocks4(ctx->state, input, output, g);
      input += 256 * g, output += 256 * g, size -= 256 * g;
    }
    if (ctx->state[12] == 0) ctx->keystream_bytes_used = SCR_CC_EXHAUSTED;
  }
  while (size >= 64) {
    scr_cc_block1(ctx->state, ctx->keystream8);
    for (int i = 0; i < 64; i++) output[i] = (unsigned char)(input[i] ^ ctx->keystream8[i]);
    input += 64, output += 64, size -= 64;
    if (ctx->state[12] == 0) ctx->keystream_bytes_used = SCR_CC_EXHAUSTED;
  }
  if (size > 0) {
    scr_cc_block1(ctx->state, ctx->keystream8);
    for (size_t i = 0; i < size; i++) output[i] = (unsigned char)(input[i] ^ ctx->keystream8[i]);
    ctx->keystream_bytes_used = size;
  }
  return 0;
}

int mbedtls_chacha20_crypt(const unsigned char key[32], const unsigned char nonce[12], uint32_t counter, size_t data_len,
                           const unsigned char *input, unsigned char *output) {
  mbedtls_chacha20_context ctx;
  mbedtls_chacha20_init(&ctx);
  int ret = mbedtls_chacha20_setkey(&ctx, key);
  if (ret == 0) ret = mbedtls_chacha20_starts(&ctx, nonce, counter);
  if (ret == 0) ret = mbedtls_chacha20_update(&ctx, data_len, input, output);
  mbedtls_chacha20_free(&ctx);
  return ret;
}

#else
typedef int scr_chacha_alt_empty;
#endif
