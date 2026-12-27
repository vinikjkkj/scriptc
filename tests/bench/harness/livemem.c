/* lab only: live malloc bytes of a *.bin, printed when it writes a phase marker */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <malloc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <unistd.h>
#include <errno.h>
extern void *__libc_malloc(size_t), *__libc_calloc(size_t, size_t), *__libc_realloc(void *, size_t), *__libc_memalign(size_t, size_t);
extern void __libc_free(void *);
static long long live, peak, blocks;
static long long hb[128], hn[128]; /* 16-byte grain up to 1024, then by log2 */
static int cls(size_t n) { if (n < 1024) return (int)(n / 16); int k = 0; while (n >>= 1) k++; return 64 + k; }
static void acc(void *p, int sign) {
  if (!p) return;
  size_t n = malloc_usable_size(p);
  long long v = __atomic_add_fetch(&live, sign * (long long)n, __ATOMIC_RELAXED);
  __atomic_add_fetch(&blocks, sign, __ATOMIC_RELAXED);
  __atomic_add_fetch(&hb[cls(n)], sign * (long long)n, __ATOMIC_RELAXED);
  __atomic_add_fetch(&hn[cls(n)], sign, __ATOMIC_RELAXED);
  if (v > peak) peak = v;
}
void *malloc(size_t n) { void *p = __libc_malloc(n); acc(p, 1); return p; }
void *calloc(size_t a, size_t b) { void *p = __libc_calloc(a, b); acc(p, 1); return p; }
void free(void *p) { acc(p, -1); __libc_free(p); }
void *realloc(void *o, size_t n) {
  acc(o, -1);
  void *p = __libc_realloc(o, n);
  if (p) acc(p, 1); else if (n) acc(o, 1);
  return p;
}
void *memalign(size_t a, size_t n) { void *p = __libc_memalign(a, n); acc(p, 1); return p; }
void *aligned_alloc(size_t a, size_t n) { return memalign(a, n); }
int posix_memalign(void **out, size_t a, size_t n) { void *p = memalign(a, n); if (!p) return ENOMEM; *out = p; return 0; }
static void dump(const char *mark) {
  char exe[512]; ssize_t k = readlink("/proc/self/exe", exe, sizeof exe - 1);
  if (k < 4) return;
  exe[k] = 0;
  if (strcmp(exe + k - 4, ".bin") != 0) return;
  const char *arm = strstr(exe, "/cand/") ? "cand" : "base";
  static char out[16384];
  struct mallinfo2 m = mallinfo2();
  long hwm = 0, rss = 0;
  FILE *s = fopen("/proc/self/status", "r");
  if (s) { char l[256]; while (fgets(l, sizeof l, s)) { sscanf(l, "VmHWM: %ld", &hwm); sscanf(l, "VmRSS: %ld", &rss); } fclose(s); }
  int o = snprintf(out, sizeof out, "MEM %s %s live=%lld peak=%lld blocks=%lld arena=%zu mmapped=%zu free_in_arena=%zu rss_kb=%ld hwm_kb=%ld\n",
                   arm, mark, live, peak, blocks, m.arena, m.hblkhd, m.fordblks, rss, hwm);
  for (int i = 0; i < 128 && o < (int)sizeof out - 128; i++)
    if (hn[i] != 0) o += snprintf(out + o, sizeof out - o, "HIST %s %s %d n=%lld bytes=%lld\n", arm, mark, i < 64 ? i * 16 : -(i - 64), hn[i], hb[i]);
  FILE *f = fopen("/tmp/mem.log", "a");
  if (f) { fwrite(out, 1, (size_t)o, f); fclose(f); }
}
static __thread int in_dump;
static void look(const void *b, size_t n) {
  if (in_dump) return;
  const char *mark = memmem(b, n, "[phase-end] send_1to1", 21) ? "send_1to1" : memmem(b, n, "[phase-end] recv_group", 22) ? "recv_group" : NULL;
  if (!mark) return;
  in_dump = 1; dump(mark); in_dump = 0;
}
ssize_t write(int fd, const void *b, size_t n) { if (fd == 1) look(b, n); return syscall(SYS_write, fd, b, n); }
ssize_t writev(int fd, const struct iovec *v, int c) { if (fd == 1) for (int i = 0; i < c; i++) look(v[i].iov_base, v[i].iov_len); return syscall(SYS_writev, fd, v, c); }
size_t fwrite(const void *p, size_t s, size_t n, FILE *f) {
  static size_t (*real)(const void *, size_t, size_t, FILE *);
  if (!real) real = dlsym(RTLD_NEXT, "fwrite");
  if (fileno(f) == 1) look(p, s * n);
  return real(p, s, n, f);
}
