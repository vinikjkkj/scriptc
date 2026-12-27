/* The context of scr_poly1305_alt.c: the key and the accumulator in limbs of 44, 44 and 42 bits. */
typedef struct mbedtls_poly1305_context {
  uint64_t MBEDTLS_PRIVATE(r)[4][3]; /* r, r^2, r^3, r^4 */
  uint64_t MBEDTLS_PRIVATE(h)[3];
  uint64_t MBEDTLS_PRIVATE(pad)[2];
  uint8_t MBEDTLS_PRIVATE(queue)[16];
  size_t MBEDTLS_PRIVATE(queue_len);
} mbedtls_poly1305_context;
