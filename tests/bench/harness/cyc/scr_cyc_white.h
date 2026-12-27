/* lab/cpucore: force-include this INSTEAD of scr_cyc_stat.h to also learn WHAT the collector frees. The tally runs where the pass counts its white set, so
 * scr_white, scr_cyc_free_of and struct ScrDyn are in scope at the expansion site. Addresses are printed relative to scr_collect_cycles (resolve with nm). */
#ifndef SCR_CYC_WHITE_H
#define SCR_CYC_WHITE_H
#ifndef SCR_CYCSTAT_ON
#define SCR_CYCSTAT_ON
#endif
#include "scr_cyc_stat.h"
#include <string.h>
#define SCR_WC_CAP 512
__attribute__((selectany)) char scr_wc_key[SCR_WC_CAP][96] = {{0}};
__attribute__((selectany)) unsigned long long scr_wc_n[SCR_WC_CAP] = {0};
__attribute__((selectany)) int scr_wc_used = 0;
__attribute__((selectany)) unsigned long long scr_wc_visits = 0, scr_wc_live = 0, scr_wc_white = 0;
static void scr_wc_report(void) {
  fprintf(stderr, "[white] 0 totals visited=%llu live_at_pass=%llu dead=%llu\n", scr_wc_visits, scr_wc_live, scr_wc_white);
  for (int i = 0; i < scr_wc_used; i++) fprintf(stderr, "[white] %llu %s\n", scr_wc_n[i], scr_wc_key[i]);
  scr_wc_used = 0;
}
static __attribute__((unused)) void scr_wc_add(const char *k) {
  for (int i = 0; i < scr_wc_used; i++)
    if (strcmp(scr_wc_key[i], k) == 0) { scr_wc_n[i]++; return; }
  if (scr_wc_used == SCR_WC_CAP) return;
  if (scr_wc_used == 0) atexit(scr_wc_report);
  snprintf(scr_wc_key[scr_wc_used], 96, "%s", k);
  scr_wc_n[scr_wc_used++] = 1;
}
#define SCR_WC_roots() ((void)0)
#define SCR_WC_freed()                                                                                                        \
  do {                                                                                                                        \
    scr_wc_visits += scr_cyc_visits; scr_wc_live += scr_cyc_live; scr_wc_white += scr_nwhite;                                  \
    for (size_t wi = 0; wi < scr_nwhite; wi++) {                                                                              \
      void *wo = scr_white[wi];                                                                                               \
      char wk[96];                                                                                                            \
      long long wf = (long long)((char *)(uintptr_t)scr_cyc_free_of(scr_cyc_hdr(wo)) - (char *)(uintptr_t)&scr_collect_cycles); \
      int wl = snprintf(wk, sizeof wk, "fn=%lld", wf);                                                                        \
      if (scr_cyc_hdr(wo)->kind_lo == SCR_CYC_KIND_DYN) {                                                                     \
        const ScrDyn *wd = (const ScrDyn *)wo;                                                                                \
        wl += snprintf(wk + wl, sizeof wk - wl, " dyn=%d", (int)wd->kind);                                                    \
        if (wd->kind == SCR_DYN_OBJ)                                                                                          \
          for (size_t wj = 0; wj < wd->v.obj.len && wj < 4 && wl < 80; wj++)                                                  \
            wl += snprintf(wk + wl, sizeof wk - wl, " %.*s", (int)wd->v.obj.entries[wj].key_len, wd->v.obj.entries[wj].key);  \
      } else if (scr_cyc_hdr(wo)->kind_lo == SCR_CYC_KIND_CLOSURE) {                                                          \
        snprintf(wk + wl, sizeof wk - wl, " closure=%lld",                                                                    \
                 (long long)((char *)((const ScrClosure *)wo)->fn - (char *)(uintptr_t)&scr_collect_cycles));                 \
      }                                                                                                                       \
      scr_wc_add(wk);                                                                                                         \
    }                                                                                                                         \
  } while (0)
#undef SCR_CS_ADD
#define SCR_CS_ADD(which, n) (scr_cs_##which += (unsigned long long)(n)); SCR_WC_##which()
#endif
