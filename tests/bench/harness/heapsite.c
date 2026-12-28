/* heapsite.c (LAB): LD_PRELOAD heap owner map. Records every live malloc/mmap block with its call stack and keeps the per-stack live bytes at the instant the total was highest.
 *   gcc -O2 -fPIC -shared -o heapsite.so heapsite.c -lpthread
 *   HS_ONLY=<exe basename> HS_OUT=<file> LD_PRELOAD=heapsite.so <exe>
 * A 3 MiB block is planted from hs_plant_three_mib(): the report must show it with exactly 3145728 bytes, or no figure of the run is trusted. */
#define _GNU_SOURCE
#include <errno.h>
#include <execinfo.h>
#include <malloc.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

extern void *__libc_malloc(size_t);
extern void *__libc_calloc(size_t, size_t);
extern void *__libc_realloc(void *, size_t);
extern void __libc_free(void *);
extern void *__libc_memalign(size_t, size_t);

#define DEPTH 20
#define NSTACK (1u << 18)
#define NPTR (1u << 24)
typedef struct { uint64_t hash; uint32_t n; void *f[DEPTH]; long long bytes, count, pbytes, pcount; } Stack;
typedef struct { uintptr_t p; uint32_t stack; size_t size; size_t phys; } Ptr;
static Stack *stacks;
static Ptr *ptrs;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static __thread int busy;
static int on;
static volatile sig_atomic_t want_now; /* HS_SIG=1: SIGUSR2 freezes the snapshot at the live state of that instant */
static int frozen;
static int shots;
static char shot_path[1100];
static long rss_kb(void) {
  long pages = 0, res = 0;
  FILE *s = fopen("/proc/self/statm", "r");
  if (s != NULL) { if (fscanf(s, "%ld %ld", &pages, &res) != 2) res = 0; fclose(s); }
  return res * (sysconf(_SC_PAGESIZE) / 1024);
}
static long long live, peak, lost, dirty, nstacks;
static struct mallinfo2 peak_mi;
/* HS_PIN=1: at every 4 MiB of new peak, the free runs of the brk heap between live blocks (by size), and the live blocks standing in pages that are
 * mostly free (under 1 KiB live in 4 KiB), per stack: what keeps those pages from ever being returned. */
static int pin_on;
static char *heap_lo;
static long long pin_peak;
static uint8_t *cells;      /* one byte per 16 bytes of heap: covered by a live chunk */
static uint32_t *page_live; /* live bytes per 4 KiB page */
static long long pin_bytes[NSTACK], pin_count[NSTACK];
static long long pin_runs[40], pin_run_bytes[40], pin_heap, pin_live, pin_pages, pin_sparse;
#define PIN_SPAN ((size_t)1 << 30)
/* the start of the brk heap as the kernel maps it */
static char *heap_start(void) {
  char *at = sbrk(0);
  FILE *m = fopen("/proc/self/maps", "r");
  if (m == NULL) return at;
  char l[512];
  while (fgets(l, sizeof l, m) != NULL)
    if (strstr(l, "[heap]") != NULL) at = (char *)(uintptr_t)strtoull(l, NULL, 16);
  fclose(m);
  return at;
}
static void pin_scan(void) {
  char *hi = sbrk(0);
  size_t span = (size_t)(hi - heap_lo);
  if (span == 0 || span > PIN_SPAN) return;
  memset(cells, 0, span / 16);
  memset(page_live, 0, (span / 4096 + 1) * sizeof *page_live);
  memset(pin_bytes, 0, sizeof pin_bytes);
  memset(pin_count, 0, sizeof pin_count);
  memset(pin_runs, 0, sizeof pin_runs);
  memset(pin_run_bytes, 0, sizeof pin_run_bytes);
  pin_live = 0;
  for (size_t i = 0; i < NPTR; i++) {
    char *p = (char *)ptrs[i].p;
    if (ptrs[i].p <= 1 || p < heap_lo + 16 || p >= hi) continue;
    size_t a = (size_t)(p - 16 - heap_lo), n = ptrs[i].phys;
    if (a + n > span) continue;
    memset(cells + a / 16, 1, n / 16);
    pin_live += (long long)n;
    for (size_t o = a; o < a + n;) {
      size_t take = 4096 - o % 4096;
      if (take > a + n - o) take = a + n - o;
      page_live[o / 4096] += (uint32_t)take;
      o += take;
    }
  }
  pin_heap = (long long)span;
  for (size_t i = 0, start = 0; i <= span / 16; i++) {
    if (i < span / 16 && !cells[i]) continue;
    size_t n = (i - start) * 16;
    if (n != 0) {
      int k = 63 - __builtin_clzll((unsigned long long)n);
      pin_runs[k]++;
      pin_run_bytes[k] += (long long)n;
    }
    start = i + 1;
  }
  pin_pages = (long long)(span / 4096);
  pin_sparse = 0;
  for (size_t k = 0; k < span / 4096; k++)
    if (page_live[k] > 0 && page_live[k] < 1024) pin_sparse++;
  for (size_t i = 0; i < NPTR; i++) {
    char *p = (char *)ptrs[i].p;
    if (ptrs[i].p <= 1 || p < heap_lo + 16 || p >= hi) continue;
    uint32_t v = page_live[(size_t)(p - heap_lo) / 4096];
    if (v > 0 && v < 1024) {
      pin_bytes[ptrs[i].stack] += (long long)ptrs[i].phys;
      pin_count[ptrs[i].stack]++;
    }
  }
}

