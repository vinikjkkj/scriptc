/* The Linux backend of the platform readiness contract (scr_platform.h):
 * epoll for fd readiness, one timerfd for all the armed one-shot timers. This is
 * the LIVE Linux poller behind scr_net.c and scr_dgram.c (cc.ts links it
 * alongside scr_loop_kqueue.c whenever those units compile; each TU is
 * empty off its platform). Child-exit wakeups are NOT here: scr_child.c
 * keeps its narrow seam inline (kqueue EVFILT_PROC on BSD, pidfd_open +
 * a dedicated epoll on Linux) because that unit links into every binary
 * and its plumbing never matched the fd/timer poller shape.
 *
 * Design notes:
 * - Interest is keyed by fd with ONE mask under epoll, so the poller keeps
 *   a linear fd -> (mask, udata) table and merges read/write interest into
 *   EPOLL_CTL_MOD. Linear scan is fine at the units' scale (dozens of fds,
 *   drained in 64-event batches today); swap for a hash if profiles say so.
 * - EPOLLHUP/EPOLLERR/EPOLLRDHUP report as READABLE (plus WRITABLE when
 *   write interest is armed): the units learn EOF/errors from read()==0 or
 *   errno exactly as they do from kqueue's EV_EOF today. Note an fd is in
 *   the epoll set ONLY while some interest is armed, so a consumer-less
 *   socket can never busy-report HUP.
 * - Timers: EVFILT_TIMER has no epoll analogue, so the deadlines live in the
 *   same table (mask=TIMER) and ONE TFD_NONBLOCK timerfd in the epoll set
 *   waits for the earliest of them. A fired timer leaves the table at
 *   delivery (kqueue's EV_ONESHOT semantics).
 * - Units must scrp_forget a watched fd before close(2) (the contract's
 *   epoll obligation). As a second line of defense against a missed
 *   forget followed by fd-number reuse, watch self-heals: a MOD that
 *   reports ENOENT retries as ADD, an ADD that reports EEXIST retries as
 *   MOD — the table entry then matches reality again. */
#if defined(__linux__)

#define _GNU_SOURCE 1
#include "scr_platform.h"

#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/timerfd.h>
#include <time.h>
#include <unistd.h>

/* ── fd/timer poller ─────────────────────────────────────────────────── */

typedef struct {
  int fd;          /* watched fd; -1 for a timer */
  unsigned mask;   /* SCRP_READABLE|SCRP_WRITABLE, or SCRP_TIMER */
  void *udata;     /* delivery tag; for timers: the arm-time udata */
  void *timer_key; /* timers only: the caller's key */
  uint64_t at;     /* timers only: CLOCK_MONOTONIC deadline, ns */
  uint64_t seq;    /* timers only: arming order */
} ScrpEntry;

struct ScrPoller {
  int ep;
  ScrpEntry *entries;
  size_t n, cap;
  int tfd;           /* -1 until the first timer */
  uint64_t armed_at; /* what the timerfd waits for; 0 = nothing */
  uint64_t seq;
};

static ScrpEntry *scrp_find_fd(ScrPoller *p, int fd) {
  for (size_t i = 0; i < p->n; i++)
    if (p->entries[i].fd == fd) return &p->entries[i];
  return NULL;
}

static ScrpEntry *scrp_find_key(ScrPoller *p, void *key) {
  for (size_t i = 0; i < p->n; i++)
    if ((p->entries[i].mask & SCRP_TIMER) != 0 && p->entries[i].timer_key == key) return &p->entries[i];
  return NULL;
}

static void scrp_remove(ScrPoller *p, ScrpEntry *e) {
  size_t i = (size_t)(e - p->entries);
  p->entries[i] = p->entries[p->n - 1];
  p->n--;
}

static bool scrp_push(ScrPoller *p, ScrpEntry e) {
  if (p->n == p->cap) {
    size_t cap = p->cap == 0 ? 16 : p->cap * 2;
    ScrpEntry *grown = realloc(p->entries, cap * sizeof *grown);
    if (grown == NULL) return false;
    p->entries = grown;
    p->cap = cap;
  }
  p->entries[p->n++] = e;
  return true;
}

