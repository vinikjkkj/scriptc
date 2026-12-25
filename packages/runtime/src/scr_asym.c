/* Asymmetric keys: X25519 key agreement and Ed25519 signatures, the pair
 * Node exposes through generateKeyPair/diffieHellman/sign/verify and the
 * KeyObject value that carries them. Compiled only when the program reaches
 * one of those surfaces (cc.ts gates it like scr_regex.c/scr_zlib.c).
 *
 * The primitives come from the vendored Monocypher (see
 * vendor/README.md) — audited, radix-2^51 field arithmetic, no allocations,
 * no secret-dependent branches. This file is only the adapter: scriptc value
 * shapes in, raw 32/64-byte buffers out.
 *
 * Ed25519 here is the SHA-512 flavour (RFC 8032), from Monocypher's optional
 * unit. Monocypher's DEFAULT EdDSA is BLAKE2b-based and would produce
 * signatures Node rejects — the two must never be mixed up. */
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "monocypher.h"
#include "monocypher-ed25519.h"

/* ── KeyObject ────────────────────────────────────────────────────────── */

/* Node's TypeError, raised from the refusals below (defined with the DER
 * framing further down, forward-declared here because the secret-key
 * constructor above it needs the same refusal). */
static void scr_asym_throw(const char *msg);

/* Node's KeyObject for these curves carries exactly one 32-byte scalar (a
 * private seed) or one 32-byte point (a public key), plus which of the two it
 * is and which curve. Everything else Node keeps in one — PEM/DER framing,
 * OIDs — is derived on demand at the export surfaces. */
ScrKeyObject *scr_keyobj_new(int curve, bool is_private, const unsigned char raw[32]) {
  ScrKeyObject *k = malloc(sizeof(ScrKeyObject));
  if (!k) scr_trap("scriptc: out of memory\n");
  scr_keyobj_alloc_note();
  k->rc = 1;
  k->curve = curve;
  k->is_private = is_private;
  memcpy(k->raw, raw, 32);
  k->has_pub = false;
  k->secret = NULL;
  k->secret_len = 0;
  return k;
}

ScrKeyObject *scr_keyobj_retain(ScrKeyObject *k) {
  if (k && k->rc != SIZE_MAX) k->rc++;
  return k;
}

void scr_keyobj_release(ScrKeyObject *k) {
  if (!k || k->rc == SIZE_MAX) return;
  if (--k->rc == 0) {
    crypto_wipe(k->raw, 32);
    if (k->secret) {
      crypto_wipe(k->secret, k->secret_len);
      free(k->secret);
    }
    scr_keyobj_free_note();
    free(k);
  }
}

/* ── createSecretKey: the SYMMETRIC KeyObject ──────────────────────────
 * A copy of the material, wiped on the last release like the asymmetric
 * secret beside it. EVERY length is legal, including zero — Node accepts a
 * zero-length secret key (checked against the oracle; an earlier draft
 * here raised a RangeError for it and the differential caught the
 * invention). HMAC takes any length; the AES ciphers check their own at
 * construction. */
static ScrKeyObject *scr_keyobj_secret_new(const unsigned char *key, size_t len) {
  ScrKeyObject *k = malloc(sizeof(ScrKeyObject));
  if (!k) scr_trap("scriptc: out of memory\n");
  scr_keyobj_alloc_note();
  k->rc = 1;
  k->curve = SCR_KEY_SECRET;
  k->is_private = true; /* Node reports type 'secret'; never a public half. */
  k->has_pub = false;
  memset(k->raw, 0, 32);
  k->secret = NULL;
  if (len > 0) {
    k->secret = malloc(len);
    if (!k->secret) scr_trap("scriptc: out of memory\n");
    memcpy(k->secret, key, len);
  }
  k->secret_len = len;
  return k;
}

ScrKeyObject *scr_key_secret_bytes(const ScrBytes *key) {
  return scr_keyobj_secret_new(key->data, key->len * scr_bytes_elem_size(key->elem));
}

ScrKeyObject *scr_key_secret_str(const ScrStr *key) {
  /* Node's default encoding for a string key is utf8, and ScrStr storage
   * IS utf8 — the bytes are the string's own. */
  return scr_keyobj_secret_new((const unsigned char *)key->data, key->len);
}

/* Which half a KeyObject is. The POINTER cannot answer this: a
 * zero-length secret key is legal and its `secret` is NULL too. */
bool scr_keyobj_is_secret(const ScrKeyObject *k) {
  return k->curve == SCR_KEY_SECRET;
}

const unsigned char *scr_keyobj_secret(const ScrKeyObject *k, size_t *len) {
  *len = k->curve == SCR_KEY_SECRET ? k->secret_len : 0;
  return k->curve == SCR_KEY_SECRET ? k->secret : NULL;
}

double scr_key_secret_size(const ScrKeyObject *k) {
  return k->curve == SCR_KEY_SECRET ? (double)k->secret_len : 0.0;
}

