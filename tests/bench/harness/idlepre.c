/* idlepre.c (LAB): LD_PRELOAD sampler. Every 50 ms one line "monotonic_ms rss_kb inuse_kb" (mallinfo2 in use + mmapped) into IDLE_OUT. */
#include <malloc.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static void *sampler(void *x) {
  FILE *o = fopen((const char *)x, "w");
  if (o == NULL) return NULL;
  for (;;) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    long pages = 0, res = 0;
    FILE *s = fopen("/proc/self/statm", "r");
    if (s != NULL) { if (fscanf(s, "%ld %ld", &pages, &res) != 2) res = 0; fclose(s); }
    struct mallinfo2 m = mallinfo2();
    fprintf(o, "%lld %ld %zu\n", (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000, res * (sysconf(_SC_PAGESIZE) / 1024), (m.uordblks + m.hblkhd) / 1024);
    fflush(o);
    usleep(50000);
  }
}
__attribute__((constructor)) static void start(void) {
  const char *out = getenv("IDLE_OUT");
  if (out == NULL) return;
  pthread_t t;
  if (pthread_create(&t, NULL, sampler, strdup(out)) == 0) pthread_detach(t);
}
