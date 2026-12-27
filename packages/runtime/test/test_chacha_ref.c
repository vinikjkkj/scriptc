/* mbedTLS's own chacha20.c and poly1305.c under other names: the reference of test_chacha_alt.c. */
#undef MBEDTLS_USER_CONFIG_FILE
#define mbedtls_chacha20_init ref_chacha20_init
#define mbedtls_chacha20_free ref_chacha20_free
#define mbedtls_chacha20_setkey ref_chacha20_setkey
#define mbedtls_chacha20_starts ref_chacha20_starts
#define mbedtls_chacha20_update ref_chacha20_update
#define mbedtls_chacha20_crypt ref_chacha20_crypt
#define mbedtls_chacha20_check_counter_wrap ref_chacha20_check_counter_wrap
#define mbedtls_chacha20_self_test ref_chacha20_self_test
#define mbedtls_poly1305_init ref_poly1305_init
#define mbedtls_poly1305_free ref_poly1305_free
#define mbedtls_poly1305_starts ref_poly1305_starts
#define mbedtls_poly1305_update ref_poly1305_update
#define mbedtls_poly1305_finish ref_poly1305_finish
#define mbedtls_poly1305_mac ref_poly1305_mac
#define mbedtls_poly1305_self_test ref_poly1305_self_test
#include "../vendor/mbedtls/library/chacha20.c"
/* both files name their self test vectors alike */
#define test_keys ref_poly1305_keys
#define test_nonces ref_poly1305_nonces
#define test_counters ref_poly1305_counters
#define test_input ref_poly1305_input
#define test_output ref_poly1305_output
#define test_lengths ref_poly1305_lengths
#include "../vendor/mbedtls/library/poly1305.c"