/* createHmac keyed by a KeyObject. It lives HERE, not beside the other
 * Hmac calls in scr_lib.c: it reads ScrKeyObject, and scr_asym.c is the
 * unit cc.ts links exactly when a keyobj value reaches the IR — which is
 * exactly when this call can be emitted. scr_hmac_new_raw comes the other
 * way, out of the always-linked scr_lib.c. Only a SECRET key carries
 * material; an asymmetric one gets Node's TypeError.
 *
 * Its createCipheriv twin does NOT live here: scr_cipher_new_raw comes out
 * of scr_cipher_value.c, which rides the CIPHER gate, and this unit rides
 * the ASYM one — a keyobj-only program would have carried an undefined
 * reference into the link. The bridge is its own two-gate TU
 * (scr_cipher_key.c), the scr_inspect_island.c / scr_zlib_island.c
 * pattern. */
ScrHmac *scr_hmac_new_key(ScrStr *alg, ScrKeyObject *key) {
  if (!scr_keyobj_is_secret(key)) {
    scr_asym_throw("Invalid key object type private, expected secret");
    return NULL;
  }
  size_t len = 0;
  const unsigned char *secret = scr_keyobj_secret(key, &len);
  return scr_hmac_new_raw(alg, secret, len);
}

/* ── DER framing ──────────────────────────────────────────────────────── */

/* The PKCS#8 and SPKI wrappers for these two curves are FIXED-LENGTH: a
 * 16-byte prefix over a 32-byte private seed, a 12-byte prefix over a 32-byte
 * public point. Callers (Node's own createPrivateKey/createPublicKey) accept
 * only these shapes for X25519/Ed25519, so the parse is a prefix check and a
 * tail copy rather than a general DER reader — and a general reader here
 * would be a liability, not a feature. */
static const unsigned char pkcs8_x25519[16] = { 0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
                                                0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20 };
static const unsigned char pkcs8_ed25519[16] = { 0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
                                                 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20 };
static const unsigned char spki_x25519[12] = { 0x30, 0x2a, 0x30, 0x05, 0x06, 0x03,
                                               0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00 };
static const unsigned char spki_ed25519[12] = { 0x30, 0x2a, 0x30, 0x05, 0x06, 0x03,
                                                0x2b, 0x65, 0x70, 0x03, 0x21, 0x00 };

static void scr_asym_throw(const char *msg) {
  scr_throw_error_msg(SCR_ERR_TYPE, msg, strlen(msg));
}

static void scr_asym_throw_code(int kind, const char *msg, const char *code) {
  scr_throw_error_msg_code(kind, msg, strlen(msg), code);
}

/* ── ML-KEM material and DER ──────────────────────────────────────────── */

/* The vendored mlkem-native entry points (scr_mlkem.c, or scr_mlkem_none.c
 * in a program that can never hold an ML-KEM key). */
#define SCR_MLK_DECL(level) \
  int scr_mlk##level##_keypair_derand(uint8_t *pk, uint8_t *sk, const uint8_t *coins); \
  int scr_mlk##level##_enc_derand(uint8_t *ct, uint8_t *ss, const uint8_t *pk, const uint8_t *coins); \
  int scr_mlk##level##_dec(uint8_t *ss, const uint8_t *ct, const uint8_t *sk); \
  int scr_mlk##level##_check_pk(const uint8_t *pk); \
  int scr_mlk##level##_check_sk(const uint8_t *sk);
SCR_MLK_DECL(512)
SCR_MLK_DECL(768)
SCR_MLK_DECL(1024)

#define SCR_MLK_SEED 64
#define SCR_MLK_EK_MAX 1568
#define SCR_MLK_DK_MAX 3168

typedef struct {
  int curve;
  unsigned char oid; /* last arc of 2.16.840.1.101.3.4.4.x */
  size_t ek, dk, ct;
  int (*keypair)(uint8_t *, uint8_t *, const uint8_t *);
  int (*enc)(uint8_t *, uint8_t *, const uint8_t *, const uint8_t *);
  int (*dec)(uint8_t *, const uint8_t *, const uint8_t *);
  int (*check_pk)(const uint8_t *);
  int (*check_sk)(const uint8_t *);
} ScrMlkem;

