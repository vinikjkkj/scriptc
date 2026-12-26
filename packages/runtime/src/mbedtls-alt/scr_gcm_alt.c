/* MBEDTLS_GCM_ALT: the ten mbedtls_gcm_* functions over the AES-NI and PCLMULQDQ kernels of scr_cipher.c. The semantics (argument checks,
 * the order of associated data and data, partial blocks, in-place use) follow mbedTLS 3.6's gcm.c statement for statement; only the
 * whole-block loops go eight at a time. Constant time: the key schedule, the block cipher and GHASH are all instructions, no table. */
#include "mbedtls/build_info.h"

#if defined(MBEDTLS_GCM_C) && defined(MBEDTLS_GCM_ALT)

#include "mbedtls/aes.h"
#include "mbedtls/constant_time.h"
#include "mbedtls/gcm.h"
#include "mbedtls/platform_util.h"

#include <string.h>

#define SCR_GHASH_WIDE SCR_GCM_HPOW
#include "../scr_aes_kernels.h"
#include "../scr_ghash_kernels.h"

/* gcm.c, renamed (scr_gcm_orig.c). The context is that file's own struct, held in u.orig. */
void scr_gcm_orig_init(void *ctx);
int scr_gcm_orig_setkey(void *ctx, mbedtls_cipher_id_t cipher, const unsigned char *key, unsigned int keybits);
int scr_gcm_orig_starts(void *ctx, int mode, const unsigned char *iv, size_t iv_len);
int scr_gcm_orig_update_ad(void *ctx, const unsigned char *add, size_t add_len);
int scr_gcm_orig_update(void *ctx, const unsigned char *input, size_t input_length, unsigned char *output, size_t output_size,
                        size_t *output_length);
int scr_gcm_orig_finish(void *ctx, unsigned char *output, size_t output_size, size_t *output_length, unsigned char *tag, size_t tag_len);
void scr_gcm_orig_free(void *ctx);

enum { SCR_GCM_NONE = 0, SCR_GCM_ORIG = 1, SCR_GCM_NI = 2 };

static int scr_gcm_cpu_cache = -1;
static int scr_gcm_cpu(void) {
  int v = scr_gcm_cpu_cache;
  if (v < 0) {
    unsigned a = 0, b = 0, c = 0, d = 0;
    __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(1u), "c"(0u));
    /* PCLMULQDQ (bit 1), SSSE3 (bit 9), AES (bit 25) */
    v = (int)((c >> 1) & (c >> 9) & (c >> 25) & 1);
#ifdef SCR_GCM_ALT_TEST_NO_CPU
    v = 0;
#endif
    scr_gcm_cpu_cache = v;
  }
  return v;
}

size_t scr_gcm_alt_context_size(void) { return sizeof(mbedtls_gcm_context); }

#define SCR_NI(ctx) ((ctx)->MBEDTLS_PRIVATE(u).ni)
#define SCR_ORIG(ctx) ((void *)(ctx)->MBEDTLS_PRIVATE(u).orig)
#define SCR_KIND(ctx) ((ctx)->MBEDTLS_PRIVATE(kind))

static uint64_t scr_be64(const unsigned char *p) {
  uint64_t v;
  memcpy(&v, p, 8);
  return __builtin_bswap64(v);
}

static void scr_put_be64(unsigned char *p, uint64_t v) {
  v = __builtin_bswap64(v);
  memcpy(p, &v, 8);
}

__attribute__((target("aes,sse2"))) static void scr_gcm_block(const mbedtls_gcm_context *ctx, const unsigned char in[16],
                                                              unsigned char out[16]) {
  __m128i rk[SCR_AES_MAX_ROUNDS + 1];
  scr_aes_schedule(rk, SCR_NI(ctx).rk);
  SCR_AES_STORE(out, scr_aes_enc1(rk, SCR_NI(ctx).rounds, SCR_AES_LOAD(in)));
}

/* buf = buf * H */
__attribute__((target("pclmul,sse2"))) static void scr_gcm_mult(mbedtls_gcm_context *ctx) {
  uint64_t z[2] = {scr_be64(SCR_NI(ctx).buf), scr_be64(SCR_NI(ctx).buf + 8)};
  __m128i lo = _mm_setzero_si128(), hi = _mm_setzero_si128();
  scr_clmul_add(scr_ghash_reg(z), scr_ghash_reg(SCR_NI(ctx).hpow[0]), &lo, &hi);
  scr_ghash_words(scr_ghash_reduce(lo, hi), z);
  scr_put_be64(SCR_NI(ctx).buf, z[0]);
  scr_put_be64(SCR_NI(ctx).buf + 8, z[1]);
}

