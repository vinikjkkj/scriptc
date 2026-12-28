/* tdcount.c (LAB): who reads the dynamic trees the static->dyn converters (sc_td_*) build.
 *
 * LD_PRELOAD into a binary built with -finstrument-functions -DSCR_POOL_BUDGET=0 and run with SCR_CYCLE_ARENA=0 (every node is one malloc).
 * A tree = everything allocated between entering the outermost sc_td_* and leaving it. Site = (converter, function that called it).
 * Every tree: count and bytes per site, live bytes per site at the live peak of the whole heap.
 * Sampled trees (the first 20 of a site, then every TD_EVERY-th): their nodes live on their own pages, protected on return; every later access
 * faults, the faulting function is noted and the instruction is single-stepped, so no consumer can be missed. Accesses to the rc word and accesses
 * by release/trace/collector code are not reads.
 * env: TD_SYMS (nm -n --defined-only of the binary), TD_OUT (report file), TD_EVERY (199), TD_MATCH (substring of the exe path). */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <link.h>
#include <malloc.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <ucontext.h>
#include <unistd.h>

extern void *__libc_malloc(size_t);
extern void *__libc_calloc(size_t, size_t);
extern void *__libc_realloc(void *, size_t);
extern void __libc_free(void *);

#define MAGIC 0x7d5ca11ab1e7d0c5ull
#define PG 4096ull
#define MAXSITE 4096
#define MAXSAMP 60000
#define MAXSET 12
#define REGION (4ull << 30)

typedef struct { uintptr_t addr; char *name; int td, quiet; } Sym;
static Sym *syms;
static size_t nsyms;
static uintptr_t base;
static int on;

typedef struct { uintptr_t fn, caller; long trees, bytes, live, peaklive, sampled; } Site;
static Site sites[MAXSITE];
static int nsites;

typedef struct Chunk { uintptr_t p; size_t n; struct Chunk *next; } Chunk;
typedef struct { int site, nset; long hits; uintptr_t lo, hi; Chunk *chunks; long long set[MAXSET]; } Samp;
static Samp *samps;
static int nsamp;
static int *page_tree; /* per region page: sample index + 1 */
static char *region;
static size_t region_top; /* bytes used */
static long long live, peak;
static int every = 199;
static const char *outpath;

static __thread int depth, cur_site = -1, cur_samp = -1, stepping;
static __thread uintptr_t step_lo, step_hi;
/* shadow call stack (the hooks see every instrumented call): the reader is named with the nearest emitted function above it */
static __thread uintptr_t stack_fn[1 << 14];
static __thread int sp;

static int find_sym(uintptr_t rel) {
  size_t lo = 0, hi = nsyms;
  while (lo < hi) {
    size_t m = (lo + hi) / 2;
    if (syms[m].addr <= rel) lo = m + 1;
    else hi = m;
  }
  return (int)lo - 1;
}

/* small cache: fn address -> is it a converter */
static uintptr_t ck[1 << 16];
static signed char cv[1 << 16];
static int is_td(uintptr_t fn) {
  unsigned h = (unsigned)((fn >> 4) & 0xFFFF);
  if (ck[h] != fn) {
    int s = find_sym(fn - base);
    cv[h] = s >= 0 && syms[s].addr == fn - base && syms[s].td;
    ck[h] = fn;
  }
  return cv[h];
}

static int site_of(uintptr_t fn, uintptr_t caller) {
  int s = find_sym(caller - base);
  uintptr_t c = s >= 0 ? syms[s].addr : 0;
  for (int i = 0; i < nsites; i++)
    if (sites[i].fn == fn && sites[i].caller == c) return i;
  if (nsites == MAXSITE) return MAXSITE - 1;
  sites[nsites].fn = fn;
  sites[nsites].caller = c;
  return nsites++;
}

void __cyg_profile_func_enter(void *fn, void *call_site) {
  if (!on) return;
  if (sp < (1 << 14)) stack_fn[sp] = (uintptr_t)fn;
  sp++;
  if (!is_td((uintptr_t)fn)) return;
  if (depth++ != 0) return;
  cur_site = site_of((uintptr_t)fn, (uintptr_t)call_site);
  long k = ++sites[cur_site].trees;
  cur_samp = -1;
  if ((k <= 20 || k % every == 0) && nsamp < MAXSAMP && region_top + (64ull << 20) < REGION) {
    cur_samp = nsamp++;
    sites[cur_site].sampled++;
    samps[cur_samp].site = cur_site;
    region_top = (region_top + PG - 1) & ~(PG - 1);
    samps[cur_samp].lo = samps[cur_samp].hi = (uintptr_t)region + region_top;
  }
}

