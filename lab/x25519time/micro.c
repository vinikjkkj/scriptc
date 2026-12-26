#include <openssl/evp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "monocypher.h"

#define N 20000
static double now(void) { struct timespec t; clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
#define TIME(name, body) do { double t0 = now(); for (int i = 0; i < N; i++) { body; } printf("%s=%.0f ", name, (now() - t0) / N); } while (0)

int main(void) {
  static const unsigned char nine[32] = {9};
  unsigned char k[32] = {1, 2, 3}, a[32], b[32], o[32];
  size_t len = 32;
  /* each result feeds the next scalar, so nothing is dropped */
  TIME("ladder_base_ns", { crypto_x25519(a, k, nine); memcpy(k, a, 32); });
  memset(k, 7, 32);
  TIME("comb_ns", { crypto_x25519_public_key(a, k); memcpy(k, a, 32); });
  memset(k, 7, 32);
  TIME("openssl_public_ns", {
    EVP_PKEY *p = EVP_PKEY_new_raw_private_key(EVP_PKEY_X25519, NULL, k, 32);
    EVP_PKEY_get_raw_public_key(p, o, &len); EVP_PKEY_free(p); memcpy(k, o, 32);
  });
  TIME("openssl_keygen_ns", {
    EVP_PKEY *p = EVP_PKEY_Q_keygen(NULL, NULL, "X25519");
    EVP_PKEY_get_raw_public_key(p, o, &len); EVP_PKEY_free(p);
  });
  /* shared secret with a peer point */
  memset(k, 5, 32);
  crypto_x25519_public_key(b, k);
  memset(k, 9, 32);
  TIME("ladder_dh_ns", { crypto_x25519(a, k, b); memcpy(k, a, 32); });
  memset(k, 9, 32);
  EVP_PKEY *peer = EVP_PKEY_new_raw_public_key(EVP_PKEY_X25519, NULL, b, 32);
  EVP_PKEY *mine = EVP_PKEY_new_raw_private_key(EVP_PKEY_X25519, NULL, k, 32);
  EVP_PKEY_CTX *c = EVP_PKEY_CTX_new(mine, NULL);
  if (!c || EVP_PKEY_derive_init(c) <= 0 || EVP_PKEY_derive_set_peer(c, peer) <= 0) return 1;
  TIME("openssl_dh_ns", { len = 32; if (EVP_PKEY_derive(c, o, &len) <= 0) return 1; });
  unsigned char x[32], y[32];
  memset(k, 3, 32);
  for (int i = 0; i < 2000; i++) {
    crypto_x25519(x, k, nine); crypto_x25519_public_key(y, k);
    if (memcmp(x, y, 32)) { puts("MISMATCH"); return 1; }
    memcpy(k, x, 32);
  }
  printf("check=%02x%02x\n", a[0], o[0]);
  return 0;
}
