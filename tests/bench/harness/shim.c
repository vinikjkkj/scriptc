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

#define RANGES 64
static uintptr_t lo[RANGES], hi[RANGES]; /* ascending, apart */
static int nr;
static const char *mark;
static int ready, pass, armed, whole;

static void say(const char *s) { ssize_t n = write(2, s, strlen(s)); (void)n; }
static int first_object(struct dl_phdr_info *i, size_t s, void *d) { (void)s; *(uintptr_t *)d = (uintptr_t)i->dlpi_addr; return 1; }

__attribute__((constructor)) static void init(void) {
  const char *exe = getenv("SHIM_EXE"), *r = getenv("SHIM_RANGES");
  mark = getenv("SHIM_MARK");
  if (exe == NULL || r == NULL || mark == NULL) return;
  char self[PATH_MAX];
  ssize_t n = readlink("/proc/self/exe", self, sizeof self - 1);
  if (n <= 0) return;
  self[n] = 0;
  const char *base = strrchr(self, '/'), *want = strrchr(exe, '/');
  if (strcmp(base ? base + 1 : self, want ? want + 1 : exe) != 0) return;
  uintptr_t bias = 0, pg = (uintptr_t)sysconf(_SC_PAGESIZE);
  dl_iterate_phdr(first_object, &bias);
  while (*r != 0 && nr < RANGES) {
    char *end;
    uintptr_t a = (bias + strtoull(r, &end, 16)) & ~(pg - 1);
    if (*end != '-') return;
    uintptr_t b = (bias + strtoull(end + 1, &end, 16) + pg - 1) & ~(pg - 1);
    if (nr > 0 && a <= hi[nr - 1]) hi[nr - 1] = b; /* rounding to pages made them touch */
    else { lo[nr] = a; hi[nr] = b; nr++; }
    r = *end == ',' ? end + 1 : end;
  }
  pass = getenv("SHIM_PASS") != NULL;
  ready = nr > 0 && *r == 0;
  say(pass ? "SHIM loaded pass-through\n" : "SHIM loaded\n");
}

int madvise(void *addr, size_t len, int advice) {
  uintptr_t s = (uintptr_t)addr, e = s + len;
  if (ready && advice == MADV_DONTNEED && s < hi[nr - 1] && e > lo[0]) {
    if (!armed) armed = access(mark, F_OK) == 0;
    if (armed) {
      if (!whole) {
        whole = 1;
        say("SHIM first whole drop after the marker\n");
      } else if (!pass) {
        /* drop what lies between the kept ranges */
        uintptr_t at = s;
        int rc = 0;
        for (int i = 0; i < nr && rc == 0 && at < e; i++) {
          if (hi[i] <= at) continue;
          if (lo[i] >= e) break;
          if (lo[i] > at) rc = (int)syscall(SYS_madvise, at, lo[i] - at, advice);
          at = hi[i];
        }
        if (rc == 0 && at < e) rc = (int)syscall(SYS_madvise, at, e - at, advice);
        return rc;
      }
    }
  }
  return (int)syscall(SYS_madvise, addr, len, advice);
}
