/* What scriptc adds to the stock mbedtls_config.h, through MBEDTLS_USER_CONFIG_FILE: no vendored file is edited. Every translation unit
 * that includes an mbedTLS header compiles with it (backend/cc.ts), because the GCM context has another layout under it.
 *
 * x86-64 only: GCM is replaced by scr_gcm_alt.c (eight blocks through AES-NI and one PCLMULQDQ reduction, where mbedTLS does one block at a
 * time through its cipher layer). Other targets keep mbedTLS's own gcm.c, which has its AESCE arm on aarch64. */
#ifndef SCR_MBEDTLS_CONFIG_H
#define SCR_MBEDTLS_CONFIG_H
#if defined(__x86_64__)
#define MBEDTLS_GCM_ALT
#endif
#endif
