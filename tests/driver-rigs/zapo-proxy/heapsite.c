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
  if (live <= peak + (256 << 10)) return;
  peak = live;
  for (uint32_t i = 0; i < NSTACK; i++) { stacks[i].pbytes = stacks[i].bytes; stacks[i].pcount = stacks[i].count; }
  peak_mi = mallinfo2();
  if (pin_on && live > pin_peak + (4 << 20)) {
    pin_peak = live;
    pin_scan();
  }
  dirty = 1;
}

/* mbedTLS record buffers (16 KiB plus overhead, two per live TLS context): live now and the most since the last sample. */
#define TLSBUF(n) ((n) >= 16500 && (n) <= 17500)
static long tlsbuf, tlsbuf_max;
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
      if (!mapped && TLSBUF(size) && ++tlsbuf > tlsbuf_max) tlsbuf_max = tlsbuf;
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
      if (TLSBUF(ptrs[i].size)) tlsbuf--;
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
  if (p != MAP_FAILED && (flags & MAP_ANONYMOUS) && (prot & PROT_WRITE)) add(p, n, 1);
  return p;
}
int mprotect(void *a, size_t n, int prot) {
  int r = (int)syscall(SYS_mprotect, a, n, prot);
  if (r == 0 && (prot & PROT_WRITE)) add(a, n, 1);
  return r;
}
int munmap(void *a, size_t n) { del(a); return (int)syscall(SYS_munmap, a, n); }