#define SCR_MLK_ROW(level, curve, oid, ek, dk, ct) \
  { curve, oid, ek, dk, ct, scr_mlk##level##_keypair_derand, scr_mlk##level##_enc_derand, \
    scr_mlk##level##_dec, scr_mlk##level##_check_pk, scr_mlk##level##_check_sk }
static const ScrMlkem scr_mlkems[3] = {
    SCR_MLK_ROW(512, SCR_CURVE_MLKEM512, 1, 800, 1632, 768),
    SCR_MLK_ROW(768, SCR_CURVE_MLKEM768, 2, 1184, 2400, 1088),
    SCR_MLK_ROW(1024, SCR_CURVE_MLKEM1024, 3, 1568, 3168, 1568),
};

static const ScrMlkem *scr_mlkem_of(int curve) {
  if (curve < SCR_CURVE_MLKEM512 || curve > SCR_CURVE_MLKEM1024) return NULL;
  return &scr_mlkems[curve - SCR_CURVE_MLKEM512];
}

/* The decapsulation key inside a private KeyObject's material, and the seed
 * in front of it when there is one. */
static const unsigned char *scr_mlkem_dk(const ScrMlkem *m, const ScrKeyObject *k,
                                         const unsigned char **seed) {
  const bool has_seed = k->secret_len == SCR_MLK_SEED + m->dk;
  if (seed) *seed = has_seed ? k->secret : NULL;
  return k->secret + (has_seed ? SCR_MLK_SEED : 0);
}

/* The encapsulation key of either half: FIPS 203 stores it inside dk, after
 * the 384k-byte secret vector. */
static const unsigned char *scr_mlkem_ek(const ScrMlkem *m, const ScrKeyObject *k) {
  if (!k->is_private) return k->secret;
  return scr_mlkem_dk(m, k, NULL) + (m->ek - 32);
}

static ScrKeyObject *scr_keyobj_long_new(int curve, bool is_private, const unsigned char *data,
                                         size_t len) {
  ScrKeyObject *k = scr_keyobj_secret_new(data, len);
  k->curve = curve;
  k->is_private = is_private;
  return k;
}

/* One DER length, in the shortest form. */
static size_t scr_der_len(unsigned char *out, size_t n) {
  if (n < 0x80) {
    out[0] = (unsigned char)n;
    return 1;
  }
  if (n < 0x100) {
    out[0] = 0x81;
    out[1] = (unsigned char)n;
    return 2;
  }
  out[0] = 0x82;
  out[1] = (unsigned char)(n >> 8);
  out[2] = (unsigned char)n;
  return 3;
}

static size_t scr_der_tl(unsigned char *out, unsigned char tag, size_t n) {
  out[0] = tag;
  return 1 + scr_der_len(out + 1, n);
}

static size_t scr_der_tl_size(size_t n) { return n < 0x80 ? 2 : n < 0x100 ? 3 : 4; }

static size_t scr_mlkem_algid(const ScrMlkem *m, unsigned char *out) {
  static const unsigned char id[13] = { 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48,
                                        0x01, 0x65, 0x03, 0x04, 0x04, 0x00 };
  memcpy(out, id, 13);
  out[12] = m->oid;
  return 13;
}

#define SCR_MLK_DER_MAX (SCR_MLK_DK_MAX + SCR_MLK_SEED + 40)

static size_t scr_mlkem_spki(const ScrMlkem *m, const unsigned char *ek, unsigned char *out) {
  const size_t bits = m->ek + 1;
  size_t n = scr_der_tl(out, 0x30, 13 + scr_der_tl_size(bits) + bits);
  n += scr_mlkem_algid(m, out + n);
  n += scr_der_tl(out + n, 0x03, bits);
  out[n++] = 0;
  memcpy(out + n, ek, m->ek);
  return n + m->ek;
}

/* OpenSSL's PKCS#8: the seed-and-expanded SEQUENCE when the seed is known,
 * the expanded OCTET STRING alone when it is not. */
static size_t scr_mlkem_pkcs8(const ScrMlkem *m, const unsigned char *seed,
                              const unsigned char *dk, unsigned char *out) {
  const size_t dk_tlv = scr_der_tl_size(m->dk) + m->dk;
  const size_t body = seed ? 2 + SCR_MLK_SEED + dk_tlv : 0;
  const size_t choice = seed ? scr_der_tl_size(body) + body : dk_tlv;
  const size_t octets = scr_der_tl_size(choice) + choice;
  size_t n = scr_der_tl(out, 0x30, 3 + 13 + octets);
  out[n++] = 0x02;
  out[n++] = 0x01;
  out[n++] = 0x00;
  n += scr_mlkem_algid(m, out + n);
  n += scr_der_tl(out + n, 0x04, choice);
  if (seed) {
    n += scr_der_tl(out + n, 0x30, body);
    n += scr_der_tl(out + n, 0x04, SCR_MLK_SEED);
    memcpy(out + n, seed, SCR_MLK_SEED);
    n += SCR_MLK_SEED;
  }
  n += scr_der_tl(out + n, 0x04, m->dk);
  memcpy(out + n, dk, m->dk);
  return n + m->dk;
}

static ScrKeyObject *scr_mlkem_from_seed(const ScrMlkem *m, const unsigned char *seed,
                                         const unsigned char *expect_dk) {
  unsigned char ek[SCR_MLK_EK_MAX], mat[SCR_MLK_SEED + SCR_MLK_DK_MAX];
  memcpy(mat, seed, SCR_MLK_SEED);
  ScrKeyObject *k = NULL;
  if (m->keypair(ek, mat + SCR_MLK_SEED, seed) == 0 &&
      (!expect_dk || memcmp(expect_dk, mat + SCR_MLK_SEED, m->dk) == 0))
    k = scr_keyobj_long_new(m->curve, true, mat, SCR_MLK_SEED + m->dk);
  crypto_wipe(mat, sizeof mat);
  return k;
}

/* The three ML-KEM PKCS#8 shapes OpenSSL reads (both, seed only, expanded
 * only), matched by rebuilding the canonical framing and comparing it. NULL
 * when the bytes are not an ML-KEM private key. */
static ScrKeyObject *scr_mlkem_from_pkcs8(const unsigned char *der, size_t len) {
  unsigned char probe[SCR_MLK_DER_MAX];
  for (int i = 0; i < 3; i++) {
    const ScrMlkem *m = &scr_mlkems[i];
    const size_t both = 30 + SCR_MLK_SEED + 4 + m->dk;
    if (len == both) {
      const unsigned char *seed = der + 30, *dk = der + len - m->dk;
      const bool match = scr_mlkem_pkcs8(m, seed, dk, probe) == len && memcmp(probe, der, len) == 0;
      crypto_wipe(probe, len);
      if (match) return scr_mlkem_from_seed(m, seed, dk);
    }
    if (len == 28 + m->dk) {
      const unsigned char *dk = der + len - m->dk;
      const bool match = scr_mlkem_pkcs8(m, NULL, dk, probe) == len && memcmp(probe, der, len) == 0;
      crypto_wipe(probe, len);
      if (match && m->check_sk(dk) == 0)
        return scr_keyobj_long_new(m->curve, true, dk, m->dk);
    }
    if (len == 86) {
      /* [0] IMPLICIT seed */
      unsigned char head[22] = { 0x30, 0x54, 0x02, 0x01, 0x00 };
      scr_mlkem_algid(m, head + 5);
      head[18] = 0x04;
      head[19] = 0x42;
      head[20] = 0x80;
      head[21] = 0x40;
      if (memcmp(der, head, 22) == 0) return scr_mlkem_from_seed(m, der + 22, NULL);
    }
  }
  return NULL;
}

static ScrKeyObject *scr_mlkem_from_spki(const unsigned char *der, size_t len) {
  unsigned char probe[SCR_MLK_DER_MAX];
  for (int i = 0; i < 3; i++) {
    const ScrMlkem *m = &scr_mlkems[i];
    if (len != 22 + m->ek) continue;
    const unsigned char *ek = der + 22;
    if (scr_mlkem_spki(m, ek, probe) == len && memcmp(probe, der, len) == 0 && m->check_pk(ek) == 0)
      return scr_keyobj_long_new(m->curve, false, ek, m->ek);
  }
  return NULL;
}

ScrKeyObject *scr_keyobj_from_pkcs8(const unsigned char *der, size_t len) {
  if (len == 48 && memcmp(der, pkcs8_ed25519, 16) == 0) {
    return scr_keyobj_new(SCR_CURVE_ED25519, true, der + 16);
  }
  if (len == 48 && memcmp(der, pkcs8_x25519, 16) == 0) {
    return scr_keyobj_new(SCR_CURVE_X25519, true, der + 16);
  }
  ScrKeyObject *mlk = scr_mlkem_from_pkcs8(der, len);
  if (mlk) return mlk;
  scr_asym_throw("Invalid PKCS#8 key: only X25519, Ed25519 and ML-KEM private keys are supported");
  return NULL;
}

ScrKeyObject *scr_keyobj_from_spki(const unsigned char *der, size_t len) {
  if (len == 44 && memcmp(der, spki_ed25519, 12) == 0) {
    return scr_keyobj_new(SCR_CURVE_ED25519, false, der + 12);
  }
  if (len == 44 && memcmp(der, spki_x25519, 12) == 0) {
    return scr_keyobj_new(SCR_CURVE_X25519, false, der + 12);
  }
  ScrKeyObject *mlk = scr_mlkem_from_spki(der, len);
  if (mlk) return mlk;
  scr_asym_throw("Invalid SPKI key: only X25519, Ed25519 and ML-KEM public keys are supported");
  return NULL;
}

/* ── the operations ───────────────────────────────────────────────────── */

void scr_asym_keypair(int curve, unsigned char priv[32], unsigned char pub[32]) {
  arc4random_buf(priv, 32);
  if (curve == SCR_CURVE_ED25519) {
    unsigned char sk[64];
    crypto_ed25519_key_pair(sk, pub, priv);
    /* crypto_ed25519_key_pair WIPES the seed it was handed and returns the
     * 64-byte expanded form; Node's jwk `d` is the 32-byte SEED, which is
     * that form's first half. */
    memcpy(priv, sk, 32);
    crypto_wipe(sk, 64);
    return;
  }
  crypto_x25519_public_key(pub, priv);
}

/* The public point of a private key, derived on first need and kept in the
 * object. It is a pure function of `raw`, which never changes after
 * construction. Key objects live on the main thread only (their refcount is
 * not atomic and nothing hands one to the worker pool), so the fill needs no
 * publication order. */
static const unsigned char *scr_asym_private_pub(const ScrKeyObject *key) {
  ScrKeyObject *k = (ScrKeyObject *)key;
  if (k->has_pub) return k->pub;
  if (k->curve == SCR_CURVE_ED25519) {
    unsigned char seed[32], sk[64];
    memcpy(seed, k->raw, 32);
    crypto_ed25519_key_pair(sk, k->pub, seed);
    crypto_wipe(sk, 64);
    crypto_wipe(seed, 32);
  } else {
    crypto_x25519_public_key(k->pub, k->raw);
  }
  k->has_pub = true;
  return k->pub;
}

/* The X25519 shared secret. An all-zero result means the peer sent a
 * low-order point — Node throws for that, so the caller gets false and
 * raises. */
bool scr_asym_dh(unsigned char out[32], const ScrKeyObject *priv, const ScrKeyObject *pub) {
  if (priv->curve != SCR_CURVE_X25519 || pub->curve != SCR_CURVE_X25519) {
    scr_asym_throw("diffieHellman requires two X25519 keys");
    return false;
  }
  if (!priv->is_private || pub->is_private) {
    scr_asym_throw("diffieHellman needs a private key and a public key");
    return false;
  }
  crypto_x25519(out, priv->raw, pub->raw);
  unsigned char acc = 0;
  for (int i = 0; i < 32; i++) acc |= out[i];
  return acc != 0;
}

void scr_asym_sign(unsigned char sig[64], const ScrKeyObject *key, const unsigned char *msg,
                   size_t n) {
  if (key->curve != SCR_CURVE_ED25519 || !key->is_private) {
    scr_asym_throw("sign requires an Ed25519 private key");
    return;
  }
  /* Monocypher signs with the 64-byte secret (seed || public point); the
   * KeyObject holds the 32-byte SEED, which is what Node's jwk `d` carries,
   * beside the public point it keeps once derived. */
  unsigned char sk[64];
  memcpy(sk, key->raw, 32);
  memcpy(sk + 32, scr_asym_private_pub(key), 32);
  crypto_ed25519_sign(sig, sk, msg, n);
  crypto_wipe(sk, 64);
}

bool scr_asym_verify(const unsigned char sig[64], const ScrKeyObject *key,
                     const unsigned char *msg, size_t n) {
  if (key->curve != SCR_CURVE_ED25519 || key->is_private) {
    scr_asym_throw("verify requires an Ed25519 public key");
    return false;
  }
  return crypto_ed25519_check(sig, key->raw, msg, n) == 0;
}

static bool scr_asym_no_jwk(const ScrKeyObject *key) {
  if (!scr_mlkem_of(key->curve)) return false;
  scr_asym_throw_code(SCR_ERR_ERROR, "Unsupported JWK Key Type.", "ERR_CRYPTO_JWK_UNSUPPORTED_KEY_TYPE");
  return true;
}

/* The public point for a private KeyObject — what `export({format:'jwk'}).x`
 * answers, and what createPublicKey(privateKeyObject) derives. */
void scr_asym_public_of(unsigned char pub[32], const ScrKeyObject *key) {
  /* dh/sign/verify already refuse a secret key by curve; these two read
   * `raw` unconditionally, so they need the refusal spelled out. Node
   * raises ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE for the same call. */
  if (key->curve == SCR_KEY_SECRET) {
    scr_asym_throw("Invalid key object type secret, expected private or public");
    return;
  }
  if (scr_asym_no_jwk(key)) return;
  memcpy(pub, key->is_private ? scr_asym_private_pub(key) : key->raw, 32);
}

void scr_asym_raw_of(unsigned char raw[32], const ScrKeyObject *key) {
  if (key->curve == SCR_KEY_SECRET) {
    scr_asym_throw("Invalid key object type secret, expected private or public");
    return;
  }
  if (scr_asym_no_jwk(key)) return;
  memcpy(raw, key->raw, 32);
}

int scr_asym_curve_of(const ScrKeyObject *key) {
  return key->curve;
}

bool scr_asym_is_private(const ScrKeyObject *key) {
  return key->is_private;
}

/* The void* adapters ScrArr/ScrMap element tables call through. */
void *scr_keyobj_retain_v(void *k) { return scr_keyobj_retain((ScrKeyObject *)k); }
void scr_keyobj_release_v(void *k) { scr_keyobj_release((ScrKeyObject *)k); }

/* ── the checked-dynamic KeyObject handle (SCR_DYNH_KEYOBJ) ───────────────
 * A KeyObject crosses into the checked-dynamic tree BY REFERENCE, so the
 * identity a static KeyObject has survives the round trip. Its members are
 * not modeled on the dynamic side: a member call or read throws the loud
 * "not supported yet" ladder naming the member, and a write is the caller's
 * loud fence. Nothing here answers a silent undefined. */
static void scr_keyobj_dynh_unsupported(const char *member) {
  char msg[240];
  const int n = snprintf(msg, sizeof msg, "'KeyObject.%s' on a dynamic value is not supported yet", member);
  scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
}

static ScrDyn *scr_keyobj_dynh_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                      const char *what) {
  (void)h;
  (void)self;
  (void)args;
  (void)argc;
  (void)what;
  scr_keyobj_dynh_unsupported(method);
  return NULL;
}