void __cyg_profile_func_exit(void *fn, void *call_site) {
  (void)call_site;
  if (!on) return;
  if (sp > 0) sp--;
  if (depth == 0 || !is_td((uintptr_t)fn)) return;
  if (--depth != 0) return;
  if (cur_samp >= 0) {
    Samp *s = &samps[cur_samp];
    if (s->hi > s->lo) mprotect((void *)s->lo, ((s->hi - s->lo) + PG - 1) & ~(PG - 1), PROT_NONE);
    region_top = (region_top + PG - 1) & ~(PG - 1);
  }
  cur_site = cur_samp = -1;
}

static void bump(long long d) {
  long long v = __atomic_add_fetch(&live, d, __ATOMIC_RELAXED);
  if (v > peak + (256 << 10)) {
    peak = v;
    for (int i = 0; i < nsites; i++) sites[i].peaklive = sites[i].live;
  }
}

static int in_region(const void *p) { return region != NULL && (const char *)p >= region && (const char *)p < region + REGION; }

static void *samp_alloc(size_t n) {
  Samp *s = &samps[cur_samp];
  size_t need = (n + 16 + 15) & ~(size_t)15;
  uintptr_t p = (uintptr_t)region + region_top;
  uintptr_t first = p & ~(PG - 1), last = (p + need - 1) & ~(PG - 1);
  mprotect((void *)first, last - first + PG, PROT_READ | PROT_WRITE);
  for (uintptr_t a = first; a <= last; a += PG) page_tree[(a - (uintptr_t)region) / PG] = cur_samp + 1;
  region_top += need;
  s->hi = (uintptr_t)region + region_top;
  Chunk *c = __libc_malloc(sizeof *c);
  c->p = p + 16;
  c->n = n;
  c->next = s->chunks;
  s->chunks = c;
  sites[s->site].bytes += (long)need;
  sites[s->site].live += (long)need;
  bump((long long)need);
  return (void *)(p + 16); /* fresh pages of an anonymous map: already zero */
}

static void *tagged(size_t n, int zero) {
  uint64_t *h = zero ? __libc_calloc(1, n + 16) : __libc_malloc(n + 16);
  if (h == NULL) return NULL;
  h[0] = MAGIC ^ (uint64_t)(uintptr_t)h;
  h[1] = (uint64_t)cur_site;
  size_t u = malloc_usable_size(h);
  sites[cur_site].bytes += (long)u;
  sites[cur_site].live += (long)u;
  bump((long long)u);
  return h + 2;
}

static int tag_of(const void *p, uint64_t **hp) {
  uint64_t *h = (uint64_t *)p - 2;
  if (((uintptr_t)p & 15) != 0 || h[0] != (MAGIC ^ (uint64_t)(uintptr_t)h)) return 0;
  *hp = h;
  return 1;
}

