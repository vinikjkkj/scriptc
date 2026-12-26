/* AES-256 (FIPS 197) with GCM, CBC and CTR — see scr_cipher.h for why this
 * is hand-rolled beside the vendored mbedtls.
 *
 * The block cipher is the ordinary four-table construction: the S-box and
 * the four 32-bit T-tables are BUILT AT FIRST USE from the AES field
 * arithmetic rather than pasted in as 9KB of constants, so what is in the
 * source is the definition and not a table nobody can check by reading.
 * The tables are immutable after construction and the build is idempotent,
 * which is what makes the unsynchronized once-flag safe: two racing
 * initializers write identical bytes.
 *
 * Pinned against the NIST vectors (SP 800-38A F.2.5/F.2.6 for CBC,
 * F.5.5/F.5.6 for CTR, SP 800-38D for GCM) in test_cipher.c, and against
 * Node itself through the corpus differential. */
#include "scr_cipher.h"

#include <string.h>

/* ── the field, the S-box and the T-tables ──────────────────────────── */

static unsigned char scr_sbox[256];
static unsigned char scr_rsbox[256];
static uint32_t scr_te[4][256];
static uint32_t scr_td[4][256];
static bool scr_aes_tables_ready = false;

/* Multiplication in GF(2^8) modulo the AES polynomial x^8+x^4+x^3+x+1. */
static unsigned char scr_xtime(unsigned char a) {
  return (unsigned char)((a << 1) ^ ((a >> 7) * 0x1b));
}

static unsigned char scr_gmul(unsigned char a, unsigned char b) {
  unsigned char r = 0;
  while (b) {
    if (b & 1) r = (unsigned char)(r ^ a);
    a = scr_xtime(a);
    b = (unsigned char)(b >> 1);
  }
  return r;
}

static uint32_t scr_rotr32(uint32_t x, unsigned n) {
  return (x >> n) | (x << (32 - n));
}

static void scr_aes_build_tables(void) {
  if (scr_aes_tables_ready) return;
  /* The S-box: the multiplicative inverse in GF(2^8) (0 maps to 0) put
   * through the affine transform. The inverse comes from a log/antilog
   * walk over the generator 3, which is cheaper to read than an extended
   * Euclid and is the standard construction. */
  unsigned char pow_tab[256], log_tab[256];
  unsigned char x = 1;
  for (int i = 0; i < 256; i++) {
    pow_tab[i] = x;
    log_tab[x] = (unsigned char)i;
    x = (unsigned char)(x ^ scr_xtime(x)); /* x *= 3 */
  }
  scr_sbox[0] = 0x63;
  for (int i = 1; i < 256; i++) {
    unsigned char inv = pow_tab[255 - log_tab[i]];
    unsigned char s = inv;
    for (int r = 0; r < 4; r++) {
      s = (unsigned char)((s << 1) | (s >> 7));
      inv = (unsigned char)(inv ^ s);
    }
    scr_sbox[i] = (unsigned char)(inv ^ 0x63);
  }
  for (int i = 0; i < 256; i++) scr_rsbox[scr_sbox[i]] = (unsigned char)i;

  for (int i = 0; i < 256; i++) {
    unsigned char s = scr_sbox[i];
    uint32_t t = ((uint32_t)scr_gmul(s, 2) << 24) | ((uint32_t)s << 16) |
                 ((uint32_t)s << 8) | (uint32_t)scr_gmul(s, 3);
    scr_te[0][i] = t;
    scr_te[1][i] = scr_rotr32(t, 8);
    scr_te[2][i] = scr_rotr32(t, 16);
    scr_te[3][i] = scr_rotr32(t, 24);

    unsigned char r = scr_rsbox[i];
    uint32_t u = ((uint32_t)scr_gmul(r, 14) << 24) | ((uint32_t)scr_gmul(r, 9) << 16) |
                 ((uint32_t)scr_gmul(r, 13) << 8) | (uint32_t)scr_gmul(r, 11);
    scr_td[0][i] = u;
    scr_td[1][i] = scr_rotr32(u, 8);
    scr_td[2][i] = scr_rotr32(u, 16);
    scr_td[3][i] = scr_rotr32(u, 24);
  }
  scr_aes_tables_ready = true;
}

