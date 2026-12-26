/* MBEDTLS_GCM_ALT (src/mbedtls-alt/scr_gcm_alt.c) against mbedTLS's own gcm.c (scr_gcm_orig.c, the same file under other names) on
 * random inputs, plus mbedTLS's GCM self test run over the replaced functions. */
#include "mbedtls/gcm.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef MBEDTLS_GCM_ALT
#ifdef __x86_64__
#error "the test must be built with scriptc's mbedtls config"
#endif
int main(void) { puts("gcm ok"); return 0; }
#else

void scr_gcm_orig_init(void *ctx);
int scr_gcm_orig_setkey(void *ctx, mbedtls_cipher_id_t cipher, const unsigned char *key, unsigned int keybits);
int scr_gcm_orig_starts(void *ctx, int mode, const unsigned char *iv, size_t iv_len);
int scr_gcm_orig_update(void *ctx, const unsigned char *input, size_t input_length, unsigned char *output, size_t output_size,
                        size_t *output_length);
int scr_gcm_orig_finish(void *ctx, unsigned char *output, size_t output_size, size_t *output_length, unsigned char *tag, size_t tag_len);
int scr_gcm_orig_crypt_and_tag(void *ctx, int mode, size_t length, const unsigned char *iv, size_t iv_len, const unsigned char *add,
                               size_t add_len, const unsigned char *input, unsigned char *output, size_t tag_len, unsigned char *tag);
void scr_gcm_orig_free(void *ctx);

static int failures = 0;
static void check(const char *what, unsigned long n, int ok) {
  if (!ok && failures++ < 20) printf("FAIL %s (case %lu)\n", what, n);
}

static uint64_t seed = 0x9e3779b97f4a7c15u;
static unsigned next(unsigned below) {
  seed ^= seed << 13;
  seed ^= seed >> 7;
  seed ^= seed << 17;
  return (unsigned)(seed % below);
}
static void fill(unsigned char *p, size_t n) {
  for (size_t i = 0; i < n; i++) p[i] = (unsigned char)next(256);
}

#define MAXLEN 17000
static unsigned char key[32], iv[64], aad[64], plain[MAXLEN + 64], ref[MAXLEN + 64], out[MAXLEN + 64], back[MAXLEN + 64];