static void scr_gcm_hash(mbedtls_gcm_context *ctx, const unsigned char *p, size_t blocks) {
  uint64_t z[2] = {scr_be64(SCR_NI(ctx).buf), scr_be64(SCR_NI(ctx).buf + 8)};
  scr_ghash_blocks_clmul(z, (const uint64_t (*)[2])SCR_NI(ctx).hpow, p, blocks);
  scr_put_be64(SCR_NI(ctx).buf, z[0]);
  scr_put_be64(SCR_NI(ctx).buf + 8, z[1]);
}

/* inc32: the low word of the counter block, big-endian, modulo 2^32. */
static void scr_gcm_count(unsigned char y[16], uint32_t n) {
  uint32_t x;
  memcpy(&x, y + 12, 4);
  x = __builtin_bswap32(__builtin_bswap32(x) + n);
  memcpy(y + 12, &x, 4);
}

/* Whole blocks: the keystream of y+1 .. y+blocks over `in`; y ends at y+blocks. */
__attribute__((target("aes,sse2"))) static void scr_gcm_ctr(mbedtls_gcm_context *ctx, const unsigned char *in, size_t blocks,
                                                            unsigned char *out) {
  __m128i rk[SCR_AES_MAX_ROUNDS + 1];
  unsigned char next[16];
  scr_aes_schedule(rk, SCR_NI(ctx).rk);
  memcpy(next, SCR_NI(ctx).y, 16);
  scr_gcm_count(next, 1);
  scr_aes_ctr_blocks(rk, SCR_NI(ctx).rounds, next, 32, in, blocks, out);
  scr_gcm_count(SCR_NI(ctx).y, (uint32_t)blocks);
}

/* One byte range inside a block, at `offset` of the keystream of the current counter. */
static void scr_gcm_mask(mbedtls_gcm_context *ctx, size_t offset, size_t n, const unsigned char *in, unsigned char *out) {
  unsigned char ectr[16];
  scr_gcm_block(ctx, SCR_NI(ctx).y, ectr);
  for (size_t i = 0; i < n; i++) {
    const unsigned char c = in[i], o = (unsigned char)(c ^ ectr[offset + i]);
    SCR_NI(ctx).buf[offset + i] ^= SCR_NI(ctx).mode == MBEDTLS_GCM_DECRYPT ? c : o;
    out[i] = o;
  }
  mbedtls_platform_zeroize(ectr, sizeof ectr);
}

void mbedtls_gcm_init(mbedtls_gcm_context *ctx) { memset(ctx, 0, sizeof *ctx); }

__attribute__((target("pclmul,aes,sse2"))) static void scr_gcm_powers(mbedtls_gcm_context *ctx) {
  static const unsigned char zero[16];
  unsigned char h[16];
  scr_gcm_block(ctx, zero, h);
  SCR_NI(ctx).hpow[0][0] = scr_be64(h);
  SCR_NI(ctx).hpow[0][1] = scr_be64(h + 8);
  for (int i = 1; i < SCR_GCM_HPOW; i++) {
    __m128i lo = _mm_setzero_si128(), hi = _mm_setzero_si128();
    scr_clmul_add(scr_ghash_reg(SCR_NI(ctx).hpow[i - 1]), scr_ghash_reg(SCR_NI(ctx).hpow[0]), &lo, &hi);
    scr_ghash_words(scr_ghash_reduce(lo, hi), SCR_NI(ctx).hpow[i]);
  }
  mbedtls_platform_zeroize(h, sizeof h);
}

int mbedtls_gcm_setkey(mbedtls_gcm_context *ctx, mbedtls_cipher_id_t cipher, const unsigned char *key, unsigned int keybits) {
  if (keybits != 128 && keybits != 192 && keybits != 256) return MBEDTLS_ERR_GCM_BAD_INPUT;
  if (cipher != MBEDTLS_CIPHER_ID_AES || !scr_gcm_cpu()) {
    if (SCR_KIND(ctx) != SCR_GCM_ORIG) {
      mbedtls_platform_zeroize(ctx, sizeof *ctx);
      scr_gcm_orig_init(SCR_ORIG(ctx));
      SCR_KIND(ctx) = SCR_GCM_ORIG;
    }
    return scr_gcm_orig_setkey(SCR_ORIG(ctx), cipher, key, keybits);
  }
  if (SCR_KIND(ctx) == SCR_GCM_ORIG) scr_gcm_orig_free(SCR_ORIG(ctx));
  mbedtls_platform_zeroize(ctx, sizeof *ctx);
  /* mbedTLS's key expansion: with AES-NI it is AESKEYGENASSIST, and its round keys are the ones AESENC takes */
  mbedtls_aes_context aes;
  mbedtls_aes_init(&aes);
  const int ret = mbedtls_aes_setkey_enc(&aes, key, keybits);
  if (ret == 0) {
    SCR_NI(ctx).rounds = aes.MBEDTLS_PRIVATE(nr);
    memcpy(SCR_NI(ctx).rk, aes.MBEDTLS_PRIVATE(buf) + aes.MBEDTLS_PRIVATE(rk_offset), 16u * (size_t)(SCR_NI(ctx).rounds + 1));
    SCR_KIND(ctx) = SCR_GCM_NI;
    scr_gcm_powers(ctx);
  }
  mbedtls_aes_free(&aes);
  return ret;
}