ScrPoller *scrp_poller_new(void) {
  ScrPoller *p = calloc(1, sizeof *p);
  if (p == NULL) return NULL;
  p->ep = epoll_create1(EPOLL_CLOEXEC);
  if (p->ep < 0) {
    free(p);
    return NULL;
  }
  p->tfd = -1;
  return p;
}

void scrp_poller_free(ScrPoller *p) {
  if (p == NULL) return;
  if (p->tfd >= 0) close(p->tfd);
  close(p->ep);
  free(p->entries);
  free(p);
}

int scrp_poller_fd(const ScrPoller *p) { return p->ep; }

static uint32_t scrp_epoll_mask(unsigned mask) {
  uint32_t ev = 0;
  if ((mask & SCRP_READABLE) != 0) ev |= EPOLLIN;
  if ((mask & SCRP_WRITABLE) != 0) ev |= EPOLLOUT;
  return ev;
}

static bool scrp_watch(ScrPoller *p, int fd, void *udata, bool on, unsigned bit) {
  ScrpEntry *e = scrp_find_fd(p, fd);
  unsigned mask = e != NULL ? e->mask : 0u;
  unsigned next = on ? (mask | bit) : (mask & ~bit);
  if (next == mask && (e == NULL || e->udata == udata)) {
    if (e != NULL) e->udata = udata;
    return true;
  }
  struct epoll_event ev = {.events = scrp_epoll_mask(next), .data = {.fd = fd}};
  if (e == NULL) {
    if (next == 0) return true; /* unwatch of an unwatched fd: no-op */
    if (!scrp_push(p, (ScrpEntry){fd, next, udata, NULL, 0, 0})) return false;
    int rc = epoll_ctl(p->ep, EPOLL_CTL_ADD, fd, &ev);
    if (rc != 0 && errno == EEXIST) rc = epoll_ctl(p->ep, EPOLL_CTL_MOD, fd, &ev);
    if (rc != 0) {
      scrp_remove(p, &p->entries[p->n - 1]);
      return false;
    }
    return true;
  }
  if (next == 0) {
    (void)epoll_ctl(p->ep, EPOLL_CTL_DEL, fd, NULL);
    scrp_remove(p, e);
    return true;
  }
  int rc = epoll_ctl(p->ep, EPOLL_CTL_MOD, fd, &ev);
  if (rc != 0 && errno == ENOENT) rc = epoll_ctl(p->ep, EPOLL_CTL_ADD, fd, &ev);
  if (rc != 0) return false;
  e->mask = next;
  e->udata = udata; /* last registration wins, both directions */
  return true;
}

bool scrp_watch_read(ScrPoller *p, int fd, void *udata, bool on) {
  return scrp_watch(p, fd, udata, on, SCRP_READABLE);
}

bool scrp_watch_write(ScrPoller *p, int fd, void *udata, bool on) {
  return scrp_watch(p, fd, udata, on, SCRP_WRITABLE);
}

void scrp_forget(ScrPoller *p, int fd) {
  ScrpEntry *e = scrp_find_fd(p, fd);
  if (e == NULL) return;
  (void)epoll_ctl(p->ep, EPOLL_CTL_DEL, fd, NULL);
  scrp_remove(p, e);
}

static uint64_t scrp_now_ns(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}

/* Points the timerfd at an absolute deadline. A time already past fires at once. */
static bool scrp_timer_set(ScrPoller *p, uint64_t at) {
  struct itimerspec its;
  memset(&its, 0, sizeof its);
  its.it_value.tv_sec = (time_t)(at / 1000000000u);
  its.it_value.tv_nsec = (long)(at % 1000000000u);
  if (timerfd_settime(p->tfd, TFD_TIMER_ABSTIME, &its, NULL) != 0) return false;
  p->armed_at = at;
  return true;
}

/* The timerfd is moved only when a deadline earlier than the one it waits for appears: an idle timeout pushed back on every
 * read and write, or cancelled, costs no system call, and at worst the old deadline wakes the loop once for nothing. */
