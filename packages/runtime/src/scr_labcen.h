/* LAB ONLY (lab/dynmysql-census, never land). Census of dyn nodes by allocating stack, of their lifetime, and of retain/release calls by
 * stack. Included at the end of scr_json.c under -DSCR_LABCEN; needs -fno-omit-frame-pointer (frame chain walk) and Linux.
 * SCR_LABCEN_OUT=<file> receives the report at exit; SCR_LABCEN_PLANT=1 plants a known population (the reader checks it). */
#include <link.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define LC_DEPTH 12
#define LC_RCDEPTH 7
#define LC_LIVE (1u << 19)
#define LC_ASITES (1u << 17)
#define LC_RSITES (1u << 19)

typedef struct { uintptr_t ra[LC_DEPTH]; unsigned kind, used; unsigned long long n, dead, same[LC_DEPTH]; } LcAsite;
typedef struct { uintptr_t ra[LC_RCDEPTH]; unsigned op, used; unsigned long long n; } LcRsite;
typedef struct { const ScrDyn *d; unsigned site; uintptr_t fp[LC_DEPTH]; } LcLive;

static LcAsite *lc_a;
static LcRsite *lc_r;
static LcLive *lc_l;
static uintptr_t lc_lo, lc_hi, lc_base;
static unsigned long long lc_lost_a, lc_lost_r, lc_lost_l, lc_alloc_kind[32], lc_rc_immortal[2], lc_rc_total[2];
static int lc_on;

static void lc_dump(void);

static int lc_base_cb(struct dl_phdr_info *info, size_t size, void *data) {
  (void)size; (void)data;
  lc_base = (uintptr_t)info->dlpi_addr; /* the first entry is the program itself */
  return 1;
}

static void lc_init(void) {
  if (lc_on) return;
  lc_on = 1;
  lc_a = calloc(LC_ASITES, sizeof *lc_a);
  lc_r = calloc(LC_RSITES, sizeof *lc_r);
  lc_l = calloc(LC_LIVE, sizeof *lc_l);
  if (!lc_a || !lc_r || !lc_l) abort();
  pthread_attr_t at;
  void *addr; size_t len;
  if (pthread_getattr_np(pthread_self(), &at) != 0) abort();
  pthread_attr_getstack(&at, &addr, &len);
  pthread_attr_destroy(&at);
  lc_lo = (uintptr_t)addr;
  lc_hi = lc_lo + len;
  dl_iterate_phdr(lc_base_cb, NULL);
  atexit(lc_dump);
}

/* return addresses (and the frames they belong to) above `fp` */
static __attribute__((always_inline)) inline int lc_walk(uintptr_t fp, uintptr_t *ra, uintptr_t *frames, int max) {
  int n = 0;
  while (n < max && fp >= lc_lo && fp + 16 <= lc_hi && (fp & 7) == 0) {
    const uintptr_t next = ((const uintptr_t *)fp)[0];
    ra[n] = ((const uintptr_t *)fp)[1];
    if (frames) frames[n] = next; /* the frame that the return address runs in */
    n++;
    if (next <= fp) break;
    fp = next;
  }
  for (int i = n; i < max; i++) { ra[i] = 0; if (frames) frames[i] = 0; }
  return n;
}

static unsigned lc_hash(const uintptr_t *ra, int n, unsigned seed) {
  unsigned long long h = 1469598103934665603ull ^ seed;
  for (int i = 0; i < n; i++) h = (h ^ ra[i]) * 1099511628211ull;
  return (unsigned)(h ^ (h >> 32));
}

static unsigned lc_live_home(const ScrDyn *d) { return (unsigned)((((uintptr_t)d >> 4) * 0x9E3779B97F4A7C15ull) >> 40) & (LC_LIVE - 1); }

__attribute__((noinline)) void scr_labcen_alloc(const ScrDyn *d, unsigned kind) {
  lc_init();
  uintptr_t ra[LC_DEPTH], fr[LC_DEPTH];
  lc_walk((uintptr_t)__builtin_frame_address(0), ra, fr, LC_DEPTH);
  lc_alloc_kind[kind & 31]++;
  unsigned i = lc_hash(ra, LC_DEPTH, kind) & (LC_ASITES - 1), probes = 0;
  while (lc_a[i].used && (lc_a[i].kind != kind || memcmp(lc_a[i].ra, ra, sizeof ra) != 0)) {
    i = (i + 1) & (LC_ASITES - 1);
    if (++probes > 256) { lc_lost_a++; return; }
  }
  if (!lc_a[i].used) { lc_a[i].used = 1; lc_a[i].kind = kind; memcpy(lc_a[i].ra, ra, sizeof ra); }
  lc_a[i].n++;
  unsigned j = lc_live_home(d);
  probes = 0;
  while (lc_l[j].d && lc_l[j].d != d) {
    j = (j + 1) & (LC_LIVE - 1);
    if (++probes > 4096) { lc_lost_l++; return; }
  }
  lc_l[j].d = d;
  lc_l[j].site = i;
  memcpy(lc_l[j].fp, fr, sizeof fr);
}

