/* heapat.so (LAB): what glibc holds at the instant of the resident peak. A thread reads /proc/self/statm every 2 ms; at each new resident maximum (steps of
 * 256 kB) it records mallinfo2 and the resident size of [heap] from smaps. HS_ONLY = the program's basename, HA_OUT = the report file, rewritten in place. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <malloc.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static char *out_path;
static long heap_rss_kb(void) {
  static char buf[1 << 20];
  int fd = open("/proc/self/smaps", O_RDONLY);
  if (fd < 0) return -1;
  size_t len = 0;
  ssize_t r;
  while (len < sizeof buf - 1 && (r = read(fd, buf + len, sizeof buf - 1 - len)) > 0) len += (size_t)r;
  close(fd);
  buf[len] = 0;
  char *h = strstr(buf, "[heap]");
  if (!h) return -1;
  char *p = strstr(h, "\nRss:");
  return p ? atol(p + 5) : -1;
}
static void *sample(void *arg) {
  (void)arg;
  long best = 0, page_kb = sysconf(_SC_PAGESIZE) / 1024;
  size_t best_used = 0;
  char at_rss[512] = "", at_used[512] = "";
  const struct timespec nap = {0, 2000000};
  for (unsigned tick = 0;; tick++) {
    char s[128];
    int fd = open("/proc/self/statm", O_RDONLY);
    ssize_t n = fd < 0 ? -1 : read(fd, s, sizeof s - 1);
    if (fd >= 0) close(fd);
    if (n > 0) {
      s[n] = 0;
      long size, res;
      if (sscanf(s, "%ld %ld", &size, &res) == 2) {
        long kb = res * page_kb;
        int new_rss = kb >= best + 256;
        struct mallinfo2 m;
        int have = new_rss || (tick % 8) == 0;
        if (have) m = mallinfo2();
        int new_used = have && m.uordblks + m.hblkhd >= best_used + (256u << 10);
        if (new_rss || new_used) {
          char line[512];
          snprintf(line, sizeof line, "rss_kb=%ld heap_rss_kb=%ld arena_kb=%zu inuse_kb=%zu free_kb=%zu top_free_kb=%zu mmapped_kb=%zu t_ms=%u\n", kb, heap_rss_kb(),
                   m.arena >> 10, m.uordblks >> 10, m.fordblks >> 10, m.keepcost >> 10, m.hblkhd >> 10, tick * 2);
          if (new_rss) { best = kb; strcpy(at_rss, line); }
          if (new_used) { best_used = m.uordblks + m.hblkhd; strcpy(at_used, line); }
          int o = open(out_path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
          if (o >= 0) {
            dprintf(o, "at_rss_peak %sat_inuse_peak %s", at_rss, at_used);
            close(o);
          }
        }
      }
    }
    nanosleep(&nap, NULL);
  }
  return NULL;
}
__attribute__((constructor)) static void start(void) {
  const char *only = getenv("HS_ONLY"), *o = getenv("HA_OUT");
  if (!only || !o || strcmp(program_invocation_short_name, only) != 0) return;
  out_path = strdup(o);
  pthread_t t;
  if (pthread_create(&t, NULL, sample, NULL) == 0) pthread_detach(t);
}
