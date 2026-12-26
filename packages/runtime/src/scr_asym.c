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

#include <limits.h>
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

/* The three ML-KEM private key shapes OpenSSL reads (both, expanded only,
 * seed only), as the contents of the PKCS#8 OCTET STRING: the framing is the
 * canonical one, matched by rebuilding it. NULL when this is not a key;
 * `*shaped` says whether it at least has one of the shapes. */
static ScrKeyObject *scr_mlkem_from_private(const ScrMlkem *m, const unsigned char *in, size_t len,
                                            bool *shaped) {
  unsigned char probe[SCR_MLK_DER_MAX];
  *shaped = false;
  const size_t dk_tlv = scr_der_tl_size(m->dk) + m->dk;
  const size_t body = 2 + SCR_MLK_SEED + dk_tlv;
  if (len == scr_der_tl_size(body) + body || len == dk_tlv) {
    const bool both = len != dk_tlv;
    const unsigned char *dk = in + len - m->dk;
    const unsigned char *seed = both ? in + scr_der_tl_size(body) + 2 : NULL;
    const size_t n = scr_mlkem_pkcs8(m, seed, dk, probe);
    const bool match = memcmp(probe + n - len, in, len) == 0;
    crypto_wipe(probe, n);
    if (!match) return NULL;
    *shaped = true;
    if (both) return scr_mlkem_from_seed(m, seed, dk);
    return m->check_sk(dk) == 0 ? scr_keyobj_long_new(m->curve, true, dk, m->dk) : NULL;
  }
  /* [0] IMPLICIT seed */
  if (len == 2 + SCR_MLK_SEED && in[0] == 0x80 && in[1] == SCR_MLK_SEED) {
    *shaped = true;
    return scr_mlkem_from_seed(m, in + 2, NULL);
  }
  return NULL;
}

/* ── what Node says about DER that is not a key ──────────────────────────
 * createPrivateKey/createPublicKey report OpenSSL's own error queue: the
 * ASN.1 decoder names where the bytes stop being the structure it expects, and
 * the key decoder what it found inside one that is well formed. So the two
 * structures are read the way OpenSSL 3.5 reads them (ASN1_get_object,
 * asn1_item_embed_d2i and its templates, asn1_d2i_read_bio), raising what it
 * raises in the order it raises it; the texts were read from Node v24.15.0. */
enum {
  SCR_DE_NESTED, SCR_DE_TAG, SCR_DE_FIELD, SCR_DE_BADHDR, SCR_DE_HDRLONG, SCR_DE_TOOLONG, SCR_DE_SHORT,
  SCR_DE_SMALL, SCR_DE_AUX, SCR_DE_SEQLEN, SCR_DE_NOTCONS, SCR_DE_UNEXPEOC, SCR_DE_EOC, SCR_DE_OBJENC,
  SCR_DE_PADDING, SCR_DE_ZEROLEN, SCR_DE_BOOLLEN, SCR_DE_NULLLEN, SCR_DE_STRSHORT, SCR_DE_BITSLEFT,
  SCR_DE_NOTPRIM, SCR_DE_STRNEST, SCR_DE_EC, SCR_DE_PRIVALG, SCR_DE_ALG, SCR_DE_DECODER, SCR_DE_PROVKEY,
  SCR_DE_DECODE, SCR_DE_ANYPRIM
};

#define SCR_DE_ASN1(hex, what) "error:" hex ":asn1 encoding routines::" what
static const struct { const char *text, *code; } scr_der_errors[] = {
    { SCR_DE_ASN1("0688010A", "nested asn1 error"), "ERR_OSSL_ASN1_NESTED_ASN1_ERROR" },
    { SCR_DE_ASN1("068000A8", "wrong tag"), "ERR_OSSL_ASN1_WRONG_TAG" },
    { SCR_DE_ASN1("06800079", "field missing"), "ERR_OSSL_ASN1_FIELD_MISSING" },
    { SCR_DE_ASN1("06800066", "bad object header"), "ERR_OSSL_ASN1_BAD_OBJECT_HEADER" },
    { SCR_DE_ASN1("0680007B", "header too long"), "ERR_OSSL_ASN1_HEADER_TOO_LONG" },
    { SCR_DE_ASN1("0680009B", "too long"), "ERR_OSSL_ASN1_TOO_LONG" },
    { SCR_DE_ASN1("0680008E", "not enough data"), "ERR_OSSL_ASN1_NOT_ENOUGH_DATA" },
    { SCR_DE_ASN1("068000E0", "too small"), "ERR_OSSL_ASN1_TOO_SMALL" },
    { SCR_DE_ASN1("06800064", "aux error"), "ERR_OSSL_ASN1_AUX_ERROR" },
    { SCR_DE_ASN1("06800094", "sequence length mismatch"), "ERR_OSSL_ASN1_SEQUENCE_LENGTH_MISMATCH" },
    { SCR_DE_ASN1("06800095", "sequence not constructed"), "ERR_OSSL_ASN1_SEQUENCE_NOT_CONSTRUCTED" },
    { SCR_DE_ASN1("0680009F", "unexpected eoc"), "ERR_OSSL_ASN1_UNEXPECTED_EOC" },
    { SCR_DE_ASN1("06800089", "missing eoc"), "ERR_OSSL_ASN1_MISSING_EOC" },
    { SCR_DE_ASN1("068000D8", "invalid object encoding"), "ERR_OSSL_ASN1_INVALID_OBJECT_ENCODING" },
    { SCR_DE_ASN1("068000DD", "illegal padding"), "ERR_OSSL_ASN1_ILLEGAL_PADDING" },
    { SCR_DE_ASN1("068000DE", "illegal zero content"), "ERR_OSSL_ASN1_ILLEGAL_ZERO_CONTENT" },
    { SCR_DE_ASN1("0680006A", "boolean is wrong length"), "ERR_OSSL_ASN1_BOOLEAN_IS_WRONG_LENGTH" },
    { SCR_DE_ASN1("06800090", "null is wrong length"), "ERR_OSSL_ASN1_NULL_IS_WRONG_LENGTH" },
    { SCR_DE_ASN1("06800098", "string too short"), "ERR_OSSL_ASN1_STRING_TOO_SHORT" },
    { SCR_DE_ASN1("068000DC", "invalid bit string bits left"), "ERR_OSSL_ASN1_INVALID_BIT_STRING_BITS_LEFT" },
    { SCR_DE_ASN1("068000C3", "type not primitive"), "ERR_OSSL_ASN1_TYPE_NOT_PRIMITIVE" },
    { SCR_DE_ASN1("068000C5", "nested asn1 string"), "ERR_OSSL_ASN1_NESTED_ASN1_STRING" },
    { "error:08000066:elliptic curve routines::invalid encoding", "ERR_OSSL_EC_INVALID_ENCODING" },
    { "error:03000076:digital envelope routines::unsupported private key algorithm", NULL },
    { "error:0300009C:digital envelope routines::unsupported algorithm", NULL },
    { "error:1E08010C:DECODER routines::unsupported", "ERR_OSSL_UNSUPPORTED" },
    { "error:1C80009E:Provider routines::invalid key", "ERR_OSSL_INVALID_KEY" },
    { "error:03000072:digital envelope routines::decode error", NULL },
    { SCR_DE_ASN1("0680009C", "type not constructed"), "ERR_OSSL_ASN1_TYPE_NOT_CONSTRUCTED" },
};