static ScrDyn *scr_keyobj_dynh_get(void *h, const char *key, size_t key_len) {
  (void)h;
  char name[120];
  const size_t n = key_len < sizeof name - 1 ? key_len : sizeof name - 1;
  memcpy(name, key, n);
  name[n] = '\0';
  scr_keyobj_dynh_unsupported(name);
  return NULL;
}

static bool scr_keyobj_dynh_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h;
  (void)key;
  (void)key_len;
  (void)value;
  return false;
}

static const ScrDynHandleOps scr_keyobj_dynh_ops = {
    "KeyObject", &scr_keyobj_retain_v, &scr_keyobj_release_v, &scr_keyobj_dynh_invoke, &scr_keyobj_dynh_get,
    &scr_keyobj_dynh_set, NULL, NULL,
};

void scr_keyobj_dyn_install(void) { scr_dyn_handle_install(SCR_DYNH_KEYOBJ, &scr_keyobj_dynh_ops); }

/* ------------------------------------------------------------------ */
/* The scriptc-value layer: ScrBytes in, ScrBytes/ScrKeyObject out. All
 * arguments BORROWED, every result +1 (the libCall convention). */

ScrKeyObject *scr_key_from_pkcs8(const ScrBytes *der) {
  return scr_keyobj_from_pkcs8(der->data, der->len);
}