static uint32_t scr_load_be32(const unsigned char *p) {
  return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static void scr_store_be32(unsigned char *p, uint32_t v) {
  p[0] = (unsigned char)(v >> 24);
  p[1] = (unsigned char)(v >> 16);
  p[2] = (unsigned char)(v >> 8);
  p[3] = (unsigned char)v;
}

/* ── key schedule ────────────────────────────────────────────────────── */

void scr_aes256_init(ScrAes256 *st, const unsigned char key[SCR_AES256_KEY]) {
  scr_aes_build_tables();
  const int nk = 8;                          /* 32-byte key = 8 words */
  const int total = 4 * (SCR_AES256_ROUNDS + 1); /* 60 words */
  for (int i = 0; i < nk; i++) st->enc[i] = scr_load_be32(key + 4 * i);
  unsigned char rcon = 1;
  for (int i = nk; i < total; i++) {
    uint32_t t = st->enc[i - 1];
    if (i % nk == 0) {
      t = scr_rotr32(t, 24); /* RotWord */
      t = ((uint32_t)scr_sbox[(t >> 24) & 0xff] << 24) |
          ((uint32_t)scr_sbox[(t >> 16) & 0xff] << 16) |
          ((uint32_t)scr_sbox[(t >> 8) & 0xff] << 8) | (uint32_t)scr_sbox[t & 0xff];
      t ^= (uint32_t)rcon << 24;
      rcon = scr_xtime(rcon);
    } else if (i % nk == 4) {
      /* AES-256 only: an extra SubWord every eighth-plus-four word. */
      t = ((uint32_t)scr_sbox[(t >> 24) & 0xff] << 24) |
          ((uint32_t)scr_sbox[(t >> 16) & 0xff] << 16) |
          ((uint32_t)scr_sbox[(t >> 8) & 0xff] << 8) | (uint32_t)scr_sbox[t & 0xff];
    }
    st->enc[i] = st->enc[i - nk] ^ t;
  }
  /* The equivalent inverse schedule: the same round keys in reverse, with
   * InvMixColumns applied to every one but the first and last. */
  for (int i = 0; i < total; i++) scr_store_be32(st->encb + 4 * i, st->enc[i]);
  for (int i = 0; i < total; i++) st->dec[i] = st->enc[total - 4 - (i & ~3) + (i & 3)];
  for (int i = 4; i < total - 4; i++) {
    uint32_t w = st->dec[i];
    st->dec[i] = scr_td[0][scr_sbox[(w >> 24) & 0xff]] ^ scr_td[1][scr_sbox[(w >> 16) & 0xff]] ^
                 scr_td[2][scr_sbox[(w >> 8) & 0xff]] ^ scr_td[3][scr_sbox[w & 0xff]];
  }
  for (int i = 0; i < total; i++) scr_store_be32(st->decb + 4 * i, st->dec[i]);
}

/* ── block encrypt / decrypt ─────────────────────────────────────────── */

void scr_aes256_encrypt_block_portable(const ScrAes256 *st, const unsigned char in[SCR_AES_BLOCK],
                                       unsigned char out[SCR_AES_BLOCK]) {
  const uint32_t *rk = st->enc;
  uint32_t s0 = scr_load_be32(in) ^ rk[0];
  uint32_t s1 = scr_load_be32(in + 4) ^ rk[1];
  uint32_t s2 = scr_load_be32(in + 8) ^ rk[2];
  uint32_t s3 = scr_load_be32(in + 12) ^ rk[3];
  uint32_t t0, t1, t2, t3;
  for (int r = 1; r < SCR_AES256_ROUNDS; r++) {
    rk += 4;
    t0 = scr_te[0][(s0 >> 24) & 0xff] ^ scr_te[1][(s1 >> 16) & 0xff] ^
         scr_te[2][(s2 >> 8) & 0xff] ^ scr_te[3][s3 & 0xff] ^ rk[0];
    t1 = scr_te[0][(s1 >> 24) & 0xff] ^ scr_te[1][(s2 >> 16) & 0xff] ^
         scr_te[2][(s3 >> 8) & 0xff] ^ scr_te[3][s0 & 0xff] ^ rk[1];
    t2 = scr_te[0][(s2 >> 24) & 0xff] ^ scr_te[1][(s3 >> 16) & 0xff] ^
         scr_te[2][(s0 >> 8) & 0xff] ^ scr_te[3][s1 & 0xff] ^ rk[2];
    t3 = scr_te[0][(s3 >> 24) & 0xff] ^ scr_te[1][(s0 >> 16) & 0xff] ^
         scr_te[2][(s1 >> 8) & 0xff] ^ scr_te[3][s2 & 0xff] ^ rk[3];
    s0 = t0; s1 = t1; s2 = t2; s3 = t3;
  }
  /* The last round has no MixColumns: take the S-box bytes straight. */
  rk += 4;
  scr_store_be32(out, (((uint32_t)scr_sbox[(s0 >> 24) & 0xff]) << 24 |
                       ((uint32_t)scr_sbox[(s1 >> 16) & 0xff]) << 16 |
                       ((uint32_t)scr_sbox[(s2 >> 8) & 0xff]) << 8 |
                       (uint32_t)scr_sbox[s3 & 0xff]) ^ rk[0]);
  scr_store_be32(out + 4, (((uint32_t)scr_sbox[(s1 >> 24) & 0xff]) << 24 |
                           ((uint32_t)scr_sbox[(s2 >> 16) & 0xff]) << 16 |
                           ((uint32_t)scr_sbox[(s3 >> 8) & 0xff]) << 8 |
                           (uint32_t)scr_sbox[s0 & 0xff]) ^ rk[1]);
  scr_store_be32(out + 8, (((uint32_t)scr_sbox[(s2 >> 24) & 0xff]) << 24 |
                           ((uint32_t)scr_sbox[(s3 >> 16) & 0xff]) << 16 |
                           ((uint32_t)scr_sbox[(s0 >> 8) & 0xff]) << 8 |
                           (uint32_t)scr_sbox[s1 & 0xff]) ^ rk[2]);
  scr_store_be32(out + 12, (((uint32_t)scr_sbox[(s3 >> 24) & 0xff]) << 24 |
                            ((uint32_t)scr_sbox[(s0 >> 16) & 0xff]) << 16 |
                            ((uint32_t)scr_sbox[(s1 >> 8) & 0xff]) << 8 |
                            (uint32_t)scr_sbox[s2 & 0xff]) ^ rk[3]);
}

/* The 16-byte big-endian counter plus n, over its low `bits` bits (128 for CTR; 32 for GCM's inc32). */
static inline void scr_ctr_add(unsigned char c[SCR_AES_BLOCK], uint32_t n, int bits) {
  uint32_t carry = n;
  for (int i = SCR_AES_BLOCK - 1; i >= SCR_AES_BLOCK - bits / 8 && carry != 0; i--) {
    carry += c[i];
    c[i] = (unsigned char)carry;
    carry >>= 8;
  }
}

/* The AES-NI arm of the block encrypt: one aesenc per round over the byte-order schedule (encb). Chosen by CPUID at first use, x86-64 with
 * <immintrin.h> only, like the SHA-256 arm in scr_lib.c and the PCLMULQDQ arm of GHASH above; every other target and CPU keeps the T-table loop.
 * SCR_AES_NI=0 compiles the arm out and restores the previous code path exactly (the ablation control). */
#ifndef SCR_AES_NI
#if defined(__x86_64__) && defined(__has_include)
#if __has_include(<immintrin.h>)
#define SCR_AES_NI 1
#endif
#endif
#endif
#ifndef SCR_AES_NI
#define SCR_AES_NI 0
#endif

#if SCR_AES_NI
#include <immintrin.h>

static int scr_aes_probe(void) {
  unsigned a = 0, b = 0, c = 0, d = 0;
  __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(0u), "c"(0u));
  if (a < 1) return 0;
  __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(1u), "c"(0u));
  return (int)((c >> 25) & 1); /* AES */
}

