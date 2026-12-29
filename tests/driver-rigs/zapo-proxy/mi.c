/* LAB: on SIGUSR2 write mallinfo2 to $MI_OUT. Records nothing about allocations. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <malloc.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static sem_t asked;
static const char *out;
static void on_ask(int s) { (void)s; sem_post(&asked); }
static void *answer(void *arg) {
  (void)arg;
  for (;;) {
    while (sem_wait(&asked) != 0 && errno == EINTR) {}
    struct mallinfo2 m = mallinfo2();
    char line[256];
    int n = snprintf(line, sizeof line, "inuseKB=%zu freeKB=%zu mallocMappedKB=%zu arenaKB=%zu\n", m.uordblks >> 10, m.fordblks >> 10, m.hblkhd >> 10, m.arena >> 10);
    int fd = open(out, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd >= 0) {
      if (write(fd, line, (size_t)n) != n) {}
      close(fd);
    }
  }
  return NULL;
}
__attribute__((constructor)) static void start(void) {
  out = getenv("MI_OUT");
  if (out == NULL) return;
  unsetenv("LD_PRELOAD");
  sem_init(&asked, 0, 0);
  sigset_t all, old;
  sigfillset(&all);
  pthread_sigmask(SIG_SETMASK, &all, &old);
  pthread_t t;
  pthread_create(&t, NULL, answer, NULL);
  pthread_sigmask(SIG_SETMASK, &old, NULL);
  struct sigaction a;
  memset(&a, 0, sizeof a);
  a.sa_handler = on_ask;
  a.sa_flags = SA_RESTART;
  sigaction(SIGUSR2, &a, NULL);
}
