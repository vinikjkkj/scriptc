/* The mbedtls_gcm_context of MBEDTLS_GCM_ALT, included by <mbedtls/gcm.h>. One context is in one of two states: the AES-NI one below, or
 * mbedTLS's own gcm.c context (a CPU without the instructions, or ARIA/Camellia), kept here as opaque bytes and driven by scr_gcm_orig.c. */
#ifndef SCR_GCM_ALT_H
#define SCR_GCM_ALT_H

#include <stdint.h>

#define SCR_GCM_ORIG_BYTES 512 /* scr_gcm_orig.c asserts that the original context fits */
#define SCR_GCM_HPOW 8

typedef struct mbedtls_gcm_context {
  union {
    uint64_t orig[SCR_GCM_ORIG_BYTES / 8];
    struct {
      unsigned char rk[16 * 15]; /* the AES round keys in AES-NI order */
      uint64_t hpow[SCR_GCM_HPOW][2];
      uint64_t len, add_len;
      unsigned char base_ectr[16];
      unsigned char y[16];   /* the counter block */
      unsigned char buf[16]; /* the GHASH accumulator, a partial block already xored in: gcm.c's `buf` */
      int rounds;
      int mode;
    } ni;
  } MBEDTLS_PRIVATE(u);
  int MBEDTLS_PRIVATE(kind); /* 0 no key yet, 1 gcm.c, 2 AES-NI */
} mbedtls_gcm_context;

/* sizeof(mbedtls_gcm_context) as the archive was compiled; scr_tls.c refuses to start when its own differs. */
size_t scr_gcm_alt_context_size(void);

#endif