ScrKeyObject *scr_key_from_spki(const ScrBytes *der) {
  return scr_keyobj_from_spki(der->data, der->len);
}

/* Every raw answer in this file is one of Node's Buffers
 * (diffieHellman, sign, the raw key exports) — the flavor is stamped at
 * the ONE allocation they share, error returns included below. */
static ScrBytes *scr_asym_bytes(const unsigned char *src, size_t n) {
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)n);
  memcpy(b->data, src, n);
  return scr_bytes_stamp_buffer(b);
}

ScrBytes *scr_key_dh(const ScrKeyObject *priv, const ScrKeyObject *pub) {
  unsigned char out[32];
  if (!scr_asym_dh(out, priv, pub)) {
    if (!scr_exc_pending()) {
      const char *m = "Unable to compute the shared secret";
      scr_throw_error_msg(SCR_ERR_TYPE, m, strlen(m));
    }
    return scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
  }
  return scr_asym_bytes(out, 32);
}

ScrBytes *scr_key_sign(const ScrBytes *msg, const ScrKeyObject *key) {
  unsigned char sig[64];
  scr_asym_sign(sig, key, msg->data, msg->len);
  if (scr_exc_pending()) return scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
  return scr_asym_bytes(sig, 64);
}

bool scr_key_verify(const ScrBytes *msg, const ScrKeyObject *key, const ScrBytes *sig) {
  if (sig->len != 64) return false;
  return scr_asym_verify(sig->data, key, msg->data, msg->len);
}