static void *raw_mmap(size_t n);
/* HS_HOLD=1: at every 4 MiB of new peak, every live block and up to HOLDERS live blocks that contain a pointer into it (a conservative scan of the
 * malloc'd blocks: globals, stacks and registers are not read). Written to <HS_OUT>.hold, the last scan wins. */
#define HOLDERS 8
static int hold_on;
static long long hold_peak;
typedef struct { uintptr_t p; size_t phys; uint32_t stack; uint32_t h[HOLDERS]; uint32_t off[HOLDERS]; uint32_t nh; } Blk;
static Blk *blks;
#define NBLK (1u << 23)
static int blk_cmp(const void *a, const void *b) { uintptr_t x = ((const Blk *)a)->p, y = ((const Blk *)b)->p; return x < y ? -1 : x > y; }
static const char *hold_path;
static void hold_scan(void) {
  size_t n = 0;
  for (size_t i = 0; i < NPTR && n < NBLK; i++) {
    if (ptrs[i].p <= 1) continue;
    blks[n].p = ptrs[i].p; blks[n].phys = ptrs[i].phys; blks[n].stack = ptrs[i].stack; blks[n].nh = 0; n++;
  }
  qsort(blks, n, sizeof *blks, blk_cmp); /* busy is set: its own allocation is not recorded */
  for (size_t i = 0; i < n; i++) {
    if (blks[i].p % 4096 == 0) continue; /* a mapping, not a malloc block: it may no longer be readable */
    const uintptr_t *w = (const uintptr_t *)blks[i].p;
    for (size_t k = 0, m = (blks[i].phys - 8) / sizeof *w; k < m; k++) {
      uintptr_t v = w[k];
      if (v < blks[0].p || v >= blks[n - 1].p + blks[n - 1].phys) continue;
      size_t lo = 0, hi = n;
      while (hi - lo > 1) { size_t mid = (lo + hi) / 2; if (blks[mid].p <= v) lo = mid; else hi = mid; }
      Blk *to = &blks[lo];
      if (lo == i || v >= to->p + to->phys - 8 || to->nh >= HOLDERS) continue;
      if (to->nh != 0 && to->h[to->nh - 1] == (uint32_t)i) continue;
      to->off[to->nh] = (uint32_t)(k * sizeof *w);
      to->h[to->nh++] = (uint32_t)i;
    }
  }
  char path[1100];
  const char *out = hold_path != NULL ? hold_path : getenv("HS_OUT");
  snprintf(path, sizeof path, "%s.hold", out);
  FILE *o = fopen(path, "w");
  if (o == NULL) return;
  uint8_t *used = raw_mmap(NSTACK);
  for (size_t i = 0; i < n; i++) if (used != NULL) used[blks[i].stack] = 1;
  for (uint32_t i = 0; i < NSTACK; i++) {
    if (used == NULL || !used[i]) continue;
    fprintf(o, "T %u", i);
    for (uint32_t k = 0; k < stacks[i].n; k++) fprintf(o, " %lx", (unsigned long)(uintptr_t)stacks[i].f[k]);
    fputc('\n', o);
  }
  if (used != NULL) munmap(used, NSTACK);
  for (size_t i = 0; i < n; i++) {
    fprintf(o, "B %u %zu", blks[i].stack, blks[i].phys);
    for (uint32_t k = 0; k < blks[i].nh; k++) fprintf(o, " %u", blks[i].h[k]);
    fputc('\n', o);
    if (blks[i].nh != 0) { /* "O block off...": where in holder n the pointer sits */
      fprintf(o, "O %zu", i);
      for (uint32_t k = 0; k < blks[i].nh; k++) fprintf(o, " %u", blks[i].off[k]);
      fputc('\n', o);
    }
    /* "W block address w0..w5": the block's own address and first words (refcounts, headers) */
    if (blks[i].p % 4096 != 0 && blks[i].phys >= 56) {
      const uintptr_t *w = (const uintptr_t *)blks[i].p;
      fprintf(o, "W %zu %lx %lx %lx %lx %lx %lx %lx\n", i, (unsigned long)blks[i].p, (unsigned long)w[0], (unsigned long)w[1], (unsigned long)w[2], (unsigned long)w[3], (unsigned long)w[4], (unsigned long)w[5]);
    }
  }
  /* "G block address": a word of the program's own data or bss that points into a block */
  FILE *m = n != 0 ? fopen("/proc/self/maps", "r") : NULL;
  if (m != NULL) {
    char l[1200];
    unsigned long prev_end = 0;
    while (fgets(l, sizeof l, m) != NULL) {
      unsigned long a, b, ino;
      char perm[8], name[1024];
      name[0] = 0;
      if (sscanf(l, "%lx-%lx %7s %*x %*s %lu %1023s", &a, &b, perm, &ino, name) < 4) continue;
      const char *base = strrchr(name, '/');
      int mine = base != NULL && strcmp(base + 1, program_invocation_short_name) == 0;
      int bss = name[0] == 0 && a == prev_end;
      if (perm[1] != 'w' || (!mine && !bss)) continue;
      prev_end = b;
      for (const uintptr_t *w = (const uintptr_t *)a; w < (const uintptr_t *)b; w++) {
        uintptr_t v = *w;
        if (v < blks[0].p || v >= blks[n - 1].p + blks[n - 1].phys) continue;
        size_t lo = 0, hi = n;
        while (hi - lo > 1) { size_t mid = (lo + hi) / 2; if (blks[mid].p <= v) lo = mid; else hi = mid; }
        if (v >= blks[lo].p + blks[lo].phys - 8) continue;
        fprintf(o, "G %zu %lx\n", lo, (unsigned long)(uintptr_t)w);
      }
    }
    fclose(m);
  }
  fclose(o);
}