/* The queue, oldest first; OpenSSL's holds sixteen. */
typedef struct {
  unsigned char at[16];
  int n;
} ScrDerStack;

static void scr_der_push(ScrDerStack *s, int e) {
  if (s->n < (int)sizeof s->at) s->at[s->n++] = (unsigned char)e;
}

static int scr_der_fail(ScrDerStack *s, int e) {
  scr_der_push(s, e);
  return 0;
}

static void scr_der_prop(ScrError *e, const char *key, ScrDyn *value) {
  ScrStr *k = scr_str_new(key, strlen(key));
  scr_error_prop_set(e, k, value);
  scr_dyn_release(value);
  scr_str_release(k);
}

static ScrDyn *scr_der_str(const char *p, size_t n) {
  ScrStr *s = scr_str_new(p, n);
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

/* opensslErrorStack lists the queue newest first. A private key's failure is
 * named by the OLDEST entry, which also gives the error its `library`,
 * `reason` and `code`; a public key's carries one fixed message and the stack
 * alone. With no entry there is no property at all. */
static void scr_der_throw(const char *message, const ScrDerStack *s, bool named) {
  const char *first = s->n ? scr_der_errors[s->at[0]].text : NULL;
  if (named && first) message = first;
  ScrStr *m = scr_str_new(message, strlen(message));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  if (s->n) {
    ScrDyn *arr = scr_dyn_new_arr();
    for (int i = s->n - 1; i >= 0; i--) {
      const char *t = scr_der_errors[s->at[i]].text;
      scr_dyn_arr_push(arr, scr_der_str(t, strlen(t)));
    }
    scr_der_prop(e, "opensslErrorStack", arr);
  }
  if (named && first) {
    const char *lib = strchr(strchr(first, ':') + 1, ':') + 1;
    const char *sep = strstr(lib, "::");
    scr_der_prop(e, "library", scr_der_str(lib, (size_t)(sep - lib)));
    scr_der_prop(e, "reason", scr_der_str(sep + 2, strlen(sep + 2)));
    scr_error_set_code(e, scr_der_errors[s->at[0]].code);
    scr_error_mark_own(e, 1); /* listed after the three above, as Node creates it */
  }
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}

typedef struct {
  const unsigned char *body;
  size_t len; /* of the contents; an indefinite length takes the rest */
  unsigned long tag;
  int cls;
  bool cons, inf;
} ScrDer;

/* ASN1_get_object: false with `*why` filled. */
static bool scr_der_object(const unsigned char *p, size_t avail, ScrDer *h, int *why) {
  const unsigned char *q = p;
  size_t max = avail;
  if (max == 0) {
    *why = SCR_DE_SMALL;
    return false;
  }
  *why = SCR_DE_HDRLONG;
  h->cls = *q & 0xc0;
  h->cons = (*q & 0x20) != 0;
  unsigned long tag = *q & 0x1f;
  if (tag == 0x1f) {
    q++;
    if (--max == 0) return false;
    tag = 0;
    while (*q & 0x80) {
      tag = (tag << 7) | (*q++ & 0x7f);
      if (--max == 0 || tag > (0x7fffffffUL >> 7)) return false;
    }
    tag = (tag << 7) | (*q++ & 0x7f);
  } else {
    q++;
  }
  if (--max == 0) return false;
  h->tag = tag;
  unsigned long len = 0;
  h->inf = *q == 0x80;
  if (h->inf) {
    q++;
    if (!h->cons) return false;
  } else if (*q & 0x80) {
    size_t n = *q++ & 0x7f;
    if (max - 1 < n + 1) return false; /* OpenSSL wants one byte past the length */
    for (; n > 0 && *q == 0; n--) q++;
    if (n > sizeof(long)) return false; /* 4 bytes on Windows, as there */
    for (; n > 0; n--) len = (len << 8) | *q++;
    if (len > (unsigned long)LONG_MAX) return false;
  } else {
    len = *q++;
  }
  h->body = q;
  h->len = h->inf ? avail - (size_t)(q - p) : (size_t)len;
  if (!h->inf && len > avail - (size_t)(q - p)) {
    *why = SCR_DE_TOOLONG;
    return false;
  }
  return true;
}

/* asn1_check_tlen: 1 read, 0 failed, -1 an optional member that is not here.
 * `tag` < 0 takes any. */
static int scr_der_tlen(ScrDerStack *s, const unsigned char *p, size_t avail, long tag, int cls, bool opt,
                        ScrDer *h) {
  int why;
  if (!scr_der_object(p, avail, h, &why)) {
    scr_der_push(s, why);
    return scr_der_fail(s, SCR_DE_BADHDR);
  }
  if (tag >= 0 && (h->tag != (unsigned long)tag || h->cls != cls)) {
    if (opt) return -1;
    return scr_der_fail(s, SCR_DE_TAG);
  }
  return 1;
}

static bool scr_der_eoc(const unsigned char **p, size_t len) {
  if (len < 2 || (*p)[0] != 0 || (*p)[1] != 0) return false;
  *p += 2;
  return true;
}

/* The pieces of a constructed string (asn1_collect). */
static int scr_der_collect(ScrDerStack *s, const unsigned char **pp, size_t len, bool inf, int depth,
                           unsigned char *out, size_t *n) {
  const unsigned char *p = *pp;
  while (len > 0) {
    const unsigned char *q = p;
    if (scr_der_eoc(&p, len)) {
      if (!inf) return scr_der_fail(s, SCR_DE_UNEXPEOC);
      inf = false;
      break;
    }
    ScrDer h;
    if (scr_der_tlen(s, p, len, -1, 0, false, &h) != 1) return scr_der_fail(s, SCR_DE_NESTED);
    p = h.body;
    if (h.cons) {
      if (depth >= 5) return scr_der_fail(s, SCR_DE_STRNEST);
      if (!scr_der_collect(s, &p, h.len, h.inf, depth + 1, out, n)) return 0;
    } else {
      memcpy(out + *n, p, h.len);
      *n += h.len;
      p += h.len;
    }
    len -= (size_t)(p - q);
  }
  if (inf) return scr_der_fail(s, SCR_DE_EOC);
  *pp = p;
  return 1;
}

/* A value's contents; a constructed string's live in `owned`. */
typedef struct {
  const unsigned char *at;
  size_t len;
  unsigned char *owned;
} ScrDerVal;

enum { SCR_DT_ANY = -4, SCR_DT_BOOL = 1, SCR_DT_INT = 2, SCR_DT_BITS = 3, SCR_DT_OCTETS = 4, SCR_DT_NULL = 5,
       SCR_DT_OID = 6, SCR_DT_SEQ = 16, SCR_DT_SET = 17 };

/* asn1_d2i_ex_primitive under its item: 1, 0, or -1 (optional, absent). */
static int scr_der_prim(ScrDerStack *s, const unsigned char **pp, size_t len, long tag, int cls, bool opt,
                        long type, ScrDerVal *v) {
  const unsigned char *p = *pp;
  ScrDer h;
  if (len == 0) return scr_der_fail(s, SCR_DE_SMALL);
  if (type == SCR_DT_ANY) {
    if (scr_der_tlen(s, p, len, -1, 0, false, &h) != 1) return scr_der_fail(s, SCR_DE_NESTED);
    type = h.cls == 0 ? (long)h.tag : -3;
  } else {
    const int r = scr_der_tlen(s, p, len, tag < 0 ? type : tag, cls, opt, &h);
    if (r == 0) return scr_der_fail(s, SCR_DE_NESTED);
    if (r < 0) return -1;
  }
  p = h.body;
  if ((type == SCR_DT_SEQ || type == SCR_DT_SET) && !h.cons) return scr_der_fail(s, SCR_DE_ANYPRIM);
  if (type == SCR_DT_SEQ || type == SCR_DT_SET || type == -3) {
    if (h.inf) { /* asn1_find_end */
      size_t open = 1, left = h.len;
      while (left > 0) {
        const unsigned char *q = p;
        if (scr_der_eoc(&p, left)) {
          if (--open == 0) break;
        } else {
          ScrDer in;
          if (scr_der_tlen(s, p, left, -1, 0, false, &in) != 1) return scr_der_fail(s, SCR_DE_NESTED);
          p = in.body;
          if (in.inf) open++;
          else p += in.len;
        }
        left -= (size_t)(p - q);
      }
      if (open) return scr_der_fail(s, SCR_DE_EOC);
    } else {
      p += h.len;
    }
    v->at = h.body;
    v->len = (size_t)(p - h.body);
    *pp = p;
    return 1;
  }
  if (h.cons) {
    if (type == SCR_DT_NULL || type == SCR_DT_BOOL || type == SCR_DT_OID || type == SCR_DT_INT || type == 10)
      return scr_der_fail(s, SCR_DE_NOTPRIM);
    free(v->owned);
    v->owned = malloc(h.len ? h.len : 1);
    if (!v->owned) scr_trap("scriptc: out of memory\n");
    size_t n = 0;
    if (!scr_der_collect(s, &p, h.len, h.inf, 0, v->owned, &n)) return 0;
    v->at = v->owned;
    v->len = n;
  } else {
    v->at = h.body;
    v->len = h.len;
    p += h.len;
  }
  const unsigned char *c = v->at;
  const size_t n = v->len;
  if (type == SCR_DT_OID) {
    if (n == 0 || (c[n - 1] & 0x80)) return scr_der_fail(s, SCR_DE_OBJENC);
    for (size_t i = 0; i < n; i++)
      if (c[i] == 0x80 && (i == 0 || !(c[i - 1] & 0x80))) return scr_der_fail(s, SCR_DE_OBJENC);
  } else if (type == SCR_DT_INT || type == 10) {
    if (n == 0) return scr_der_fail(s, SCR_DE_ZEROLEN);
    if (n > 1 && (c[0] == 0 || c[0] == 0xff)) {
      bool pad = c[0] == 0;
      for (size_t i = 1; !pad && i < n; i++) pad = c[i] != 0;
      if (pad && (c[0] & 0x80) == (c[1] & 0x80)) return scr_der_fail(s, SCR_DE_PADDING);
    }
  } else if (type == SCR_DT_BOOL && n != 1) {
    return scr_der_fail(s, SCR_DE_BOOLLEN);
  } else if (type == SCR_DT_NULL && n != 0) {
    return scr_der_fail(s, SCR_DE_NULLLEN);
  } else if (type == SCR_DT_BITS) {
    if (n == 0) return scr_der_fail(s, SCR_DE_STRSHORT);
    if (c[0] > 7) return scr_der_fail(s, SCR_DE_BITSLEFT);
  }
  *pp = p;
  return 1;
}

/* The members of the structures, as their templates name them. */
enum { SCR_DF_VERSION, SCR_DF_ALGOR, SCR_DF_KEY, SCR_DF_ATTRS, SCR_DF_KPUB, SCR_DF_BITS, SCR_DF_OID,
       SCR_DF_PARAM, SCR_DF_ATTR_OID, SCR_DF_ATTR_SET };

typedef struct {
  ScrDerVal version, oid, key, bits, param, other;
  bool params, kpub;
} ScrDerKey;

static int scr_der_seq(ScrDerStack *s, const unsigned char **pp, size_t len, const unsigned char *fields,
                       int count, ScrDerKey *k);

/* One template: 1, 0, or -1 (optional, absent). */
static int scr_der_member(ScrDerStack *s, const unsigned char **pp, size_t len, int field, bool opt,
                          ScrDerKey *k) {
  static const unsigned char algor[2] = { SCR_DF_OID, SCR_DF_PARAM };
  static const unsigned char attr[2] = { SCR_DF_ATTR_OID, SCR_DF_ATTR_SET };
  int r = 0;
  switch (field) {
  case SCR_DF_VERSION: r = scr_der_prim(s, pp, len, -1, 0, opt, SCR_DT_INT, &k->version); break;
  case SCR_DF_ALGOR: r = scr_der_seq(s, pp, len, algor, 2, k); break;
  case SCR_DF_KEY: r = scr_der_prim(s, pp, len, -1, 0, opt, SCR_DT_OCTETS, &k->key); break;
  case SCR_DF_OID: r = scr_der_prim(s, pp, len, -1, 0, opt, SCR_DT_OID, &k->oid); break;
  case SCR_DF_ATTR_OID: r = scr_der_prim(s, pp, len, -1, 0, opt, SCR_DT_OID, &k->other); break;
  case SCR_DF_BITS: r = scr_der_prim(s, pp, len, -1, 0, opt, SCR_DT_BITS, &k->bits); break;
  case SCR_DF_KPUB:
    r = scr_der_prim(s, pp, len, 1, 0x80, opt, SCR_DT_BITS, &k->other);
    if (r == 1) k->kpub = true;
    break;
  case SCR_DF_PARAM:
    k->params = true;
    r = scr_der_prim(s, pp, len, -1, 0, false, SCR_DT_ANY, &k->param);
    break;
  default: { /* a SET OF: the attributes [0], or one attribute's values */
    const bool attrs = field == SCR_DF_ATTRS;
    const unsigned char *p = *pp;
    ScrDer h;
    const int t = scr_der_tlen(s, p, len, attrs ? 0 : SCR_DT_SET, attrs ? 0x80 : 0, opt, &h);
    if (t == 0) return scr_der_fail(s, SCR_DE_NESTED);
    if (t < 0) return -1;
    p = h.body;
    size_t left = h.len;
    bool inf = h.inf;
    while (left > 0) {
      const unsigned char *q = p;
      if (scr_der_eoc(&p, left)) {
        if (!inf) return scr_der_fail(s, SCR_DE_UNEXPEOC);
        inf = false;
        break;
      }
      const int item = attrs ? scr_der_seq(s, &p, left, attr, 2, k)
                             : scr_der_prim(s, &p, left, -1, 0, false, SCR_DT_ANY, &k->other);
      if (item != 1) return scr_der_fail(s, SCR_DE_NESTED);
      left -= (size_t)(p - q);
    }
    if (inf) return scr_der_fail(s, SCR_DE_EOC);
    *pp = p;
    return 1;
  }
  }
  return r == 0 ? scr_der_fail(s, SCR_DE_NESTED) : r;
}

static bool scr_der_optional(int field) {
  return field == SCR_DF_ATTRS || field == SCR_DF_KPUB || field == SCR_DF_PARAM;
}

/* asn1_item_embed_d2i over a SEQUENCE. */
static int scr_der_seq(ScrDerStack *s, const unsigned char **pp, size_t len, const unsigned char *fields,
                       int count, ScrDerKey *k) {
  const unsigned char *p = *pp;
  ScrDer h;
  if (len == 0) return scr_der_fail(s, SCR_DE_SMALL);
  if (scr_der_tlen(s, p, len, SCR_DT_SEQ, 0, false, &h) != 1) return scr_der_fail(s, SCR_DE_NESTED);
  if (!h.cons) return scr_der_fail(s, SCR_DE_NOTCONS);
  p = h.body;
  size_t left = h.len;
  bool open = h.inf;
  int i = 0;
  for (; i < count && left > 0; i++) {
    const unsigned char *q = p;
    if (scr_der_eoc(&p, left)) {
      if (!open) return scr_der_fail(s, SCR_DE_UNEXPEOC);
      left -= 2;
      open = false;
      break;
    }
    /* the last member is never treated as optional once there are bytes for it */
    const int r = scr_der_member(s, &p, left, fields[i], i != count - 1 && scr_der_optional(fields[i]), k);
    if (r == 0) return 0;
    if (r > 0) left -= (size_t)(p - q);
  }
  if (open && !scr_der_eoc(&p, left)) return scr_der_fail(s, SCR_DE_EOC);
  if (!h.inf && left > 0) return scr_der_fail(s, SCR_DE_SEQLEN);
  for (; i < count; i++)
    if (!scr_der_optional(fields[i])) return scr_der_fail(s, SCR_DE_FIELD);
  *pp = p;
  return 1;
}

/* asn1_d2i_read_bio: a private key's one object is taken off the input first.
 * Its length, or 0 with the queue filled (running out between the pieces of an
 * indefinite one raises nothing). */
static size_t scr_der_take(ScrDerStack *s, const unsigned char *der, size_t len) {
  size_t off = 0, open = 0;
  for (;;) {
    ScrDer h;
    int why;
    if (off == len) return 0;
    const bool ok = scr_der_object(der + off, len - off, &h, &why);
    if (!ok && why != SCR_DE_TOOLONG) {
      scr_der_push(s, why);
      return 0;
    }
    if (!ok) {
      scr_der_push(s, SCR_DE_SHORT);
      return 0;
    }
    off = (size_t)(h.body - der);
    if (h.inf) {
      open++;
    } else if (open && h.len == 0 && h.tag == 0) {
      if (--open == 0) return off;
    } else {
      off += h.len;
      if (open == 0) return off;
    }
  }
}

static void scr_der_key_free(ScrDerKey *k) {
  free(k->version.owned);
  free(k->oid.owned);
  free(k->key.owned);
  free(k->bits.owned);
  free(k->param.owned);
  free(k->other.owned);
}

/* Node's own test (IsEncryptedPrivateKeyInfo): a SEQUENCE whose first member
 * is not an INTEGER is read as an EncryptedPrivateKeyInfo. */
static bool scr_der_encrypted(const unsigned char *der, size_t len) {
  if (len < 2 || der[0] != 0x30) return false;
  size_t at = 2, inside = der[1];
  if (der[1] & 0x80) {
    const size_t n = der[1] & 0x7f;
    if (n + 2 > len || n > sizeof(size_t)) return false;
    size_t length = 0;
    for (size_t i = 0; i < n; i++) length = (length << 8) | der[i + 2];
    at = 2 + n;
    inside = length < len - at ? length : len - at;
  } else if (inside > len - 2) {
    inside = len - 2;
  }
  return inside >= 1 && der[at] != 2;
}

/* The algorithm an AlgorithmIdentifier names, as far as this runtime cares. */
enum { SCR_OID_UNKNOWN, SCR_OID_X25519, SCR_OID_ED25519, SCR_OID_MLKEM, SCR_OID_OTHER };

/* OTHER is a key type Node reads and this runtime does not: those keep the
 * refusal that says so. */
static int scr_der_oid(const ScrDerVal *oid, int *level) {
  static const struct { unsigned char len, at[9]; } other[] = {
      { 3, { 0x2b, 0x65, 0x6f } },                                     /* X448 */
      { 3, { 0x2b, 0x65, 0x71 } },                                     /* Ed448 */
      { 9, { 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01 } }, /* RSA */
      { 9, { 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0a } }, /* RSA-PSS */
      { 9, { 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x03, 0x01 } }, /* DH */
      { 7, { 0x2a, 0x86, 0x48, 0xce, 0x38, 0x04, 0x01 } },             /* DSA */
      { 7, { 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01 } },             /* EC */
      { 7, { 0x2a, 0x86, 0x48, 0xce, 0x3e, 0x02, 0x01 } },             /* X9.42 DH */
  };
  static const unsigned char nist[7] = { 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04 };
  const unsigned char *o = oid->at;
  if (oid->len == 3 && o[0] == 0x2b && o[1] == 0x65) {
    if (o[2] == 0x6e) return SCR_OID_X25519;
    if (o[2] == 0x70) return SCR_OID_ED25519;
  }
  if (oid->len == 9 && memcmp(o, nist, 7) == 0) {
    if (o[7] == 0x04 && o[8] >= 1 && o[8] <= 3) {
      *level = o[8] - 1;
      return SCR_OID_MLKEM;
    }
    if (o[7] == 0x03) return SCR_OID_OTHER; /* ML-DSA, SLH-DSA */
  }
  for (size_t i = 0; i < sizeof other / sizeof *other; i++)
    if (oid->len == other[i].len && memcmp(o, other[i].at, oid->len) == 0) return SCR_OID_OTHER;
  return SCR_OID_UNKNOWN;
}

ScrKeyObject *scr_keyobj_from_pkcs8(const unsigned char *der, size_t len) {
  static const unsigned char info[5] = { SCR_DF_VERSION, SCR_DF_ALGOR, SCR_DF_KEY, SCR_DF_ATTRS, SCR_DF_KPUB };
  static const unsigned char sealed[2] = { SCR_DF_ALGOR, SCR_DF_KEY };
  ScrDerStack s = { { 0 }, 0 };
  ScrDerKey k;
  memset(&k, 0, sizeof k);
  ScrKeyObject *out = NULL;
  const unsigned char *p = der;
  int level = 0;
  const size_t total = len ? scr_der_take(&s, der, len) : 0;
  if (total == 0) goto fail;
  if (scr_der_encrypted(der, len)) {
    /* createPrivateKey reaches here with no passphrase to open it with */
    if (!scr_der_seq(&s, &p, total, sealed, 2, &k)) goto fail;
    static const char need[] = "Passphrase required for encrypted key";
    scr_asym_throw_code(SCR_ERR_TYPE, need, "ERR_MISSING_PASSPHRASE");
    goto done;
  }
  if (!scr_der_seq(&s, &p, total, info, 5, &k)) goto fail;
  /* version 1 is the one that may carry the public key */
  if (k.version.len != 1 || k.version.at[0] > 1 || (k.version.at[0] == 0 && k.kpub)) {
    scr_der_push(&s, SCR_DE_AUX);
    goto fail;
  }
  const int kind = scr_der_oid(&k.oid, &level);
  if (kind == SCR_OID_X25519 || kind == SCR_OID_ED25519) {
    /* The key is an OCTET STRING inside the OCTET STRING, and takes no
     * algorithm parameters. */
    scr_der_push(&s, SCR_DE_DECODER);
    const unsigned char *q = k.key.at;
    ScrDerVal inner = { NULL, 0, NULL };
    if (scr_der_prim(&s, &q, k.key.len, -1, 0, false, SCR_DT_OCTETS, &inner) == 1 && inner.len == 32 &&
        !k.params) {
      out = scr_keyobj_new(kind == SCR_OID_X25519 ? SCR_CURVE_X25519 : SCR_CURVE_ED25519, true, inner.at);
      free(inner.owned);
      goto done;
    }
    free(inner.owned);
    scr_der_push(&s, SCR_DE_EC);
    goto fail;
  }
  if (kind == SCR_OID_MLKEM) {
    bool shaped;
    out = scr_mlkem_from_private(&scr_mlkems[level], k.key.at, k.key.len, &shaped);
    if (out) goto done;
    /* One of the three shapes with the wrong bytes in it is an invalid key;
     * anything else no decoder takes. */
    scr_der_push(&s, shaped ? SCR_DE_PROVKEY : SCR_DE_DECODER);
  } else if (kind == SCR_OID_OTHER) {
    scr_asym_throw("Invalid PKCS#8 key: only X25519, Ed25519 and ML-KEM private keys are supported");
    goto done;
  } else {
    scr_der_push(&s, SCR_DE_DECODER);
  }
  scr_der_push(&s, SCR_DE_ALG);
  scr_der_push(&s, SCR_DE_PRIVALG);
fail:
  scr_der_throw("Failed to read private key", &s, true);
done:
  scr_der_key_free(&k);
  return out;
}

ScrKeyObject *scr_keyobj_from_spki(const unsigned char *der, size_t len) {
  static const unsigned char spki[2] = { SCR_DF_ALGOR, SCR_DF_BITS };
  ScrDerStack s = { { 0 }, 0 };
  ScrDerKey k;
  memset(&k, 0, sizeof k);
  ScrKeyObject *out = NULL;
  const unsigned char *p = der;
  int level = 0;
  if (!scr_der_seq(&s, &p, len, spki, 2, &k)) goto fail;
  const int kind = scr_der_oid(&k.oid, &level);
  if ((kind == SCR_OID_X25519 || kind == SCR_OID_ED25519) && !k.params && k.bits.len == 33) {
    unsigned char raw[32];
    memcpy(raw, k.bits.at + 1, 32);
    raw[31] &= (unsigned char)(0xff << k.bits.at[0]); /* the unused bits */
    out = scr_keyobj_new(kind == SCR_OID_X25519 ? SCR_CURVE_X25519 : SCR_CURVE_ED25519, false, raw);
    goto done;
  }
  const ScrMlkem *m = &scr_mlkems[level];
  if (kind == SCR_OID_MLKEM && !k.params && k.bits.len == 1 + m->ek && k.bits.at[0] == 0 &&
      m->check_pk(k.bits.at + 1) == 0) {
    out = scr_keyobj_long_new(m->curve, false, k.bits.at + 1, m->ek);
    goto done;
  }
  if (kind == SCR_OID_OTHER) {
    scr_asym_throw("Invalid SPKI key: only X25519, Ed25519 and ML-KEM public keys are supported");
    goto done;
  }
  scr_der_push(&s, SCR_DE_DECODE);
fail:
  scr_der_throw("Failed to read asymmetric key", &s, false);
done:
  scr_der_key_free(&k);
  return out;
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
 * not atomic; a pool job takes copies of the bytes), so the fill needs no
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

/* Node's refusals for a key that cannot do the operation, by name and in
 * Node's order: the private half must be private, then the two curves must
 * agree. A private key is accepted where a public one is asked for (Node
 * derives the point). */
static const char *scr_asym_curve_name(int curve) {
  static const char *const names[6] = {"x25519", "ed25519", "secret", "ml-kem-512", "ml-kem-768", "ml-kem-1024"};
  return curve >= 0 && curve < 6 ? names[curve] : "unknown";
}

static const char SCR_ASYM_UNSUPPORTED[] =
    "error:03000096:digital envelope routines::operation not supported for this keytype";
static const char SCR_ASYM_DERIVATION[] = "error:1C8000A4:Provider routines::failed during derivation";

static bool scr_asym_dh_check(const ScrKeyObject *priv, const ScrKeyObject *pub) {
  if (!priv->is_private || priv->curve == SCR_KEY_SECRET) {
    scr_asym_throw_code(SCR_ERR_TYPE, priv->curve == SCR_KEY_SECRET
                                          ? "Invalid key object type secret, expected private."
                                          : "Invalid key object type public, expected private.",
                        "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE");
    return false;
  }
  if (pub->curve == SCR_KEY_SECRET) {
    scr_asym_throw_code(SCR_ERR_TYPE, "Invalid key object type secret, expected private or public.",
                        "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE");
    return false;
  }
  if (priv->curve != pub->curve || priv->curve != SCR_CURVE_X25519) {
    char m[128];
    snprintf(m, sizeof m, "Incompatible key types for Diffie-Hellman: %s and %s", scr_asym_curve_name(priv->curve),
             scr_asym_curve_name(pub->curve));
    scr_asym_throw_code(SCR_ERR_ERROR, m, "ERR_CRYPTO_INCOMPATIBLE_KEY");
    return false;
  }
  return true;
}

/* The X25519 shared secret of a checked pair. An all-zero result means the
 * peer sent a low-order point -- Node fails for that. */
static bool scr_asym_dh_raw(unsigned char out[32], const unsigned char priv[32], const unsigned char pub[32]) {
  crypto_x25519(out, priv, pub);
  unsigned char acc = 0;
  for (int i = 0; i < 32; i++) acc |= out[i];
  return acc != 0;
}

/* False means refused (an exception is pending) or a failed derivation
 * (nothing pending: the caller raises). */
bool scr_asym_dh(unsigned char out[32], const ScrKeyObject *priv, const ScrKeyObject *pub) {
  if (!scr_asym_dh_check(priv, pub)) return false;
  return scr_asym_dh_raw(out, priv->raw, pub->is_private ? scr_asym_private_pub(pub) : pub->raw);
}

void scr_asym_sign(unsigned char sig[64], const ScrKeyObject *key, const unsigned char *msg,
                   size_t n) {
  if (!key->is_private) {
    scr_asym_throw_code(SCR_ERR_TYPE, "Invalid key object type public, expected private.",
                        "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE");
    return;
  }
  if (key->curve != SCR_CURVE_ED25519) {
    scr_throw_error_msg(SCR_ERR_ERROR, SCR_ASYM_UNSUPPORTED, sizeof SCR_ASYM_UNSUPPORTED - 1);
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
  if (key->curve != SCR_CURVE_ED25519) {
    scr_throw_error_msg(SCR_ERR_ERROR, SCR_ASYM_UNSUPPORTED, sizeof SCR_ASYM_UNSUPPORTED - 1);
    return false;
  }
  return crypto_ed25519_check(sig, key->is_private ? scr_asym_private_pub(key) : key->raw, msg, n) == 0;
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
    .cls = "KeyObject", .retain = &scr_keyobj_retain_v, .release = &scr_keyobj_release_v, .invoke = &scr_keyobj_dynh_invoke, .get = &scr_keyobj_dynh_get,
    .set = &scr_keyobj_dynh_set, .pipe_from = NULL, .own_props = NULL,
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
    if (!scr_exc_pending())
      scr_throw_error_msg(SCR_ERR_ERROR, SCR_ASYM_DERIVATION, sizeof SCR_ASYM_DERIVATION - 1);
    return scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
  }
  ScrBytes *b = scr_asym_bytes(out, 32);
  crypto_wipe(out, 32);
  return b;
}

/* The callback form's synchronous half: what Node throws from the call. */
void scr_key_dh_check(const ScrKeyObject *priv, const ScrKeyObject *pub) { (void)scr_asym_dh_check(priv, pub); }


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

/* ── the pool jobs ──────────────────────────────────────────────────────
 * Node runs the callback and promisified forms of diffieHellman, sign, verify
 * and generateKeyPair on libuv's threadpool; here they are jobs of scr_pool.c.
 * Every refusal is decided on the main thread before the submit. A job owns
 * plain copies of the key and message bytes: the worker touches no runtime
 * object, and every copy is wiped before the job is freed, delivered or
 * dropped. Keys that lack their public point derive it on the main thread,
 * once, where the key object keeps it. */
typedef enum { SCR_AJ_DH, SCR_AJ_DH_CB, SCR_AJ_SIGN, SCR_AJ_VERIFY, SCR_AJ_GEN } ScrAsymOp;

typedef struct {
  ScrWork w;
  ScrAsymOp op;
  int curve;             /* GEN */
  bool ok;               /* DH: derived; VERIFY: the signature holds */
  unsigned char a[64];   /* DH: private scalar; SIGN: seed||point; VERIFY: point */
  unsigned char b[64];   /* DH: peer point; VERIFY: signature */
  unsigned char out[64]; /* DH: secret; SIGN: signature; GEN: public point */
  unsigned char *msg;    /* SIGN, VERIFY: a copy */
  size_t n;
  ScrKeyObject *priv, *pub; /* GEN: retained and released by the main thread */
  ScrPromise *p;            /* retained by the main thread */
} ScrAsymJob;

static void scr_aj_run(ScrWork *w) {
  ScrAsymJob *j = (ScrAsymJob *)w;
  switch (j->op) {
    case SCR_AJ_DH:
    case SCR_AJ_DH_CB: j->ok = scr_asym_dh_raw(j->out, j->a, j->b); break;
    case SCR_AJ_SIGN: crypto_ed25519_sign(j->out, j->a, j->msg, j->n); break;
    case SCR_AJ_VERIFY: j->ok = crypto_ed25519_check(j->b, j->a, j->msg, j->n) == 0; break;
    case SCR_AJ_GEN:
      if (j->curve == SCR_CURVE_ED25519) {
        /* The key-pair call wipes the seed it is handed and answers
         * seed||point; Node's private half is that seed. */
        crypto_ed25519_key_pair(j->b, j->out, j->a);
        memcpy(j->a, j->b, 32);
      } else {
        crypto_x25519_public_key(j->out, j->a);
      }
      break;
  }
}

static void scr_aj_done(ScrWork *w, bool ran) {
  ScrAsymJob *j = (ScrAsymJob *)w;
  ScrPromise *p = j->p;
  if (ran) {
    switch (j->op) {
      case SCR_AJ_DH:
      case SCR_AJ_DH_CB:
        if (!j->ok && j->op == SCR_AJ_DH) {
          scr_throw_error_msg(SCR_ERR_ERROR, SCR_ASYM_DERIVATION, sizeof SCR_ASYM_DERIVATION - 1);
          scr_promise_reject_pending(p);
        } else {
          scr_promise_fulfill_ref(p, scr_asym_bytes(j->out, j->ok ? 32 : 0), &scr_bytes_retain_v,
                                  &scr_bytes_release_v, NULL);
        }
        break;
      case SCR_AJ_SIGN:
        scr_promise_fulfill_ref(p, scr_asym_bytes(j->out, 64), &scr_bytes_retain_v, &scr_bytes_release_v, NULL);
        break;
      case SCR_AJ_VERIFY: scr_promise_fulfill_bool(p, j->ok); break;
      case SCR_AJ_GEN:
        memcpy(j->priv->raw, j->a, 32);
        memcpy(j->priv->pub, j->out, 32);
        j->priv->has_pub = true;
        memcpy(j->pub->raw, j->out, 32);
        scr_promise_fulfill_void(p);
        break;
    }
  }
  if (j->op == SCR_AJ_GEN) {
    scr_keyobj_release(j->priv);
    scr_keyobj_release(j->pub);
  }
  crypto_wipe(j->a, sizeof j->a);
  crypto_wipe(j->out, sizeof j->out);
  if (j->msg != NULL) {
    crypto_wipe(j->msg, j->n);
    free(j->msg);
  }
  free(j);
  scr_promise_release(p);
}

static ScrAsymJob *scr_aj_new(ScrAsymOp op, const char *name) {
  ScrAsymJob *j = calloc(1, sizeof *j);
  if (j == NULL) scr_trap("scriptc: out of memory\n");
  j->w.name = name;
  j->w.run = scr_aj_run;
  j->w.done = scr_aj_done;
  j->op = op;
  return j;
}

static void scr_aj_msg(ScrAsymJob *j, const ScrBytes *msg) {
  j->n = msg->len;
  j->msg = malloc(j->n + 1);
  if (j->msg == NULL) scr_trap("scriptc: out of memory\n");
  if (j->n > 0) memcpy(j->msg, msg->data, j->n);
}

/* `est_us` is the job's own cost, above the pool's inline threshold for all
 * four: the point of the pool here is the work leaving the main thread. */
static ScrPromise *scr_aj_submit(ScrAsymJob *j, double est_us) {
  ScrPromise *p = scr_promise_new();
  j->p = scr_promise_retain(p);
  scr_work_submit_cost(&j->w, est_us);
  return p;
}

static ScrPromise *scr_aj_dh(ScrAsymOp op, const ScrKeyObject *priv, const ScrKeyObject *pub) {
  ScrAsymJob *j = scr_aj_new(op, "diffieHellman");
  memcpy(j->a, priv->raw, 32);
  memcpy(j->b, pub->is_private ? scr_asym_private_pub(pub) : pub->raw, 32);
  return scr_aj_submit(j, 50.0);
}

/* The promisified form: a refusal rejects now, a failed derivation when the
 * job is delivered. */
ScrPromise *scr_key_dh_async(const ScrKeyObject *priv, const ScrKeyObject *pub) {
  if (!scr_asym_dh_check(priv, pub)) return scr_promise_settled_ref(NULL, &scr_bytes_retain_v, &scr_bytes_release_v, NULL);
  return scr_aj_dh(SCR_AJ_DH, priv, pub);
}

/* The callback form's asynchronous half, after scr_key_dh_check: it never
 * rejects; an empty result is the failed derivation. */
ScrPromise *scr_key_dh_cb(const ScrKeyObject *priv, const ScrKeyObject *pub) { return scr_aj_dh(SCR_AJ_DH_CB, priv, pub); }

ScrPromise *scr_key_sign_async(const ScrBytes *msg, const ScrKeyObject *key) {
  if (!key->is_private || key->curve != SCR_CURVE_ED25519) {
    ScrBytes *none = scr_key_sign(msg, key); /* raises Node's refusal */
    return scr_promise_settle_later(scr_promise_settled_ref(none, &scr_bytes_retain_v, &scr_bytes_release_v, NULL));
  }
  ScrAsymJob *j = scr_aj_new(SCR_AJ_SIGN, "sign");
  memcpy(j->a, key->raw, 32);
  memcpy(j->a + 32, scr_asym_private_pub(key), 32);
  scr_aj_msg(j, msg);
  return scr_aj_submit(j, 30.0);
}

ScrPromise *scr_key_verify_async(const ScrBytes *msg, const ScrKeyObject *key,
                                 const ScrBytes *sig) {
  if (key->curve != SCR_CURVE_ED25519 || sig->len != 64)
    return scr_promise_settle_later(scr_promise_settled_bool(scr_key_verify(msg, key, sig)));
  ScrAsymJob *j = scr_aj_new(SCR_AJ_VERIFY, "verify");
  memcpy(j->a, key->is_private ? scr_asym_private_pub(key) : key->raw, 32);
  memcpy(j->b, sig->data, 64);
  scr_aj_msg(j, msg);
  return scr_aj_submit(j, 70.0);
}

/* promisify(generateKeyPair): a half that the job fills (X25519, Ed25519) or,
 * for the ML-KEM sizes, the drawn key itself. */
ScrKeyObject *scr_key_gen_slot(double curve, bool want_private) {
  static const unsigned char blank[32] = {0};
  int c = (int)curve;
  if (c != SCR_CURVE_X25519 && c != SCR_CURVE_ED25519) return scr_key_gen(curve, want_private);
  return scr_keyobj_new(c, want_private, blank);
}

/* The pair of the two slots. The bytes are drawn here; the public point is
 * the job's work, and both halves are written back on delivery, before the
 * program can see either key. */
ScrPromise *scr_key_gen_fill(ScrKeyObject *priv, ScrKeyObject *pub) {
  if (priv->curve != SCR_CURVE_X25519 && priv->curve != SCR_CURVE_ED25519)
    return scr_promise_settle_later(scr_promise_settled_void());
  ScrAsymJob *j = scr_aj_new(SCR_AJ_GEN, "generateKeyPair");
  j->curve = priv->curve;
  arc4random_buf(j->a, 32);
  j->priv = scr_keyobj_retain(priv);
  j->pub = scr_keyobj_retain(pub);
  return scr_aj_submit(j, 25.0);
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
