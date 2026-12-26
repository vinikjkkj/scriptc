/* mbedTLS's own gcm.c a second time, under other names and without MBEDTLS_GCM_ALT: what scr_gcm_alt.c runs on a CPU without AES-NI and
 * PCLMULQDQ, and for ARIA and Camellia. So nothing is slower or weaker there than before the replacement. */
#if defined(__x86_64__)
#undef MBEDTLS_USER_CONFIG_FILE
#define mbedtls_gcm_init scr_gcm_orig_init
#define mbedtls_gcm_setkey scr_gcm_orig_setkey
#define mbedtls_gcm_starts scr_gcm_orig_starts
#define mbedtls_gcm_update_ad scr_gcm_orig_update_ad
#define mbedtls_gcm_update scr_gcm_orig_update
#define mbedtls_gcm_finish scr_gcm_orig_finish
#define mbedtls_gcm_crypt_and_tag scr_gcm_orig_crypt_and_tag
#define mbedtls_gcm_auth_decrypt scr_gcm_orig_auth_decrypt
#define mbedtls_gcm_free scr_gcm_orig_free
#define mbedtls_gcm_self_test scr_gcm_orig_self_test
#include "gcm.c"

_Static_assert(sizeof(mbedtls_gcm_context) <= 512, "SCR_GCM_ORIG_BYTES in gcm_alt.h is too small for mbedTLS's GCM context");
_Static_assert(_Alignof(mbedtls_gcm_context) <= _Alignof(uint64_t), "mbedTLS's GCM context needs more alignment than gcm_alt.h gives");
#else
typedef int scr_gcm_orig_empty;
#endif