bool scrp_timer_arm(ScrPoller *p, void *key, double ms, void *udata) {
  if (!(ms >= 0)) ms = 0;
  if (p->tfd < 0) {
    int tfd = timerfd_create(CLOCK_MONOTONIC, TFD_NONBLOCK | TFD_CLOEXEC);
    if (tfd < 0) return false;
    struct epoll_event ev = {.events = EPOLLIN, .data = {.fd = tfd}};
    if (epoll_ctl(p->ep, EPOLL_CTL_ADD, tfd, &ev) != 0) {
      close(tfd);
      return false;
    }
    p->tfd = tfd;
  }
  const uint64_t at = scrp_now_ns() + (ms < 1e12 ? (uint64_t)(ms * 1e6) : UINT64_C(1000000000000000000)) + 1u;
  ScrpEntry *e = scrp_find_key(p, key);
  if (e == NULL) {
    if (!scrp_push(p, (ScrpEntry){-1, SCRP_TIMER, udata, key, at, 0})) return false;
    e = &p->entries[p->n - 1];
  }
  e->udata = udata;
  e->at = at; /* re-arm replaces the deadline */
  e->seq = ++p->seq;
  if (p->armed_at == 0 || at < p->armed_at) return scrp_timer_set(p, at);
  return true;
}

void scrp_timer_cancel(ScrPoller *p, void *key) {
  ScrpEntry *e = scrp_find_key(p, key);
  if (e != NULL) scrp_remove(p, e); /* unarmed or already fired: no-op */
}

/* Delivers the due timers, earliest first (then in arming order), and points the timerfd at the next one. */
static int scrp_timers_due(ScrPoller *p, ScrPollerEvent *out, int max) {
  uint64_t expirations;
  (void)!read(p->tfd, &expirations, sizeof expirations);
  p->armed_at = 0;
  const uint64_t now = scrp_now_ns();
  int filled = 0;
  for (;;) {
    ScrpEntry *first = NULL;
    for (size_t i = 0; i < p->n; i++) {
      ScrpEntry *e = &p->entries[i];
      if ((e->mask & SCRP_TIMER) == 0) continue;
      if (first == NULL || e->at < first->at || (e->at == first->at && e->seq < first->seq)) first = e;
    }
    if (first == NULL) return filled;
    if (first->at > now || filled >= max) {
      (void)scrp_timer_set(p, first->at);
      return filled;
    }
    out[filled].udata = first->udata;
    out[filled++].events = SCRP_TIMER;
    scrp_remove(p, first); /* one-shot */
  }
}

int scrp_drain(ScrPoller *p, ScrPollerEvent *out, int max) {
  if (max <= 0) return 0;
  struct epoll_event evs[64];
  int want = max < 64 ? max : 64;
  int n = epoll_wait(p->ep, evs, want, 0);
  if (n <= 0) return 0; /* EINTR/none: a spurious pass */
  int filled = 0;
  for (int i = 0; i < n; i++) {
    if (evs[i].data.fd == p->tfd) {
      /* room is kept for the fd events still to be reported */
      filled += scrp_timers_due(p, out + filled, max - filled - (n - i - 1));
      continue;
    }
    ScrpEntry *e = scrp_find_fd(p, evs[i].data.fd);
    if (e == NULL) continue; /* raced with forget */
    unsigned got = 0;
    uint32_t ep = evs[i].events;
    if ((ep & (EPOLLIN | EPOLLHUP | EPOLLERR | EPOLLRDHUP)) != 0) got |= SCRP_READABLE;
    if ((ep & EPOLLOUT) != 0 || ((ep & (EPOLLHUP | EPOLLERR)) != 0 && (e->mask & SCRP_WRITABLE) != 0))
      got |= SCRP_WRITABLE;
    got &= e->mask | SCRP_READABLE; /* EOF/err always reads; writes only if armed */
    if (got == 0) continue;
    out[filled].udata = e->udata;
    out[filled++].events = got;
  }
  return filled;
}

#else /* !__linux__ */

/* Empty TU off-Linux: the kqueue backend (scr_loop_kqueue.c) carries the
 * macOS/BSD implementation; linking both everywhere is harmless. */
typedef int scr_loop_epoll_unused;

#endif