static const char *outpath;
static void dump(void) {
  if (!on || outpath == NULL) return;
  busy = 1;
  pthread_mutex_lock(&lock);
  if (dirty) {
    char tmp[1024];
    snprintf(tmp, sizeof tmp, "%s.tmp", outpath);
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
      rename(tmp, outpath);
    }
    dirty = 0;
  }
  pthread_mutex_unlock(&lock);
  busy = 0;
}
/* SIGUSR2: the live blocks NOW, by stack, with the bytes of them that are resident (mincore), and what the kernel and glibc say. */
static volatile sig_atomic_t asked;
static int samples;
static void on_ask(int s) { (void)s; asked = 1; }
static long long res[NSTACK];
/* Resident kB by kind of mapping. */
static void by_mapping(FILE *o, const char *when) {
  FILE *m = fopen("/proc/self/smaps", "r");
  if (m == NULL) return;
  char l[512];
  long heap = 0, anon = 0, stack = 0, file = 0, own = 0, v;
  int kind = 1;
  while (fgets(l, sizeof l, m) != NULL) {
    unsigned long lo, hi;
    char perms[8];
    int at = 0;
    if (sscanf(l, "%lx-%lx %7s %*s %*s %*s %n", &lo, &hi, perms, &at) == 3) {
      const char *path = l + at;
      if ((uintptr_t)stacks == lo || (uintptr_t)ptrs == lo || (cells != NULL && (uintptr_t)cells == lo) || strstr(path, "heapsite") != NULL) kind = 4;
      else if (strncmp(path, "[heap]", 6) == 0) kind = 0;
      else if (strncmp(path, "[stack", 6) == 0) kind = 2;
      else if (path[0] == '/') kind = 3;
      else kind = 1;
    } else if (sscanf(l, "Rss: %ld", &v) == 1) {
      if (kind == 0) heap += v;
      else if (kind == 1) anon += v;
      else if (kind == 2) stack += v;
      else if (kind == 3) file += v;
      else own += v;
    }
  }
  fclose(m);
  struct mallinfo2 mi = mallinfo2();
  fprintf(o, "MAPS %s heap=%ld anon=%ld stack=%ld file=%ld heapsite=%ld uordblks=%zu fordblks=%zu hblkhd=%zu\n", when, heap, anon, stack, file, own,
          mi.uordblks >> 10, mi.fordblks >> 10, mi.hblkhd >> 10);
}
/* The most resident memory since the last sample, with the sockets and record buffers alive at that moment. */
static long top_rss, top_sockets, top_tlsbuf, max_sockets;
static void watch(void) {
  FILE *m = fopen("/proc/self/statm", "r");
  if (m == NULL) return;
  long size = 0, pages = 0;
  if (fscanf(m, "%ld %ld", &size, &pages) != 2) pages = 0;
  fclose(m);
  long sockets = 0;
  char path[64], link[64];
  for (int fd = 0; fd < 1024; fd++) {
    snprintf(path, sizeof path, "/proc/self/fd/%d", fd);
    ssize_t n = readlink(path, link, sizeof link - 1);
    if (n > 7 && strncmp(link, "socket:", 7) == 0) sockets++;
  }
  if (sockets > max_sockets) max_sockets = sockets;
  if (pages * 4 > top_rss) {
    top_rss = pages * 4;
    top_sockets = sockets;
    top_tlsbuf = tlsbuf;
  }
}
static void sample(void) {
  if (outpath == NULL) return;
  busy = 1;
  pthread_mutex_lock(&lock);
  char path[1024];
  snprintf(path, sizeof path, "%s.%d", outpath, ++samples);
  FILE *o = fopen(path, "w");
  if (o != NULL) {
    memset(res, 0, sizeof res);
    long long resident = 0;
    for (size_t i = 0; i < NPTR; i++) {
      if (ptrs[i].p <= 1) continue;
      uintptr_t a = ptrs[i].p, e = a + ptrs[i].size, pg = a & ~(uintptr_t)4095;
      for (; pg < e; pg += 4096) {
        unsigned char v = 0;
        if (syscall(SYS_mincore, (void *)pg, (size_t)4096, &v) != 0 || (v & 1) == 0) continue;
        uintptr_t lo = pg > a ? pg : a, hi = pg + 4096 < e ? pg + 4096 : e;
        res[ptrs[i].stack] += (long long)(hi - lo);
        resident += (long long)(hi - lo);
      }
    }
    struct mallinfo2 mi = mallinfo2();
    fprintf(o, "SAMPLE live=%lld live_resident=%lld lost=%lld arena=%zu uordblks=%zu fordblks=%zu hblkhd=%zu\n", live, resident, lost, mi.arena,
            mi.uordblks, mi.fordblks, mi.hblkhd);
    for (uint32_t i = 0; i < NSTACK; i++) {
      if (stacks[i].hash == 0 || stacks[i].bytes <= 0) continue;
      fprintf(o, "S %lld %lld %lld", stacks[i].bytes, stacks[i].count, res[i]);
      for (uint32_t k = 0; k < stacks[i].n; k++) fprintf(o, " %lx", (unsigned long)(uintptr_t)stacks[i].f[k]);
      fputc('\n', o);
    }
    const char *files[] = {"/proc/self/status", "/proc/self/smaps_rollup", "/proc/self/maps"};
    for (int f = 0; f < 3; f++) {
      FILE *m = fopen(files[f], "r");
      if (m == NULL) continue;
      char l[512];
      while (fgets(l, sizeof l, m) != NULL) fprintf(o, "%s %s", f == 2 ? "M" : "K", l);
      fclose(m);
    }
    fprintf(o, "TOP rss=%ld sockets=%ld tlsbuf=%ld max_sockets=%ld max_tlsbuf=%ld now_tlsbuf=%ld\n", top_rss, top_sockets, top_tlsbuf, max_sockets, tlsbuf_max, tlsbuf);
    top_rss = max_sockets = 0;
    tlsbuf_max = tlsbuf;
    by_mapping(o, "asked");
    /* control: what malloc_trim gives back was free memory */
    const char *trim = getenv("HS_TRIM");
    if (trim != NULL && atoi(trim) == samples) {
      malloc_trim(0);
      by_mapping(o, "trimmed");
    }
    fclose(o);
  }
  pthread_mutex_unlock(&lock);
  busy = 0;
}
static void *writer(void *x) {
  (void)x;
  for (;;) {
    usleep(20000);
    busy = 1;
    watch();
    busy = 0;
    if (asked) { asked = 0; sample(); }
  }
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
  signal(SIGUSR2, on_ask);
  pthread_t t;
  if (pthread_create(&t, NULL, writer, NULL) == 0) pthread_detach(t);
  if (getenv("HS_PIN") != NULL) {
    heap_lo = heap_start();
    cells = raw_mmap(PIN_SPAN / 16);
    page_live = raw_mmap((PIN_SPAN / 4096 + 1) * sizeof *page_live);
    pin_on = cells != NULL && page_live != NULL;
  }
  busy = 0;
  on = 1;
  hs_plant_three_mib();
}