int mbedtls_gcm_starts(mbedtls_gcm_context *ctx, int mode, const unsigned char *iv, size_t iv_len) {
  if (SCR_KIND(ctx) == SCR_GCM_ORIG) return scr_gcm_orig_starts(SCR_ORIG(ctx), mode, iv, iv_len);
  if (SCR_KIND(ctx) != SCR_GCM_NI || iv_len == 0 || (uint64_t)iv_len >> 61 != 0) return MBEDTLS_ERR_GCM_BAD_INPUT;
  memset(SCR_NI(ctx).y, 0, 16);
  memset(SCR_NI(ctx).buf, 0, 16);
  SCR_NI(ctx).mode = mode;
  SCR_NI(ctx).len = 0;
  SCR_NI(ctx).add_len = 0;
  if (iv_len == 12) {
    memcpy(SCR_NI(ctx).y, iv, 12);
    SCR_NI(ctx).y[15] = 1;
  } else {
    const size_t whole = iv_len / 16;
    scr_gcm_hash(ctx, iv, whole);
    for (size_t i = whole * 16; i < iv_len; i++) SCR_NI(ctx).buf[i - whole * 16] ^= iv[i];
    if (iv_len % 16 != 0) scr_gcm_mult(ctx);
    unsigned char bits[16] = {0};
    scr_put_be64(bits + 8, (uint64_t)iv_len * 8);
    for (int i = 0; i < 16; i++) SCR_NI(ctx).buf[i] ^= bits[i];
    scr_gcm_mult(ctx);
    memcpy(SCR_NI(ctx).y, SCR_NI(ctx).buf, 16);
    memset(SCR_NI(ctx).buf, 0, 16);
  }
  scr_gcm_block(ctx, SCR_NI(ctx).y, SCR_NI(ctx).base_ectr);
  return 0;
}

int mbedtls_gcm_update_ad(mbedtls_gcm_context *ctx, const unsigned char *add, size_t add_len) {
  if (SCR_KIND(ctx) == SCR_GCM_ORIG) return scr_gcm_orig_update_ad(SCR_ORIG(ctx), add, add_len);
  const uint64_t total = SCR_KIND(ctx) == SCR_GCM_NI ? SCR_NI(ctx).add_len + (uint64_t)add_len : 0;
  if (SCR_KIND(ctx) != SCR_GCM_NI || total < SCR_NI(ctx).add_len || total >> 61 != 0) return MBEDTLS_ERR_GCM_BAD_INPUT;
  const size_t offset = SCR_NI(ctx).add_len % 16;
  SCR_NI(ctx).add_len = total;
  if (offset != 0) {
    const size_t n = 16 - offset < add_len ? 16 - offset : add_len;
    for (size_t i = 0; i < n; i++) SCR_NI(ctx).buf[offset + i] ^= add[i];
    if (offset + n == 16) scr_gcm_mult(ctx);
    add += n;
    add_len -= n;
  }
  if (add_len >= 16) {
    scr_gcm_hash(ctx, add, add_len / 16);
    add += add_len - add_len % 16;
    add_len %= 16;
  }
  for (size_t i = 0; i < add_len; i++) SCR_NI(ctx).buf[i] ^= add[i];
  return 0;
}

