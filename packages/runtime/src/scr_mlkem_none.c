/* The ML-KEM entry points of a program that can never hold an ML-KEM key
 * (moduleUsesMlkem): scr_asym.c references them by name, and this unit is
 * linked instead of scr_mlkem.c so that such a program carries no lattice
 * arithmetic. Reaching one means the gate is wrong, so it traps. */
#include <stdint.h>

#include "scr_runtime.h"

#define SCR_MLK_NONE(level) \
  int scr_mlk##level##_keypair_derand(uint8_t *pk, uint8_t *sk, const uint8_t *coins) { \
    (void)pk, (void)sk, (void)coins; \
    scr_trap("scriptc: ML-KEM is not linked\n"); \
  } \
  int scr_mlk##level##_enc_derand(uint8_t *ct, uint8_t *ss, const uint8_t *pk, const uint8_t *coins) { \
    (void)ct, (void)ss, (void)pk, (void)coins; \
    scr_trap("scriptc: ML-KEM is not linked\n"); \
  } \
  int scr_mlk##level##_dec(uint8_t *ss, const uint8_t *ct, const uint8_t *sk) { \
    (void)ss, (void)ct, (void)sk; \
    scr_trap("scriptc: ML-KEM is not linked\n"); \
  } \
  int scr_mlk##level##_check_pk(const uint8_t *pk) { \
    (void)pk; \
    scr_trap("scriptc: ML-KEM is not linked\n"); \
  } \
  int scr_mlk##level##_check_sk(const uint8_t *sk) { \
    (void)sk; \
    scr_trap("scriptc: ML-KEM is not linked\n"); \
  }

SCR_MLK_NONE(512)
SCR_MLK_NONE(768)
SCR_MLK_NONE(1024)
