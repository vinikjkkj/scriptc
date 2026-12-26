/* LAB ONLY: the runtime half of SCRIPTC_WRITEWATCH, emitted into the program. Weak definitions, because a split program emits this block in every unit. Never on a production branch.
 * Every width copy is kept (source and copy retained for ever) with the bytes of the members they share. A later difference on the source is a write the copy
 * does not see, one on the copy is a write the source does not see. `alive` says the OTHER side had a holder besides this registry when the write was found,
 * which is what somebody needs to observe the difference. Only executed paths are seen; keyed overflow members are not compared. */
export function writeWatchRuntime(): string[] {
  return String.raw`#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef unsigned (*ScrWwCmp)(void *, void *, unsigned char *, size_t *, const char **, const char **);
typedef struct { const char *what; size_t regs, src, src_alive, cpy, cpy_alive; char fields[200]; } ScrWwSite;
typedef struct { void *s, *c; unsigned char *snap; ScrWwCmp cmp; int site; unsigned char seen; } ScrWwEnt;
__attribute__((weak)) ScrWwEnt *scr_ww_e; __attribute__((weak)) size_t scr_ww_n, scr_ww_cap, scr_ww_rr, scr_ww_dropped, scr_ww_next = 64;
__attribute__((weak)) ScrWwSite scr_ww_sites[4096]; __attribute__((weak)) int scr_ww_nsites;
__attribute__((weak)) void scr_ww_hold(void *p) { if (p != NULL && *(size_t *)p != (size_t)-1) ++*(size_t *)p; }
__attribute__((weak)) unsigned scr_ww_arr(void *s, void *c, unsigned char *snap, size_t *bytes, const char **fs, const char **fc) {
  ScrArr *a[2] = {s, c}; unsigned r = 0;
  if (bytes) { size_t n = 16 + 8 * (a[0]->len + a[1]->len); *bytes = n; if (!snap) return 0; }
  uint64_t *w = (uint64_t *)snap;
  for (int i = 0; i < 2; i++) {
    size_t len = (size_t)w[i], off = 2 + (i ? (size_t)w[0] : 0);
    if (bytes) { w[i] = a[i]->len; off = 2 + (i ? a[0]->len : 0); if (a[i]->len) memcpy(w + off, a[i]->data, 8 * a[i]->len); continue; }
    if (len != (size_t)-1 && (a[i]->len != len || (len && memcmp(w + off, a[i]->data, 8 * len) != 0))) {
      r |= 1u << i; *(i ? fc : fs) = a[i]->len != len ? "[length]" : "[element]";
    }
  }
  return r;
}
__attribute__((weak)) void scr_ww_check(size_t i) {
  ScrWwEnt *e = &scr_ww_e[i];
  if (e->seen == 3 || e->snap == NULL) return;
  const char *fs = "", *fc = "";
  unsigned r = e->cmp(e->s, e->c, e->snap, NULL, &fs, &fc) & ~(unsigned)e->seen;
  if (!r) return;
  e->seen |= (unsigned char)r;
  ScrWwSite *t = &scr_ww_sites[e->site];
  for (unsigned d = 1; d <= 2; d++) {
    if (!(r & d)) continue;
    int alive = *(size_t *)(d == 1 ? e->c : e->s) > 1;
    const char *f = d == 1 ? fs : fc;
    size_t first = d == 1 ? (alive ? t->src_alive : t->src - t->src_alive) : (alive ? t->cpy_alive : t->cpy - t->cpy_alive);
    if (d == 1) { t->src++; t->src_alive += (size_t)alive; } else { t->cpy++; t->cpy_alive += (size_t)alive; }
    if (strstr(t->fields, f) == NULL && strlen(t->fields) + strlen(f) + 2 < sizeof t->fields) { strcat(t->fields, f); strcat(t->fields, ","); }
    if (first == 0) fprintf(stderr, "WW first %s write alive=%d field=%s %s\n", d == 1 ? "SOURCE" : "COPY", alive, f, t->what);
  }
}
__attribute__((weak)) void scr_ww_report(void) {
  for (size_t i = 0; i < scr_ww_n; i++) scr_ww_check(i);
  fprintf(stderr, "WW sum copies=%zu dropped=%zu sites=%d\n", scr_ww_n, scr_ww_dropped, scr_ww_nsites);
  for (int i = 0; i < scr_ww_nsites; i++) {
    ScrWwSite *t = &scr_ww_sites[i];
    fprintf(stderr, "WW site regs=%zu src=%zu src_alive=%zu cpy=%zu cpy_alive=%zu fields=%s %s\n", t->regs, t->src, t->src_alive, t->cpy, t->cpy_alive, t->fields, t->what);
  }
  fflush(stderr);
}
__attribute__((weak)) void scr_ww_add(void *s, void *c, ScrWwCmp cmp, const char *what) {
  if (s == NULL || c == NULL) return;
  if (scr_ww_n >= (size_t)1 << 22) { scr_ww_dropped++; return; }
  if (scr_ww_n == 0 && scr_ww_cap == 0) atexit(scr_ww_report);
  if (scr_ww_n == scr_ww_cap) { scr_ww_cap = scr_ww_cap ? 2 * scr_ww_cap : 1024; scr_ww_e = realloc(scr_ww_e, scr_ww_cap * sizeof *scr_ww_e); if (!scr_ww_e) abort(); }
  int site = 0;
  while (site < scr_ww_nsites && scr_ww_sites[site].what != what) site++;
  if (site == scr_ww_nsites) { if (site == 4096) return; scr_ww_sites[site].what = what; scr_ww_nsites++; }
  scr_ww_sites[site].regs++;
  scr_ww_hold(c);
  const char *fs = "", *fc = "";
  size_t bytes = 0;
  cmp(s, c, NULL, &bytes, &fs, &fc);
  unsigned char *snap = calloc(1, bytes ? bytes : 1);
  if (!snap) abort();
  cmp(s, c, snap, &bytes, &fs, &fc);
  ScrWwEnt *e = &scr_ww_e[scr_ww_n++];
  e->s = s; e->c = c; e->snap = snap; e->cmp = cmp; e->site = site; e->seen = 0;
  for (size_t k = 2; k <= 33 && k <= scr_ww_n; k++) scr_ww_check(scr_ww_n - k);
  for (int k = 0; k < 32; k++) { if (scr_ww_rr >= scr_ww_n) scr_ww_rr = 0; scr_ww_check(scr_ww_rr++); }
  if (scr_ww_n == scr_ww_next || scr_ww_n % 200000 == 0) { if (scr_ww_n == scr_ww_next) scr_ww_next *= 2; scr_ww_report(); }
}`.split("\n");
}
