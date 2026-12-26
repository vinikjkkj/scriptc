/* MB/s of the AES-256 cores, to compare with cipher.mjs (Node) on the same machine.
 *   zig cc -O2 -march=x86-64-v2 -I packages/runtime/src tests/bench/micro/cipher.c packages/runtime/src/scr_cipher.c -o cipher-micro */
#include "scr_cipher.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static double now(void) {
  struct timespec t;
  timespec_get(&t, TIME_UTC);
  return (double)t.tv_sec + 1e-9 * (double)t.tv_nsec;
}

int main(void) {
  static unsigned char giv[12], key[32], iv[16], in[1 << 16], out[(1 << 16) + 16], tag[16];
  for (int i = 0; i < 32; i++) key[i] = (unsigned char)(i * 7 + 1);
  for (size_t i = 0; i < sizeof in; i++) in[i] = (unsigned char)(i * 31);
  ScrAes256 aes;
  ScrGcm gcm;
  scr_aes256_init(&aes, key);
  scr_gcm256_init(&gcm, key);
  const char *names[] = {"cbc-decrypt", "cbc-encrypt", "ctr", "gcm-encrypt", "gcm-decrypt"};
  unsigned char ct[1 << 16], gtag[16];
  scr_gcm256_encrypt(&gcm, giv, 12, NULL, 0, in, sizeof in, ct, gtag);
  for (int op = 0; op < 5; op++) {
    double best = 0;
    for (int rep = 0; rep < 3; rep++) {
      const double t0 = now();
      double t;
      size_t bytes = 0;
      do {
        for (int k = 0; k < 16; k++) {
          if (op == 0) scr_aes256_cbc_decrypt(&aes, iv, in, sizeof in, out);
          else if (op == 1) scr_aes256_cbc_encrypt(&aes, iv, in, sizeof in, out);
          else if (op == 2) scr_aes256_ctr(&aes, iv, in, sizeof in, out);
          else if (op == 3) scr_gcm256_encrypt(&gcm, iv, 12, NULL, 0, in, sizeof in, out, tag);
          else if (!scr_gcm256_decrypt(&gcm, giv, 12, NULL, 0, ct, sizeof ct, gtag, 16, out)) { return 1; }
          bytes += sizeof in;
        }
        t = now() - t0;
      } while (t < 0.4);
      const double v = (double)bytes / t / 1e6;
      if (v > best) best = v;
    }
    printf("%-12s %8.0f MB/s\n", names[op], best);
  }
  return out[5] == 0x42 && tag[0] == 0x17 ? 2 : 0;
}