int mbedtls_gcm_update(mbedtls_gcm_context *ctx, const unsigned char *input, size_t input_length, unsigned char *output,
                       size_t output_size, size_t *output_length) {
  if (SCR_KIND(ctx) == SCR_GCM_ORIG)
    return scr_gcm_orig_update(SCR_ORIG(ctx), input, input_length, output, output_size, output_length);
  if (SCR_KIND(ctx) != SCR_GCM_NI) return MBEDTLS_ERR_GCM_BAD_INPUT;
  if (output_size < input_length) return MBEDTLS_ERR_GCM_BUFFER_TOO_SMALL;
  *output_length = input_length;
  if (input_length == 0) return 0;
  if (output > input && (size_t)(output - input) < input_length) return MBEDTLS_ERR_GCM_BAD_INPUT;
  if (SCR_NI(ctx).len + input_length < SCR_NI(ctx).len || (uint64_t)SCR_NI(ctx).len + input_length > 0xFFFFFFFE0ull)
    return MBEDTLS_ERR_GCM_BAD_INPUT;
  if (SCR_NI(ctx).len == 0 && SCR_NI(ctx).add_len % 16 != 0) scr_gcm_mult(ctx);

  const size_t offset = SCR_NI(ctx).len % 16;
  SCR_NI(ctx).len += input_length;
  if (offset != 0) {
    const size_t n = 16 - offset < input_length ? 16 - offset : input_length;
    scr_gcm_mask(ctx, offset, n, input, output);
    if (offset + n == 16) scr_gcm_mult(ctx);
    input += n;
    output += n;
    input_length -= n;
  }
  const size_t blocks = input_length / 16;
  if (blocks > 0) {
    /* the ciphertext is hashed: the input before it is overwritten, or the output once it exists */
    if (SCR_NI(ctx).mode == MBEDTLS_GCM_DECRYPT) scr_gcm_hash(ctx, input, blocks);
    scr_gcm_ctr(ctx, input, blocks, output);
    if (SCR_NI(ctx).mode != MBEDTLS_GCM_DECRYPT) scr_gcm_hash(ctx, output, blocks);
    input += 16 * blocks;
    output += 16 * blocks;
    input_length -= 16 * blocks;
  }
  if (input_length > 0) {
    scr_gcm_count(SCR_NI(ctx).y, 1);
    scr_gcm_mask(ctx, 0, input_length, input, output);
  }
  return 0;
}

int mbedtls_gcm_finish(mbedtls_gcm_context *ctx, unsigned char *output, size_t output_size, size_t *output_length, unsigned char *tag,
                       size_t tag_len) {
  if (SCR_KIND(ctx) == SCR_GCM_ORIG)
    return scr_gcm_orig_finish(SCR_ORIG(ctx), output, output_size, output_length, tag, tag_len);
  if (SCR_KIND(ctx) != SCR_GCM_NI) return MBEDTLS_ERR_GCM_BAD_INPUT;
  *output_length = 0;
  const uint64_t bits = SCR_NI(ctx).len * 8, add_bits = SCR_NI(ctx).add_len * 8;
  if (SCR_NI(ctx).len == 0 && SCR_NI(ctx).add_len % 16 != 0) scr_gcm_mult(ctx);
  if (tag_len > 16 || tag_len < 4) return MBEDTLS_ERR_GCM_BAD_INPUT;
  if (SCR_NI(ctx).len % 16 != 0) scr_gcm_mult(ctx);
  memcpy(tag, SCR_NI(ctx).base_ectr, tag_len);
  if (bits != 0 || add_bits != 0) {
    unsigned char lengths[16];
    scr_put_be64(lengths, add_bits);
    scr_put_be64(lengths + 8, bits);
    for (int i = 0; i < 16; i++) SCR_NI(ctx).buf[i] ^= lengths[i];
    scr_gcm_mult(ctx);
    for (size_t i = 0; i < tag_len; i++) tag[i] ^= SCR_NI(ctx).buf[i];
  }
  return 0;
}

int mbedtls_gcm_crypt_and_tag(mbedtls_gcm_context *ctx, int mode, size_t length, const unsigned char *iv, size_t iv_len,
                              const unsigned char *add, size_t add_len, const unsigned char *input, unsigned char *output,
                              size_t tag_len, unsigned char *tag) {
  int ret;
  size_t olen;
  if ((ret = mbedtls_gcm_starts(ctx, mode, iv, iv_len)) != 0) return ret;
  if ((ret = mbedtls_gcm_update_ad(ctx, add, add_len)) != 0) return ret;
  if ((ret = mbedtls_gcm_update(ctx, input, length, output, length, &olen)) != 0) return ret;
  return mbedtls_gcm_finish(ctx, NULL, 0, &olen, tag, tag_len);
}

int mbedtls_gcm_auth_decrypt(mbedtls_gcm_context *ctx, size_t length, const unsigned char *iv, size_t iv_len, const unsigned char *add,
                             size_t add_len, const unsigned char *tag, size_t tag_len, const unsigned char *input,
                             unsigned char *output) {
  unsigned char check_tag[16];
  const int ret = mbedtls_gcm_crypt_and_tag(ctx, MBEDTLS_GCM_DECRYPT, length, iv, iv_len, add, add_len, input, output, tag_len, check_tag);
  if (ret != 0) return ret;
  if (mbedtls_ct_memcmp(tag, check_tag, tag_len) != 0) {
    mbedtls_platform_zeroize(output, length);
    return MBEDTLS_ERR_GCM_AUTH_FAILED;
  }
  return 0;
}

void mbedtls_gcm_free(mbedtls_gcm_context *ctx) {
  if (ctx == NULL) return;
  if (SCR_KIND(ctx) == SCR_GCM_ORIG) scr_gcm_orig_free(SCR_ORIG(ctx));
  mbedtls_platform_zeroize(ctx, sizeof *ctx);
}

#else
typedef int scr_gcm_alt_empty;
#endif