ScrBytes *scr_key_pub_raw(const ScrKeyObject *key) {
  unsigned char pub[32] = {0};
  scr_asym_public_of(pub, key);
  return scr_asym_bytes(pub, 32);
}

ScrBytes *scr_key_raw(const ScrKeyObject *key) {
  unsigned char raw[32] = {0};
  scr_asym_raw_of(raw, key);
  return scr_asym_bytes(raw, 32);
}

/* generateKeyPair's two halves come from one draw: the caller asks for the
 * private side first and the public side second, both off the same fresh
 * scalar, so the pair is generated ONCE and cached.
 *
 * The invariant this rests on: the two calls are the two FIELDS of a single
 * record literal, emitted back to back with no suspension point between them
 * (an await can only appear at a statement boundary, and neither call awaits).
 * Nothing else can draw a pair in between, so the public half always belongs
 * to the private half beside it. A lowering that ever split them across a
 * possible suspension would have to thread the private key through instead. */
static int scr_key_gen_curve = -1;
static unsigned char scr_key_gen_priv[32];
static unsigned char scr_key_gen_pub[32];

/* The ML-KEM pair of the last draw: seed || dk, the ek inside dk. */
static unsigned char scr_key_gen_mlk[SCR_MLK_SEED + SCR_MLK_DK_MAX];

static ScrKeyObject *scr_mlkem_gen(const ScrMlkem *m, bool want_private) {
  if (want_private || scr_key_gen_curve != m->curve) {
    unsigned char ek[SCR_MLK_EK_MAX];
    arc4random_buf(scr_key_gen_mlk, SCR_MLK_SEED);
    if (m->keypair(ek, scr_key_gen_mlk + SCR_MLK_SEED, scr_key_gen_mlk) != 0)
      scr_trap("scriptc: ML-KEM key generation failed\n");
    scr_key_gen_curve = m->curve;
  }
  if (want_private)
    return scr_keyobj_long_new(m->curve, true, scr_key_gen_mlk, SCR_MLK_SEED + m->dk);
  ScrKeyObject *pub =
      scr_keyobj_long_new(m->curve, false, scr_key_gen_mlk + SCR_MLK_SEED + (m->ek - 32), m->ek);
  /* The public half is taken last: nothing of the pair stays behind. */
  crypto_wipe(scr_key_gen_mlk, sizeof scr_key_gen_mlk);
  scr_key_gen_curve = -1;
  return pub;
}

ScrKeyObject *scr_key_gen(double curve, bool want_private) {
  int c = (int)curve;
  const ScrMlkem *m = scr_mlkem_of(c);
  if (m) return scr_mlkem_gen(m, want_private);
  if (want_private || scr_key_gen_curve != c) {
    scr_asym_keypair(c, scr_key_gen_priv, scr_key_gen_pub);
    scr_key_gen_curve = c;
  }
  ScrKeyObject *k = scr_keyobj_new(c, want_private,
                                   want_private ? scr_key_gen_priv : scr_key_gen_pub);
  if (want_private) {
    /* The draw above computed it; nothing derives it again. */
    memcpy(k->pub, scr_key_gen_pub, 32);
    k->has_pub = true;
  }
  return k;
}

