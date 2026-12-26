/* heapsite.c (LAB): LD_PRELOAD heap owner map. Records every live malloc/mmap block with its call stack and keeps the per-stack live bytes at the instant the total was highest.
 *   gcc -O2 -fPIC -shared -o heapsite.so heapsite.c -lpthread
 *   HS_ONLY=<exe basename> HS_OUT=<file> LD_PRELOAD=heapsite.so <exe>
 * A 3 MiB block is planted from hs_plant_three_mib(): the report must show it with exactly 3145728 bytes, or no figure of the run is trusted. */
#define _GNU_SOURCE
#include <errno.h>
#include <execinfo.h>
#include <malloc.h>
#include <pthread.h>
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
static void *writer(void *x) {
  (void)x;
  for (;;) { usleep(250000); dump(); }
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
  busy = 0;
  on = 1;
  hs_plant_three_mib();
}
