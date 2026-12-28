/* livesample.c (LAB): LD_PRELOAD into the bench binary; a thread appends "<realtime ms> <live malloc bytes>" to $LIVE_OUT every 10 ms.
 * With the owners build (no typed pools) and SCR_CYCLE_ARENA=0 every object is one malloc, so uordblks + hblkhd is the live heap. */
#include <malloc.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
static FILE *out;
static void *run(void *a) {
  (void)a;
  for (;;) {
    struct timespec t;
    clock_gettime(CLOCK_REALTIME, &t);
    struct mallinfo2 m = mallinfo2();
    fprintf(out, "%lld %zu\n", (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000, m.uordblks + m.hblkhd);
    fflush(out);
    usleep(10000);
  }
  return NULL;
}
__attribute__((constructor)) static void init(void) {
  char exe[512];
  ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
  const char *p = getenv("LIVE_OUT");
  if (n <= 0 || p == NULL) return;
  exe[n] = 0;
  if (strstr(exe, "/messaging-") == NULL) return;
  if ((out = fopen(p, "a")) == NULL) return;
  pthread_t th;
  pthread_create(&th, NULL, run, NULL);
}