/* The JWK halves. Node renders both as base64url WITHOUT padding, which is
 * exactly what scr_bytes_to_str's "base64url" produces. `d` is the 32-byte
 * seed and only exists on a private key; the caller picks between this and
 * undefined with scr_key_is_priv. */
ScrStr *scr_key_jwk_x(const ScrKeyObject *key) {
  unsigned char pub[32] = {0};
  scr_asym_public_of(pub, key);
  ScrBytes *b = scr_asym_bytes(pub, 32);
  ScrStr *enc = scr_str_new("base64url", 9);
  ScrStr *s = scr_bytes_to_str(b, enc);
  scr_str_release(enc);
  scr_bytes_release(b);
  return s;
}

ScrStr *scr_key_jwk_d(const ScrKeyObject *key) {
  if (key->curve == SCR_KEY_SECRET) {
    scr_asym_throw("Invalid key object type secret, expected private or public");
    return NULL;
  }
  if (scr_asym_no_jwk(key)) return NULL;
  ScrBytes *b = scr_asym_bytes(key->raw, 32);
  ScrStr *enc = scr_str_new("base64url", 9);
  ScrStr *s = scr_bytes_to_str(b, enc);
  scr_str_release(enc);
  scr_bytes_release(b);
  return s;
}

bool scr_key_is_priv(const ScrKeyObject *key) { return key->is_private; }

ScrStr *scr_key_crv(const ScrKeyObject *key) {
  if (key->curve == SCR_KEY_SECRET) {
    /* A secret key has no curve; Node's jwk export answers kty 'oct'. The
     * jwk surface refuses it above, so reaching here would be a bug. */
    scr_asym_throw("Invalid key object type secret, expected private or public");
    return NULL;
  }
  if (scr_asym_no_jwk(key)) return NULL;
  return key->curve == SCR_CURVE_ED25519 ? scr_str_new("Ed25519", 7) : scr_str_new("X25519", 6);
}

/* The promisified twins. All three are microseconds of work done here, on
 * the main thread (the keygen cache below is main-thread state and the rest
 * is cheaper than a hand-off); the promise they return is pending and takes
 * the outcome from the worker pool's poll station, which is when Node
 * settles it. */
ScrPromise *scr_key_sign_async(const ScrBytes *msg, const ScrKeyObject *key) {
  ScrBytes *sig = scr_key_sign(msg, key);
  return scr_promise_settle_later(scr_promise_settled_ref(sig, &scr_bytes_retain_v, &scr_bytes_release_v, NULL));
}

ScrPromise *scr_key_verify_async(const ScrBytes *msg, const ScrKeyObject *key,
                                 const ScrBytes *sig) {
  return scr_promise_settle_later(scr_promise_settled_bool(scr_key_verify(msg, key, sig)));
}

ScrPromise *scr_key_gen_async(double curve, bool want_private) {
  ScrKeyObject *k = scr_key_gen(curve, want_private);
  return scr_promise_settle_later(scr_promise_settled_ref(k, &scr_keyobj_retain_v, &scr_keyobj_release_v, NULL));
}

double scr_key_curve_named(const ScrStr *name) {
  static const char *const names[6] = { "x25519", "ed25519", NULL, "ml-kem-512", "ml-kem-768", "ml-kem-1024" };
  for (int c = 0; c < 6; c++)
    if (names[c] && strlen(names[c]) == name->len && memcmp(names[c], name->data, name->len) == 0)
      return c;
  scr_asym_throw_code(SCR_ERR_TYPE, "The argument 'type' must be a supported key type", "ERR_INVALID_ARG_VALUE");
  return SCR_CURVE_X25519;
}

ScrBytes *scr_key_export_der(const ScrKeyObject *key, bool spki) {
  if (key->curve == SCR_KEY_SECRET || spki == key->is_private) {
    scr_asym_throw_code(SCR_ERR_TYPE,
                        spki ? "The property 'options.type' is invalid. Received 'spki'"
                             : "The property 'options.type' is invalid. Received 'pkcs8'",
                        "ERR_INVALID_ARG_VALUE");
    return scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
  }
  unsigned char der[SCR_MLK_DER_MAX];
  size_t n;
  const ScrMlkem *m = scr_mlkem_of(key->curve);
  if (m) {
    if (spki) {
      n = scr_mlkem_spki(m, key->secret, der);
    } else {
      const unsigned char *seed, *dk = scr_mlkem_dk(m, key, &seed);
      n = scr_mlkem_pkcs8(m, seed, dk, der);
    }
  } else {
    const bool ed = key->curve == SCR_CURVE_ED25519;
    const size_t p = spki ? 12 : 16;
    memcpy(der, spki ? (ed ? spki_ed25519 : spki_x25519) : (ed ? pkcs8_ed25519 : pkcs8_x25519), p);
    memcpy(der + p, key->raw, 32);
    n = p + 32;
  }
  ScrBytes *out = scr_asym_bytes(der, n);
  crypto_wipe(der, n);
  return out;
}

/* RFC 9180 labeled HMAC-SHA256 for DHKEM(X25519, HKDF-SHA256), which is what
 * encapsulate/decapsulate mean for an X25519 key. */