static int scr_aes_ni_cache = -1;
int scr_aes_have_ni(void) {
  int v = scr_aes_ni_cache;
  if (v < 0) {
    v = scr_aes_probe();
    scr_aes_ni_cache = v;
  }
  return v;
}

__attribute__((target("aes,sse2"))) void scr_aes256_encrypt_block_ni(const ScrAes256 *st, const unsigned char in[SCR_AES_BLOCK],
                                                                    unsigned char out[SCR_AES_BLOCK]) {
  const __m128i *rk = (const __m128i *)(const void *)st->encb;
  __m128i b = _mm_xor_si128(_mm_loadu_si128((const __m128i *)(const void *)in), _mm_loadu_si128(rk));
  for (int r = 1; r < SCR_AES256_ROUNDS; r++) b = _mm_aesenc_si128(b, _mm_loadu_si128(rk + r));
  b = _mm_aesenclast_si128(b, _mm_loadu_si128(rk + SCR_AES256_ROUNDS));
#ifdef SCR_AES_TEST_MUTATE
  b = _mm_xor_si128(b, _mm_set_epi64x(0, 1)); /* the mutation control: one wrong bit */
#endif
  _mm_storeu_si128((__m128i *)(void *)out, b);
}

/* The bulk cores. A block cipher call per block leaves the AES units idle: aesenc/aesdec take a few cycles to answer and accept a new block
 * every cycle, so where blocks do not depend on each other (CTR, CBC decrypt) eight go through the rounds together. CBC encrypt chains each
 * block into the next and stays serial; it only stops reloading the schedule. */
#define SCR_AES_WIDE 8

#define SCR_AES_LOAD(p) _mm_loadu_si128((const __m128i *)(const void *)(p))
#define SCR_AES_STORE(p, v) _mm_storeu_si128((__m128i *)(void *)(p), (v))
#define SCR_AES_ALL(stmt) \
  do { stmt(0) stmt(1) stmt(2) stmt(3) stmt(4) stmt(5) stmt(6) stmt(7) } while (0)

__attribute__((target("aes,sse2"))) static inline void scr_aes_schedule(__m128i rk[SCR_AES256_ROUNDS + 1], const unsigned char *bytes) {
  for (int r = 0; r <= SCR_AES256_ROUNDS; r++) rk[r] = SCR_AES_LOAD(bytes + 16 * r);
}

__attribute__((target("aes,sse2"))) static inline __m128i scr_aes_enc1(const __m128i *rk, __m128i b) {
  b = _mm_xor_si128(b, rk[0]);
  for (int r = 1; r < SCR_AES256_ROUNDS; r++) b = _mm_aesenc_si128(b, rk[r]);
  return _mm_aesenclast_si128(b, rk[SCR_AES256_ROUNDS]);
}

__attribute__((target("aes,sse2"))) static inline __m128i scr_aes_dec1(const __m128i *rk, __m128i b) {
  b = _mm_xor_si128(b, rk[0]);
  for (int r = 1; r < SCR_AES256_ROUNDS; r++) b = _mm_aesdec_si128(b, rk[r]);
  return _mm_aesdeclast_si128(b, rk[SCR_AES256_ROUNDS]);
}

__attribute__((target("aes,sse2"))) static void scr_aes_cbc_encrypt_ni(const ScrAes256 *st, unsigned char iv[SCR_AES_BLOCK],
                                                                       const unsigned char *in, size_t len, unsigned char *out) {
  __m128i rk[SCR_AES256_ROUNDS + 1];
  scr_aes_schedule(rk, st->encb);
  __m128i chain = SCR_AES_LOAD(iv);
  for (size_t off = 0; off < len; off += SCR_AES_BLOCK) {
    chain = scr_aes_enc1(rk, _mm_xor_si128(chain, SCR_AES_LOAD(in + off)));
    SCR_AES_STORE(out + off, chain);
  }
  SCR_AES_STORE(iv, chain);
}

__attribute__((target("aes,sse2"))) static void scr_aes_cbc_decrypt_ni(const ScrAes256 *st, unsigned char iv[SCR_AES_BLOCK],
                                                                       const unsigned char *in, size_t len, unsigned char *out) {
  __m128i rk[SCR_AES256_ROUNDS + 1];
  scr_aes_schedule(rk, st->decb);
  __m128i chain = SCR_AES_LOAD(iv);
  size_t off = 0;
  while (len - off >= SCR_AES_WIDE * SCR_AES_BLOCK) {
    /* every ciphertext block is read before any plaintext is written, so in == out is safe */
    __m128i c[SCR_AES_WIDE], b[SCR_AES_WIDE];
#define SCR_STEP(i) c[i] = SCR_AES_LOAD(in + off + 16 * i); b[i] = _mm_xor_si128(c[i], rk[0]);
    SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    for (int r = 1; r < SCR_AES256_ROUNDS; r++) {
#define SCR_STEP(i) b[i] = _mm_aesdec_si128(b[i], rk[r]);
      SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    }
#define SCR_STEP(i) b[i] = _mm_aesdeclast_si128(b[i], rk[SCR_AES256_ROUNDS]);
    SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    b[0] = _mm_xor_si128(b[0], chain);
    for (int i = 1; i < SCR_AES_WIDE; i++) b[i] = _mm_xor_si128(b[i], c[i - 1]);
    chain = c[SCR_AES_WIDE - 1];
#define SCR_STEP(i) SCR_AES_STORE(out + off + 16 * i, b[i]);
    SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    off += SCR_AES_WIDE * SCR_AES_BLOCK;
  }
  for (; off < len; off += SCR_AES_BLOCK) {
    const __m128i c = SCR_AES_LOAD(in + off);
    SCR_AES_STORE(out + off, _mm_xor_si128(scr_aes_dec1(rk, c), chain));
    chain = c;
  }
  SCR_AES_STORE(iv, chain);
}

