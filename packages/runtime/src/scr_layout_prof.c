/* scr_layout_prof.c -- the profiler behind `scriptc build --layout-profile`.
 *
 * An instrumented build compiles every unit (the program, the runtime, the vendored libraries) with
 * -fsanitize-coverage=func,trace-pc-guard, which makes clang call __sanitizer_cov_trace_pc_guard on every function entry and
 * hand each module's guard array to __sanitizer_cov_trace_pc_guard_init once at start. THIS unit defines those two callbacks, so
 * the build never links clang's own sanitizer runtime (the flag is compile-only; see cc.ts layoutProfile). Nothing here is part of
 * an ordinary build: the unit is linked only under --layout-profile.
 *
 * WHAT IT RECORDS. Time is cut in WINDOWS: at the event loop's idle seam, once SCR_LP_WINDOW_MS has passed, every guard is armed again,
 * so each function is counted once per window it runs in. Code that keeps running (the request path of a server) is counted in many
 * windows; startup code in the few that cover startup. SIGUSR1 (optional) starts a new EPOCH, a mark the caller puts where startup ends.
 * Per function: an address inside it (the caller's return address, which nm resolves to its symbol, made position-independent), the
 * last epoch it ran in, when it first ran in that epoch, and the number of windows it ran in. The callback clears the guard, so later
 * entries of the same window cost a load and a branch.
 *
 * WHERE IT GOES. At exit (a destructor) to $SCR_LAYOUT_PROFILE_OUT, default ./scr-layout-profile.txt:
 *     # scr-layout-profile 2 base=<hex> guards=<n> epochs=<n> windows=<n> listens=<n> accepts=<n>
 *     <offset-hex> <last epoch> <first sequence in that epoch> <windows>      one line per function that ran
 * listens/accepts count the program's TCP servers and the connections they accepted: a driver uses them to tell a run in which no client
 * ever arrived from one that exercised the server. `scriptc layout-order <exe> <profile>` turns the file into the order --layout-order
 * reads. This file and that format are the whole interface between the recorder and the ordering.
 *
 * Every function here carries no_sanitize("coverage") so the callback is never instrumented (it would recurse). */
#define _GNU_SOURCE
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define NOCOV __attribute__((no_sanitize("coverage")))

#define SCR_LP_MAX_MODULES 4096

typedef struct {
  uint32_t *start, *stop;
  uint32_t first; /* the number of *start */
} ScrLpRange;

static ScrLpRange scr_lp_ranges[SCR_LP_MAX_MODULES];
static unsigned scr_lp_nranges;
static uint64_t scr_lp_guards;
#define SCR_LP_MAX_GUARDS ((uint32_t)1 << 20) /* zero pages cost nothing until written; a guard beyond this is never recorded */
#ifndef SCR_LP_WINDOW_MS
#define SCR_LP_WINDOW_MS 500
#endif
static uintptr_t scr_lp_addr[SCR_LP_MAX_GUARDS]; /* by guard number (1-based): 0 = never ran */
static uint32_t scr_lp_last_epoch[SCR_LP_MAX_GUARDS], scr_lp_seq[SCR_LP_MAX_GUARDS], scr_lp_count[SCR_LP_MAX_GUARDS], scr_lp_mark[SCR_LP_MAX_GUARDS];
static volatile uint32_t scr_lp_next_seq;
static volatile uint32_t scr_lp_epoch;
static volatile uint32_t scr_lp_window = 1; /* mark 0 = "in no window yet" */
static unsigned long scr_lp_listens, scr_lp_accepts;
static double scr_lp_window_end;

NOCOV void __sanitizer_cov_trace_pc_guard_init(uint32_t *start, uint32_t *stop) {
  if (start == stop || *start != 0) return; /* the compiler calls it once per module; a module may be re-announced */
  if (scr_lp_nranges >= SCR_LP_MAX_MODULES) return;
  scr_lp_ranges[scr_lp_nranges].start = start;
  scr_lp_ranges[scr_lp_nranges].stop = stop;
  scr_lp_ranges[scr_lp_nranges].first = (uint32_t)scr_lp_guards + 1u;
  scr_lp_nranges++;
  for (uint32_t *g = start; g < stop; g++) *g = (uint32_t)(scr_lp_guards + 1u + (uint64_t)(g - start)); /* armed: its own number */
  scr_lp_guards += (uint64_t)(stop - start);
}

NOCOV void __sanitizer_cov_trace_pc_guard(uint32_t *guard) {
  const uint32_t n = *guard;
  if (n == 0) return;
  *guard = 0;
  if (n >= SCR_LP_MAX_GUARDS) return;
  const uint32_t epoch = scr_lp_epoch, window = scr_lp_window;
  if (scr_lp_addr[n] == 0 || scr_lp_last_epoch[n] != epoch) {
    scr_lp_addr[n] = (uintptr_t)__builtin_return_address(0);
    scr_lp_last_epoch[n] = epoch;
    scr_lp_seq[n] = __atomic_fetch_add(&scr_lp_next_seq, 1, __ATOMIC_RELAXED);
  }
  if (scr_lp_mark[n] != window) { /* two threads may both count it: the figure ranks, it is not an exact count */
    scr_lp_mark[n] = window;
    scr_lp_count[n]++;
  }
}