void *malloc(size_t n) {
  if (on && depth > 0) return cur_samp >= 0 ? samp_alloc(n) : tagged(n, 0);
  void *p = __libc_malloc(n);
  if (on && p != NULL) bump((long long)malloc_usable_size(p));
  return p;
}
void *calloc(size_t a, size_t b) {
  if (on && depth > 0) return cur_samp >= 0 ? samp_alloc(a * b) : tagged(a * b, 1);
  void *p = __libc_calloc(a, b);
  if (on && p != NULL) bump((long long)malloc_usable_size(p));
  return p;
}
void free(void *p) {
  if (p == NULL) return;
  if (in_region(p)) return; /* never reused */
  uint64_t *h;
  if (tag_of(p, &h)) { /* also after the report: the pointer is 16 bytes into its chunk */
    size_t u = malloc_usable_size(h);
    sites[h[1]].live -= (long)u;
    bump(-(long long)u);
    h[0] = 0;
    __libc_free(h);
    return;
  }
  if (on) bump(-(long long)malloc_usable_size(p));
  __libc_free(p);
}
void *realloc(void *p, size_t n) {
  if (p == NULL) return malloc(n);
  uint64_t *h;
  if (in_region(p)) {
    int t = page_tree[((char *)p - region) / PG] - 1;
    Samp *s = &samps[t];
    size_t old = 0;
    for (Chunk *c = s->chunks; c != NULL; c = c->next)
      if (c->p == (uintptr_t)p) { old = c->n; break; }
    void *q = __libc_malloc(n);
    if (q == NULL) return NULL;
    if (on) bump((long long)malloc_usable_size(q));
    memcpy(q, p, old < n ? old : n); /* may fault: the handler steps through it, memcpy of a realloc is not a read (quiet by address below) */
    return q;
  }
  if (tag_of(p, &h)) {
    int site = (int)h[1];
    size_t before = malloc_usable_size(h);
    uint64_t *g = __libc_realloc(h, n + 16);
    if (g == NULL) return NULL;
    size_t after = malloc_usable_size(g);
    g[0] = MAGIC ^ (uint64_t)(uintptr_t)g;
    sites[site].live += (long)after - (long)before;
    bump((long long)after - (long long)before);
    return g + 2;
  }
  size_t before = on ? malloc_usable_size(p) : 0;
  void *q = __libc_realloc(p, n);
  if (on && q != NULL) bump((long long)malloc_usable_size(q) - (long long)before);
  return q;
}

static void on_segv(int sig, siginfo_t *si, void *uc_) {
  ucontext_t *uc = uc_;
  uintptr_t a = (uintptr_t)si->si_addr;
  int t = in_region((void *)a) ? page_tree[(a - (uintptr_t)region) / PG] - 1 : -1;
  if (t < 0) {
    signal(sig, SIG_DFL);
    return;
  }
  Samp *s = &samps[t];
  uintptr_t pc = (uintptr_t)uc->uc_mcontext.gregs[REG_RIP];
  int sym = find_sym(pc - base);
  int outside = pc < base || sym < 0 || sym >= (int)nsyms - 1;
  int id = outside ? -1 : sym;
  int count = !(id >= 0 && syms[id].quiet);
  if (depth > 0) count = 0; /* inside a converter the program builds, it consumes nothing: an access here is a recycled block */
  if (count) {
    for (Chunk *c = s->chunks; c != NULL; c = c->next)
      if (a >= c->p && a < c->p + c->n + 0) {
        if (a - c->p < 16) count = 0; /* a node's collector header and reference count; a consumer that reads a node also reads its kind, past these */
        break;
      }
  }
  if (count) {
    Dl_info di;
    if (outside && dladdr((void *)pc, &di) && di.dli_fbase != (void *)base) id = -1; /* a libc routine (string compare, copy) */
    int up = -1;
    for (int k = (sp < (1 << 14) ? sp : 1 << 14) - 1; k >= 0; k--) {
      int u = find_sym(stack_fn[k] - base);
      if (u >= 0 && strncmp(syms[u].name, "sc_", 3) == 0) {
        up = u;
        break;
      }
    }
    long long key = ((long long)(up + 1) << 32) | (unsigned)(id + 1);
    int i = 0;
    while (i < s->nset && s->set[i] != key) i++;
    if (i == s->nset && s->nset < MAXSET) s->set[s->nset++] = key;
  }
  if (count && ++s->hits >= 3000) { /* read often enough to know it: stop trapping this tree */
    mprotect((void *)s->lo, ((s->hi - s->lo) + PG - 1) & ~(PG - 1), PROT_READ | PROT_WRITE);
    return;
  }
  uintptr_t lo = a & ~(PG - 1);
  if (!stepping) {
    step_lo = lo;
    step_hi = lo + PG;
  } else {
    if (lo < step_lo) step_lo = lo;
    if (lo + PG > step_hi) step_hi = lo + PG;
  }
  stepping = 1;
  mprotect((void *)lo, PG, PROT_READ | PROT_WRITE);
  uc->uc_mcontext.gregs[REG_EFL] |= 0x100;
}

static void on_trap(int sig, siginfo_t *si, void *uc_) {
  (void)sig;
  (void)si;
  ucontext_t *uc = uc_;
  if (!stepping) return;
  stepping = 0;
  for (uintptr_t a = step_lo; a < step_hi; a += PG)
    if (page_tree[(a - (uintptr_t)region) / PG] != 0) mprotect((void *)a, PG, PROT_NONE);
  uc->uc_mcontext.gregs[REG_EFL] &= ~0x100;
}

