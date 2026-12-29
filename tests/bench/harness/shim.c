/* LAB (leanmsg): a stand-in for "give start-up code back, keep what messages use", with no rebuild of the binaries.
 * madvise is interposed. Once the marker file exists the next DONTNEED over the top tier's range goes through whole; later ones skip that
 * range. SHIM_PASS=1 does the same checks and never skips. Only the program named by SHIM_EXE is touched (children inherit the preload). */
#define _GNU_SOURCE
#include <link.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <unistd.h>

static uintptr_t lo, hi;
static const char *mark;
static int ready, pass, armed, whole;

static void say(const char *s) { ssize_t n = write(2, s, strlen(s)); (void)n; }
static int first_object(struct dl_phdr_info *i, size_t s, void *d) { (void)s; *(uintptr_t *)d = (uintptr_t)i->dlpi_addr; return 1; }

__attribute__((constructor)) static void init(void) {
  const char *exe = getenv("SHIM_EXE"), *l = getenv("SHIM_LO"), *h = getenv("SHIM_HI");
  mark = getenv("SHIM_MARK");
  if (exe == NULL || l == NULL || h == NULL || mark == NULL) return;
  char self[PATH_MAX];
  ssize_t n = readlink("/proc/self/exe", self, sizeof self - 1);
  if (n <= 0) return;
  self[n] = 0;
  const char *base = strrchr(self, '/'), *want = strrchr(exe, '/');
  if (strcmp(base ? base + 1 : self, want ? want + 1 : exe) != 0) return;
  uintptr_t bias = 0, pg = (uintptr_t)sysconf(_SC_PAGESIZE);
  dl_iterate_phdr(first_object, &bias);
  lo = (bias + strtoull(l, NULL, 16)) & ~(pg - 1);
  hi = (bias + strtoull(h, NULL, 16) + pg - 1) & ~(pg - 1);
  pass = getenv("SHIM_PASS") != NULL;
  ready = hi > lo;
  say(pass ? "SHIM loaded pass-through\n" : "SHIM loaded\n");
}

int madvise(void *addr, size_t len, int advice) {
  uintptr_t s = (uintptr_t)addr, e = s + len;
  if (ready && advice == MADV_DONTNEED && s < hi && e > lo) {
    if (!armed) armed = access(mark, F_OK) == 0;
    if (armed) {
      if (!whole) {
        whole = 1;
        say("SHIM first whole drop after the marker\n");
      } else if (!pass) {
        int r = 0;
        if (s < lo) r = (int)syscall(SYS_madvise, s, lo - s, advice);
        if (r == 0 && e > hi) r = (int)syscall(SYS_madvise, hi, e - hi, advice);
        return r;
      }
    }
  }
  return (int)syscall(SYS_madvise, addr, len, advice);
}
