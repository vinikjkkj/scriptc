/* rec_control.c (LAB): the recorder's positive control. Each function below runs once, in a place a recorder could miss. */
#define _GNU_SOURCE
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>

static volatile int sink;
static void nap(long ms) { struct timespec t = { ms / 1000, (ms % 1000) * 1000000L }; while (nanosleep(&t, &t) != 0) {} }

__attribute__((noinline)) void ctl_at_start(void) { sink++; }
__attribute__((noinline)) void ctl_second_epoch(void) { sink++; }
__attribute__((noinline)) static void ctl_on_thread(void) { sink++; }
__attribute__((noinline)) void ctl_in_coroutine(void) { sink++; }
__attribute__((noinline)) void ctl_after_text_drop(void) { sink++; }
__attribute__((noinline)) void ctl_never(void) { sink++; }

static void *worker(void *a) { ctl_on_thread(); return a; }
static ucontext_t back, co;
static char co_stack[1 << 16];
static void co_body(void) { ctl_in_coroutine(); }

/* what the runtime's quiet-time drop does: give the text pages back, so they read as the file again */
static void drop_text(void) {
  extern char __executable_start[], etext[];
  /* outward to whole pages: this program's code is under a page, and an inward range drops none of it */
  uintptr_t a = (uintptr_t)__executable_start & ~(uintptr_t)4095, b = ((uintptr_t)etext + 4095) & ~(uintptr_t)4095;
  if (madvise((void *)a, b - a, MADV_DONTNEED) != 0) perror("madvise");
  else printf("CTL-DROPPED %lu pages\n", (unsigned long)((b - a) / 4096));
}

int main(void) {
  ctl_at_start();
  pthread_t t;
  if (pthread_create(&t, NULL, worker, NULL) != 0 || pthread_join(t, NULL) != 0) return 1;
  getcontext(&co);
  co.uc_stack.ss_sp = co_stack;
  co.uc_stack.ss_size = sizeof co_stack;
  co.uc_link = &back;
  makecontext(&co, co_body, 0);
  swapcontext(&back, &co);
  if (getenv("CTL_DROP") != NULL) drop_text();
  puts("CTL-WARM");
  fflush(stdout);
  nap(2000); /* the script starts the second epoch now; the signal goes to the recorder */
  ctl_second_epoch();
  nap(1200);
  ctl_after_text_drop();
  if (sink == 12345) ctl_never();
  return 0;
}