NOCOV static void scr_lp_arm(void) {
  for (unsigned m = 0; m < scr_lp_nranges; m++)
    for (uint32_t *g = scr_lp_ranges[m].start; g < scr_lp_ranges[m].stop; g++) *g = scr_lp_ranges[m].first + (uint32_t)(g - scr_lp_ranges[m].start);
}

NOCOV static void scr_lp_rearm(int sig) {
  (void)sig;
  __atomic_fetch_add(&scr_lp_epoch, 1, __ATOMIC_RELAXED);
  scr_lp_arm();
}

/* The event loop's idle seam (scr_async.c, under -DSCR_LAYOUT_PROFILE only), with the loop's clock in milliseconds. */
NOCOV void scr_layout_prof_idle(double now) {
  if (scr_lp_window_end == 0) {
    scr_lp_window_end = now + SCR_LP_WINDOW_MS;
    return;
  }
  if (now < scr_lp_window_end) return;
  scr_lp_window_end = now + SCR_LP_WINDOW_MS;
  scr_lp_window++;
  scr_lp_arm();
}

/* A TCP server started listening (accepted = 0) or accepted a connection (1): scr_net.c, under -DSCR_LAYOUT_PROFILE only. */
NOCOV void scr_layout_prof_net(int accepted) {
  if (accepted) scr_lp_accepts++;
  else scr_lp_listens++;
}

NOCOV static void scr_lp_dump(void) {
  const char *path = getenv("SCR_LAYOUT_PROFILE_OUT");
  if (path == NULL || path[0] == '\0') path = "scr-layout-profile.txt";
  FILE *f = fopen(path, "w");
  if (f == NULL) return;
  extern char __ehdr_start;
  const uintptr_t base = (uintptr_t)&__ehdr_start;
  const uint32_t top = scr_lp_guards + 1u < SCR_LP_MAX_GUARDS ? (uint32_t)scr_lp_guards + 1u : SCR_LP_MAX_GUARDS;
  fprintf(f, "# scr-layout-profile 2 base=%lx guards=%llu epochs=%u windows=%u listens=%lu accepts=%lu\n", (unsigned long)base,
          (unsigned long long)scr_lp_guards, (unsigned)scr_lp_epoch + 1u, (unsigned)scr_lp_window, scr_lp_listens, scr_lp_accepts);
  for (uint32_t n = 1; n < top; n++)
    if (scr_lp_addr[n] != 0)
      fprintf(f, "%lx %u %u %u\n", (unsigned long)(scr_lp_addr[n] - base), (unsigned)scr_lp_last_epoch[n], (unsigned)scr_lp_seq[n], (unsigned)scr_lp_count[n]);
  fclose(f);
}

/* The program is about to leave through _Exit (process.exit(), or process.exitCode set), which runs no destructor: scr_lib.c calls the
 * function pointer the constructor below stores in scr_layout_prof_exit. Dumping twice is harmless: the file is simply rewritten. */
extern void (*scr_layout_prof_exit)(void);
NOCOV static void scr_lp_dump_at_exit(void) { scr_lp_dump(); }

/* SIGTERM and SIGINT dump the profile and leave: a profiling driver (`scriptc build --pgo`) ends a server it cannot ask to quit by terminating it,
 * and a default-action SIGTERM would lose the whole log. The dump is not async-signal-safe (stdio), which is acceptable for a profiling binary that
 * is about to die anyway and never runs in production. */
NOCOV static void scr_lp_term(int sig) {
  (void)sig;
  scr_lp_dump();
  _exit(0);
}

__attribute__((constructor(101))) NOCOV static void scr_lp_start(void) {
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = scr_lp_rearm;
  sa.sa_flags = SA_RESTART;
  sigemptyset(&sa.sa_mask);
  sigaction(SIGUSR1, &sa, NULL);
  struct sigaction st;
  memset(&st, 0, sizeof st);
  st.sa_handler = scr_lp_term;
  sigemptyset(&st.sa_mask);
  sigaction(SIGTERM, &st, NULL);
  sigaction(SIGINT, &st, NULL);
  scr_layout_prof_exit = scr_lp_dump_at_exit;
  /* $SCR_LAYOUT_PROFILE_PID: where to write this process's id, so a driver that starts the program through a wrapper (a test harness, a
   * script) can still send the SIGUSR1 epoch signal to the right process. */
  const char *pidfile = getenv("SCR_LAYOUT_PROFILE_PID");
  if (pidfile != NULL && pidfile[0] != '\0') {
    FILE *pf = fopen(pidfile, "w");
    if (pf != NULL) {
      fprintf(pf, "%ld\n", (long)getpid());
      fclose(pf);
    }
  }
}

__attribute__((destructor)) NOCOV static void scr_lp_finish(void) { scr_lp_dump(); }