static void report(void) {
  if (!on) return;
  on = 0;
  FILE *o = fopen(outpath, "w");
  if (o == NULL) return;
  fprintf(o, "PEAK %lld sites=%d sampled=%d\n", peak, nsites, nsamp);
  for (int i = 0; i < nsites; i++) {
    int f = find_sym(sites[i].fn - base), c = find_sym(sites[i].caller);
    fprintf(o, "SITE %d td=%s caller=%s trees=%ld bytes=%ld peaklive=%ld sampled=%ld\n", i, f >= 0 ? syms[f].name : "?", c >= 0 ? syms[c].name : "?",
            sites[i].trees, sites[i].bytes, sites[i].peaklive, sites[i].sampled);
  }
  for (int i = 0; i < nsamp; i++) {
    fprintf(o, "T %d n=%ld", samps[i].site, samps[i].hits);
    for (int k = 0; k < samps[i].nset; k++) {
      int leaf = (int)(samps[i].set[k] & 0xffffffff) - 1, up = (int)(samps[i].set[k] >> 32) - 1;
      fprintf(o, " %s<%s", leaf >= 0 ? syms[leaf].name : "libc", up >= 0 ? syms[up].name : "?");
    }
    fputc('\n', o);
  }
  fclose(o);
}

void _exit(int c) {
  report();
  syscall(SYS_exit_group, c);
  for (;;) {}
}
void _Exit(int c) { _exit(c); }

static int quiet_name(const char *n) {
  static const char *const q[] = {"release", "scr_cyc", "collect_cycles", "scr_scan", "_trace", "trace__", "gcfree", "phantom", "destroy", "dec_ref", "_free", "scr_lab", "retain", "scr_dyn_keep", "mark_static_copy", "mark_fresh_copy", "origin_mark", "scr_dyn_alloc", NULL};
  for (int i = 0; q[i] != NULL; i++)
    if (strstr(n, q[i]) != NULL) return 1;
  return 0;
}

static int first_phdr(struct dl_phdr_info *info, size_t size, void *data) {
  (void)size;
  *(uintptr_t *)data = info->dlpi_addr;
  return 1;
}

__attribute__((constructor)) static void init(void) {
  char exe[512];
  ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
  const char *sp = getenv("TD_SYMS"), *match = getenv("TD_MATCH");
  outpath = getenv("TD_OUT");
  if (n <= 0 || sp == NULL || outpath == NULL || match == NULL) return;
  exe[n] = 0;
  if (strstr(exe, match) == NULL) return;
  if (getenv("TD_EVERY") != NULL) every = atoi(getenv("TD_EVERY"));
  FILE *f = fopen(sp, "r");
  if (f == NULL) return;
  size_t cap = 1 << 16;
  syms = __libc_malloc(cap * sizeof *syms);
  char line[1024];
  while (fgets(line, sizeof line, f) != NULL) {
    unsigned long a;
    char type, name[900];
    if (sscanf(line, "%lx %c %899s", &a, &type, name) != 3 || (type != 't' && type != 'T' && type != 'W')) continue;
    if (nsyms == cap) syms = __libc_realloc(syms, (cap *= 2) * sizeof *syms);
    syms[nsyms].addr = a;
    syms[nsyms].name = strdup(name);
    syms[nsyms].td = strncmp(name, "sc_td_", 6) == 0;
    syms[nsyms].quiet = quiet_name(name);
    nsyms++;
  }
  fclose(f);
  dl_iterate_phdr(first_phdr, &base);
  samps = __libc_calloc(MAXSAMP, sizeof *samps);
  page_tree = mmap(NULL, REGION / PG * sizeof *page_tree, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
  region = mmap(NULL, REGION, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
  if (page_tree == MAP_FAILED || region == MAP_FAILED || nsyms == 0) return;
  static char alt[1 << 16];
  stack_t ss = {.ss_sp = alt, .ss_size = sizeof alt};
  sigaltstack(&ss, NULL);
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
  sa.sa_sigaction = on_segv;
  sigaction(SIGSEGV, &sa, NULL);
  sa.sa_sigaction = on_trap;
  sigaction(SIGTRAP, &sa, NULL);
  on = 1;
  atexit(report);
}