int main(void) {
  check("self test", 0, mbedtls_gcm_self_test(0) == 0);
  check("context size", 0, scr_gcm_alt_context_size() == sizeof(mbedtls_gcm_context));

  static uint64_t orig[SCR_GCM_ORIG_BYTES / 8];
  mbedtls_gcm_context ctx;
  scr_gcm_orig_init(orig);
  mbedtls_gcm_init(&ctx);
  for (unsigned long n = 0; n < 6000; n++) {
    const unsigned bits = 128 + 64 * next(3);
    /* one context through AES and ARIA keys: the second stays with gcm.c */
    const mbedtls_cipher_id_t id = n % 97 == 5 ? MBEDTLS_CIPHER_ID_ARIA : MBEDTLS_CIPHER_ID_AES;
    const size_t iv_len = n % 3 != 0 ? 12 : 1 + next(64);
    const size_t aad_len = next(65);
    const size_t len = n % 50 == 0 ? 16000 + next(1000) : n < 700 ? n % 350 : next(700);
    const size_t tag_len = n % 4 == 0 ? 4 + next(13) : 16;
    const size_t off = next(16);
    fill(key, sizeof key);
    fill(iv, iv_len);
    fill(aad, aad_len);
    fill(plain, len + off);
    unsigned char rtag[16], tag[16];
    check("orig setkey", n, scr_gcm_orig_setkey(orig, id, key, bits) == 0);
    check("setkey", n, mbedtls_gcm_setkey(&ctx, id, key, bits) == 0);
    check("orig", n, scr_gcm_orig_crypt_and_tag(orig, MBEDTLS_GCM_ENCRYPT, len, iv, iv_len, aad, aad_len, plain + off, ref, tag_len, rtag) == 0);

    check("one shot", n, mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, len, iv, iv_len, aad, aad_len, plain + off, out, tag_len, tag) == 0);
    check("one shot bytes", n, memcmp(out, ref, len) == 0 && memcmp(tag, rtag, tag_len) == 0);

    /* the streaming calls in random pieces, in place, both directions */
    for (int mode = 0; mode < 2; mode++) {
      const int dec = mode == 1;
      memcpy(back + off, dec ? ref : plain + off, len);
      check("starts", n, mbedtls_gcm_starts(&ctx, dec ? MBEDTLS_GCM_DECRYPT : MBEDTLS_GCM_ENCRYPT, iv, iv_len) == 0);
      for (size_t at = 0; at < aad_len;) {
        const size_t step = 1 + next(40), k = aad_len - at < step ? aad_len - at : step;
        check("update_ad", n, mbedtls_gcm_update_ad(&ctx, aad + at, k) == 0);
        at += k;
      }
      size_t olen = 99;
      for (size_t at = 0; at < len;) {
        const size_t step = next(5) == 0 ? 1 + next(600) : 1 + next(40), k = len - at < step ? len - at : step;
        check("update", n, mbedtls_gcm_update(&ctx, back + off + at, k, back + off + at, k, &olen) == 0 && olen == k);
        at += k;
      }
      check("finish", n, mbedtls_gcm_finish(&ctx, NULL, 0, &olen, tag, tag_len) == 0 && olen == 0);
      check(dec ? "stream decrypt" : "stream encrypt", n,
            memcmp(back + off, dec ? plain + off : ref, len) == 0 && memcmp(tag, rtag, tag_len) == 0);
    }

    /* output before the input in the same buffer, as mbedTLS allows */
    const size_t shift = next(16);
    memcpy(back + shift, ref, len);
    check("overlapping decrypt", n,
          mbedtls_gcm_auth_decrypt(&ctx, len, iv, iv_len, aad, aad_len, rtag, tag_len, back + shift, back) == 0 &&
              memcmp(back, plain + off, len) == 0);

    memcpy(tag, rtag, tag_len);
    tag[next((unsigned)tag_len)] ^= (unsigned char)(1u << next(8));
    memset(back, 0x5a, len + 1);
    check("wrong tag", n,
          mbedtls_gcm_auth_decrypt(&ctx, len, iv, iv_len, aad, aad_len, tag, tag_len, ref, back) == MBEDTLS_ERR_GCM_AUTH_FAILED);
    for (size_t i = 0; i < len; i++) check("plaintext released", n, back[i] == 0);
    check("write past the end", n, back[len] == 0x5a);

    if (n % 211 == 0) {
      mbedtls_gcm_free(&ctx);
      for (size_t i = 0; i < sizeof ctx; i++) check("not wiped", n, ((const unsigned char *)&ctx)[i] == 0);
      mbedtls_gcm_init(&ctx);
    }
  }

  /* argument errors answer as gcm.c does */
  size_t olen = 0, rolen = 0;
  unsigned char tag[16];
  mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 128);
  scr_gcm_orig_setkey(orig, MBEDTLS_CIPHER_ID_AES, key, 128);
  check("key bits", 0, mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 100) == MBEDTLS_ERR_GCM_BAD_INPUT);
  check("empty iv", 0, mbedtls_gcm_starts(&ctx, 1, iv, 0) == scr_gcm_orig_starts(orig, 1, iv, 0));
  mbedtls_gcm_starts(&ctx, 1, iv, 12);
  scr_gcm_orig_starts(orig, 1, iv, 12);
  check("small output", 0, mbedtls_gcm_update(&ctx, plain, 32, out, 31, &olen) == scr_gcm_orig_update(orig, plain, 32, out, 31, &rolen));
  check("forward overlap", 0, mbedtls_gcm_update(&ctx, out, 32, out + 1, 32, &olen) == scr_gcm_orig_update(orig, out, 32, out + 1, 32, &rolen));
  check("short tag", 0, mbedtls_gcm_finish(&ctx, NULL, 0, &olen, tag, 3) == scr_gcm_orig_finish(orig, NULL, 0, &rolen, tag, 3));
  check("long tag", 0, mbedtls_gcm_finish(&ctx, NULL, 0, &olen, tag, 17) == scr_gcm_orig_finish(orig, NULL, 0, &rolen, tag, 17));
  mbedtls_gcm_free(&ctx);
  scr_gcm_orig_free(orig);

  if (failures == 0) puts("gcm ok");
  return failures == 0 ? 0 : 1;
}
#endif