static void *raw_mmap(size_t n) {
  long r = syscall(SYS_mmap, NULL, n, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0L);
  return r == -1 ? NULL : (void *)r;
}
static size_t ph(uintptr_t p) { return (size_t)(((uint64_t)p * 0x9E3779B97F4A7C15ull) >> 40) & (NPTR - 1); }

static __attribute__((noinline)) uint32_t stack_id(void) {
  void *f[DEPTH + 3];
  int n = backtrace(f, DEPTH + 3);
  uint64_t h = 1469598103934665603ull;
  int from = n > 3 ? 3 : 0; /* drop stack_id, add, the interposer */
  for (int i = from; i < n; i++) { h ^= (uintptr_t)f[i]; h *= 1099511628211ull; }
  if (h == 0) h = 1;
  uint32_t i = (uint32_t)(h & (NSTACK - 1));
  for (uint32_t k = 0; k < NSTACK; k++, i = (i + 1) & (NSTACK - 1)) {
    if (stacks[i].hash == h) return i;
    if (stacks[i].hash == 0) {
      if (nstacks > NSTACK / 2) break;
      nstacks++;
      stacks[i].hash = h;
      stacks[i].n = (uint32_t)(n - from);
      memcpy(stacks[i].f, f + from, (size_t)(n - from) * sizeof(void *));
      return i;
    }
  }
  lost++;
  return 0;
}

static void snapshot(void) {
  if (frozen || live <= peak + (256 << 10)) return;
  peak = live;
  for (uint32_t i = 0; i < NSTACK; i++) { stacks[i].pbytes = stacks[i].bytes; stacks[i].pcount = stacks[i].count; }
  peak_mi = mallinfo2();
  if (pin_on && live > pin_peak + (4 << 20)) {
    pin_peak = live;
    pin_scan();
  }
  if (hold_on && live > hold_peak + (4 << 20)) {
    hold_peak = live;
    hold_scan();
  }
  dirty = 1;
}

static __attribute__((noinline)) void add(void *p, size_t size, int mapped) {
  if (!on || busy || p == NULL) return;
  busy = 1;
  size_t phys = mapped ? (size + 4095) & ~(size_t)4095 : malloc_usable_size(p) + 8;
  pthread_mutex_lock(&lock);
  uint32_t s = stack_id();
  size_t i = ph((uintptr_t)p);
  for (size_t k = 0; k < 4096; k++, i = (i + 1) & (NPTR - 1)) {
    if (ptrs[i].p <= 1) {
      ptrs[i].p = (uintptr_t)p; ptrs[i].stack = s; ptrs[i].size = size; ptrs[i].phys = phys;
      stacks[s].bytes += (long long)phys; stacks[s].count++;
      live += (long long)phys;
      snapshot();
      goto done;
    }
  }
  lost++;
done:
  pthread_mutex_unlock(&lock);
  busy = 0;
}

