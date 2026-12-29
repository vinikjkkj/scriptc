/* LAB (agentreq): a planted loop. LAB_PLANT_US microseconds of CPU burned every 100 ms by a thread of the measured process. */
#define _GNU_SOURCE
#include <pthread.h>
#include <stdlib.h>
#include <stdio.h>
#include <time.h>
static void *spin(void *a) {
  long us = (long)a;
  struct timespec nap = { 0, 100000000L - us * 1000L };
  for (;;) {
    struct timespec s, n;
    clock_gettime(CLOCK_THREAD_CPUTIME_ID, &s);
    do clock_gettime(CLOCK_THREAD_CPUTIME_ID, &n); while ((n.tv_sec - s.tv_sec) * 1000000L + (n.tv_nsec - s.tv_nsec) / 1000 < us);
    nanosleep(&nap, 0);
  }
  return 0;
}
__attribute__((constructor)) static void go(void) {
  const char *e = getenv("LAB_PLANT_US");
  if (!e) return;
  long us = atol(e);
  unsetenv("LD_PRELOAD"); unsetenv("LAB_PLANT_US");
  pthread_t t; pthread_create(&t, 0, spin, (void *)us);
  fprintf(stderr, "PLANT loaded: %ld us per 100 ms\n", us);
}
