/* holes.so (LAB): LD_PRELOAD on the SHIPPED binary. Records the call stack of every live malloc block in raw mappings (never in brk), and on request
 * (<HS_OUT>.go holds a number n) forks; the child walks the glibc chunks and the runtime's 64 KiB cycle arenas of [heap] and writes <HS_OUT>.n.
 * The child then plants CTRL_PAGES pages of one live 64 B chunk each in a block of its own and walks them: the analyser must find exactly that.
 *   gcc -O2 -fPIC -shared -o holes.so holes.c -lpthread */
#define _GNU_SOURCE
#include <errno.h>
#include <execinfo.h>
#include <fcntl.h>
#include <malloc.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

extern void *__libc_malloc(size_t);
extern void *__libc_calloc(size_t, size_t);
extern void *__libc_realloc(void *, size_t);
extern void __libc_free(void *);
extern void *__libc_memalign(size_t, size_t);

#define DEPTH 14
#define NSTACK (1u << 18)
#define NPTR (1u << 23)
#define CTRL_PAGES 24
typedef struct { uint64_t hash; uint32_t n; void *f[DEPTH]; } Stack;
typedef struct { uintptr_t p; uint32_t stack; } Ptr;
static Stack *stacks;
static Ptr *ptrs;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static __thread int busy;
static int on;
static long long lost, nstacks;
static const char *outpath;