/* Whole blocks of keystream xored over `in`, the counter advanced past them. */
__attribute__((target("aes,sse2"))) static void scr_aes_ctr_ni(const ScrAes256 *st, unsigned char counter[SCR_AES_BLOCK], int bits,
                                                               const unsigned char *in, size_t blocks, unsigned char *out) {
  __m128i rk[SCR_AES256_ROUNDS + 1];
  scr_aes_schedule(rk, st->encb);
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
    for (int r = 1; r < SCR_AES256_ROUNDS; r++) {
#define SCR_STEP(i) b[i] = _mm_aesenc_si128(b[i], rk[r]);
      SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    }
#define SCR_STEP(i) SCR_AES_STORE(out + 16 * i, _mm_xor_si128(_mm_aesenclast_si128(b[i], rk[SCR_AES256_ROUNDS]), SCR_AES_LOAD(in + 16 * i)));
    SCR_AES_ALL(SCR_STEP);
#undef SCR_STEP
    in += SCR_AES_WIDE * SCR_AES_BLOCK;
    out += SCR_AES_WIDE * SCR_AES_BLOCK;
    blocks -= SCR_AES_WIDE;
  }
  for (; blocks > 0; blocks--, in += SCR_AES_BLOCK, out += SCR_AES_BLOCK) {
    __m128i b;
    SCR_CTR_NEXT(b);
    SCR_AES_STORE(out, _mm_xor_si128(scr_aes_enc1(rk, b), SCR_AES_LOAD(in)));
  }
#undef SCR_CTR_NEXT
  for (int i = 0; i < 8; i++) {
    counter[i] = (unsigned char)(hi >> (56 - 8 * i));
    counter[8 + i] = (unsigned char)(lo >> (56 - 8 * i));
  }
}

__attribute__((target("aes,sse2"))) static void scr_aes_decrypt_block_ni(const ScrAes256 *st, const unsigned char in[SCR_AES_BLOCK],
                                                                         unsigned char out[SCR_AES_BLOCK]) {
  __m128i rk[SCR_AES256_ROUNDS + 1];
  scr_aes_schedule(rk, st->decb);
  SCR_AES_STORE(out, scr_aes_dec1(rk, SCR_AES_LOAD(in)));
}
#else
int scr_aes_have_ni(void) { return 0; }
void scr_aes256_encrypt_block_ni(const ScrAes256 *st, const unsigned char in[SCR_AES_BLOCK], unsigned char out[SCR_AES_BLOCK]) {
  scr_aes256_encrypt_block_portable(st, in, out);
}
#endif

void scr_aes256_encrypt_block(const ScrAes256 *st, const unsigned char in[SCR_AES_BLOCK], unsigned char out[SCR_AES_BLOCK]) {
#if SCR_AES_NI
  if (scr_aes_have_ni()) {
    scr_aes256_encrypt_block_ni(st, in, out);
    return;
  }
#endif
  scr_aes256_encrypt_block_portable(st, in, out);
}

void scr_aes256_decrypt_block_portable(const ScrAes256 *st, const unsigned char in[SCR_AES_BLOCK],
                                       unsigned char out[SCR_AES_BLOCK]) {
  const uint32_t *rk = st->dec;
  uint32_t s0 = scr_load_be32(in) ^ rk[0];
  uint32_t s1 = scr_load_be32(in + 4) ^ rk[1];
  uint32_t s2 = scr_load_be32(in + 8) ^ rk[2];
  uint32_t s3 = scr_load_be32(in + 12) ^ rk[3];
  uint32_t t0, t1, t2, t3;
  for (int r = 1; r < SCR_AES256_ROUNDS; r++) {
    rk += 4;
    /* InvShiftRows walks the other way round the columns. */
    t0 = scr_td[0][(s0 >> 24) & 0xff] ^ scr_td[1][(s3 >> 16) & 0xff] ^
         scr_td[2][(s2 >> 8) & 0xff] ^ scr_td[3][s1 & 0xff] ^ rk[0];
    t1 = scr_td[0][(s1 >> 24) & 0xff] ^ scr_td[1][(s0 >> 16) & 0xff] ^
         scr_td[2][(s3 >> 8) & 0xff] ^ scr_td[3][s2 & 0xff] ^ rk[1];
    t2 = scr_td[0][(s2 >> 24) & 0xff] ^ scr_td[1][(s1 >> 16) & 0xff] ^
         scr_td[2][(s0 >> 8) & 0xff] ^ scr_td[3][s3 & 0xff] ^ rk[2];
    t3 = scr_td[0][(s3 >> 24) & 0xff] ^ scr_td[1][(s2 >> 16) & 0xff] ^
         scr_td[2][(s1 >> 8) & 0xff] ^ scr_td[3][s0 & 0xff] ^ rk[3];
    s0 = t0; s1 = t1; s2 = t2; s3 = t3;
  }
  rk += 4;
  scr_store_be32(out, (((uint32_t)scr_rsbox[(s0 >> 24) & 0xff]) << 24 |
                       ((uint32_t)scr_rsbox[(s3 >> 16) & 0xff]) << 16 |
                       ((uint32_t)scr_rsbox[(s2 >> 8) & 0xff]) << 8 |
                       (uint32_t)scr_rsbox[s1 & 0xff]) ^ rk[0]);
  scr_store_be32(out + 4, (((uint32_t)scr_rsbox[(s1 >> 24) & 0xff]) << 24 |
                           ((uint32_t)scr_rsbox[(s0 >> 16) & 0xff]) << 16 |
                           ((uint32_t)scr_rsbox[(s3 >> 8) & 0xff]) << 8 |
                           (uint32_t)scr_rsbox[s2 & 0xff]) ^ rk[1]);
  scr_store_be32(out + 8, (((uint32_t)scr_rsbox[(s2 >> 24) & 0xff]) << 24 |
                           ((uint32_t)scr_rsbox[(s1 >> 16) & 0xff]) << 16 |
                           ((uint32_t)scr_rsbox[(s0 >> 8) & 0xff]) << 8 |
                           (uint32_t)scr_rsbox[s3 & 0xff]) ^ rk[2]);
  scr_store_be32(out + 12, (((uint32_t)scr_rsbox[(s3 >> 24) & 0xff]) << 24 |
                            ((uint32_t)scr_rsbox[(s2 >> 16) & 0xff]) << 16 |
                            ((uint32_t)scr_rsbox[(s1 >> 8) & 0xff]) << 8 |
                            (uint32_t)scr_rsbox[s0 & 0xff]) ^ rk[3]);
}