__attribute__((noinline)) void scr_labcen_dead(const ScrDyn *d) {
  if (!lc_on) return;
  unsigned j = lc_live_home(d), probes = 0;
  while (lc_l[j].d != d) {
    if (!lc_l[j].d || ++probes > 4096) return;
    j = (j + 1) & (LC_LIVE - 1);
  }
  uintptr_t ra[48], fr[48];
  const int n = lc_walk((uintptr_t)__builtin_frame_address(0), ra, fr, 48);
  LcAsite *s = &lc_a[lc_l[j].site];
  s->dead++;
  /* "freed while the allocating frame is still active": same frame and same return address one level up */
  for (int k = 0; k + 1 < LC_DEPTH; k++) {
    const uintptr_t f = lc_l[j].fp[k], r = s->ra[k + 1];
    if (!f) break;
    for (int m = 0; m + 1 < n; m++)
      if (fr[m] == f && ra[m + 1] == r) { s->same[k]++; break; }
  }
  /* backward-shift delete */
  unsigned hole = j, k = (j + 1) & (LC_LIVE - 1);
  while (lc_l[k].d) {
    const unsigned home = lc_live_home(lc_l[k].d);
    if (((k - home) & (LC_LIVE - 1)) >= ((k - hole) & (LC_LIVE - 1))) { lc_l[hole] = lc_l[k]; hole = k; }
    k = (k + 1) & (LC_LIVE - 1);
  }
  lc_l[hole].d = NULL;
}

__attribute__((noinline)) void scr_labcen_rc(int op, const ScrDyn *d, int immortal) {
  (void)d;
  lc_init();
  lc_rc_total[op]++;
  if (immortal) { lc_rc_immortal[op]++; return; }
  uintptr_t ra[LC_RCDEPTH];
  lc_walk((uintptr_t)__builtin_frame_address(0), ra, NULL, LC_RCDEPTH);
  unsigned i = lc_hash(ra, LC_RCDEPTH, (unsigned)op) & (LC_RSITES - 1), probes = 0;
  while (lc_r[i].used && (lc_r[i].op != (unsigned)op || memcmp(lc_r[i].ra, ra, sizeof ra) != 0)) {
    i = (i + 1) & (LC_RSITES - 1);
    if (++probes > 256) { lc_lost_r++; return; }
  }
  if (!lc_r[i].used) { lc_r[i].used = 1; lc_r[i].op = (unsigned)op; memcpy(lc_r[i].ra, ra, sizeof ra); }
  lc_r[i].n++;
}

/* The planted population: 1,500 numbers from this function, 1,000 of them freed before it returns, 2,000 retains here. */
static ScrDyn *lc_planted_kept[500];
__attribute__((noinline)) void scr_labcen_planted_site(void) {
  ScrDyn *gone[1000];
  for (int i = 0; i < 1000; i++) {
    gone[i] = scr_dyn_new_num(1e9 + i);
    scr_dyn_retain(gone[i]);
    scr_dyn_retain(gone[i]);
  }
  for (int i = 0; i < 1000; i++) {
    scr_dyn_release(gone[i]);
    scr_dyn_release(gone[i]);
    scr_dyn_release(gone[i]);
  }
  for (int i = 0; i < 500; i++) lc_planted_kept[i] = scr_dyn_new_num(2e9 + i);
}

static void lc_dump(void) {
  const char *path = getenv("SCR_LABCEN_OUT");
  if (!path) return;
  if (getenv("SCR_LABCEN_PLANT")) scr_labcen_planted_site();
  FILE *f = fopen(path, "w");
  if (!f) return;
  fprintf(f, "B %lx\n", (unsigned long)lc_base);
  fprintf(f, "L lost_alloc=%llu lost_rc=%llu lost_live=%llu\n", lc_lost_a, lc_lost_r, lc_lost_l);
  fprintf(f, "T retain=%llu retain_immortal=%llu release=%llu release_immortal=%llu\n", lc_rc_total[0], lc_rc_immortal[0], lc_rc_total[1], lc_rc_immortal[1]);
  for (int k = 0; k < 32; k++)
    if (lc_alloc_kind[k]) fprintf(f, "K %d %llu\n", k, lc_alloc_kind[k]);
  for (unsigned i = 0; i < LC_ASITES; i++) {
    const LcAsite *s = &lc_a[i];
    if (!s->used) continue;
    fprintf(f, "A %u %llu %llu", s->kind, s->n, s->dead);
    for (int k = 0; k < LC_DEPTH; k++) fprintf(f, " %llu", s->same[k]);
    for (int k = 0; k < LC_DEPTH && s->ra[k]; k++) fprintf(f, " x%lx", (unsigned long)s->ra[k]);
    fputc('\n', f);
  }
  for (unsigned i = 0; i < LC_RSITES; i++) {
    const LcRsite *s = &lc_r[i];
    if (!s->used) continue;
    fprintf(f, "R %u %llu", s->op, s->n);
    for (int k = 0; k < LC_RCDEPTH && s->ra[k]; k++) fprintf(f, " x%lx", (unsigned long)s->ra[k]);
    fputc('\n', f);
  }
  fclose(f);
}