static void scr_hpke_hmac(const unsigned char *key, size_t key_len, const char *label,
                          const unsigned char *data, size_t data_len, bool expand,
                          unsigned char out[32]) {
  unsigned char msg[128];
  size_t n = 0;
  if (expand) {
    msg[n++] = 0;
    msg[n++] = 32;
  }
  memcpy(msg + n, "HPKE-v1KEM\x00\x20", 12);
  n += 12;
  memcpy(msg + n, label, strlen(label));
  n += strlen(label);
  memcpy(msg + n, data, data_len);
  n += data_len;
  if (expand) msg[n++] = 1;
  ScrStr *alg = scr_str_new("sha256", 6);
  ScrHmac *h = scr_hmac_new_raw(alg, key, key_len);
  scr_str_release(alg);
  ScrBytes *in = scr_asym_bytes(msg, n);
  scr_hmac_release(scr_hmac_update_bytes(h, in));
  scr_bytes_release(in);
  ScrBytes *d = scr_hmac_digest_raw_buf(h);
  scr_hmac_release(h);
  memcpy(out, d->data, 32);
  scr_bytes_release(d);
  crypto_wipe(msg, sizeof msg);
}

static void scr_dhkem_secret(const unsigned char dh[32], const unsigned char enc[32],
                             const unsigned char pk_r[32], unsigned char out[32]) {
  unsigned char prk[32], context[64];
  scr_hpke_hmac(NULL, 0, "eae_prk", dh, 32, false, prk);
  memcpy(context, enc, 32);
  memcpy(context + 32, pk_r, 32);
  scr_hpke_hmac(prk, 32, "shared_secret", context, 64, true, out);
  crypto_wipe(prk, sizeof prk);
}

static unsigned char scr_key_encap_ct[SCR_MLK_EK_MAX];
static size_t scr_key_encap_ct_len;

ScrBytes *scr_key_encap(const ScrKeyObject *key, bool want_ciphertext) {
  if (want_ciphertext) return scr_asym_bytes(scr_key_encap_ct, scr_key_encap_ct_len);
  unsigned char ss[32] = {0};
  scr_key_encap_ct_len = 0;
  const ScrMlkem *m = scr_mlkem_of(key->curve);
  if (m) {
    unsigned char coins[32];
    arc4random_buf(coins, 32);
    if (m->enc(scr_key_encap_ct, ss, scr_mlkem_ek(m, key), coins) != 0)
      scr_asym_throw_code(SCR_ERR_ERROR, "Failed to perform encapsulation", "ERR_CRYPTO_OPERATION_FAILED");
    else
      scr_key_encap_ct_len = m->ct;
    crypto_wipe(coins, 32);
  } else if (key->curve == SCR_CURVE_X25519) {
    unsigned char pk_r[32], eph[32], enc[32], dh[32];
    if (key->is_private) crypto_x25519_public_key(pk_r, key->raw);
    else memcpy(pk_r, key->raw, 32);
    arc4random_buf(eph, 32);
    crypto_x25519_public_key(enc, eph);
    crypto_x25519(dh, eph, pk_r);
    scr_dhkem_secret(dh, enc, pk_r, ss);
    memcpy(scr_key_encap_ct, enc, 32);
    scr_key_encap_ct_len = 32;
    crypto_wipe(eph, 32);
    crypto_wipe(dh, 32);
  } else {
    scr_asym_throw_code(SCR_ERR_ERROR, "Failed to perform encapsulation", "ERR_CRYPTO_OPERATION_FAILED");
  }
  ScrBytes *out = scr_asym_bytes(ss, 32);
  crypto_wipe(ss, 32);
  return out;
}

ScrBytes *scr_key_decap(const ScrKeyObject *key, const ScrBytes *ciphertext) {
  if (!key->is_private || key->curve == SCR_KEY_SECRET) {
    scr_asym_throw_code(SCR_ERR_TYPE,
                        key->curve == SCR_KEY_SECRET ? "Invalid key object type secret, expected private."
                                                     : "Invalid key object type public, expected private.",
                        "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE");
    return scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
  }
  const size_t len = ciphertext->len * scr_bytes_elem_size(ciphertext->elem);
  unsigned char ss[32] = {0};
  const ScrMlkem *m = scr_mlkem_of(key->curve);
  if (m && len == m->ct && m->dec(ss, ciphertext->data, scr_mlkem_dk(m, key, NULL)) == 0) {
    ScrBytes *out = scr_asym_bytes(ss, 32);
    crypto_wipe(ss, 32);
    return out;
  }
  if (key->curve == SCR_CURVE_X25519 && len == 32) {
    unsigned char pk_r[32], dh[32];
    crypto_x25519_public_key(pk_r, key->raw);
    crypto_x25519(dh, key->raw, ciphertext->data);
    scr_dhkem_secret(dh, ciphertext->data, pk_r, ss);
    crypto_wipe(dh, 32);
    ScrBytes *out = scr_asym_bytes(ss, 32);
    crypto_wipe(ss, 32);
    return out;
  }
  scr_asym_throw_code(SCR_ERR_ERROR, "Failed to perform decapsulation", "ERR_CRYPTO_OPERATION_FAILED");
  return scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
}