static void del(void *p) {
  if (!on || busy || p == NULL) return;
  busy = 1;
  pthread_mutex_lock(&lock);
  size_t i = ph((uintptr_t)p);
  for (size_t k = 0; k < 4096; k++, i = (i + 1) & (NPTR - 1)) {
    if (ptrs[i].p == (uintptr_t)p) {
      uint32_t s = ptrs[i].stack;
      stacks[s].bytes -= (long long)ptrs[i].phys; stacks[s].count--;
      live -= (long long)ptrs[i].phys;
      ptrs[i].p = 1; /* tombstone */
      break;
    }
    if (ptrs[i].p == 0) break;
  }
  pthread_mutex_unlock(&lock);
  busy = 0;
}

void *malloc(size_t n) { void *p = __libc_malloc(n); add(p, n, 0); return p; }
void *calloc(size_t a, size_t b) { void *p = __libc_calloc(a, b); add(p, a * b, 0); return p; }
void free(void *p) { del(p); __libc_free(p); }
void *realloc(void *o, size_t n) {
  del(o);
  void *p = __libc_realloc(o, n);
  if (p != NULL) add(p, n, 0);
  else if (n != 0 && o != NULL) add(o, malloc_usable_size(o), 0);
  return p;
}
void *memalign(size_t a, size_t n) { void *p = __libc_memalign(a, n); add(p, n, 0); return p; }
void *aligned_alloc(size_t a, size_t n) { void *p = __libc_memalign(a, n); add(p, n, 0); return p; }
int posix_memalign(void **out, size_t a, size_t n) {
  void *p = __libc_memalign(a, n);
  if (p == NULL) return ENOMEM;
  add(p, n, 0);
  *out = p;
  return 0;
}
/* Writable anonymous maps count at once; a PROT_NONE reservation counts as it is committed by mprotect. */
void *mmap(void *a, size_t n, int prot, int flags, int fd, off_t off) {
  long r = syscall(SYS_mmap, a, n, prot, flags, fd, off);
  void *p = r == -1 ? MAP_FAILED : (void *)r;
  if (p != MAP_FAILED && (flags & MAP_ANONYMOUS) && (prot & PROT_WRITE)) { del(p); add(p, n, 1); }
  return p;
}
int mprotect(void *a, size_t n, int prot) {
  int r = (int)syscall(SYS_mprotect, a, n, prot);
  if (r == 0 && (prot & PROT_WRITE)) { del(a); add(a, n, 1); } /* a recommit of the same region replaces its entry */
  return r;
}
int munmap(void *a, size_t n) { del(a); return (int)syscall(SYS_munmap, a, n); }