static void *raw_mmap(size_t n) {
  long r = syscall(SYS_mmap, NULL, n, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0L);
  return r == -1 ? NULL : (void *)r;
}
static size_t ph(uintptr_t p) { return (size_t)(((uint64_t)p * 0x9E3779B97F4A7C15ull) >> 40) & (NPTR - 1); }
static __attribute__((noinline)) uint32_t stack_id(void) {
  void *f[DEPTH + 3];
  int n = backtrace(f, DEPTH + 3);
  int from = n > 3 ? 3 : 0;
  uint64_t h = 1469598103934665603ull;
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
static __attribute__((noinline)) void add(void *p) {
  if (!on || busy || p == NULL) return;
  busy = 1;
  pthread_mutex_lock(&lock);
  uint32_t s = stack_id();
  size_t i = ph((uintptr_t)p);
  size_t k = 0;
  for (; k < 4096; k++, i = (i + 1) & (NPTR - 1))
    if (ptrs[i].p <= 1) { ptrs[i].p = (uintptr_t)p; ptrs[i].stack = s; break; }
  if (k == 4096) lost++;
  pthread_mutex_unlock(&lock);
  busy = 0;
}
static size_t find(uintptr_t p) {
  size_t i = ph(p);
  for (size_t k = 0; k < 4096; k++, i = (i + 1) & (NPTR - 1)) {
    if (ptrs[i].p == p) return i;
    if (ptrs[i].p == 0) break;
  }
  return (size_t)-1;
}
static void del(void *p) {
  if (!on || busy || p == NULL) return;
  busy = 1;
  pthread_mutex_lock(&lock);
  size_t i = find((uintptr_t)p);
  if (i != (size_t)-1) ptrs[i].p = 1;
  pthread_mutex_unlock(&lock);
  busy = 0;
}
void *malloc(size_t n) { void *p = __libc_malloc(n); add(p); return p; }
void *calloc(size_t a, size_t b) { void *p = __libc_calloc(a, b); add(p); return p; }
void free(void *p) { del(p); __libc_free(p); }
void *realloc(void *o, size_t n) {
  del(o);
  void *p = __libc_realloc(o, n);
  if (p != NULL) add(p);
  else if (n != 0) add(o);
  return p;
}
void *memalign(size_t a, size_t n) { void *p = __libc_memalign(a, n); add(p); return p; }
void *aligned_alloc(size_t a, size_t n) { void *p = __libc_memalign(a, n); add(p); return p; }
int posix_memalign(void **out, size_t a, size_t n) {
  void *p = __libc_memalign(a, n);
  if (p == NULL) return ENOMEM;
  add(p);
  *out = p;
  return 0;
}

/* the child's writer: a static buffer and raw write(2), so writing the dump allocates nothing */
static int ofd;
static char obuf[1 << 16];
static size_t olen;
static void flush(void) {
  for (size_t at = 0; at < olen;) {
    ssize_t w = write(ofd, obuf + at, olen - at);
    if (w <= 0) _exit(9);
    at += (size_t)w;
  }
  olen = 0;
}
static void out(const char *fmt, ...) {
  if (olen > sizeof obuf - 2048) flush();
  va_list a;
  va_start(a, fmt);
  olen += (size_t)vsnprintf(obuf + olen, 2048, fmt, a);
  va_end(a);
}

typedef struct { void *next, **prevp, *raw, *freelist; unsigned char *bump, *lim; uint32_t used, stride; uint8_t blk, avail, vm; uint16_t gone, cand; } Chunk;
static uintptr_t lo;

/* the words of a live region that point into [heap]: "E from word to" (offsets), the edges the holder analysis climbs */
static uintptr_t hend;
static int edges = 1;
static void refs(const char *tag, unsigned long from, uintptr_t a, uintptr_t e) {
  if (!edges) return;
  for (uintptr_t w = a; w + 8 <= e; w += 8) {
    uintptr_t v = *(uintptr_t *)w;
    if (v >= lo && v < hend) out("%s %lu %lu %lu\n", tag, from, (unsigned long)(w - a), (unsigned long)(v - lo));
  }
}

static void walk(uintptr_t p, uintptr_t end) {
  while (p + 32 <= end) {
    size_t sz = *(size_t *)(p + 8) & ~(size_t)7;
    if (sz < 32 || (sz & 15) || p + sz > end) { out("BAD %lx\n", (unsigned long)(p - lo)); return; }
    if (p + sz + 16 > end) { out("T %lu %zu\n", (unsigned long)(p - lo), sz); return; }
    int inuse = *(size_t *)(p + sz + 8) & 1;
    uintptr_t user = p + 16;
    size_t at = inuse ? find(user) : (size_t)-1;
    Chunk *c = (Chunk *)((user + 255) & ~(uintptr_t)255);
    if (inuse && sz >= 65552 && sz <= 65600 && c->raw == (void *)user && c->stride >= 16 && c->stride <= 264 && !(c->stride & 7)) {
      uintptr_t base = (uintptr_t)c, cs = base + 256, bump = (uintptr_t)c->bump;
      size_t n = (bump - cs) / c->stride, nf = 0;
      static uint8_t isfree[65536 / 16 + 2];
      memset(isfree, 0, sizeof isfree);
      for (void *h = c->freelist; h && nf <= n; h = *(void **)((char *)h + 8), nf++) {
        uintptr_t a = (uintptr_t)h;
        if (a < cs || a >= bump || (a - cs) % c->stride) { out("BADFREE %lx\n", (unsigned long)(a - lo)); break; }
        isfree[(a - cs) / c->stride] = 1;
      }
      out("A %lu %zu %lu %u %zu %u %lu %lu %u\n", (unsigned long)(p - lo), sz, (unsigned long)(base - lo), c->stride, n, c->used, (unsigned long)(bump - lo), (unsigned long)((uintptr_t)c->lim - lo), c->gone);
      out("AC %lu %u\n", (unsigned long)(p - lo), c->cand);
      out("B ");
      for (size_t i = 0; i < n; i++) {
        unsigned char *h = (unsigned char *)(cs + i * c->stride);
        if (isfree[i]) out("-,");
        else out("%u,", (unsigned)(h[3] | ((*(uint32_t *)(h + 4) >> 28) << 8)));
      }
      out("\n");
      for (size_t i = 0; i < n; i++)
        if (!isfree[i]) refs("E", (unsigned long)(cs + i * c->stride - lo), cs + i * c->stride, cs + (i + 1) * c->stride);
    } else {
      out("C %lu %zu %d %d\n", (unsigned long)(p - lo), sz, inuse, at == (size_t)-1 ? -1 : (int)ptrs[at].stack);
      if (inuse) refs("E", (unsigned long)(p - lo), user, p + sz + 8);
    }
    p += sz;
  }
}

static void analyse(const char *to) {
  ofd = open(to, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (ofd < 0) _exit(8);
  uintptr_t hi = 0;
  lo = 0;
  static char maps[1 << 20];
  int fd = open("/proc/self/maps", O_RDONLY);
  size_t len = 0;
  for (ssize_t n; fd >= 0 && (n = read(fd, maps + len, sizeof maps - 1 - len)) > 0;) len += (size_t)n;
  maps[len] = 0;
  for (char *l = maps; l && *l;) {
    char *e = strchr(l, '\n');
    if (e) *e = 0;
    unsigned long a, b;
    if (strstr(l, "[heap]") && sscanf(l, "%lx-%lx", &a, &b) == 2) { lo = a; hi = b; }
    out("M %s\n", l);
    l = e ? e + 1 : NULL;
  }
  if (!lo) _exit(7);
  struct mallinfo2 m = mallinfo2();
  out("H %lu %lu lost=%lld stacks=%lld\n", (unsigned long)lo, (unsigned long)(hi - lo), lost, nstacks);
  out("MI %zu %zu %zu %zu\n", m.arena, m.uordblks, m.fordblks, m.hblkhd);
  int pm = open("/proc/self/pagemap", O_RDONLY);
  out("R ");
  for (size_t i = 0, npg = (hi - lo) / 4096; i < npg; i++) {
    uint64_t e = 0;
    if (pread(pm, &e, 8, (off_t)((lo / 4096 + i) * 8)) != 8) e = 0;
    out("%c", (e >> 63) & 1 ? '1' : '0');
  }
  out("\n");
  hend = (uintptr_t)sbrk(0);
  walk(lo, hend);
  /* blocks outside [heap] (mmapped, other arenas): "X id size stack" and their edges "EX id word to" */
  for (size_t i = 0, k = 0; i < NPTR; i++) {
    uintptr_t p = ptrs[i].p;
    if (p <= 1 || (p >= lo && p < hend)) continue;
    size_t n = malloc_usable_size((void *)p);
    out("X %zu %zu %u\n", k, n, ptrs[i].stack);
    refs("EX", (unsigned long)k, p, p + n);
    k++;
  }
  /* roots: the writable segments of the executable and the anonymous memory right after them: "G address to" */
  {
    const char *me = getenv("HH_EXE");
    unsigned long prev = 0;
    for (char *l = maps; me && l < maps + len; l += strlen(l) + 1) {
      unsigned long a, b;
      char perm[8];
      if (sscanf(l, "%lx-%lx %7s", &a, &b, perm) != 3) continue;
      int mine = strstr(l, me) != NULL, bss = a == prev && strchr(l, '/') == NULL && strchr(l, '[') == NULL;
      if (perm[1] != 'w' || (!mine && !bss)) continue;
      prev = b;
      for (uintptr_t w = a; w < b; w += 8) {
        uintptr_t v = *(uintptr_t *)w;
        if (v >= lo && v < hend) out("G %lu %lu\n", (unsigned long)w, (unsigned long)(v - lo));
      }
    }
  }
  for (uint32_t i = 0; i < NSTACK; i++) {
    if (stacks[i].hash == 0) continue;
    out("S %u", i);
    for (uint32_t k = 0; k < stacks[i].n; k++) out(" %lx", (unsigned long)(uintptr_t)stacks[i].f[k]);
    out("\n");
  }
  const char *tr = getenv("HH_TRACEOFF"), *bs = getenv("HH_EXE");
  uintptr_t tab = tr ? strtoull(tr, 0, 16) : 0, exe = 0;
  for (char *l = maps; bs && l < maps + len; l += strlen(l) + 1) {
    if (strstr(l, bs)) { exe = strtoull(l, 0, 16); break; }
  }
  if (tab && tab < exe) tab += exe;
  if (tab)
    for (int k = 1; k < 4096; k++)
      if (((uintptr_t *)tab)[k]) out("K %d %lx\n", k, (unsigned long)((uintptr_t *)tab)[k]);
  /* the control: fake chunks written inside one block of this process's own heap, after every figure above was taken */
  mallopt(M_MMAP_THRESHOLD, 1 << 28);
  size_t want = (CTRL_PAGES + 3) * 4096;
  char *blk = __libc_malloc(want);
  if (blk) {
    memset(blk, 0, want);
    uintptr_t bp = (uintptr_t)blk - 16, sz = *(size_t *)(bp + 8) & ~(size_t)7;
    uintptr_t a = ((bp + 64) + 4095) & ~(uintptr_t)4095;
    *(size_t *)(bp + 8) = (a - bp) | (*(size_t *)(bp + 8) & 1);
    for (int i = 0; i < CTRL_PAGES; i++) {
      uintptr_t q = a + (uintptr_t)i * 4096;
      *(size_t *)(q + 8) = 64 | (i == 0 ? 1 : 0); /* the chunk before the first is in use, the one before every other is free */
      *(size_t *)(q + 64 + 8) = (4096 - 64) | 1;
    }
    uintptr_t t = a + (uintptr_t)CTRL_PAGES * 4096;
    *(size_t *)(t + 8) = (bp + sz - t); /* the filler after the last free chunk; the chunk after the block keeps its bit */
    out("CTRL %lu %d\n", (unsigned long)(a - lo), CTRL_PAGES);
    edges = 0;
    walk(a, t + 16);
  }
  out("END\n");
  flush();
}

static void *watcher(void *x) {
  (void)x;
  busy = 1;
  char go[1100], to[1200], n[32];
  snprintf(go, sizeof go, "%s.go", outpath);
  for (;;) {
    usleep(200000);
    int fd = open(go, O_RDONLY);
    if (fd < 0) continue;
    ssize_t r = read(fd, n, sizeof n - 1);
    close(fd);
    if (r <= 0) continue;
    n[r] = 0;
    snprintf(to, sizeof to, "%s.%d", outpath, atoi(n));
    pthread_mutex_lock(&lock);
    pid_t c = fork();
    if (c == 0) { pthread_mutex_unlock(&lock); analyse(to); _exit(0); }
    pthread_mutex_unlock(&lock);
    int st = 0;
    if (c > 0) while (waitpid(c, &st, 0) < 0 && errno == EINTR) {}
    char note[64];
    int len = snprintf(note, sizeof note, "walker child status %d\n", st);
    if (write(2, note, (size_t)len) < 0) {}
    unlink(go);
  }
  return NULL;
}
__attribute__((constructor)) static void start(void) {
  const char *only = getenv("HS_ONLY");
  outpath = getenv("HS_OUT");
  if (only == NULL || outpath == NULL || strcmp(only, program_invocation_short_name) != 0) return;
  stacks = raw_mmap(sizeof(Stack) * (size_t)NSTACK);
  ptrs = raw_mmap(sizeof(Ptr) * (size_t)NPTR);
  if (stacks == NULL || ptrs == NULL) return;
  busy = 1;
  void *f[4];
  backtrace(f, 4);
  pthread_t t;
  if (pthread_create(&t, NULL, watcher, NULL) == 0) pthread_detach(t);
  busy = 0;
  on = 1;
}