void scr_aes256_decrypt_block(const ScrAes256 *st, const unsigned char in[SCR_AES_BLOCK], unsigned char out[SCR_AES_BLOCK]) {
#if SCR_AES_NI
  if (scr_aes_have_ni()) {
    scr_aes_decrypt_block_ni(st, in, out);
    return;
  }
#endif
  scr_aes256_decrypt_block_portable(st, in, out);
}

/* ── CTR ─────────────────────────────────────────────────────────────── */

static void scr_ctr_inc(unsigned char c[SCR_AES_BLOCK]) {
  for (int i = SCR_AES_BLOCK - 1; i >= 0; i--) {
    if (++c[i] != 0) break;
  }
}

void scr_aes256_ctr(const ScrAes256 *st, unsigned char counter[SCR_AES_BLOCK],
                    const unsigned char *in, size_t len, unsigned char *out) {
  unsigned char ks[SCR_AES_BLOCK];
  size_t i = 0;
#if SCR_AES_NI
  if (scr_aes_have_ni()) {
    scr_aes_ctr_ni(st, counter, 128, in, len / SCR_AES_BLOCK, out);
    i = len - len % SCR_AES_BLOCK;
  }
#endif
  while (i < len) {
    scr_aes256_encrypt_block(st, counter, ks);
    scr_ctr_inc(counter);
    size_t n = len - i < SCR_AES_BLOCK ? len - i : (size_t)SCR_AES_BLOCK;
    for (size_t j = 0; j < n; j++) out[i + j] = (unsigned char)(in[i + j] ^ ks[j]);
    i += n;
  }
}

/* ── CBC ─────────────────────────────────────────────────────────────── */

void scr_aes256_cbc_encrypt(const ScrAes256 *st, unsigned char iv[SCR_AES_BLOCK],
                            const unsigned char *in, size_t len, unsigned char *out) {
#if SCR_AES_NI
  if (scr_aes_have_ni()) {
    scr_aes_cbc_encrypt_ni(st, iv, in, len, out);
    return;
  }
#endif
  unsigned char blk[SCR_AES_BLOCK];
  for (size_t off = 0; off < len; off += SCR_AES_BLOCK) {
    for (int j = 0; j < SCR_AES_BLOCK; j++) blk[j] = (unsigned char)(in[off + j] ^ iv[j]);
    scr_aes256_encrypt_block(st, blk, out + off);
    memcpy(iv, out + off, SCR_AES_BLOCK);
  }
}

void scr_aes256_cbc_decrypt(const ScrAes256 *st, unsigned char iv[SCR_AES_BLOCK],
                            const unsigned char *in, size_t len, unsigned char *out) {
#if SCR_AES_NI
  if (scr_aes_have_ni()) {
    scr_aes_cbc_decrypt_ni(st, iv, in, len, out);
    return;
  }
#endif
  unsigned char carry[SCR_AES_BLOCK], blk[SCR_AES_BLOCK];
  for (size_t off = 0; off < len; off += SCR_AES_BLOCK) {
    /* in and out may alias, so the ciphertext block is saved first. */
    memcpy(carry, in + off, SCR_AES_BLOCK);
    scr_aes256_decrypt_block(st, in + off, blk);
    for (int j = 0; j < SCR_AES_BLOCK; j++) out[off + j] = (unsigned char)(blk[j] ^ iv[j]);
    memcpy(iv, carry, SCR_AES_BLOCK);
  }
}

size_t scr_aes256_cbc_encrypt_padded(const ScrAes256 *st, unsigned char iv[SCR_AES_BLOCK],
                                     const unsigned char *in, size_t len, unsigned char *out) {
  const size_t whole = len - (len % SCR_AES_BLOCK);
  scr_aes256_cbc_encrypt(st, iv, in, whole, out);
  /* PKCS#7: the pad is always present, a whole block of 0x10 when the
   * input already ended on a boundary. */
  unsigned char tail[SCR_AES_BLOCK];
  const size_t rem = len - whole;
  const unsigned char pad = (unsigned char)(SCR_AES_BLOCK - rem);
  memcpy(tail, in + whole, rem);
  memset(tail + rem, pad, SCR_AES_BLOCK - rem);
  scr_aes256_cbc_encrypt(st, iv, tail, SCR_AES_BLOCK, out + whole);
  return whole + SCR_AES_BLOCK;
}

long scr_aes256_cbc_decrypt_unpad(const ScrAes256 *st, unsigned char iv[SCR_AES_BLOCK],
                                  const unsigned char *in, size_t len, unsigned char *out) {
  if (len == 0 || len % SCR_AES_BLOCK != 0) return -1;
  scr_aes256_cbc_decrypt(st, iv, in, len, out);
  const unsigned char pad = out[len - 1];
  if (pad == 0 || pad > SCR_AES_BLOCK) return -1;
  for (size_t i = 0; i < pad; i++) {
    if (out[len - 1 - i] != pad) return -1;
  }
  return (long)(len - pad);
}

/* ── GHASH and GCM ───────────────────────────────────────────────────── */

/* Multiplication in GF(2^128) with the GCM bit order: bit 0 of byte 0 is
 * the most significant coefficient, and the reduction polynomial appears
 * as 0xe1 in the top byte. The shift-and-add form is used rather than a
 * precomputed table — the table would be 4KB of state per key for a
 * handshake that hashes a few dozen blocks. */