static const char *outpath;
static void dump_to(const char *to) {
  if (!on || to == NULL) return;
  busy = 1;
  pthread_mutex_lock(&lock);
  if (dirty) {
    char tmp[1024];
    snprintf(tmp, sizeof tmp, "%s.tmp", to);
    FILE *o = fopen(tmp, "w");
    if (o != NULL) {
      fprintf(o, "PEAK %lld lost=%lld stacks=%lld\n", peak, lost, nstacks);
      fprintf(o, "MALLINFO arena=%zu uordblks=%zu fordblks=%zu keepcost=%zu hblkhd=%zu\n", peak_mi.arena, peak_mi.uordblks, peak_mi.fordblks, peak_mi.keepcost, peak_mi.hblkhd);
      for (uint32_t i = 0; i < NSTACK; i++) {
        if (stacks[i].hash == 0 || stacks[i].pbytes <= 0) continue;
        fprintf(o, "S %lld %lld", stacks[i].pbytes, stacks[i].pcount);
        for (uint32_t k = 0; k < stacks[i].n; k++) fprintf(o, " %lx", (unsigned long)(uintptr_t)stacks[i].f[k]);
        fputc('\n', o);
      }
      if (pin_on) {
        fprintf(o, "PINSUM heap=%lld live_in_heap=%lld at_live=%lld pages=%lld sparse_pages=%lld\n", pin_heap, pin_live, pin_peak, pin_pages, pin_sparse);
        for (int k = 0; k < 40; k++)
          if (pin_runs[k] != 0) fprintf(o, "RUN %d %lld %lld\n", k, pin_runs[k], pin_run_bytes[k]);
        for (uint32_t i = 0; i < NSTACK; i++) {
          if (stacks[i].hash == 0 || pin_bytes[i] <= 0) continue;
          fprintf(o, "P %lld %lld", pin_bytes[i], pin_count[i]);
          for (uint32_t k = 0; k < stacks[i].n; k++) fprintf(o, " %lx", (unsigned long)(uintptr_t)stacks[i].f[k]);
          fputc('\n', o);
        }
      }
      FILE *m = fopen("/proc/self/maps", "r");
      if (m != NULL) {
        char l[512];
        while (fgets(l, sizeof l, m) != NULL) fprintf(o, "M %s", l);
        fclose(m);
      }
      fclose(o);
      rename(tmp, to);
    }
    dirty = 0;
  }
  pthread_mutex_unlock(&lock);
  busy = 0;
}
static void dump(void) { if (getenv("HS_SIG") == NULL) dump_to(outpath); }
static void on_sig(int s) { (void)s; want_now = 1; }
static void take_now(void) {
  busy = 1;
  pthread_mutex_lock(&lock);
  for (uint32_t i = 0; i < NSTACK; i++) { stacks[i].pbytes = stacks[i].bytes; stacks[i].pcount = stacks[i].count; }
  peak = live; peak_mi = mallinfo2(); dirty = 1;
  if (heap_lo != NULL && cells != NULL) { pin_peak = live; pin_scan(); }
  snprintf(shot_path, sizeof shot_path, "%s.%d", outpath, ++shots);
  if (hold_on) { hold_path = shot_path; hold_scan(); }
  pthread_mutex_unlock(&lock);
  busy = 0;
  dump_to(shot_path);
  busy = 1;
  long r0 = rss_kb();
  struct timespec a, b;
  clock_gettime(CLOCK_MONOTONIC, &a);
  int released = malloc_trim(0);
  clock_gettime(CLOCK_MONOTONIC, &b);
  long r1 = rss_kb();
  struct mallinfo2 m = mallinfo2();
  FILE *o = fopen(shot_path, "a");
  if (o != NULL) {
    fprintf(o, "TRIM rss_before_kb=%ld rss_after_kb=%ld released=%d us=%ld arena_kb=%zu inuse_kb=%zu free_kb=%zu mmapped_kb=%zu topfree_kb=%zu\n", r0, r1, released,
      (long)((b.tv_sec - a.tv_sec) * 1000000L + (b.tv_nsec - a.tv_nsec) / 1000L), m.arena / 1024, m.uordblks / 1024, m.fordblks / 1024, m.hblkhd / 1024, m.keepcost / 1024);
    fclose(o);
  }
  busy = 0;
}
static void *writer(void *x) {
  (void)x;
  for (;;) { usleep(250000); if (want_now) { want_now = 0; take_now(); } dump(); }
  return NULL;
}
void _Exit(int c) { dump(); syscall(SYS_exit_group, c); __builtin_unreachable(); }
void _exit(int c) { dump(); syscall(SYS_exit_group, c); __builtin_unreachable(); }

static void *planted;
static __attribute__((noinline)) void hs_plant_three_mib(void) {
  planted = malloc(3145728);
  if (planted != NULL) memset(planted, 0x5a, 3145728);
  __asm__ volatile("" ::: "memory");
}
__attribute__((constructor)) static void hs_init(void) {
  const char *only = getenv("HS_ONLY");
  outpath = getenv("HS_OUT");
  if (only == NULL || outpath == NULL || strcmp(only, program_invocation_short_name) != 0) return;
  stacks = raw_mmap(sizeof(Stack) * (size_t)NSTACK);
  ptrs = raw_mmap(sizeof(Ptr) * (size_t)NPTR);
  if (stacks == NULL || ptrs == NULL) return;
  busy = 1;
  void *f[4];
  backtrace(f, 4); /* loads libgcc before the hooks are live */
  atexit(dump);
  pthread_t t;
  if (pthread_create(&t, NULL, writer, NULL) == 0) pthread_detach(t);
  if (getenv("HS_PIN") != NULL) {
    heap_lo = heap_start();
    cells = raw_mmap(PIN_SPAN / 16);
    page_live = raw_mmap((PIN_SPAN / 4096 + 1) * sizeof *page_live);
    pin_on = cells != NULL && page_live != NULL;
  }
  if (getenv("HS_HOLD") != NULL) {
    blks = raw_mmap(sizeof(Blk) * (size_t)NBLK);
    hold_on = blks != NULL;
  }
  if (getenv("HS_SIG") != NULL) { frozen = 1; signal(SIGUSR2, on_sig); }
  busy = 0;
  on = 1;
  hs_plant_three_mib();
}
