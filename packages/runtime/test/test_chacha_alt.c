/* MBEDTLS_CHACHA20_ALT and MBEDTLS_POLY1305_ALT (src/mbedtls-alt) against mbedTLS's own code on random inputs and split updates, and
 * mbedTLS's self tests (the RFC 8439 vectors) run over the replaced functions. Prints AEAD cases for the test to check against Node. */
#include "mbedtls/chacha20.h"
#include "mbedtls/chachapoly.h"
#include "mbedtls/poly1305.h"

#include <stdio.h>
#include <string.h>

/* the reference's contexts, as blobs: its own layout is not visible here */
void ref_chacha20_init(void *ctx);
int ref_chacha20_setkey(void *ctx, const unsigned char key[32]);
int ref_chacha20_starts(void *ctx, const unsigned char nonce[12], uint32_t counter);
int ref_chacha20_update(void *ctx, size_t size, const unsigned char *input, unsigned char *output);
int ref_poly1305_mac(const unsigned char key[32], const unsigned char *input, size_t ilen, unsigned char mac[16]);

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
static void hex(const unsigned char *p, size_t n) {
  for (size_t i = 0; i < n; i++) printf("%02x", p[i]);
}

#define MAXLEN 16385 /* a TLS record of 16 KB, and one byte more */
static unsigned char key[32], nonce[12], aad[64], plain[MAXLEN + 64], ref[MAXLEN + 64], out[MAXLEN + 64], back[MAXLEN + 64];

int scr_cc_width(void); /* scr_chacha_alt.c */

int main(void) {
  printf("PATH %d\n", scr_cc_width());
#if defined(__x86_64__) && !defined(MBEDTLS_CHACHA20_ALT)
#error "the test must be built with scriptc's mbedtls config"
#endif
  check("chacha20 self test", 0, mbedtls_chacha20_self_test(0) == 0);
  check("poly1305 self test", 0, mbedtls_poly1305_self_test(0) == 0);
  check("chachapoly self test", 0, mbedtls_chachapoly_self_test(0) == 0);

  static uint64_t ref_ctx[64];
  for (unsigned long n = 0; n < 6000; n++) {
    fill(key, sizeof key);
    fill(nonce, sizeof nonce);
    /* every length up to 4096, then the record sizes and random ones up to 16 KB + 1; the counter near its end now and then: blocks must
     * stop there, not wrap */
    const size_t len = n <= 4096 ? n : n < 4105 ? MAXLEN - (n - 4097) : next(MAXLEN + 1);
    const uint32_t counter = n % 11 == 0 ? UINT32_MAX - next(80) : n % 7 == 0 ? next(5) : (uint32_t)next(0x7fffffffu);
    const size_t shift = next(16), out_shift = next(16);
    unsigned char *const dst = out + out_shift;
    fill(plain, len + shift);
    mbedtls_chacha20_context ctx;
    mbedtls_chacha20_init(&ctx);
    ref_chacha20_init(ref_ctx);
    mbedtls_chacha20_setkey(&ctx, key);
    ref_chacha20_setkey(ref_ctx, key);
    mbedtls_chacha20_starts(&ctx, nonce, counter);
    ref_chacha20_starts(ref_ctx, nonce, counter);
    const int in_place = n % 3 == 0;
    if (in_place) memcpy(dst, plain + shift, len);
    for (size_t at = 0; at < len;) {
      size_t take = n % 2 == 0 ? len - at : 1 + next(n % 5 == 0 ? 1100 : 90);
      if (take > len - at) take = len - at;
      const int a = mbedtls_chacha20_update(&ctx, take, in_place ? dst + at : plain + shift + at, dst + at);
      const int b = ref_chacha20_update(ref_ctx, take, plain + shift + at, ref + at);
      check("update result", n, a == b);
      if (a != 0 || b != 0) break;
      check("stream", n, memcmp(dst + at, ref + at, take) == 0);
      at += take;
    }
    mbedtls_chacha20_free(&ctx);

    unsigned char mac[16], want[16];
    mbedtls_poly1305_context p;
    mbedtls_poly1305_init(&p);
    mbedtls_poly1305_starts(&p, key);
    for (size_t at = 0; at < len;) {
      size_t take = n % 2 == 0 ? len - at : 1 + next(n % 5 == 0 ? 1100 : 40);
      if (take > len - at) take = len - at;
      mbedtls_poly1305_update(&p, plain + shift + at, take);
      at += take;
    }
    mbedtls_poly1305_finish(&p, mac);
    mbedtls_poly1305_free(&p);
    ref_poly1305_mac(key, plain + shift, len, want);
    check("poly1305", n, memcmp(mac, want, 16) == 0);
    /* limbs at their largest: an all-ones message under an all-ones key */
    if (n < 600 || (n > 4096 && n < 4105)) {
      const size_t ones_len = n < 600 ? n : len;
      memset(back, 0xff, ones_len);
      unsigned char ones[32];
      memset(ones, 0xff, sizeof ones);
      mbedtls_poly1305_mac(ones, back, ones_len, mac);
      ref_poly1305_mac(ones, back, ones_len, want);
      check("poly1305 all ones", n, memcmp(mac, want, 16) == 0);
    }
  }

  mbedtls_chachapoly_context aead;
  for (unsigned long n = 0; n < 400; n++) {
    fill(key, sizeof key);
    fill(nonce, sizeof nonce);
    const size_t aad_len = next(33);
    const size_t len = n < 100 ? n * 3 + (n > 0) : n < 104 ? MAXLEN - (n - 100) : next(n % 4 == 0 ? MAXLEN + 1 : 1500);
    fill(aad, aad_len);
    fill(plain, len);
    unsigned char tag[16];
    mbedtls_chachapoly_init(&aead);
    mbedtls_chachapoly_setkey(&aead, key);
    check("seal", n, mbedtls_chachapoly_encrypt_and_tag(&aead, len, nonce, aad, aad_len, plain, out, tag) == 0);
    check("open", n, mbedtls_chachapoly_auth_decrypt(&aead, len, nonce, aad, aad_len, tag, out, back) == 0 && memcmp(back, plain, len) == 0);
    /* in place, misaligned: how a TLS record is sealed and opened */
    const size_t at = 1 + next(15);
    unsigned char tag2[16];
    memcpy(ref + at, plain, len);
    check("seal in place", n, mbedtls_chachapoly_encrypt_and_tag(&aead, len, nonce, aad, aad_len, ref + at, ref + at, tag2) == 0 &&
                                  memcmp(ref + at, out, len) == 0 && memcmp(tag2, tag, 16) == 0);
    check("open in place", n, mbedtls_chachapoly_auth_decrypt(&aead, len, nonce, aad, aad_len, tag, ref + at, ref + at) == 0 &&
                                  memcmp(ref + at, plain, len) == 0);
    printf("CASE ");
    hex(key, 32), printf(" "), hex(nonce, 12), printf(" ."), hex(aad, aad_len), printf(" ."), hex(plain, len), printf(" ."),
        hex(out, len), printf(" "), hex(tag, 16), printf("\n");
    tag[next(16)] ^= (unsigned char)(1u << next(8));
    check("wrong tag", n, mbedtls_chachapoly_auth_decrypt(&aead, len, nonce, aad, aad_len, tag, out, back) == MBEDTLS_ERR_CHACHAPOLY_AUTH_FAILED);
    mbedtls_chachapoly_free(&aead);
  }
  if (failures == 0) puts("chacha ok");
  return failures != 0;
}