void scr_ghash_mul_portable(uint64_t z[2], const uint64_t h[2]) {
  uint64_t zh = 0, zl = 0;
  uint64_t vh = h[0], vl = h[1];
  for (int i = 0; i < 128; i++) {
    const uint64_t bit = (i < 64) ? (z[0] >> (63 - i)) & 1 : (z[1] >> (127 - i)) & 1;
    const uint64_t mask = 0 - bit; /* all ones when the bit is set */
    zh ^= vh & mask;
    zl ^= vl & mask;
    const uint64_t lsb = vl & 1;
    vl = (vl >> 1) | (vh << 63);
    vh >>= 1;
    vh ^= (0 - lsb) & 0xe100000000000000ULL;
  }
  z[0] = zh;
  z[1] = zl;
}


/* The PCLMULQDQ arm (Gueron and Kounavis, "Intel Carry-Less Multiplication Instruction and its Usage for Computing the GCM Mode", the
 * gfmul of section 5.3 with the reflected-input form). The vector for (hi, lo) = (y[0], y[1]) is exactly the byte-reversed block that
 * paper loads with its byte-swap mask: the low qword of the reversed 16 bytes is the big-endian word of bytes 8..15, which is y[1].
 * Chosen by CPUID at first use; CPUID is a pure function of the machine, so two racing first uses store the same int. Gated to x86-64
 * with <immintrin.h>, like the SHA-256 arm in scr_lib.c: every other target (aarch64, i386, freestanding) keeps the portable loop.
 * SCR_GHASH_PCLMUL=0 compiles the arm out and restores the previous code path exactly (the ablation control). */
#ifndef SCR_GHASH_PCLMUL
#if defined(__x86_64__) && defined(__has_include)
#if __has_include(<immintrin.h>)
#define SCR_GHASH_PCLMUL 1
#endif
#endif
#endif
#ifndef SCR_GHASH_PCLMUL
#define SCR_GHASH_PCLMUL 0
#endif

#if SCR_GHASH_PCLMUL
#include <immintrin.h>

static int scr_ghash_probe(void) {
  unsigned a = 0, b = 0, c = 0, d = 0;
  __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(0u), "c"(0u));
  if (a < 1) return 0;
  __asm__ volatile("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(1u), "c"(0u));
  return (int)((c >> 1) & 1); /* PCLMULQDQ */
}

static int scr_ghash_clmul_cache = -1;
int scr_ghash_have_clmul(void) {
  int v = scr_ghash_clmul_cache;
  if (v < 0) {
    v = scr_ghash_probe();
    scr_ghash_clmul_cache = v;
  }
  return v;
}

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

