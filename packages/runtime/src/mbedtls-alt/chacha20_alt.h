/* The context of scr_chacha_alt.c: the layout of mbedTLS's own, which chachapoly.h embeds by value. */
typedef struct mbedtls_chacha20_context {
  uint32_t MBEDTLS_PRIVATE(state)[16];
  uint8_t MBEDTLS_PRIVATE(keystream8)[64];
  size_t MBEDTLS_PRIVATE(keystream_bytes_used);
} mbedtls_chacha20_context;