__attribute__((target("pclmul,sse2"))) void scr_ghash_mul_clmul(uint64_t z[2], const uint64_t h[2]) {
  __m128i lo = _mm_setzero_si128(), hi = _mm_setzero_si128();
  scr_clmul_add(scr_ghash_reg(z), scr_ghash_reg(h), &lo, &hi);
  scr_ghash_words(scr_ghash_reduce(lo, hi), z);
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
#else
int scr_ghash_have_clmul(void) { return 0; }
void scr_ghash_mul_clmul(uint64_t z[2], const uint64_t h[2]) { scr_ghash_mul_portable(z, h); }
#endif

static void scr_ghash_mul(uint64_t z[2], const uint64_t h[2]) {
#if SCR_GHASH_PCLMUL
  if (scr_ghash_have_clmul()) {
    scr_ghash_mul_clmul(z, h);
    return;
  }
#endif
  scr_ghash_mul_portable(z, h);
}

static uint64_t scr_load_be64(const unsigned char *p) {
  uint64_t v = 0;
  for (int i = 0; i < 8; i++) v = (v << 8) | (uint64_t)p[i];
  return v;
}

static void scr_store_be64(unsigned char *p, uint64_t v) {
  for (int i = 0; i < 8; i++) p[i] = (unsigned char)(v >> (56 - 8 * i));
}

static void scr_ghash_blocks(uint64_t y[2], const ScrGcm *g, const unsigned char *p, size_t blocks) {
#if SCR_GHASH_PCLMUL
  if (scr_ghash_have_clmul()) {
    scr_ghash_blocks_clmul(y, g->hpow, p, blocks);
    return;
  }
#endif
  for (; blocks > 0; blocks--, p += SCR_AES_BLOCK) {
    y[0] ^= scr_load_be64(p);
    y[1] ^= scr_load_be64(p + 8);
    scr_ghash_mul(y, g->hkey);
  }
}

/* Absorbs `len` bytes, zero-padded to the block, into the running Y. */
static void scr_ghash_update(uint64_t y[2], const ScrGcm *g, const unsigned char *p,
                             size_t len) {
  unsigned char blk[SCR_AES_BLOCK];
  const uint64_t *h = g->hkey;
  size_t off = len - len % SCR_AES_BLOCK;
  scr_ghash_blocks(y, g, p, off / SCR_AES_BLOCK);
  while (off < len) {
    const size_t n = len - off < SCR_AES_BLOCK ? len - off : (size_t)SCR_AES_BLOCK;
    memset(blk, 0, SCR_AES_BLOCK);
    memcpy(blk, p + off, n);
    y[0] ^= scr_load_be64(blk);
    y[1] ^= scr_load_be64(blk + 8);
    scr_ghash_mul(y, h);
    off += n;
  }
}

void scr_gcm256_init(ScrGcm *g, const unsigned char key[SCR_AES256_KEY]) {
  scr_aes256_init(&g->aes, key);
  unsigned char zero[SCR_AES_BLOCK] = {0}, hbytes[SCR_AES_BLOCK];
  scr_aes256_encrypt_block(&g->aes, zero, hbytes);
  g->hkey[0] = scr_load_be64(hbytes);
  g->hkey[1] = scr_load_be64(hbytes + 8);
  memcpy(g->hpow[0], g->hkey, sizeof g->hkey);
  for (int i = 1; i < SCR_GHASH_WIDE; i++) {
    memcpy(g->hpow[i], g->hpow[i - 1], sizeof g->hkey);
    scr_ghash_mul(g->hpow[i], g->hkey);
  }
}

/* GCM's counter mode: inc32, only the low 32 bits of the counter block count (SP 800-38D). */
static void scr_gcm_ctr(const ScrGcm *g, unsigned char ctr[SCR_AES_BLOCK], const unsigned char *in, size_t len, unsigned char *out) {
  size_t i = 0;
#if SCR_AES_NI
  if (scr_aes_have_ni()) {
    scr_aes_ctr_ni(&g->aes, ctr, 32, in, len / SCR_AES_BLOCK, out);
    i = len - len % SCR_AES_BLOCK;
  }
#endif
  unsigned char ks[SCR_AES_BLOCK];
  while (i < len) {
    scr_aes256_encrypt_block(&g->aes, ctr, ks);
    scr_ctr_add(ctr, 1, 32);
    const size_t n = len - i < SCR_AES_BLOCK ? len - i : (size_t)SCR_AES_BLOCK;
    for (size_t j = 0; j < n; j++) out[i + j] = (unsigned char)(in[i + j] ^ ks[j]);
    i += n;
  }
}

/* J0, the pre-counter block. A 12-byte IV is used directly with a
 * trailing 1 (the case SP 800-38D singles out and every caller here
 * uses); any other length is GHASH'd with its bit count. */
static void scr_gcm_j0(const ScrGcm *g, const unsigned char *iv, size_t iv_len,
                       unsigned char j0[SCR_AES_BLOCK]) {
  if (iv_len == 12) {
    memcpy(j0, iv, 12);
    j0[12] = 0; j0[13] = 0; j0[14] = 0; j0[15] = 1;
    return;
  }
  uint64_t y[2] = {0, 0};
  scr_ghash_update(y, g, iv, iv_len);
  unsigned char lens[SCR_AES_BLOCK];
  memset(lens, 0, 8);
  scr_store_be64(lens + 8, (uint64_t)iv_len * 8);
  y[0] ^= scr_load_be64(lens);
  y[1] ^= scr_load_be64(lens + 8);
  scr_ghash_mul(y, g->hkey);
  scr_store_be64(j0, y[0]);
  scr_store_be64(j0 + 8, y[1]);
}

/* The authentication tag over (aad, ciphertext) with the two bit lengths. */
static void scr_gcm_tag(const ScrGcm *g, const unsigned char j0[SCR_AES_BLOCK],
                        const unsigned char *aad, size_t aad_len,
                        const unsigned char *ct, size_t ct_len, unsigned char tag[SCR_GCM_TAG]) {
  uint64_t y[2] = {0, 0};
  if (aad_len > 0) scr_ghash_update(y, g, aad, aad_len);
  if (ct_len > 0) scr_ghash_update(y, g, ct, ct_len);
  unsigned char lens[SCR_AES_BLOCK];
  scr_store_be64(lens, (uint64_t)aad_len * 8);
  scr_store_be64(lens + 8, (uint64_t)ct_len * 8);
  y[0] ^= scr_load_be64(lens);
  y[1] ^= scr_load_be64(lens + 8);
  scr_ghash_mul(y, g->hkey);
  unsigned char s[SCR_AES_BLOCK], ej0[SCR_AES_BLOCK];
  scr_store_be64(s, y[0]);
  scr_store_be64(s + 8, y[1]);
  scr_aes256_encrypt_block(&g->aes, j0, ej0);
  for (int i = 0; i < SCR_GCM_TAG; i++) tag[i] = (unsigned char)(s[i] ^ ej0[i]);
}

/* ── streaming GCM ───────────────────────────────────────────────────── */

void scr_gcm256_start(ScrGcmCtx *c, const unsigned char key[SCR_AES256_KEY],
                      const unsigned char *iv, size_t iv_len) {
  scr_gcm256_init(&c->g, key);
  scr_gcm_j0(&c->g, iv, iv_len, c->j0);
  memcpy(c->ctr, c->j0, SCR_AES_BLOCK);
  scr_ctr_add(c->ctr, 1, 32);
  c->y[0] = 0;
  c->y[1] = 0;
  c->buflen = 0;
  c->aad_len = 0;
  c->ct_len = 0;
  c->ksleft = 0;
  c->in_data = false;
}

/* Absorbs into the running GHASH through the 16-byte buffer. Only the
 * FINAL call for a section may leave a partial block, which is why the
 * section lengths are tracked and the buffer is flushed at each
 * transition. */
static void scr_ghash_absorb(ScrGcmCtx *c, const unsigned char *p, size_t n) {
  while (n > 0) {
    const size_t take = SCR_AES_BLOCK - c->buflen < n ? SCR_AES_BLOCK - c->buflen : n;
    memcpy(c->buf + c->buflen, p, take);
    c->buflen += take;
    p += take;
    n -= take;
    if (c->buflen == SCR_AES_BLOCK) {
      c->y[0] ^= scr_load_be64(c->buf);
      c->y[1] ^= scr_load_be64(c->buf + 8);
      scr_ghash_mul(c->y, c->g.hkey);
      c->buflen = 0;
    }
  }
}

/* Zero-pads whatever partial block is buffered and absorbs it — the end of
 * a section (aad, then ciphertext) per SP 800-38D. */
static void scr_ghash_flush(ScrGcmCtx *c) {
  if (c->buflen == 0) return;
  memset(c->buf + c->buflen, 0, SCR_AES_BLOCK - c->buflen);
  c->y[0] ^= scr_load_be64(c->buf);
  c->y[1] ^= scr_load_be64(c->buf + 8);
  scr_ghash_mul(c->y, c->g.hkey);
  c->buflen = 0;
}

void scr_gcm256_aad(ScrGcmCtx *c, const unsigned char *p, size_t n) {
  if (c->in_data || n == 0) return;
  scr_ghash_absorb(c, p, n);
  c->aad_len += n;
}

static void scr_gcm_bytes(ScrGcmCtx *c, bool decrypt, const unsigned char *in, size_t n, unsigned char *out);

void scr_gcm256_stream(ScrGcmCtx *c, bool decrypt, const unsigned char *in, size_t n,
                       unsigned char *out) {
  if (!c->in_data) {
    scr_ghash_flush(c); /* close the aad section on its own boundary */
    c->in_data = true;
  }
  if (n == 0) return;
  /* Head: what the last keystream block still owes. Then the whole blocks in bulk, the GHASH buffer being empty there, then the tail. */
  const size_t head = c->ksleft < n ? c->ksleft : n;
  if (head > 0) scr_gcm_bytes(c, decrypt, in, head, out);
  size_t off = head;
  while (n - off >= SCR_AES_BLOCK) {
    /* a slice at a time, so that hashing and ciphering meet the same cache lines */
    const size_t len = n - off < 4096 ? (n - off) - (n - off) % SCR_AES_BLOCK : 4096;
    if (decrypt) scr_ghash_blocks(c->y, &c->g, in + off, len / SCR_AES_BLOCK); /* before an in-place write */
    scr_gcm_ctr(&c->g, c->ctr, in + off, len, out + off);
    if (!decrypt) scr_ghash_blocks(c->y, &c->g, out + off, len / SCR_AES_BLOCK);
    c->ct_len += len;
    off += len;
  }
  if (off < n) scr_gcm_bytes(c, decrypt, in + off, n - off, out + off);
}

/* Fewer bytes than a block, or what completes one: through the keystream remainder and the GHASH buffer. */
static void scr_gcm_bytes(ScrGcmCtx *c, bool decrypt, const unsigned char *in, size_t n, unsigned char *out) {
  /* Decryption hashes the input, encryption hashes the output; both are
   * the ciphertext. The input is hashed BEFORE the keystream is applied,
   * so in == out is safe. */
  if (decrypt) scr_ghash_absorb(c, in, n);
  /* The keystream carries across calls: a 5-byte update must not restart
   * the block, or the next update would repeat keystream. */
  size_t off = 0;
  while (off < n) {
    if (c->ksleft == 0) {
      scr_aes256_encrypt_block(&c->g.aes, c->ctr, c->ks);
      scr_ctr_add(c->ctr, 1, 32);
      c->ksleft = SCR_AES_BLOCK;
    }
    const size_t take = c->ksleft < n - off ? c->ksleft : n - off;
    const size_t base = SCR_AES_BLOCK - c->ksleft;
    for (size_t i = 0; i < take; i++) out[off + i] = (unsigned char)(in[off + i] ^ c->ks[base + i]);
    c->ksleft -= take;
    off += take;
  }
  if (!decrypt) scr_ghash_absorb(c, out, n);
  c->ct_len += n;
}

void scr_gcm256_finish(ScrGcmCtx *c, unsigned char tag[SCR_GCM_TAG]) {
  if (!c->in_data) scr_ghash_flush(c); /* aad-only message */
  scr_ghash_flush(c);
  unsigned char lens[SCR_AES_BLOCK];
  scr_store_be64(lens, c->aad_len * 8);
  scr_store_be64(lens + 8, c->ct_len * 8);
  c->y[0] ^= scr_load_be64(lens);
  c->y[1] ^= scr_load_be64(lens + 8);
  scr_ghash_mul(c->y, c->g.hkey);
  unsigned char s[SCR_AES_BLOCK], ej0[SCR_AES_BLOCK];
  scr_store_be64(s, c->y[0]);
  scr_store_be64(s + 8, c->y[1]);
  scr_aes256_encrypt_block(&c->g.aes, c->j0, ej0);
  for (int i = 0; i < SCR_GCM_TAG; i++) tag[i] = (unsigned char)(s[i] ^ ej0[i]);
}

void scr_gcm256_encrypt(const ScrGcm *g, const unsigned char *iv, size_t iv_len,
                        const unsigned char *aad, size_t aad_len,
                        const unsigned char *in, size_t len,
                        unsigned char *out, unsigned char tag[SCR_GCM_TAG]) {
  unsigned char j0[SCR_AES_BLOCK], ctr[SCR_AES_BLOCK];
  scr_gcm_j0(g, iv, iv_len, j0);
  memcpy(ctr, j0, SCR_AES_BLOCK);
  scr_ctr_add(ctr, 1, 32); /* the keystream starts at J0 + 1 */
  if (len > 0) scr_gcm_ctr(g, ctr, in, len, out);
  scr_gcm_tag(g, j0, aad, aad_len, out, len, tag);
}

bool scr_gcm256_decrypt(const ScrGcm *g, const unsigned char *iv, size_t iv_len,
                        const unsigned char *aad, size_t aad_len,
                        const unsigned char *in, size_t len,
                        const unsigned char *tag, size_t tag_len, unsigned char *out) {
  if (tag_len == 0 || tag_len > SCR_GCM_TAG) return false;
  unsigned char j0[SCR_AES_BLOCK], ctr[SCR_AES_BLOCK], want[SCR_GCM_TAG];
  scr_gcm_j0(g, iv, iv_len, j0);
  /* The tag is over the CIPHERTEXT, so it can be checked BEFORE any
   * plaintext exists. Nothing is written to `out` unless it verifies:
   * unauthenticated bytes must never reach the caller. */
  scr_gcm_tag(g, j0, aad, aad_len, in, len, want);
  unsigned char diff = 0;
  for (size_t i = 0; i < tag_len; i++) diff = (unsigned char)(diff | (want[i] ^ tag[i]));
  if (diff != 0) return false;
  memcpy(ctr, j0, SCR_AES_BLOCK);
  scr_ctr_add(ctr, 1, 32);
  if (len > 0) scr_gcm_ctr(g, ctr, in, len, out);
  return true;
}
