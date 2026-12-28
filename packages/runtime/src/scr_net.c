/* node:net — the inbound-networking slice: TCP servers and sockets over
 * the event loop's readiness poller, the first LISTENING capability of
 * the runtime. The poller is the scr_platform.h contract — kqueue on
 * macOS/BSD (scr_loop_kqueue.c, a stateless spelling of the syscall
 * sequences this file inlined historically), epoll+timerfd on Linux
 * (scr_loop_epoll.c). Two Linux-only obligations shape this file's use
 * of the seam: a watched fd is scrp_forget-ed BEFORE close(2) (epoll
 * registrations can outlive a close; the kqueue backend's forget is a
 * no-op so macOS behavior is untouched), and socket sends go through
 * scr_net_send (MSG_NOSIGNAL where it exists) because Linux has no
 * SO_NOSIGPIPE — a write to a closed peer must surface as an 'error'
 * event, never a process-killing SIGPIPE.
 *
 * ── Design note (the server core) ────────────────────────────────────
 *
 * Object model. Two refcounted handle kinds, both LEAN allocations (no
 * cycle header — the child precedent): ScrNetServer (a listener: fd,
 * bound port, connection/error/close listener lists) and ScrNetSocket (a
 * connection: fd, a state machine over the read/write halves, a growable
 * write buffer, data/end/close/error/connect listener lists, an optional
 * pipe destination, and — for accepted sockets — a +1 backref to the
 * owning server so its connection count can gate the server's 'close').
 * Listeners MOVE in (+1) and are released when the handle settles (a
 * socket's 'close' fired, a server's 'close' fired, or the listen/connect
 * failure delivered) — so a listener capturing its own handle cannot
 * cycle past settlement, exactly the ScrChild ownership story. Handles a
 * program abandons at exit are released by the unit's atexit cleanup, so
 * the RC audit never mistakes a process-lifetime server for a leak.
 *
 * Event dispatch. One poller owned by this unit (lazily created), fds all
 * non-blocking. The loop (scr_async.c) calls scr_net_dispatch() at every
 * turn top — the scr_events.c hook shape — which alternates two phases
 * until neither has work: (1) a SWEEP delivering deferred emits
 * ('listening' callbacks, listen/connect failures, socket 'close', then
 * server 'close' — socket-before-server order is what lets a drained
 * server observe its last connection die in the same pass), and (2) a
 * zero-timeout poller drain (accepts, reads, connect completions, write
 * flushes) whose callbacks fire directly, macrotask-style on the main
 * stack. The alternation stops early when a callback enqueued microtasks
 * (scr_loop_has_ready) so promise jobs interleave between event batches,
 * or when a callback threw (the loop surfaces the uncaught exception).
 * Between turns the loop's idle poll(2) watches this unit's poller FD —
 * kqueue and epoll fds both poll readable while events are pending — so socket
 * readiness ends the sleep immediately; while curl's io poll owns the
 * sleep instead (a --dynamic fetch in flight), net latency is capped at
 * the signal-poll granularity, like signals.
 *
 * Read model. Sockets are CONSUMER-DRIVEN like the stdin slice: the read
 * filter is armed only while a consumer exists (a 'data' listener or a
 * pipe destination), one read(2) per arrived chunk, delivered borrowed to
 * the listener snapshot (Node's emit-over-a-copy semantics; `once`
 * entries leave the live list before running) and appended to the pipe
 * destination. EOF fires 'end', then — allowHalfOpen is always false, the
 * Node default — ends the write half; when both halves are done the fd
 * closes and 'close' fires on the next sweep.
 *
 * Write model. write() attempts the syscall immediately when nothing is
 * buffered (the common case: small responses go out in one call) and
 * buffers the remainder with the write filter armed; end() marks the
 * write half ENDING so the FIN (shutdown) goes out when the buffer
 * drains. Backpressure is not modeled — Node's write() returns false and
 * keeps buffering; this write() is void and buffers without bound.
 *
 * Loop liveness. A handle keeps the process alive from listen()/connect()
 * until its 'close' delivers (scr_net_pending — the loop's exhaustion
 * test): a listening server is a live interval, server.close() releases
 * once every accepted connection drains, and an open socket holds the
 * loop like Node's active TCP handle. A server that never listened and a
 * socket already closed hold nothing.
 *
 * Close semantics, Node-matched: server.close() stops accepting NOW
 * (the listening fd closes) and fires close callbacks + 'close' when the
 * connection count reaches zero; socket 'end' precedes 'close';
 * connect/listen failures fire 'error' then 'close' ('error' with no
 * listener prints the error and exits 1 — the unhandled-'error'
 * EventEmitter behavior, the child precedent); listeners registered
 * after settlement release immediately and never fire; 'listening' (the
 * listen callback) is deferred to the next dispatch pass, Node's
 * next-tick emit.
 *
 * The differential harness pattern (tests/harness/server.test.ts): a
 * LISTENING program cannot be compared by stdout alone — something must
 * talk to it. Each fixture binds port 0, reports the real port over
 * stderr (`PORT <n>\n` — stderr is never compared), and a per-case Node
 * driver script issues the same requests against both lanes; the SERVER
 * program's stdout/exit code and the DRIVER's stdout must each match
 * byte-for-byte between the Node lane and the compiled lane. Ephemeral
 * ports never appear in compared output. This is the template TLS/http2
 * lanes inherit.
 */
#include "scr_platform.h"
#include "scr_runtime.h"

#include <errno.h>
#include <math.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifndef _MSC_VER
/* read()/close() are redefined to the winsock wrappers below on every
 * _WIN32 build anyway; unused on MSVC. */
#include <unistd.h>
#endif
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netdb.h> /* getaddrinfo — the client bridges' blocking lookup */
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#ifndef _WIN32
#include <sys/un.h>
#endif
#endif

static void scr_net_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

#ifdef _WIN32
/* ── the winsock arm ───────────────────────────────────────────────────
 * The BSD socket calls this file speaks, respelled once so every call
 * site below stays byte-identical: SOCKETs narrow through the int fd
 * contract (kernel handles fit — scr_child.c's stdio plumbing relies on
 * the same), failures land their WSA code in errno TRANSLATED to the
 * POSIX constant the call sites and the error-name table test (libuv
 * performs the same translation for Node, so the spellings agree with
 * the Windows oracle), socket reads are recv (ReadFile/_read do not
 * apply to winsock handles), and close is closesocket. WSAStartup lives
 * in scrp_poller_new (scr_loop_wsapoll.c) — every socket() site in this
 * file is preceded by scr_net_poller_init(). Two call-shape notes: a
 * pending nonblocking connect answers WSAEWOULDBLOCK where the sites
 * test EINPROGRESS (the connect wrapper translates), and SO_ERROR
 * answers a WSA code the getsockopt wrapper maps before the table sees
 * it. No SIGPIPE exists on Windows — a closed-peer send just fails. */
static int scr_w32_map_err(int e) {
  switch (e) {
  case WSAEWOULDBLOCK: return EAGAIN;
  case WSAEINTR: return EINTR;
  case WSAECONNREFUSED: return ECONNREFUSED;
  case WSAECONNRESET: return ECONNRESET;
  case WSAECONNABORTED: return ECONNABORTED;
  case WSAESHUTDOWN: return EPIPE; /* libuv's map: send-after-shutdown is EPIPE */
  case WSAEADDRINUSE: return EADDRINUSE;
  case WSAEACCES: return EACCES;
  case WSAEADDRNOTAVAIL: return EADDRNOTAVAIL;
  case WSAETIMEDOUT: return ETIMEDOUT;
  case WSAEHOSTUNREACH: return EHOSTUNREACH;
  case WSAENETUNREACH: return ENETUNREACH;
  case WSAEINVAL: return EINVAL;
  /* The rest of libuv's uv_translate_sys_error table for Winsock codes (deps/uv/src/win/error.c), each spelled with the POSIX constant
   * Node's name for it comes from. A code with no constant on this CRT stays raw rather than being renamed to something else. */
#ifdef ENOTCONN
  case WSAENOTCONN: return ENOTCONN;
#endif
#ifdef EISCONN
  case WSAEISCONN: return EISCONN;
#endif
#ifdef EMSGSIZE
  case WSAEMSGSIZE: return EMSGSIZE;
#endif
#ifdef ENETDOWN
  case WSAENETDOWN: return ENETDOWN;
#endif
#ifdef ENETRESET
  case WSAENETRESET: return ENETRESET;
#endif
#ifdef ENOBUFS
  case WSAENOBUFS: return ENOBUFS;
#endif
#ifdef ENOTSOCK
  case WSAENOTSOCK: return ENOTSOCK;
#endif
#ifdef EAFNOSUPPORT
  case WSAEAFNOSUPPORT: return EAFNOSUPPORT;
#endif
#ifdef EPROTONOSUPPORT
  case WSAEPROTONOSUPPORT: return EPROTONOSUPPORT;
#endif
#ifdef EPROTOTYPE
  case WSAEPROTOTYPE: return EPROTOTYPE;
#endif
#ifdef EALREADY
  case WSAEALREADY: return EALREADY;
#endif
#ifdef EINPROGRESS
  case WSAEINPROGRESS: return EINPROGRESS;
#endif
#ifdef EDESTADDRREQ
  case WSAEDESTADDRREQ: return EDESTADDRREQ;
#endif
#ifdef EOPNOTSUPP
  case WSAEOPNOTSUPP: return EOPNOTSUPP;
#endif
  case WSAEFAULT: return EFAULT;
  case WSAEMFILE: return EMFILE;
  case WSAEBADF: return EBADF;
  default: return e;
  }
}

static void scr_w32_seterr(void) { errno = scr_w32_map_err((int)WSAGetLastError()); }

static int scr_w32_socket(int af, int type, int proto) {
  SOCKET s = socket(af, type, proto);
  if (s == INVALID_SOCKET) {
    scr_w32_seterr();
    return -1;
  }
  return (int)s;
}

static int scr_w32_bind(int fd, const struct sockaddr *sa, socklen_t len) {
  if (bind((SOCKET)fd, sa, (int)len) != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

#ifdef _WIN32
/* libuv (src/win/tcp.c uv__tcp_try_connect) keeps a loopback SYN from being
 * retried: a closed loopback port refuses at once instead of after the
 * TcpMaxConnectRetransmissions backoff (about 2 s on the CI runner). Same
 * ioctl, same loopback test; the SDK names are defined here in case the
 * headers lack them. */
#ifndef SIO_TCP_INITIAL_RTO
#define SIO_TCP_INITIAL_RTO _WSAIOW(IOC_VENDOR, 17)
#endif
typedef struct scr_tcp_initial_rto {
  USHORT Rtt;
  UCHAR MaxSynRetransmissions;
} scr_tcp_initial_rto;
#define SCR_TCP_INITIAL_RTO_UNSPECIFIED_RTT ((USHORT)-1)
#define SCR_TCP_INITIAL_RTO_NO_SYN_RETRANSMISSIONS ((UCHAR)-2)
static void scr_net_w32_loopback_fail_fast(int fd, const struct sockaddr *sa) {
  bool loop = false;
  if (sa->sa_family == AF_INET) {
    loop = ((const struct sockaddr_in *)sa)->sin_addr.S_un.S_un_b.s_b1 == 127;
  } else if (sa->sa_family == AF_INET6) {
    loop = IN6_IS_ADDR_LOOPBACK(&((const struct sockaddr_in6 *)sa)->sin6_addr);
  }
  if (!loop) return;
  scr_tcp_initial_rto p;
  memset(&p, 0xff, sizeof p);
  p.Rtt = SCR_TCP_INITIAL_RTO_UNSPECIFIED_RTT;
  p.MaxSynRetransmissions = SCR_TCP_INITIAL_RTO_NO_SYN_RETRANSMISSIONS;
  DWORD bytes = 0;
  /* best effort, as libuv: a failed ioctl leaves the stack's default backoff */
  (void)WSAIoctl((SOCKET)fd, SIO_TCP_INITIAL_RTO, &p, sizeof p, NULL, 0, &bytes, NULL, NULL);
}
#endif
static int scr_w32_connect(int fd, const struct sockaddr *sa, socklen_t len) {
  scr_net_w32_loopback_fail_fast(fd, sa);
  if (connect((SOCKET)fd, sa, (int)len) != 0) {
    int e = (int)WSAGetLastError();
    /* pending nonblocking connect: WSAEWOULDBLOCK here is the callers'
     * EINPROGRESS, not recv's EAGAIN */
    errno = e == WSAEWOULDBLOCK ? EINPROGRESS : scr_w32_map_err(e);
    return -1;
  }
  return 0;
}

static int scr_w32_listen(int fd, int backlog) {
  if (listen((SOCKET)fd, backlog) != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

static int scr_w32_accept(int fd, struct sockaddr *sa, socklen_t *len) {
  int ilen = len != NULL ? (int)*len : 0;
  SOCKET s = accept((SOCKET)fd, sa, len != NULL ? &ilen : NULL);
  if (len != NULL) *len = (socklen_t)ilen;
  if (s == INVALID_SOCKET) {
    scr_w32_seterr();
    return -1;
  }
  return (int)s;
}

static int scr_w32_getsockname(int fd, struct sockaddr *sa, socklen_t *len) {
  int ilen = (int)*len;
  int rc = getsockname((SOCKET)fd, sa, &ilen);
  *len = (socklen_t)ilen;
  if (rc != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

static int scr_w32_setsockopt(int fd, int level, int name, const void *val, socklen_t len) {
  if (setsockopt((SOCKET)fd, level, name, (const char *)val, (int)len) != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

static int scr_w32_getsockopt(int fd, int level, int name, void *val, socklen_t *len) {
  int ilen = (int)*len;
  int rc = getsockopt((SOCKET)fd, level, name, (char *)val, &ilen);
  *len = (socklen_t)ilen;
  if (rc != 0) {
    scr_w32_seterr();
    return -1;
  }
  if (level == SOL_SOCKET && name == SO_ERROR && ilen == (int)sizeof(int)) {
    *(int *)val = scr_w32_map_err(*(int *)val); /* the table speaks POSIX */
  }
  return 0;
}

static ssize_t scr_w32_read(int fd, void *buf, size_t len) {
  int n = recv((SOCKET)fd, (char *)buf, len > 0x40000000 ? 0x40000000 : (int)len, 0);
  if (n < 0) {
    scr_w32_seterr();
    if (errno == ECONNABORTED) errno = ECONNRESET; /* libuv: a reset read is ECONNRESET on every platform */
  }
  return n;
}

static int scr_w32_close(int fd) {
  if (closesocket((SOCKET)fd) != 0) {
    scr_w32_seterr();
    return -1;
  }
  return 0;
}

#define socket(af, type, proto) scr_w32_socket((af), (type), (proto))
#define bind(fd, sa, len) scr_w32_bind((fd), (sa), (len))
#define connect(fd, sa, len) scr_w32_connect((fd), (sa), (len))
#define listen(fd, backlog) scr_w32_listen((fd), (backlog))
#define accept(fd, sa, len) scr_w32_accept((fd), (sa), (len))
#define getsockname(fd, sa, len) scr_w32_getsockname((fd), (sa), (len))
#define setsockopt(fd, l, n, v, len) scr_w32_setsockopt((fd), (l), (n), (v), (len))
#define getsockopt(fd, l, n, v, len) scr_w32_getsockopt((fd), (l), (n), (v), (len))
#define read(fd, buf, len) scr_w32_read((fd), (buf), (len))
#define close(fd) scr_w32_close(fd)
#define SHUT_WR SD_SEND
#endif /* _WIN32 */

/* Node's error-code names for the socket errors this slice can meet. */
static const char *scr_net_errname(int err) {
  switch (err) {
  case ECONNREFUSED: return "ECONNREFUSED";
  case ECONNRESET: return "ECONNRESET";
  case ECONNABORTED: return "ECONNABORTED";
  case EPIPE: return "EPIPE";
  case EADDRINUSE: return "EADDRINUSE";
  case EACCES: return "EACCES";
  case EADDRNOTAVAIL: return "EADDRNOTAVAIL";
  case ETIMEDOUT: return "ETIMEDOUT";
  case EHOSTUNREACH: return "EHOSTUNREACH";
  case ENETUNREACH: return "ENETUNREACH";
#ifdef EHOSTDOWN
  case EHOSTDOWN: return "EHOSTDOWN"; /* absent from the win32 CRT */
#endif
  case EINVAL: return "EINVAL";
#ifdef ENOTCONN
  case ENOTCONN: return "ENOTCONN";
#endif
#ifdef EISCONN
  case EISCONN: return "EISCONN";
#endif
#ifdef EMSGSIZE
  case EMSGSIZE: return "EMSGSIZE";
#endif
#ifdef ENETDOWN
  case ENETDOWN: return "ENETDOWN";
#endif
#ifdef ENETRESET
  case ENETRESET: return "ENETRESET";
#endif
#ifdef ENOBUFS
  case ENOBUFS: return "ENOBUFS";
#endif
#ifdef ENOTSOCK
  case ENOTSOCK: return "ENOTSOCK";
#endif
#ifdef EAFNOSUPPORT
  case EAFNOSUPPORT: return "EAFNOSUPPORT";
#endif
#ifdef EPROTONOSUPPORT
  case EPROTONOSUPPORT: return "EPROTONOSUPPORT";
#endif
#ifdef EPROTOTYPE
  case EPROTOTYPE: return "EPROTOTYPE";
#endif
#ifdef EALREADY
  case EALREADY: return "EALREADY";
#endif
#ifdef EDESTADDRREQ
  case EDESTADDRREQ: return "EDESTADDRREQ";
#endif
#ifdef EOPNOTSUPP
  case EOPNOTSUPP: return "ENOTSUP"; /* libuv maps WSAEOPNOTSUPP to UV_ENOTSUP */
#endif
  case EFAULT: return "EFAULT";
  case EMFILE: return "EMFILE";
  case EBADF: return "EBADF";
  default: {
    static char nb[32];
    return scr_errno_name(err, nb, sizeof nb);
  }
  }
}

/* ── listener lists (the events/child snapshot discipline) ─────────────
 * The types live in scr_runtime.h: scr_http.c reuses the whole family
 * for its request-body listener lists. */

void scr_net_ls_add(ScrNetLs *l, ScrClosure *cb, void *fn, bool once) {
  if (l->n == l->cap) {
    l->cap = l->cap ? l->cap * 2 : 2;
    l->ls = realloc(l->ls, l->cap * sizeof *l->ls);
    if (!l->ls) scr_net_oom();
  }
  l->ls[l->n].cb = cb;
  l->ls[l->n].fn = fn;
  l->ls[l->n].once = once;
  l->n++;
}

void scr_net_ls_drop(ScrNetLs *l) {
  for (size_t i = 0; i < l->n; i++) scr_closure_release(l->ls[i].cb);
  free(l->ls);
  l->ls = NULL;
  l->n = l->cap = 0;
}

/* Snapshot for a firing pass: entries retained; `once` entries leave the
 * LIVE list before their callback runs (Node's once semantics — a
 * re-delivery during the callback re-registers cleanly). Caller invokes
 * each snapshot entry, releases it, and frees the vector. */
size_t scr_net_ls_snapshot(ScrNetLs *l, ScrNetL **out) {
  size_t n = l->n;
  if (n == 0) {
    *out = NULL;
    return 0;
  }
  ScrNetL *snap = malloc(n * sizeof *snap);
  if (!snap) scr_net_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = l->ls[i];
    scr_closure_retain(snap[i].cb);
  }
  /* remove the once entries from the live list */
  size_t w = 0;
  for (size_t i = 0; i < l->n; i++) {
    if (l->ls[i].once) {
      scr_closure_release(l->ls[i].cb);
    } else {
      l->ls[w++] = l->ls[i];
    }
  }
  l->n = w;
  *out = snap;
  return n;
}

/* Fire a zero-payload event list (end/close/connect/listening) with the
 * emitting handle bound as the ambient receiver for each callback (Node
 * calls listeners with `this` === the emitter — scr_runtime.h's design
 * note). `self` is BORROWED (the caller keeps the handle alive across
 * the pass); NULL binds the undefined receiver. */
void scr_net_fire0_this(ScrNetLs *l, void *self, ScrDynHandleTag tag) {
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(l, &snap);
  scr_dyn_this_push(self, tag);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

void scr_net_fire0(ScrNetLs *l) { scr_net_fire0_this(l, NULL, 0); }

/* A SOCKET's 'close' list: the same zero-payload pass, except that a
 * listener which asked for `hadError` gets it. WHICH listeners those are
 * is recorded in the entry's adapter slot at registration (NULL = the
 * zero-argument shape, which is every listener this list held before and
 * every checked-dynamic one still), so the split costs one pointer test
 * per listener and nothing at all to a program that never spells the
 * parameter. It is the pointer dispatch scr_net_fire_err_impl already
 * uses, for the same reason it does: the (ScrClosure *) call convention
 * eight other handle families share stays unwidened. */
void scr_net_close_thunk_dyn(ScrClosure *cb, ScrDyn *had_error);

static void scr_net_fire_close(ScrNetLs *l, void *self, ScrDynHandleTag tag, bool had_error, bool undef) {
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(l, &snap);
  /* the idle paths pass undefined to a listener that takes the dyn value */
  scr_dyn_this_push(self, tag);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      if (snap[i].fn == (void *)&scr_net_close_thunk_dyn) {
        ScrDyn *d = undef ? scr_dyn_retain(scr_dyn_undefined()) : scr_dyn_new_bool(had_error);
        scr_net_close_thunk_dyn(snap[i].cb, d);
      } else if (snap[i].fn != NULL) ((ScrNetCloseFn)snap[i].fn)(snap[i].cb, had_error);
      else ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

/* Fire an error list through the ScrChildErrFn adapters (msg borrowed),
 * the emitting handle bound as the ambient receiver. An 'error' with NO
 * listener is fatal, like Node's unhandled 'error' EventEmitter throw:
 * print and die 1 (_Exit skips atexit on purpose — the loop dies
 * mid-turn with registries live, like process.exit). Exported:
 * scr_http.c's req/res/client fire their 'error' the same way. */
/* `obj` NULL = the ordinary message-only fan-out. Non-NULL = the caller
 * has the actual Error OBJECT (request.destroy(err)) and the listeners
 * must receive THAT, with its identity, name, code and own properties
 * intact — rebuilding a lookalike from the message would answer `false`
 * to `e === sent`, `"Error"` to the name of every subclass, and
 * `undefined` to every code that is not an errno name.
 *
 * How the object reaches a listener without widening the shared
 * (ScrClosure *, ScrStr *msg) ABI that nine handle families use: the
 * adapter POINTER says what the listener wants. The compiler emits
 * exactly two of them — scr_child_err_thunk_error for `(err) => …` and
 * scr_child_err_thunk0 for `() => …` — so recognising the first one is
 * enough to call the user's closure directly with the real error.
 *
 * The earlier version of this was an ambient "current error object"
 * global read by the thunk. It worked, and it cost a stream-free
 * hello-world 512 BYTES, because the thunk lives in scr_child.c, which
 * is unconditionally linked and has no dead stripping — the brief's
 * named hazard, measured. Dispatching on the pointer here instead keeps
 * every byte of this inside scr_net.c, which is gated, and removes the
 * global's nesting hazard (an 'error' raised from inside a destroy(err)
 * listener could have inherited the outer object) by having no global
 * at all. */
static void scr_net_fire_err_impl(ScrNetLs *l, ScrStr *msg, ScrError *obj,
                                  void *self, ScrDynHandleTag tag) {
  if (l->n == 0) {
    scr_throw_unhandled_event(obj, msg, NULL);
    return;
  }
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(l, &snap);
  scr_dyn_this_push(self, tag);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      if (obj != NULL && snap[i].fn == (void *)&scr_dyn_listener_fire_err) {
        /* a dyn listener gets the object itself: its code and fields survive */
        scr_dyn_listener_fire_err_obj(snap[i].cb, scr_error_retain(obj));
      } else if (obj != NULL && snap[i].fn == (void *)&scr_child_err_thunk_error) {
        /* the listener owns a +1 error param, the universal convention */
        ((void (*)(ScrClosure *, ScrError *))snap[i].cb->fn)(
            snap[i].cb, scr_error_retain(obj));
      } else {
        ((ScrChildErrFn)snap[i].fn)(snap[i].cb, msg);
      }
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

void scr_net_fire_err_this(ScrNetLs *l, ScrStr *msg, void *self, ScrDynHandleTag tag) {
  scr_net_fire_err_impl(l, msg, NULL, self, tag);
}

void scr_net_fire_err(ScrNetLs *l, ScrStr *msg) { scr_net_fire_err_impl(l, msg, NULL, NULL, 0); }

void scr_net_fire_err_obj(ScrNetLs *l, ScrError *err /*borrowed*/) {
  scr_net_fire_err_impl(l, err->message, err, NULL, 0);
}

void scr_net_fire_err_obj_this(ScrNetLs *l, ScrError *err /*borrowed*/, void *self,
                               ScrDynHandleTag tag) {
  scr_net_fire_err_impl(l, err->message, err, self, tag);
}

/* ── the handles ─────────────────────────────────────────────────────── */

enum { SCR_NET_K_SERVER = 1, SCR_NET_K_SOCKET = 2, SCR_NET_K_DIAL = 3 };

/* The attempt timer's poller identity. The idle timer is keyed by the
 * SOCKET pointer, so this one needs a key of its own — a sub-struct
 * whose address is unique and whose FIRST int routes the drain, exactly
 * like the server and socket handles. */
typedef struct ScrNetDialTimer {
  int kind; /* FIRST: poller udata routes on it */
  struct ScrNetSocket *sock;
} ScrNetDialTimer;

/* net.BlockList lives at the end of this file; the dial and the accept ask it. */
static bool scr_net_blocklist_blocks(const ScrBlockList *l, const char *ip);
static ScrError *scr_net_blocked_error(const char *ip);
static bool scr_net_blocklist_option(const ScrDyn *opts, ScrBlockList **out);
void scr_net_blocklist_release(ScrBlockList *l);

struct ScrNetServer {
  int kind; /* FIRST: poller udata routes on it */
  size_t rc;
  int fd; /* -1 while not listening */
  int port;
  bool listening;
  bool closing;       /* close() called; 'close' fires when conns drain */
  bool close_emitted; /* settled: off the registry, listeners dropped */
  bool emit_listening;
  bool defer_conn; /* TLS: 'connection' fires post-handshake, not at accept */
  bool bound_v6;       /* the bound family (address()'s 'IPv6'/'IPv4' split) */
  ScrStr *bound_host;  /* the explicit bind host (NULL = the host-less any:
                        * '::' when bound_v6, else '0.0.0.0' — Node's own
                        * address().address answers) */
  ScrStr *pending_err; /* deferred listen failure */
  size_t nconns;
  ScrNetLs conn_ls, err_ls, close_ls, listening_cbs;
  /* protocol layer (scr_http.c): a C-level connection consumer + its
   * context, freed with the handle */
  ScrNetNativeConnFn native_conn;
  void *native_ctx;
  void (*native_ctx_free)(void *);
  /* the HTTP-parser ctx ALIAS (borrowed — owned through the native-conn
   * chain): late 'request' installs reach it even after a TLS wrap
   * replaced native_ctx (the https/http2 servers). NULL = no parser. */
  void *http_ctx;
  /* The protocol layer's settle hook (scr_http.c): drops the ctx's OWN
   * listener lists when the server settles — the settle-releases-
   * listeners story extended across the layer seam. A request handler
   * capturing its own server through a dyn binding box would otherwise
   * cycle through edges the collector cannot trace (box → dyn → handle →
   * ctx → closure → box). Takes http_ctx; NULL = no hook. */
  void (*proto_settle)(void *http_ctx);
  /* server.close() hook for the parser (Node clears the connections checker) */
  void (*proto_close)(void *http_ctx);
  /* wrapper.close = fn — the portless close-proxy idiom: when set,
   * server.close() invokes THIS closure (a compiler-emitted zero-arg
   * wrapper around the user override) instead of closing; the override
   * body reaches the real close through its bound `origClose` value
   * (scr_net_server_close_direct — never re-consults the override). */
  ScrClosure *close_override;
  /* DUE order: a global stamp taken the moment this server first becomes
   * drained-and-closing — i.e. the moment Node's _emitCloseIfDrained
   * would have scheduled its emitCloseNT tick. Due servers settle in
   * ascending order. Close-REQUEST order is the special case where every
   * server was already drained when close() ran (the wrapper-closes-inner
   * idiom), and it still holds there, because they are all stamped inside
   * their own close_direct in call order. Where the two differ — a busy
   * server closed BEFORE a drained one — close-request order is wrong:
   * Node emits the drained one first, and did so 100/100 while this
   * runtime reversed it at a rate. 0 = not due yet. */
  size_t due_seq;
  size_t due_clk; /* scr_net_clk at the stamp: orders a due close against queued idle events */
  size_t due_epoch; /* the epoch due_seq was taken in -- see scr_net_epoch */
  bool in_registry;
  bool unref_flag; /* server.unref(): not loop-liveness */
  bool srv_queued; /* close() with nothing to drain: its 'close' is on the idle FIFO */
  struct ScrNetServer *next;
  ScrBlockList *blocklist; /* new net.Server({ blockList }): a peer it holds is closed before 'connection' */
};

/* autoSelectFamily's failed attempts (defined with the dial chain below) */
static void scr_net_dial_log(ScrNetSocket *s, int err, const char *ip, int port);
static void scr_net_dial_log_clear(ScrNetSocket *s);
static ScrError *scr_net_dial_aggregate(ScrNetSocket *s);

/* An event name outside the fixed list a socket's static lowerings know
 * ('lookup', 'ready', 'drain', 'pause', a user's own name, ...): the list of
 * the checked-dynamic listeners registered under it. */
typedef struct ScrNetXEv {
  ScrStr *name;
  ScrNetLs ls;
  long seq; /* registration order, for eventNames() */
  bool warned; /* the leak warning was printed for this name */
} ScrNetXEv;

static size_t scr_net_batch = 1; /* the poller drain being delivered */

struct ScrNetSocket {
  size_t rc; /* FIRST: a socket is a node of the cycle collector (its own properties may hold it) */
  int kind;  /* the poller's udata points HERE (scr_net_sock_udata) and routes on it */
  int fd; /* -1 once closed */
  bool connecting;
  bool rd_eof;    /* peer FIN seen (or read half abandoned) */
  bool enc_utf8;  /* setEncoding('utf8'): 'data' delivers strings */
  bool wr_ending; /* end() called: FIN when the buffer drains */
  bool wr_done;   /* FIN sent (or write half dead) */
  bool had_error;
  bool error_emitted; /* the 'error' event has fired: _readableState/_writableState.errorEmitted */
  bool emit_close;    /* fd closed; 'close' fires at the next sweep */
  bool close_emitted; /* settled */
  /* This socket is still counted in server->nconns. Node drops the count
   * inside Socket._destroy — SYNCHRONOUSLY, at destroy() time — and not
   * when the socket's own 'close' is finally delivered, so the server's
   * _emitCloseIfDrained tick is scheduled a whole event-loop phase before
   * any close callback runs. We do the same: the count comes off in
   * scr_net_sock_detach_server() the moment the fd goes, and this flag is
   * the one-shot that keeps the later settle from decrementing twice. */
  bool conn_counted;
  /* CLOSE-PHASE order. libuv pushes a closing handle onto the front of
   * loop->closing_handles and uv__run_closing_handles walks that list, so
   * the close callbacks of one iteration run in REVERSE order of the
   * uv_close() calls: two sockets destroyed in one turn emit 'close' in
   * the opposite order. Stamped once, when the fd goes; 0 = not closing. */
  size_t close_seq;
  size_t close_epoch; /* the epoch close_seq was taken in -- see scr_net_epoch */
  size_t dial_batch;  /* scr_net_batch when the current fd was dialed: that batch's events name the fd before it */
  /* This socket was destroyed while ITS OWN event was being delivered.
   * See scr_net_sock_close_phase: such a socket's 'close' lands a whole
   * loop iteration ahead of the others on this platform. */
  bool close_self;
  /* Held back by the self rule: this socket's 'close' belongs to a LATER
   * iteration than the one the close phase just ran, so its close_epoch is
   * re-stamped at each sweep head until it is emitted. */
  bool close_deferred;
  bool read_armed, write_armed;
  /* Consumer-less back-off: a socket nobody reads was PEEKED and found
   * bytes waiting. Node stops reading at its high-water mark for the same
   * reason; here the bytes stay in the kernel, so the poller must stop
   * signalling until a consumer appears (a level-triggered readable that
   * nothing drains is a spin). Cleared the moment there is a consumer. */
  bool rd_probe_off;
  /* write buffer: [whead, wlen) of wbuf is unsent */
  char *wbuf;
  size_t whead, wlen, wcap;
  /* receive buffer: [rhead, rlen) of rbuf is arrived-but-unconsumed —
   * fed by paused-mode reads ('readable' consumers) and unshift; drained
   * FIRST by every consumer (data listeners, the parser attach, the TLS
   * bio) so a peeked byte re-enters the stream ahead of the kernel's */
  char *rbuf;
  size_t rhead, rlen, rcap;
  ScrNetSocket *pipe_dst; /* +1; src EOF end()s the dst, Node's pipe default */
  /* peer identity for Node-shaped connect error messages */
  char peer_ip[64];
  int peer_port;
  /* remoteAddress, cached at first read like Node's _getpeername — a
   * value read while connected survives destroy; never-read sockets
   * answer undefined after close */
  ScrStr *remote_cache;
  ScrStr *pending_err; /* deferred connect failure */
  /* the Error object behind pending_err, when a transport produced one
   * (tls.connect's checkServerIdentity): listeners receive it with its
   * code; NULL = the message-only error */
  ScrError *pending_obj;
  bool idle_destroyed; /* destroy(err) on an idle socket: destroyed now, error and close queued */
  ScrError *cur_err_obj; /* BORROWED: the Error being delivered right now (set around the protocol layer's native_err hook) */
  /* every failed attempt of the autoSelectFamily chain (Node's AggregateError
   * members, each an Error with code/errno/syscall/address/port). Cleared when
   * an attempt connects. */
  ScrError **dial_errs;
  size_t dial_nerrs, dial_ecap;
  /* the caller-lookup dial (net.connect with a lookup option): true while
   * the lookup decides; dial_ips holds its answered addresses (+1 each),
   * dialed in order — a connect failure closes the fd and tries
   * dial_ips[dial_i]; the LAST failure's message surfaces (Node's
   * autoSelectFamily aggregate is the documented divergence) */
  bool lookup_wait;
  bool lookup_one; /* the lookup was asked without `all`: it answers one address */
  unsigned lookup_gen; /* counts the pool lookups started for this socket */
  ScrStr *dial_host;   /* a deferred dial's name, until its slot frees */
  /* a deferred dial (the http agent's maxSockets queue): registered and
   * "connecting" (writes buffer), the actual dial starts on
   * scr_net_sock_dial_start */
  bool dial_deferred;
  ScrStr **dial_ips;
  size_t dial_n, dial_i;
  /* the in-flight dial chain's LAST failure — surfaced (moved into
   * pending_err) only when the list exhausts; a later success drops it */
  ScrStr *dial_err;
  /* Node's autoSelectFamily attempt schedule. A dial that still has a
   * candidate BEHIND it gets an attempt budget; when it elapses the
   * attempt is abandoned — its fd CLOSED (Node's handle.close(), so
   * exactly one socket is ever in flight) — and the chain moves on to
   * the next family. The FINAL candidate carries NO budget: it runs to
   * the OS's own connect timeout, measured as Node's rule too
   * (`current < context.addresses.length - 1`). dial_attempt_ms == 0
   * turns the schedule off, which is what a caller-supplied lookup's
   * chain keeps (its documented behaviour is dial-in-order). */
  ScrNetDialTimer dial_timer;
  bool dial_timer_armed;
  double dial_attempt_ms;
  ScrNetLs data_ls, end_ls, close_ls, err_ls, conn_ls, timeout_ls, readable_ls;
  /* Flow control (pause()/resume()): user_paused holds reads OFF even
   * with consumers (kernel/TCP backpressure is the buffer); flowing
   * counts as a consumer even with no 'data' listener
   * (resume()'s flow-and-discard drain, how Node reaches 'end' on an
   * unconsumed stream). resume() clears user_paused and sets flowing. */
  bool user_paused;
  bool http_hold; /* an unread http message is full: reads off until it flows */
  bool flowing;
  /* destroySoon(): end() now, destroy once the FIN actually went out */
  bool destroy_on_finish;
  /* destroySoon() sent the FIN inside the call: the destroy is the sweep's, after the ticks */
  bool destroy_in_call, destroy_due;
  /* socket.bytesWritten: every byte accepted by the write paths (user
   * writes, protocol heads, pipe deliveries — plaintext on TLS sockets) */
  size_t bytes_written;
  /* the read-side and lifecycle facts Node's Socket/Duplex flags report */
  size_t bytes_read;                            /* bytes taken off the fd */
  bool did_read, end_emitted, finished;         /* readableDidRead, readableEnded, writableFinished */
  bool in_data_listeners;                       /* the program's 'data' listeners are running (see close_fd) */
  /* what a write()/end() callback is told when the socket dies (scr_net_sock_fire_writes): Node has ONE write in flight and
   * holds the rest; `inflight_end` is the bytes_written offset that in-flight one ends at */
  size_t inflight_end, sent_at_death;
  size_t done_end; /* while bytes wait in the buffer: up to this offset the writes have completed, their callbacks are due */
  bool past_end;   /* a write() past end() was refused: the ones that follow are refused the same way */
  bool fin_sent, write_failed, died_connecting, destroyed_by_call;
  bool hup_read; /* this read pass runs for an SCRP_HUP event */
  bool peer_cached;                             /* remote_cache/rport/rfam hold the peer (Node's _peername) */
  int rport, rfam;                              /* remotePort; 4 or 6 */
  int cork_n;                                   /* cork() depth: writes buffer until it reaches 0 */
  ScrStr *errored_msg;                          /* the error the socket was destroyed with (socket.errored) */
  ScrError *errored_obj;
  ScrDyn *errored_dyn;                          /* built on first read, then identity-stable */
  ScrNetXEv *xev;
  size_t nxev;
  long evseq[8], evctr;                         /* registration order of the fixed lists and the extras */
  struct ScrNetSocket *resume_next; /* the 'resume' event queue (one nextTick hop) */
  bool resume_queued;
  struct ScrNetSocket *errtick_next; /* destroy(err): the 'error' event rides one nextTick, like Node's emitErrorNT */
  bool errtick_queued;
  bool max_set;
  unsigned char role; /* SCR_NET_ROLE_* */
  unsigned fwarned; /* leak warning printed, per fixed list */
  double max_listeners;
  /* end(callback)/write(chunk, callback): 'finish'-shaped callbacks fire
   * from the SWEEP (never the registering stack — Node defers them too).
   * finish_ls waits for the FIN (wr_done); wcb_ls waits for the write
   * buffer to drain (this surface's flush moment). */
  ScrNetLs finish_ls, wcb_ls;
  bool finish_pending; /* wr_done seen: fire finish_ls at the next sweep */
  /* a server whose 'connection' waits for this socket's handshake — the
   * TLS defer target (+1; the socket's own `server` backref stays the
   * ACCEPTING server, which may be the demux wrapper) */
  ScrNetServer *conn_pending;
  /* the idle timer (setTimeout): a one-shot poller timer keyed by this
   * socket's pointer, re-armed on every read/write/connect activity —
   * 'timeout' fires once per idle period and never destroys the socket,
   * Node's semantics */
  double timeout_ms;
  bool timeout_armed;
  ScrNetServer *server; /* +1 backref (accepted sockets), NULL for clients */
  /* protocol layer (scr_http.c): a C-level reader — counts as a consumer
   * for read-arming; its context BORROWS this socket and is freed with it */
  ScrNetNativeDataFn native_data;
  ScrNetNativeIdleFn native_idle; /* NULL = never idle-closed (not HTTP) */
  ScrNetNativeEventFn native_eof;
  ScrNetNativeEventFn native_closed;
  ScrNetNativeEventFn native_timeout;
  ScrNetNativeEventFn native_established; /* client connect completed (the
                                           * h2 session's 'connect' moment;
                                           * fires before conn_ls) */
  ScrNetNativeErrFn native_err; /* true = consumed (the protocol layer owns
                                 * the error story); false falls through to
                                 * this socket's own err_ls */
  void *native_ctx;
  void (*native_ctx_free)(void *);
  /* transport layer (scr_tls.c): reads/writes redirect through the ops
   * once set; writes buffer and readiness drives the handshake until
   * t_est. Sits BELOW the protocol layer — an https socket carries both
   * (the parser in native_*, the TLS engine here). */
  const ScrNetTransportOps *tops;
  void *tctx;
  bool t_est;
  bool t_want_write; /* a handshake send hit EAGAIN: arm the write filter */
  /* new net.Socket(): Node's socket LIFE. IDLE = no handle yet (fresh, or
   * never connected since its last revive); LIVE = connect() has run and
   * the socket has not closed; CLOSED = its handle closed (or an idle
   * socket was destroyed or failed) and nothing revived it. connect()
   * revives IDLE and CLOSED sockets, which is how Node reconnects the
   * same object. Sockets from net.connect start LIVE. */
  int ns_state;
  /* created by new net.Socket(): its listeners survive a settle so a
   * later connect() still reaches them (Node keeps them on the object) */
  bool idle_origin;
  /* push(): bytes queued in rbuf by the program, and its push(null) */
  bool pushed, push_eof, push_queued, push_ended;
  bool readable_off, writable_off; /* `socket.readable = false` / `.writable = false` */
  bool allow_half;                 /* new net.Socket({ allowHalfOpen: true }): the peer's FIN leaves writing open */
  bool nodelay_pref;   /* setNoDelay asked while there is no fd */
  bool keepalive_pref; /* setKeepAlive asked while there is no fd */
  double keepalive_ms;
  bool unref_flag;     /* ref()/unref(): an unref'd socket is not loop-liveness */
  /* Node's hadError is undefined on the unconnected socket's close paths */
  bool close_undef;
  /* queued on the idle-event FIFO (scr_net_idle_drain): one entry at a time */
  bool idle_queued;
  bool handle_made;   /* a connect() reached the port/host checks: destroy's hadError is false */
  /* connect() options a dyn connect reads (scr_net_sock_connect_dyn) */
  bool has_local_ip;
  char local_ip[64];
  bool has_local_port;
  int local_port;
  bool nodelay_set;   /* the caller set noDelay: the dial applies nodelay_pref */
  bool is_pipe;       /* an IPC (path) dial: pipe_path, no port */
  ScrStr *pipe_path;  /* +1 for an IPC dial */
  /* linked in the keep list: the exit hook drops this socket's listeners */
  bool keep_linked;
  /* every idle-origin socket is linked here (no refcount): the exit hook
   * drops their listeners, which a settled socket keeps for a reconnect */
  struct ScrNetSocket *idle_prev, *idle_next;
  bool in_registry;
  struct ScrNetSocket *next;
  /* last, so that no field the I/O path reads moves */
  ScrDyn *sym_bag; /* symbol-keyed properties a program stores on the socket; NULL until the first write */
  ScrBlockList *blocklist; /* net.connect({ blockList }): an address it holds is not dialled */
};

enum { SCR_NET_NS_IDLE = 0, SCR_NET_NS_LIVE = 1, SCR_NET_NS_CLOSED = 2 };

/* a listener registration on a settled socket is dead, except on an
 * idle-origin socket, whose listeners wait for a reconnect */
/* Every socket keeps its listeners through a close: Node keeps them on the
 * object, so a later connect() (static or dyn) reaches them. The store is the
 * socket's own (one per socket, the same for every view). Its listeners can
 * close over the socket, a cycle with no GC, so the exit hook drops them. */
static bool scr_net_keeps_listeners(const ScrNetSocket *s) { (void)s; return true; }
#define LISTEN_DEAD(sk) ((sk)->close_emitted && !scr_net_keeps_listeners(sk))

static ScrNetServer *scr_net_servers = NULL; /* registry: +1 each, tail-appended */
static ScrNetSocket *scr_net_socks = NULL;
static ScrPoller *scr_net_poller = NULL;

static void scr_net_xev_drop(ScrNetSocket *s) {
  for (size_t i = 0; i < s->nxev; i++) scr_net_ls_drop(&s->xev[i].ls);
}

/* socket.errored: the error the socket was destroyed with (null until one). */
static void scr_net_sock_note_error(ScrNetSocket *s, ScrStr *msg, ScrError *obj) {
  scr_str_release(s->errored_msg);
  s->errored_msg = scr_str_retain(msg);
  scr_error_release(s->errored_obj);
  s->errored_obj = obj ? scr_error_retain(obj) : NULL;
  if (s->errored_dyn) {
    scr_dyn_release(s->errored_dyn);
    s->errored_dyn = NULL;
  }
}

static void scr_net_xev_free(ScrNetSocket *s) {
  for (size_t i = 0; i < s->nxev; i++) {
    scr_net_ls_drop(&s->xev[i].ls);
    free(s->xev[i].ls.ls);
    scr_str_release(s->xev[i].name);
  }
  free(s->xev);
  s->xev = NULL;
  s->nxev = 0;
  scr_str_release(s->errored_msg);
  scr_error_release(s->errored_obj);
  if (s->errored_dyn) scr_dyn_release(s->errored_dyn);
}

/* ── RC ──────────────────────────────────────────────────────────────── */

static void scr_net_close_fd_raw(int fd); /* forget-then-close, defined below */

ScrNetServer *scr_net_server_retain(ScrNetServer *s) {
  if (s->rc != SIZE_MAX) s->rc++;
  return s;
}

void scr_net_server_release(ScrNetServer *s) {
  if (!s || s->rc == SIZE_MAX) return;
  if (--s->rc == 0) {
    if (s->native_ctx_free) s->native_ctx_free(s->native_ctx);
    scr_net_ls_drop(&s->conn_ls);
    scr_net_ls_drop(&s->err_ls);
    scr_net_ls_drop(&s->close_ls);
    scr_net_ls_drop(&s->listening_cbs);
    scr_closure_release(s->close_override);
    scr_str_release(s->bound_host);
    scr_str_release(s->pending_err);
    if (s->fd >= 0) scr_net_close_fd_raw(s->fd);
    scr_net_blocklist_release(s->blocklist);
    scr_netsrv_free_note();
    free(s);
  }
}

void *scr_net_server_retain_v(void *p) { return scr_net_server_retain((ScrNetServer *)p); }
void scr_net_server_release_v(void *p) { scr_net_server_release((ScrNetServer *)p); }

static void scr_net_idle_unlink(ScrNetSocket *s);

static void *scr_net_sock_udata(ScrNetSocket *s) { return &s->kind; }
static ScrNetSocket *scr_net_sock_of_udata(void *udata) { return (ScrNetSocket *)((char *)udata - offsetof(ScrNetSocket, kind)); }

ScrNetSocket *scr_net_sock_retain(ScrNetSocket *s) {
  if (s->rc != SIZE_MAX) {
    s->rc++;
    scr_cyc_mark_live(s);
  }
  return s;
}

/* The end of a socket. `collected`: the cycle collector took it, so its own properties (the edges it traces) are already
 * accounted for. */
#define SCR_NET_SOCK_LISTS 9
static void scr_net_sock_lists(ScrNetSocket *s, ScrNetLs **out) {
  ScrNetLs *const all[SCR_NET_SOCK_LISTS] = {&s->data_ls,    &s->end_ls,      &s->close_ls,  &s->err_ls, &s->conn_ls,
                                             &s->timeout_ls, &s->readable_ls, &s->finish_ls, &s->wcb_ls};
  memcpy(out, all, sizeof all);
}

static void scr_net_sock_teardown(ScrNetSocket *s, bool collected) {
  if (collected) {
    /* the listeners are traced edges too: their counts are the collector's, only the lists are freed here */
    ScrNetLs *ls[SCR_NET_SOCK_LISTS];
    scr_net_sock_lists(s, ls);
    for (size_t i = 0; i < SCR_NET_SOCK_LISTS; i++) ls[i]->n = 0;
    for (size_t i = 0; i < s->nxev; i++) s->xev[i].ls.n = 0;
    if (s->tops && s->tops->forget) s->tops->forget(s->tctx);
  }
    if (s->native_ctx_free) s->native_ctx_free(s->native_ctx);
    if (s->tops && s->tops->free_fn) s->tops->free_fn(s->tctx);
    scr_net_ls_drop(&s->data_ls);
    scr_net_ls_drop(&s->end_ls);
    scr_net_ls_drop(&s->close_ls);
    scr_net_ls_drop(&s->err_ls);
    scr_net_ls_drop(&s->conn_ls);
    scr_net_ls_drop(&s->timeout_ls);
    scr_net_ls_drop(&s->readable_ls);
    scr_net_ls_drop(&s->finish_ls);
    scr_net_ls_drop(&s->wcb_ls);
    scr_net_xev_free(s);
    scr_str_release(s->pending_err);
    scr_error_release(s->pending_obj);
    if (s->keep_linked) scr_net_idle_unlink(s);
    scr_str_release(s->pipe_path);
    scr_str_release(s->dial_host);
    scr_str_release(s->remote_cache);
    if (!collected) scr_dyn_release(s->sym_bag);
    scr_net_dial_log_clear(s);
    for (size_t i = 0; i < s->dial_n; i++) scr_str_release(s->dial_ips[i]);
    free(s->dial_ips);
    scr_str_release(s->dial_err);
    /* the attempt key must leave the poller table before this struct
     * does — the table holds &s->dial_timer, which is inside it */
    if (s->dial_timer_armed && scr_net_poller != NULL) {
      scrp_timer_cancel(scr_net_poller, &s->dial_timer);
    }
    free(s->wbuf);
    free(s->rbuf);
    if (s->pipe_dst) scr_net_sock_release(s->pipe_dst);
    if (s->conn_pending) scr_net_server_release(s->conn_pending);
    if (s->server) scr_net_server_release(s->server);
    if (s->fd >= 0) scr_net_close_fd_raw(s->fd);
    scr_netsock_free_note();
}

/* The edges a cycle through a socket closes over: the properties a program stored (`socket._httpMessage = req`) and the
 * listeners (an agent's close over the agent). */
static void scr_net_sock_trace(void *o, ScrTraceVisit visit, void *ctx) {
  ScrNetSocket *s = (ScrNetSocket *)o;
  if (s->sym_bag != NULL) visit(s->sym_bag, ctx);
  ScrNetLs *ls[SCR_NET_SOCK_LISTS];
  scr_net_sock_lists(s, ls);
  for (size_t i = 0; i < SCR_NET_SOCK_LISTS; i++)
    for (size_t j = 0; j < ls[i]->n; j++) visit(ls[i]->ls[j].cb, ctx);
  for (size_t i = 0; i < s->nxev; i++)
    for (size_t j = 0; j < s->xev[i].ls.n; j++) visit(s->xev[i].ls.ls[j].cb, ctx);
  if (s->tops && s->tops->trace) s->tops->trace(s->tctx, visit, ctx);
}

/* The trace a container of sockets asks for: a box, record or array that holds one is a node of the collector. */
void scr_net_sock_trace_v(void *o, ScrTraceVisit visit, void *ctx) { scr_net_sock_trace(o, visit, ctx); }

static void scr_net_sock_gcfree(void *o) {
  scr_net_sock_teardown((ScrNetSocket *)o, true);
  scr_cyc_free(o);
}

void scr_net_sock_release(ScrNetSocket *s) {
  if (!s || s->rc == SIZE_MAX) return;
  if (--s->rc != 0) {
    /* A possible cycle root (may collect): a socket with its own properties, and a closed one. A closed socket keeps its
     * listeners, and one that names the socket (`s.once('error', () => s.destroy())`) closes a ring nothing else would
     * look at: without this every such connection stays for the life of the process. */
    if (s->sym_bag != NULL || s->close_emitted) scr_cyc_on_release(s);
    return;
  }
  scr_cyc_on_dead(s);
  scr_net_sock_teardown(s, false);
  scr_net_blocklist_release(s->blocklist);
  scr_cyc_free(s);
}

void *scr_net_sock_retain_v(void *p) { return scr_net_sock_retain((ScrNetSocket *)p); }
void scr_net_sock_release_v(void *p) { scr_net_sock_release((ScrNetSocket *)p); }

/* ── poller plumbing (the scr_platform.h seam) ───────────────────────── */

static bool scr_net_poller_init(void) {
  if (scr_net_poller != NULL) return true;
  scr_net_poller = scrp_poller_new();
  return scr_net_poller != NULL;
}

static void scr_net_nonblock(int fd) {
#ifdef _WIN32
  u_long one = 1;
  ioctlsocket((SOCKET)fd, FIONBIO, &one);
  /* FD_CLOEXEC's spelling: spawned children must not inherit the socket */
  SetHandleInformation((HANDLE)(SOCKET)fd, HANDLE_FLAG_INHERIT, 0);
#else
  fcntl(fd, F_SETFL, O_NONBLOCK);
  fcntl(fd, F_SETFD, FD_CLOEXEC);
#ifdef SO_NOSIGPIPE
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#endif
#endif
}

/* SO_REUSEADDR on listeners, POSIX only — libuv's exact split. On Unix
 * the flag lets a restarted server rebind its TIME_WAIT port (Node's
 * behavior, so the historical call stands). On Windows the SAME flag
 * means port hijacking: a second bind of an actively-listened port
 * SUCCEEDS and so does its listen(), so EADDRINUSE never surfaces — the
 * net-port-check/net-error-codes fixtures hang waiting for an 'error'
 * that never comes. Winsock's default already permits the TIME_WAIT
 * rebind, so omitting the flag there loses nothing and restores Node's
 * (libuv's) EADDRINUSE. */
static void scr_net_listen_reuseaddr(int fd) {
#ifdef _WIN32
  (void)fd;
#else
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
#endif
}

/* write(2) to a socket with SIGPIPE suppressed. macOS sets SO_NOSIGPIPE
 * per fd above (send() path unchanged: write, exactly the historical
 * call); Linux has no SO_NOSIGPIPE — MSG_NOSIGNAL on each send is the
 * per-socket equivalent, turning a closed-peer write into EPIPE for the
 * deferred 'error' sweep instead of process death. */
static ssize_t scr_net_send(int fd, const void *buf, size_t len) {
#if defined(_WIN32)
  /* No SIGPIPE exists on Windows: a closed-peer send fails outright
   * (WSAECONNRESET/WSAESHUTDOWN, mapped) for the deferred 'error' sweep. */
  int n = send((SOCKET)fd, (const char *)buf, len > 0x40000000 ? 0x40000000 : (int)len, 0);
  if (n < 0) scr_w32_seterr();
  return n;
#elif defined(MSG_NOSIGNAL)
  return send(fd, buf, len, MSG_NOSIGNAL);
#else
  return write(fd, buf, len);
#endif
}

/* the no-SIGPIPE send for a transport that writes its own bytes (the TLS BIO):
 * a closed peer answers EPIPE, never a process-killing SIGPIPE. */
ssize_t scr_net_write_nosig(int fd, const void *buf, size_t len) { return scr_net_send(fd, buf, len); }


/* The idle timer rides the same poller: one-shot, keyed by the socket
 * pointer (kqueue: EVFILT_TIMER ident; epoll: a per-key timerfd), in
 * milliseconds. Re-arming an armed key replaces the deadline. */
/* A socket whose name is still being looked up: no fd yet, and to the program a connecting socket like any other. */
static bool scr_net_sock_looking_up(const ScrNetSocket *s) {
  return s->fd < 0 && s->lookup_wait && !s->emit_close && !s->close_emitted;
}

static void scr_net_sock_listen(ScrNetSocket *s, ScrNetLs *ls, int fixed, ScrClosure *cb, void *fn, bool once);

static void scr_net_sock_timer_arm(ScrNetSocket *s) {
  if (scr_net_poller == NULL || (s->fd < 0 && !s->lookup_wait) || s->timeout_ms <= 0) return;
  (void)scrp_timer_arm(scr_net_poller, scr_net_sock_udata(s), s->timeout_ms, scr_net_sock_udata(s));
  s->timeout_armed = true;
}

static void scr_net_sock_timer_cancel(ScrNetSocket *s) {
  if (!s->timeout_armed) return;
  s->timeout_armed = false;
  if (scr_net_poller == NULL) return;
  scrp_timer_cancel(scr_net_poller, scr_net_sock_udata(s)); /* may already have fired */
}

/* The attempt timer rides the SAME poller, keyed by &s->dial_timer so it
 * is a different key from the idle timer's (which is `s`): a socket can
 * legitimately hold both at once — setTimeout() before connect() arms
 * the idle clock while the dial chain is still choosing a family. */
static void scr_net_sock_attempt_arm(ScrNetSocket *s) {
  if (scr_net_poller == NULL || s->fd < 0 || s->dial_attempt_ms <= 0) return;
  (void)scrp_timer_arm(scr_net_poller, &s->dial_timer, s->dial_attempt_ms, &s->dial_timer);
  s->dial_timer_armed = true;
}

static void scr_net_sock_attempt_cancel(ScrNetSocket *s) {
  if (!s->dial_timer_armed) return;
  s->dial_timer_armed = false;
  if (scr_net_poller == NULL) return;
  scrp_timer_cancel(scr_net_poller, &s->dial_timer); /* may already have fired */
}

/* Activity: every read/write/connect resets the idle clock (re-arming an
 * existing timer replaces its deadline). */
static void scr_net_sock_touch(ScrNetSocket *s) {
  if (s->timeout_ms > 0 && s->fd >= 0) scr_net_sock_timer_arm(s);
}

/* Drop a watched fd's registrations and close it — forget MUST precede
 * close(2) under epoll (see scr_platform.h; the kqueue forget is a
 * no-op). Every close of a possibly-watched fd in this unit goes through
 * here. */
static void scr_net_close_fd_drain(int fd, bool drain) {
  if (fd < 0) return;
  if (scr_net_poller != NULL) scrp_forget(scr_net_poller, fd);
#if !defined(_WIN32)
  /* Bytes the peer sent that this side never read: closing with them unread
   * makes the kernel send RST, and the peer sees ECONNRESET/EPIPE where Node's
   * socket (which reads them into its own buffer) closes with a plain FIN.
   * Read what is already queued, without blocking, before the close. */
  if (drain) {
    char sink[4096];
    size_t total = 0;
    for (;;) {
      ssize_t r = recv(fd, sink, sizeof sink, MSG_DONTWAIT);
      if (r <= 0) break;
      total += (size_t)r;
      if (total > ((size_t)16 << 20)) break; /* bounded: never spin on a flood */
    }
  }
#endif
  close(fd);
}

static void scr_net_close_fd_raw(int fd) {
  scr_net_close_fd_drain(fd, true);
}

/* NULL-poller-safe watch wrappers (the historical scr_net_filter guards);
 * registration failures are ignored exactly as kevent's always were. */
static void scr_net_watch_read(int fd, void *udata, bool on) {
  if (scr_net_poller == NULL) return;
  (void)scrp_watch_read(scr_net_poller, fd, udata, on);
}

static void scr_net_watch_write(int fd, void *udata, bool on) {
  if (scr_net_poller == NULL) return;
  (void)scrp_watch_write(scr_net_poller, fd, udata, on);
}

/* ── registries ──────────────────────────────────────────────────────── */

static void scr_net_server_register(ScrNetServer *s) {
  if (s->in_registry) return;
  s->in_registry = true;
  s->next = NULL;
  ScrNetServer **link = &scr_net_servers;
  while (*link) link = &(*link)->next;
  *link = scr_net_server_retain(s);
}

static void scr_net_server_unregister(ScrNetServer *s) {
  if (!s->in_registry) return;
  ScrNetServer **link = &scr_net_servers;
  while (*link && *link != s) link = &(*link)->next;
  if (*link) {
    *link = s->next;
    s->next = NULL;
    s->in_registry = false;
    scr_net_server_release(s);
  }
}

static void scr_net_sock_register(ScrNetSocket *s) {
  if (s->in_registry) return;
  s->in_registry = true;
  s->next = NULL;
  ScrNetSocket **link = &scr_net_socks;
  while (*link) link = &(*link)->next;
  *link = scr_net_sock_retain(s);
}

static void scr_net_sock_unregister(ScrNetSocket *s) {
  if (!s->in_registry) return;
  ScrNetSocket **link = &scr_net_socks;
  while (*link && *link != s) link = &(*link)->next;
  if (*link) {
    *link = s->next;
    s->next = NULL;
    s->in_registry = false;
    scr_net_sock_release(s);
  }
}

/* ── socket state machine ────────────────────────────────────────────── */

static ScrNetSocket *scr_net_sock_new(void) {
  ScrNetSocket *s = SCR_CYC_ALLOC(sizeof *s, &scr_net_sock_trace, &scr_net_sock_gcfree);
  s->kind = SCR_NET_K_SOCKET;
  s->rc = 1;
  s->fd = -1;
  s->ns_state = SCR_NET_NS_LIVE;
  s->dial_timer.kind = SCR_NET_K_DIAL;
  s->dial_timer.sock = s;
  /* the PROCESS-WIDE budget, read here — a socket is minted at its
   * connect, which is where Node reads
   * autoSelectFamilyAttemptTimeoutDefault too, so a
   * setDefaultAutoSelectFamilyAttemptTimeout before the dial takes
   * effect and one after it does not */
  s->dial_attempt_ms = scr_net_get_autosel_timeout();
  scr_netsock_alloc_note();
  return s;
}

/* One byte of MSG_PEEK: 1 when bytes are waiting, 0 at the peer's FIN,
 * -1/EAGAIN when neither has arrived yet. Peeking answers "FIN or data?"
 * WITHOUT taking anything out of the kernel — which is the whole point:
 * a socket nobody reads can see EOF exactly where Node does while the
 * bytes it did not ask for stay where they were, so back-pressure and a
 * late listener's byte count are both untouched. */
static ssize_t scr_net_peek1(int fd) {
  char b;
#ifdef _WIN32
  int n = recv((SOCKET)fd, &b, 1, MSG_PEEK);
  if (n < 0) scr_w32_seterr();
  return n;
#else
  return recv(fd, &b, 1, MSG_PEEK);
#endif
}

/* Read arming. Consumers drive a real read (the stdin discipline: never
 * take a byte nobody consumes — the socket buffer is the backpressure).
 * A socket with NO consumer is watched too, because Node's afterConnect
 * and its accepted-socket constructor both call read(0): a socket that is
 * not paused notices its peer's FIN with no 'data' listener anywhere, and
 * without that this one never leaves the registry and the loop never
 * drains. That watch is served by a PEEK rather than a read (see
 * scr_net_sock_read) and switches itself off through rd_probe_off the
 * moment the peek finds bytes nobody wants. An explicitly PAUSED socket
 * is watched by neither rule — Node's paused socket does not observe EOF
 * either (measured against the oracle). */
static void scr_net_sock_push_kick(ScrNetSocket *s);

static void scr_net_sock_update_read(ScrNetSocket *s) {
  if (s->pushed) scr_net_sock_push_kick(s);
  bool consumer = s->data_ls.n > 0 || s->pipe_dst != NULL || s->native_data != NULL ||
                  s->flowing /* resume(): flow (and discard sans listeners) */ ||
                  s->readable_ls.n > 0 /* paused-mode consumer: bytes buffer */ ||
                  s->tops != NULL /* a transport is ALWAYS a consumer: the TLS
                                   * layer must process protocol frames (the
                                   * handshake, close_notify, 1.3 tickets)
                                   * even when no app consumer exists, and a
                                   * peer's FIN must reach the teardown —
                                   * decrypted app data buffers like the
                                   * paused-mode path's */ ||
                  s->wr_done /* FIN sent: drain to EOF so the peer's close is
                              * seen even with no consumer — Node resumes a
                              * finished socket the same way */;
  if (consumer) s->rd_probe_off = false; /* a consumer re-opens the peek */
  bool want = s->fd >= 0 && !s->connecting && !s->rd_eof && !s->user_paused && !s->http_hold &&
              (consumer || !s->rd_probe_off);
  if (want && !s->read_armed) {
    scr_net_watch_read(s->fd, scr_net_sock_udata(s), true);
    s->read_armed = true;
  } else if (!want && s->read_armed) {
    scr_net_watch_read(s->fd, scr_net_sock_udata(s), false);
    s->read_armed = false;
  }
}

static void scr_net_sock_update_write(ScrNetSocket *s) {
  bool want = s->fd >= 0 && (s->connecting || (s->wlen > s->whead && s->cork_n == 0) || s->t_want_write);
  if (want && !s->write_armed) {
    scr_net_watch_write(s->fd, scr_net_sock_udata(s), true);
    s->write_armed = true;
  } else if (!want && s->write_armed) {
    scr_net_watch_write(s->fd, scr_net_sock_udata(s), false);
    s->write_armed = false;
  }
}

static void scr_net_server_mark_due(ScrNetServer *s);
static void scr_net_idle_enqueue_server(ScrNetServer *srv);

/* The EPOCH is this runtime's stand-in for "which loop iteration's
 * callback was on the stack". It advances once per poller event delivered
 * in the dispatch drain, and once per sweep pass. Everything a single JS
 * callback does -- every socket it destroys, every server it drains --
 * therefore shares one epoch, and two sockets whose readiness the kernel
 * reported as separate events do not. */
static size_t scr_net_epoch = 1;

/* The socket whose event is being delivered right now (NULL between
 * deliveries). Set around every place a socket's own callbacks run: the
 * dispatch drain's per-socket events, the sweep's per-socket walk, and the
 * close phase. */
static ScrNetSocket *scr_net_cur_sock = NULL;

/* Stamps this socket's place in the close phase (see close_seq). */
static size_t scr_net_sock_close_seq = 0; /* sockets stamped for the close phase so far */

/* A socket was marked for its 'close' since the loop-hold scan last found none pending. */
static bool scr_net_close_owed = false;

static void scr_net_sock_mark_closing(ScrNetSocket *s) {
  scr_net_close_owed = true;
  if (s->close_seq == 0 && !s->close_emitted) {
    s->close_seq = ++scr_net_sock_close_seq;
    s->close_epoch = scr_net_epoch;
    s->close_self = (s == scr_net_cur_sock);
  }
}

/* Drops this socket from its server's connection count, and stamps the
 * server's settle order if that emptied it.
 *
 * Node's Socket.prototype._destroy runs `this._server._connections--`
 * and `_emitCloseIfDrained()` on the destroying STACK, while the socket's
 * own 'close' waits for libuv to run the handle's close callback in the
 * loop's close phase. The nextTick queue drains before that phase, so a
 * server drained by a dying socket emits its 'close' BEFORE the socket
 * that drained it, and before every other socket closing in the same
 * turn. Decrementing here — rather than in the sweep's close-emission
 * branch, where it used to live — is what puts the server's stamp on the
 * right side of that boundary.
 *
 * The server REFERENCE is deliberately left in place: scr_net_sock_server()
 * is the receiver scr_http.c/scr_http2.c push as `this` for handlers that
 * may still run, and the ref is released at the settle as before. Only the
 * count and the due stamp move. */
static void scr_net_sock_detach_server(ScrNetSocket *s) {
  if (!s->conn_counted || s->server == NULL) return;
  s->conn_counted = false;
  s->server->nconns--;
  if (s->server->closing && s->server->nconns == 0 && !s->server->close_emitted) {
    scr_net_server_mark_due(s->server);
  }
}

/* Close the fd (registrations dropped first — the epoll obligation) and
 * flag the 'close' sweep. */
static void scr_net_sock_close_fd(ScrNetSocket *s) {
  scr_net_sock_timer_cancel(s);
  scr_net_sock_attempt_cancel(s);
  if (s->fd >= 0) {
    s->sent_at_death = s->bytes_written - (s->wlen - s->whead);
    if (s->connecting) s->died_connecting = true;
    /* destroy() from inside this socket's own 'data' listeners: Node has read nothing past the chunk in hand, closes
     * with the rest unread and the peer is reset. Anywhere else Node's loop would have read what is queued. */
    scr_net_close_fd_drain(s->fd, !s->in_data_listeners);
    s->fd = -1;
    s->read_armed = s->write_armed = false;
    scr_cyc_backoff = 1; /* whole graphs die with a socket: the next cycle pass is not held back by yield */
  }
  if (!s->close_emitted) {
    s->emit_close = true;
    scr_net_sock_mark_closing(s);
  }
  scr_net_sock_detach_server(s); /* Node counts down inside _destroy */
}

/* The FIN half: called when the write half is ENDING and the buffer just
 * drained (or was empty). Full close once the read half is done too. */
static void scr_net_sock_maybe_finish_write(ScrNetSocket *s) {
  if (s->fd < 0 || !s->wr_ending || s->wr_done || s->wlen > s->whead) return;
  /* a transport says goodbye first (TLS close_notify), best-effort */
  if (s->tops && s->t_est) {
    s->tops->shutdown_write(s->tctx);
    /* the FIN waits for what the transport still holds */
    if (s->tops->drain(s->tctx) < 0 && errno == EAGAIN) return;
  }
  shutdown(s->fd, SHUT_WR);
  s->wr_done = true;
  s->fin_sent = true;
  if (s->finish_ls.n > 0) s->finish_pending = true; /* end(cb): the sweep fires it */
  if (s->destroy_on_finish) {
    /* destroySoon(): the FIN is out — tear down now (Node's 'finish'-then-
     * destroy). The close emits through the ordinary sweep. */
    if (s->destroy_in_call) s->destroy_due = true;
    else scr_net_sock_close_fd(s);
    return;
  }
  if (s->rd_eof) scr_net_sock_close_fd(s);
  else scr_net_sock_update_read(s); /* the drain-to-EOF mode arms here */
}

static ScrError *scr_net_coded_err(const char *code, const char *msg);

/* A failed read or write on a live socket: Node's uvException — "<syscall> <CODE>" with errno, code and syscall. */
static void scr_net_sock_io_fail(ScrNetSocket *s, const char *syscall, int err) {
  char msg[96];
  snprintf(msg, sizeof msg, "%s %s", syscall, scr_net_errname(err));
  if (!s->pending_err) {
    ScrError *e = scr_net_coded_err(scr_net_errname(err), msg);
    scr_error_set_ext_sys(e, err, syscall, NULL, false, 0);
    s->pending_err = scr_str_retain(e->message);
    if (s->pending_obj) scr_error_release(s->pending_obj);
    s->pending_obj = e;
  }
  s->had_error = true;
  if (strcmp(syscall, "write") == 0) s->write_failed = true;
  scr_net_sock_close_fd(s);
}

/* A socket buffer keeps its capacity for the next write or read, so a busy socket allocates nothing. One that a backlog grew past
 * SCR_NET_BUF_KEEP is freed as soon as it drains: otherwise every socket that once lagged holds its peak until the object dies. */
#define SCR_NET_BUF_KEEP ((size_t)64 * 1024)
static void scr_net_buf_release(char **buf, size_t *cap) {
  if (*cap <= SCR_NET_BUF_KEEP) return;
  free(*buf);
  *buf = NULL;
  *cap = 0;
}

/* A closed socket sends and reads nothing more, and waits for the cycle collector with whatever it holds. Unsent bytes go once no
 * write callback is waiting on them; received bytes nobody has read stay, read() can still ask for them. */
static void scr_net_sock_drop_buffers(ScrNetSocket *s) {
  if (s->wcb_ls.n == 0) {
    free(s->wbuf);
    s->wbuf = NULL;
    s->wcap = s->wlen = s->whead = 0;
  }
  if (s->rhead == s->rlen) {
    free(s->rbuf);
    s->rbuf = NULL;
    s->rcap = s->rlen = s->rhead = 0;
  }
}

/* Append bytes to the write buffer (post-immediate-write remainder, or
 * everything while connecting/buffered). */
static void scr_net_sock_buffer(ScrNetSocket *s, const char *data, size_t len) {
  if (len == 0) return;
  /* compact the consumed head first */
  if (s->whead > 0) {
    memmove(s->wbuf, s->wbuf + s->whead, s->wlen - s->whead);
    s->wlen -= s->whead;
    s->whead = 0;
  }
  if (s->wlen + len > s->wcap) {
    size_t cap = s->wcap ? s->wcap : 4096;
    while (cap < s->wlen + len) cap *= 2;
    s->wbuf = realloc(s->wbuf, cap);
    if (!s->wbuf) scr_net_oom();
    s->wcap = cap;
  }
  memcpy(s->wbuf + s->wlen, data, len);
  s->wlen += len;
}

static void scr_net_sock_idle_write_fail(ScrNetSocket *s);

/* The write path shared by write()/end(data)/pipe delivery. Ignored on a
 * dead or ended write half (Node fires 'error' there; this slice drops —
 * SEMANTICS.md documents the bound). */
static void scr_net_sock_write_raw(ScrNetSocket *s, const char *data, size_t len) {
  if (s->ns_state == SCR_NET_NS_IDLE) {
    scr_net_sock_idle_write_fail(s);
    return;
  }
  /* A socket whose dial hasn't STARTED yet (the agent's deferred dial,
   * the caller-lookup wait) has no fd but is logically connecting —
   * bytes buffer and flush at establishment like any mid-connect write. */
  bool pre_dial = s->fd < 0 && (s->dial_deferred || s->lookup_wait) &&
                  !s->wr_ending && !s->close_emitted;
  if (!pre_dial && (s->fd < 0 || s->wr_ending || s->close_emitted)) return;
  if (len == 0) return;
  s->bytes_written += len; /* accepted bytes (Node counts buffered ones too) */
  if (pre_dial || s->connecting || s->wlen > s->whead || (s->tops && !s->t_est) || s->cork_n > 0) {
    /* mid-connect and mid-handshake bytes buffer; the flush after
     * 'connect'/establishment sends them */
    if (s->wlen == s->whead) {
      s->done_end = s->bytes_written - len;
      s->inflight_end = s->bytes_written;
    }
    scr_net_sock_buffer(s, data, len);
    scr_net_sock_update_write(s);
    return;
  }
  ssize_t sent = s->tops ? s->tops->xwrite(s->tctx, data, len) : scr_net_send(s->fd, data, len);
  if (sent > 0) scr_net_sock_touch(s);
  if (sent < 0) {
    if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) sent = 0;
    else {
      /* Delivery failure (EPIPE/ECONNRESET): defer to the error sweep. */
      scr_net_sock_io_fail(s, "write", errno);
      return;
    }
  }
  if ((size_t)sent < len) {
    s->done_end = s->bytes_written - len;
    s->inflight_end = s->bytes_written;
    scr_net_sock_buffer(s, data + sent, len - (size_t)sent);
    scr_net_sock_update_write(s);
  }
}

/* Flush on write-readiness; drives the FIN when ENDING. */
static void scr_net_sock_flush(ScrNetSocket *s) {
  if (s->tops && !s->t_est) return; /* nothing moves until the handshake ends */
  /* records with no plaintext behind them (handshake, alerts); a failure is reported by the next read or write */
  if (s->tops && s->tops->drain(s->tctx) < 0 && errno == EAGAIN && s->wlen == s->whead) return;
  if (s->cork_n > 0 && !s->connecting) return; /* corked: uncork() sends */
  /* One bounded amount per writable event, then back to the poller, as libuv does after a send: the loop must get to read
   * while a long write goes on. A TLS transport takes a record at a time and a fast peer never fills the socket, so without
   * the bound a whole body went out before the peer's answer, already queued, was looked at, and the peer's close behind it
   * failed the write first and lost the answer. */
  size_t done = 0;
  while (s->fd >= 0 && s->wlen > s->whead && done < SCR_NET_FLUSH_PER_EVENT) {
    ssize_t sent = s->tops ? s->tops->xwrite(s->tctx, s->wbuf + s->whead, s->wlen - s->whead)
                           : scr_net_send(s->fd, s->wbuf + s->whead, s->wlen - s->whead);
    if (sent < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) return;
      scr_net_sock_io_fail(s, "write", errno);
      return;
    }
    if (sent > 0) scr_net_sock_touch(s);
    s->whead += (size_t)sent;
    done += (size_t)sent;
    /* the in-flight write is out: what was held behind it goes as one */
    if (s->wlen > s->whead && s->bytes_written - (s->wlen - s->whead) >= s->inflight_end) {
      s->done_end = s->inflight_end;
      s->inflight_end = s->bytes_written;
    }
  }
  if (s->wlen == s->whead) {
    s->whead = s->wlen = 0;
    scr_net_buf_release(&s->wbuf, &s->wcap);
    scr_net_sock_update_write(s);
    scr_net_sock_maybe_finish_write(s);
  } else {
    scr_net_sock_update_write(s); /* stopped at the bound: the rest waits for the next writable event */
  }
}

/* EOF: 'end' fires now (directly — Node's poll-phase emit), then the
 * write half ends (allowHalfOpen false), and the fd closes once the FIN
 * is out. 'close' waits for the sweep. */
static void scr_net_sock_eof(ScrNetSocket *s) {
  s->rd_eof = true;
  scr_net_sock_update_read(s);
  if (s->native_eof) {
    s->native_eof(s->native_ctx);
    if (scr_exc_pending()) return;
  }
  if (s->pipe_dst) {
    /* pipe's end-the-destination default */
    ScrNetSocket *dst = s->pipe_dst;
    if (!dst->wr_ending && dst->fd >= 0) {
      dst->wr_ending = true;
      scr_net_sock_maybe_finish_write(dst);
    }
  }
  s->end_emitted = true; /* Node sets endEmitted, then emits */
  scr_net_fire0_this(&s->end_ls, s, SCR_DYNH_NET_SOCKET);
  if (scr_exc_pending()) return;
  if (!s->wr_ending && !s->allow_half) {
    s->wr_ending = true;
    scr_net_sock_maybe_finish_write(s);
  }
  if (s->wr_done) scr_net_sock_close_fd(s);
}

/* Deliver one arrived chunk to the socket's consumers (the protocol
 * layer, the pipe destination, the 'data' listeners). Returns false when
 * a callback threw (the caller bails; the loop surfaces it). */
static bool scr_net_sock_deliver(ScrNetSocket *s, const char *buf, size_t n) {
  if (s->native_data) {
    s->native_data(s->native_ctx, buf, n);
    if (scr_exc_pending()) return false;
    /* the protocol layer OWNS this chunk exclusively — an upgrade
     * handover inside the call (native reader cleared, 'data' listeners
     * registered) must not re-deliver bytes the parser consumed; the
     * next chunk takes the listener path */
    return true;
  }
  if (s->pipe_dst) scr_net_sock_write_raw(s->pipe_dst, buf, n);
  if (s->data_ls.n > 0) {
    s->did_read = true;
    ScrBytes *chunk = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)n));
    memcpy(chunk->data, buf, n);
    ScrNetL *snap;
    size_t nl = scr_net_ls_snapshot(&s->data_ls, &snap);
    scr_dyn_this_push(s, SCR_DYNH_NET_SOCKET);
    scr_dyn_chunk_enc(s->enc_utf8);
    const bool was_in_data = s->in_data_listeners;
    s->in_data_listeners = true;
    for (size_t i = 0; i < nl; i++) {
      if (!scr_exc_pending()) ((ScrNetDataFn)snap[i].fn)(snap[i].cb, chunk);
      scr_closure_release(snap[i].cb);
    }
    s->in_data_listeners = was_in_data;
    scr_dyn_chunk_enc(false);
    scr_dyn_this_pop();
    free(snap);
    scr_bytes_release(chunk);
    if (scr_exc_pending()) return false;
  }
  return true;
}

/* One readable wake: read until EAGAIN/EOF OR a bounded batch, one 'data'
 * emit per read(2) chunk (Node's chunking is arrival-driven too — only the
 * reassembled bytes are contractual, the stdin stance). The batch bound is
 * the loop's fairness fence: a continuously writing peer can otherwise keep
 * every nonblocking read successful forever and strand timers plus every
 * other fd inside this function. All poller arms are level-triggered, so
 * unread kernel bytes make the socket ready again on the next loop turn.
 * Peeked/unshifted bytes in the receive buffer deliver first — they precede
 * the kernel's in the stream. A TLS socket drains those through the engine's
 * bio instead. */
static void scr_net_sock_append_rbuf(ScrNetSocket *s, const char *data, size_t len);
static void scr_net_sock_transport_pump(ScrNetSocket *s);

static void scr_net_sock_connect_done_err(ScrNetSocket *s, int err);

static void scr_net_sock_read(ScrNetSocket *s) {
  size_t reads_left = 32; /* at most 2 MiB with the 64 KiB read buffer */
  if (s->tops && !s->t_est) return; /* readiness feeds the handshake pump instead */
#if !defined(_WIN32)
  const size_t closes_at_entry = scr_net_sock_close_seq;
#endif
  for (;;) {
    if (s->fd < 0 || s->user_paused || s->http_hold) return;
    bool flowing = s->data_ls.n > 0 || s->pipe_dst || s->native_data || s->flowing;
    /* buffered (peeked/unshifted) bytes first — they precede the
     * kernel's in the stream; a TLS engine drains them through its bio */
    if (!s->tops && flowing && s->rlen > s->rhead) {
      char buf[65536];
      size_t take = scr_net_sock_take_buffered(s, buf, sizeof buf);
      if (!scr_net_sock_deliver(s, buf, take)) return;
      scr_net_sock_update_read(s);
      continue;
    }
    if (s->rd_eof) return;
    if (!flowing && s->readable_ls.n == 0 && !s->wr_done &&
        !(s->tops != NULL && s->t_est)) {
      /* No consumer — but not "stay paused" either. Node's afterConnect
       * and its accepted-socket constructor both call read(0), so a
       * socket with no 'data' listener still notices its peer's FIN and
       * still closes; without that it never leaves the registry,
       * scr_net_pending never goes false, and THE LOOP NEVER DRAINS.
       *
       * The answer is a PEEK, not a read. Node buffers what it takes only
       * up to the high-water mark and then stops; taking bytes here would
       * change back-pressure and hand a listener added later a different
       * byte count, so one byte of MSG_PEEK separates the only two cases
       * that matter and consumes neither:
       *
       *   0  the peer's FIN with nothing in front of it — Node ends the
       *      readable side here (its buffer is empty), so 'end'/'close'
       *      fire and the loop drains.
       *   >0 bytes nobody asked for. Node stops reading at its mark and
       *      does NOT see the FIN behind them: 1000 unread bytes leave
       *      readableEnded false and no 'close' ever fires (measured).
       *      So stop watching until a consumer appears; the bytes stay
       *      in the kernel exactly where they were.
       *
       * An ESTABLISHED transport is excluded above — it must keep
       * processing protocol frames (close alerts, 1.3 tickets) so a
       * peer's close reaches the teardown (the handler-less TLS server
       * whose client hangs up), and it reads them for real. */
      ssize_t p = scr_net_peek1(s->fd);
      if (p > 0) {
        s->rd_probe_off = true;
        scr_net_sock_update_read(s);
        return;
      }
      if (p < 0) {
        if (errno == EINTR) continue;
        if (errno == EAGAIN || errno == EWOULDBLOCK) return;
        if (s->connecting) { scr_net_sock_connect_done_err(s, errno); return; }
        scr_net_sock_io_fail(s, "read", errno);
        return;
      }
      scr_net_sock_eof(s); /* p == 0: FIN, nothing in front of it */
      return;
    }
    char buf[65536];
    ssize_t n = s->tops ? s->tops->xread(s->tctx, buf, sizeof buf) : read(s->fd, buf, sizeof buf);
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN || errno == EWOULDBLOCK) return;
      /* a read error while the dial is still connecting IS the connect's
       * refusal (the readiness can arrive before the write one): same chain */
      if (s->connecting) { scr_net_sock_connect_done_err(s, errno); return; }
      if (s->tops && s->fd < 0) return; /* the transport raised its own error and closed */
      scr_net_sock_io_fail(s, "read", errno);
      return;
    }
    if (n == 0) {
      /* EOF announces 'readable' first (Node: a read() there answers
       * null — the demux's dead-peer arm), then 'end' and the teardown */
      scr_net_fire0_this(&s->readable_ls, s, SCR_DYNH_NET_SOCKET);
      if (scr_exc_pending()) return;
      scr_net_sock_eof(s);
      return;
    }
    s->bytes_read += (size_t)n;
    scr_net_sock_touch(s);
    if (flowing) {
      if (!scr_net_sock_deliver(s, buf, (size_t)n)) return;
      /* libuv stops at a short read, and with a hang-up pending ends the readable side there without asking the kernel
       * again: a reset's errno is then left for the write that is waiting */
      if (s->hup_read && !s->tops && (size_t)n < sizeof buf) {
        if (s->fd < 0 || s->rd_eof || s->user_paused) return;
        scr_net_fire0_this(&s->readable_ls, s, SCR_DYNH_NET_SOCKET);
        if (scr_exc_pending()) return;
        scr_net_sock_eof(s);
        return;
      }
    } else if (s->readable_ls.n == 0) {
      /* the drain-to-EOF modes (wr_done, or an established transport
       * with no consumer): bytes arriving with nobody listening drop —
       * Node's resumed-but-unconsumed stream for the FIN-sent arm; for
       * the transport arm the peer would have to send app data at a
       * handler-less server for the difference to observe */
    } else {
      /* paused mode ('readable' consumers only): buffer and announce —
       * the listener consumes via read()/unshift */
      scr_net_sock_append_rbuf(s, buf, (size_t)n);
      scr_net_fire0_this(&s->readable_ls, s, SCR_DYNH_NET_SOCKET);
      if (scr_exc_pending()) return;
      if (s->tops && !s->t_est) {
        /* the listener routed this socket into a TLS server: the peeked
         * bytes now belong to the engine, and the poller may never signal
         * again if the whole flight is already buffered — pump NOW */
        scr_net_sock_transport_pump(s);
        return;
      }
    }
    scr_net_sock_update_read(s); /* a once-listener may have been the last consumer */
    /* A callback destroyed a socket: do not ask the kernel again in this turn. It may already hold what that destroy
     * sent (loopback delivers the FIN inside close()), and reading it now would end this socket ahead of the close
     * phase the destroyed one is waiting for -- its 'close' would fire after ours. libuv stops after a partial read,
     * so Node sees those bytes on the next poll. The poller is level-triggered and the sweep delivers whatever a
     * transport already holds. Not on Windows, where Node's order is the other one: uv_tcp_close waits there for the
     * destroyed handle's pending read, so this socket's 'close' does come first (see scr_net_sock_close_phase). */
#if !defined(_WIN32)
    if (closes_at_entry != scr_net_sock_close_seq) return;
#endif
    if (--reads_left == 0) return;
  }
}

static void scr_net_sock_transport_pump(ScrNetSocket *s);

static void scr_net_sock_dial_next(ScrNetSocket *s);

/* Connect completion (write-readiness while connecting). */
static void scr_net_connect_msg(const ScrNetSocket *s, int err, char *buf, size_t cap);
static void scr_net_attach_connect_obj(ScrNetSocket *s, int err);

static bool scr_net_sock_emit_named(ScrNetSocket *s, const char *name, ScrDyn *const *args, size_t argc);
/* set by the checked-dynamic install: the static connect path must not name the dyn emit machinery (link gate) */
static bool (*scr_net_dyn_ready)(ScrNetSocket *) = NULL;
static void (*scr_net_dyn_queue_resume)(ScrNetSocket *) = NULL;
static void (*scr_net_dyn_queue_errtick)(ScrNetSocket *) = NULL;

static void scr_net_sock_connect_done(ScrNetSocket *s) {
  int err = 0;
  socklen_t len = sizeof err;
  if (getsockopt(s->fd, SOL_SOCKET, SO_ERROR, &err, &len) != 0) err = errno;
#ifdef _WIN32
  /* WSAPoll reports a refused connect as POLLHUP, and the socket's pending error can still read 0 (or
   * WSAENOTCONN, which is "not connected yet", not a verdict) at that moment: the "connected" verdict would
   * then surface as ENOTCONN on the first recv. A socket that is not connected after its connect reported
   * readiness failed; the verdict is the pending error once it has settled, ECONNREFUSED when it still reads
   * 0 or ENOTCONN (the refusal a loopback dial gets, libuv's own answer). */
  if (err == 0 || err == ENOTCONN) {
    struct sockaddr_storage peer;
    socklen_t plen = sizeof peer;
    if (getpeername(s->fd, (struct sockaddr *)&peer, &plen) != 0) {
      int again = 0;
      socklen_t alen = sizeof again;
      if (getsockopt(s->fd, SOL_SOCKET, SO_ERROR, &again, &alen) == 0 && again != 0 && again != ENOTCONN) err = again;
      else err = ECONNREFUSED;
    } else {
      err = 0;
    }
  }
#endif
  scr_net_sock_connect_done_err(s, err);
}

/* The dial's verdict, given: 0 = connected (the chain is done), else the
 * attempt failed with this errno. */
static void scr_net_sock_connect_done_err(ScrNetSocket *s, int err) {
  s->connecting = false;
  if (err != 0) s->died_connecting = true; /* a later address that connects clears it */
  else s->died_connecting = false;
  /* this attempt has ANSWERED (either way): its budget is spent, and a
   * stale timer must not fire into the next attempt's fd */
  scr_net_sock_attempt_cancel(s);
  if (err != 0 && s->dial_i < s->dial_n) {
    /* a caller-lookup dial with addresses left: record the failure
     * (last-wins, surfaced only on exhaustion) and retry QUIETLY — no
     * 'error'/'close' until the list runs out */
    scr_net_dial_log(s, err, s->peer_ip, s->peer_port);
    char msg[128];
    snprintf(msg, sizeof msg, "connect %s %s:%d", scr_net_errname(err), s->peer_ip,
             s->peer_port);
    scr_str_release(s->dial_err);
    s->dial_err = scr_str_new(msg, strlen(msg));
    scr_net_close_fd_raw(s->fd); /* registrations dropped, then the fd */
    s->fd = -1;
    s->read_armed = s->write_armed = false;
    scr_net_sock_dial_next(s);
    return;
  }
  if (err != 0) {
    char msg[320];
    scr_net_connect_msg(s, err, msg, sizeof msg);
    if (s->dial_n > 0) scr_net_dial_log(s, err, s->peer_ip, s->peer_port);
    if (s->dial_n > 0) {
      /* the dial chain's LAST address failed asynchronously */
      scr_str_release(s->dial_err);
      s->dial_err = NULL;
      if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    } else if (!s->pending_err) {
      /* a single address: the error IS that attempt's Error (errno, code,
       * syscall, address, port), as Node's createConnectionError builds it */
      s->pending_err = scr_str_new(msg, strlen(msg));
      scr_net_dial_log(s, err, s->peer_ip, s->peer_port);
      if (s->dial_nerrs > 0 && s->pending_obj == NULL) {
        s->pending_obj = scr_error_retain(s->dial_errs[s->dial_nerrs - 1]);
      }
    }
    /* a chain of addresses answers with the AggregateError of its attempts (built where the error is delivered), not
     * with the last attempt's own Error */
    if (s->dial_n < 2) scr_net_attach_connect_obj(s, err);
    s->had_error = true;
    scr_net_sock_close_fd(s);
    return;
  }
  if (s->dial_err) {
    /* an earlier address failed but THIS one connected: the recorded
     * failure never surfaces */
    scr_str_release(s->dial_err);
    s->dial_err = NULL;
  }
  scr_net_dial_log_clear(s); /* this attempt connected: the chain's failures do not surface */
  scr_net_sock_update_write(s); /* keeps the filter iff bytes are buffered */
  scr_net_sock_update_read(s);
  scr_net_sock_touch(s);
  if (s->tops && !s->t_est) {
    /* TCP is up; the TLS handshake starts now. 'connect' listeners wait
     * for establishment (they registered as secureConnect) and buffered
     * bytes flush there too. */
    scr_net_sock_transport_pump(s);
    return;
  }
  if (s->native_established) {
    s->native_established(s->native_ctx);
    if (scr_exc_pending()) return;
  }
  scr_net_fire0_this(&s->conn_ls, s, SCR_DYNH_NET_SOCKET);
  if (scr_exc_pending()) return;
  /* Node's afterConnect: 'connect', then 'ready' */
  if (scr_net_dyn_ready != NULL && s->nxev > 0 && !scr_net_dyn_ready(s)) return;
  scr_net_sock_flush(s);
}

/* Drive the transport handshake off readiness until it settles. On
 * establishment: the protocol layer attaches (https' parser), a
 * deferred server 'connection' fires ('secureConnection' timing), the
 * socket's own 'connect' listeners fire (the client's secureConnect),
 * buffered writes flush, and any plaintext that rode in with the final
 * handshake flight delivers. Failure already tore the socket down via
 * scr_net_sock_transport_error. */
static void scr_net_sock_transport_pump(ScrNetSocket *s) {
  if (!s->tops || s->t_est || s->fd < 0 || s->connecting) return;
  (void)s->tops->drain(s->tctx); /* a flight the writer could not take whole */
  int r = s->tops->handshake(s->tctx);
  if (r == 0) {
    scr_net_sock_update_read(s);
    scr_net_sock_update_write(s);
    return;
  }
  if (r < 0) return; /* the transport reported the failure */
  s->t_est = true;
  scr_net_sock_touch(s);
  if (s->tops->on_established) {
    s->tops->on_established(s->tctx);
    if (scr_exc_pending()) return;
  }
  if (s->conn_pending) {
    /* the deferred 'connection' ('secureConnection' timing): the target
     * is the server this socket was routed INTO — the accepting server
     * for a plain TLS accept, the emit('connection') target after a
     * demux */
    ScrNetServer *target = s->conn_pending;
    s->conn_pending = NULL;
    if (!target->close_emitted) {
      ScrNetL *snap;
      size_t n = scr_net_ls_snapshot(&target->conn_ls, &snap);
      scr_dyn_this_push(target, SCR_DYNH_NET_SERVER);
      for (size_t i = 0; i < n; i++) {
        if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(s));
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
    }
    scr_net_server_release(target);
    if (scr_exc_pending()) return;
  }
  if (s->native_established) {
    s->native_established(s->native_ctx);
    if (scr_exc_pending()) return;
  }
  scr_net_fire0_this(&s->conn_ls, s, SCR_DYNH_NET_SOCKET);
  if (scr_exc_pending()) return;
  if (s->tops->after_connect) {
    s->tops->after_connect(s->tctx);
    if (scr_exc_pending()) return;
  }
  scr_net_sock_flush(s);
  scr_net_sock_update_read(s);
  scr_net_sock_update_write(s);
  scr_net_sock_read(s); /* plaintext buffered inside the engine, if any */
}

/* ── the server ──────────────────────────────────────────────────────── */

static ScrNetServer *scr_net_server_new(void) {
  ScrNetServer *s = calloc(1, sizeof *s);
  if (!s) scr_net_oom();
  s->kind = SCR_NET_K_SERVER;
  s->rc = 1;
  s->fd = -1;
  scr_netsrv_alloc_note();
  return s;
}

ScrNetServer *scr_net_create_server(ScrClosure *handler /*moves, nullable*/, ScrNetConnFn fn) {
  ScrNetServer *s = scr_net_server_new();
  if (handler) scr_net_ls_add(&s->conn_ls, handler, (void *)fn, false);
  return s;
}

/* listen(port): bind + listen NOW (Node fails synchronously into an async
 * 'error'); success defers the listen callback ('listening') to the next
 * dispatch pass, Node's next-tick emit. Binds like Node's host-less
 * listen: IPv6 any with dual-stack when the kernel allows, IPv4 fallback. */
static void scr_net_listen_any(ScrNetServer *s, double port, int backlog, ScrClosure *cb /*moves, nullable*/) {
  if (cb) scr_net_ls_add(&s->listening_cbs, cb, NULL, true);
  if (s->listening || s->close_emitted) return;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  int p = (int)port;
  int fd = socket(AF_INET6, SOCK_STREAM, 0);
  bool v6 = fd >= 0;
  if (v6) {
    int off = 0;
    setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &off, sizeof off);
  } else {
    fd = socket(AF_INET, SOCK_STREAM, 0);
  }
  if (fd < 0) {
    fputs("scriptc: socket() failed\n", stderr);
    abort();
  }
  scr_net_listen_reuseaddr(fd);
  scr_net_nonblock(fd);
  int rc;
  if (v6) {
    struct sockaddr_in6 addr;
    memset(&addr, 0, sizeof addr);
    addr.sin6_family = AF_INET6;
    addr.sin6_addr = in6addr_any;
    addr.sin6_port = htons((uint16_t)p);
    rc = bind(fd, (struct sockaddr *)&addr, sizeof addr);
  } else {
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = INADDR_ANY;
    addr.sin_port = htons((uint16_t)p);
    rc = bind(fd, (struct sockaddr *)&addr, sizeof addr);
  }
  if (rc == 0) rc = listen(fd, backlog);
  if (rc != 0) {
    int err = errno;
    close(fd);
    char msg[128];
    /* Node: "listen EADDRINUSE: address already in use :::4000" */
    snprintf(msg, sizeof msg, "listen %s: %s %s:%d", scr_net_errname(err),
             err == EADDRINUSE ? "address already in use" : "permission denied",
             v6 ? "::" : "0.0.0.0", p);
    if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    scr_net_server_register(s); /* the sweep delivers the failure */
    return;
  }
  /* the real port (ephemeral listen(0) discovers it here) */
  struct sockaddr_storage bound;
  socklen_t blen = sizeof bound;
  if (getsockname(fd, (struct sockaddr *)&bound, &blen) == 0) {
    s->port = bound.ss_family == AF_INET6
                  ? ntohs(((struct sockaddr_in6 *)&bound)->sin6_port)
                  : ntohs(((struct sockaddr_in *)&bound)->sin_port);
  }
  s->fd = fd;
  s->listening = true;
#ifdef SCR_LAYOUT_PROFILE
  { extern void scr_layout_prof_net(int accepted); scr_layout_prof_net(0); }
#endif
  s->emit_listening = true;
  s->bound_v6 = v6;
  scr_net_watch_read(fd, s, true);
  scr_net_server_register(s);
}

void scr_net_listen(ScrNetServer *s, double port, ScrClosure *cb /*moves, nullable*/) {
  scr_net_listen_any(s, port, 511, cb); /* Node's default backlog */
}

/* listen({ port, host, ipv6Only }) — the explicit-interface bind
 * (portless's listenOnProxyInterface): host is an IP literal ("" = the
 * host-less dual-stack default above; "localhost" pins to 127.0.0.1, the
 * connect-side divergence); ipv6Only sets IPV6_V6ONLY before the bind
 * (meaningful on v6 addresses — "::" with ipv6Only leaves v4 to its own
 * listener, exactly the portless pair). Failures are the async 'error'
 * with Node's listen message naming the requested host; a non-IP host is
 * the async getaddrinfo ENOTFOUND (no resolver in this slice). */
static void scr_net_listen_at(ScrNetServer *s, double port, ScrStr *host /*borrowed*/,
                              bool ipv6_only, int backlog, ScrClosure *cb /*moves, nullable*/) {
  if (host == NULL || host->len == 0) {
    scr_net_listen_any(s, port, backlog, cb);
    return;
  }
  if (cb) scr_net_ls_add(&s->listening_cbs, cb, NULL, true);
  if (s->listening || s->close_emitted) return;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  int p = (int)port;
  char h[64];
  snprintf(h, sizeof h, "%.*s", (int)(host->len < 63 ? host->len : 63), host->data);
  if (strcmp(h, "localhost") == 0) snprintf(h, sizeof h, "127.0.0.1");
  struct sockaddr_in a4;
  struct sockaddr_in6 a6;
  struct sockaddr *sa = NULL;
  socklen_t salen = 0;
  bool v6 = false;
  memset(&a4, 0, sizeof a4);
  memset(&a6, 0, sizeof a6);
  if (inet_pton(AF_INET, h, &a4.sin_addr) == 1) {
    a4.sin_family = AF_INET;
    a4.sin_port = htons((uint16_t)p);
    sa = (struct sockaddr *)&a4;
    salen = sizeof a4;
  } else if (inet_pton(AF_INET6, h, &a6.sin6_addr) == 1) {
    a6.sin6_family = AF_INET6;
    a6.sin6_port = htons((uint16_t)p);
    sa = (struct sockaddr *)&a6;
    salen = sizeof a6;
    v6 = true;
  }
  if (!sa) {
    char msg[160];
    snprintf(msg, sizeof msg, "getaddrinfo ENOTFOUND %s", h);
    if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    scr_net_server_register(s);
    return;
  }
  int fd = socket(sa->sa_family, SOCK_STREAM, 0);
  if (fd < 0) {
    fputs("scriptc: socket() failed\n", stderr);
    abort();
  }
  if (v6) {
    int only = ipv6_only ? 1 : 0;
    setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &only, sizeof only);
  }
  scr_net_listen_reuseaddr(fd);
  scr_net_nonblock(fd);
  int rc = bind(fd, sa, salen);
  if (rc == 0) rc = listen(fd, backlog);
  if (rc != 0) {
    int err = errno;
    close(fd);
    char msg[160];
    snprintf(msg, sizeof msg, "listen %s: %s %s:%d", scr_net_errname(err),
             err == EADDRINUSE      ? "address already in use"
             : err == EADDRNOTAVAIL ? "address not available"
                                    : "permission denied",
             h, p);
    if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    scr_net_server_register(s);
    return;
  }
  struct sockaddr_storage bound;
  socklen_t blen = sizeof bound;
  if (getsockname(fd, (struct sockaddr *)&bound, &blen) == 0) {
    s->port = bound.ss_family == AF_INET6
                  ? ntohs(((struct sockaddr_in6 *)&bound)->sin6_port)
                  : ntohs(((struct sockaddr_in *)&bound)->sin_port);
  }
  s->fd = fd;
  s->listening = true;
#ifdef SCR_LAYOUT_PROFILE
  { extern void scr_layout_prof_net(int accepted); scr_layout_prof_net(0); }
#endif
  s->emit_listening = true;
  s->bound_v6 = v6;
  scr_str_release(s->bound_host);
  s->bound_host = scr_str_new(h, strlen(h));
  scr_net_watch_read(fd, s, true);
  scr_net_server_register(s);
}

void scr_net_listen_opts(ScrNetServer *s, double port, ScrStr *host /*borrowed*/,
                          bool ipv6_only, ScrClosure *cb /*moves, nullable*/) {
  scr_net_listen_at(s, port, host, ipv6_only, 511, cb);
}

double scr_net_server_port(ScrNetServer *s) { return (double)s->port; }

/* address()'s null discriminator. Node's server.address() reads the bound
 * handle: null before it exists and after close(), the record while it
 * does. `listening` tracks exactly that handle here, so the two agree in
 * every state EXCEPT one: Node defers the bind to a later tick when
 * listen() is given a host string to resolve, and answers null in the
 * window before it; this listen binds synchronously and answers the
 * record there. Measured, and recorded beside the fixture. */
bool scr_net_server_listening(ScrNetServer *s) { return s->listening; }

/* address()'s other two fields — the bound host ('::'/'0.0.0.0' for the
 * host-less any, the normalized explicit host otherwise) and the family
 * string. Answer the any-form defaults before listen (Node answers null
 * there — the serverPort stance, port 0). */
ScrStr *scr_net_server_addr_ip(ScrNetServer *s) {
  if (s->bound_host) return scr_str_retain(s->bound_host);
  return s->bound_v6 ? scr_str_new("::", 2) : scr_str_new("0.0.0.0", 7);
}

ScrStr *scr_net_server_addr_family(ScrNetServer *s) {
  return s->bound_v6 ? scr_str_new("IPv6", 4) : scr_str_new("IPv4", 4);
}

/* Stamps the server's place in the settle queue the first time its
 * 'close' becomes due (closing, drained, not yet emitted). Once stamped it
 * never re-stamps, so a second close() cannot move a server ahead of one
 * that came due before it. */
static size_t scr_net_due_seq = 0;
/* One clock shared by the due stamps and the idle FIFO, so a due server and a
 * queued idle event compare by when each entered its queue. */
static size_t scr_net_clk = 0;

static void scr_net_server_mark_due(ScrNetServer *s) {
  if (s->due_seq == 0 && !s->close_emitted) {
    s->due_seq = ++scr_net_due_seq;
    s->due_clk = ++scr_net_clk;
    s->due_epoch = scr_net_epoch;
  }
}

/* Node's closeIdleConnections(), run by server.close(): every accepted
 * connection that the protocol layer reports idle (no request in flight)
 * is destroyed now. Without this an idle keep-alive peer holds the server's
 * count above zero, so 'close' never fires and the loop never drains for as
 * long as that peer stays connected. A connection with response bytes still
 * queued is not idle: destroying it would cut that response short, so it is
 * left alone and closes on its own peer's FIN or timeout.
 * Collect first, then destroy: destroy only queues the close, and the list
 * is walked without mutation. */
static void scr_net_server_close_idle(ScrNetServer *s) {
  size_t n = 0;
  for (ScrNetSocket *x = scr_net_socks; x; x = x->next) {
    if (x->server == s && x->conn_counted && x->fd >= 0 && x->native_idle != NULL &&
        x->wlen == x->whead && x->native_idle(x->native_ctx)) n++;
  }
  if (n == 0) return;
  ScrNetSocket **idle = malloc(n * sizeof *idle);
  if (idle == NULL) return; /* best effort on OOM: the connection stays, as before */
  size_t k = 0;
  for (ScrNetSocket *x = scr_net_socks; x && k < n; x = x->next) {
    if (x->server == s && x->conn_counted && x->fd >= 0 && x->native_idle != NULL &&
        x->wlen == x->whead && x->native_idle(x->native_ctx)) idle[k++] = x;
  }
  for (size_t i = 0; i < k; i++) scr_net_sock_destroy(idle[i]);
  free(idle);
}

/* The REAL close — what the bound `origClose` value reaches (never
 * consults the override, so the portless proxy-through idiom cannot
 * recurse). */
void scr_net_server_close_direct(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  if (cb) scr_net_ls_add(&s->close_ls, cb, NULL, true);
  if (s->listening) {
    scr_net_close_fd_raw(s->fd); /* stops accepting NOW (registrations dropped first) */
    s->fd = -1;
    s->listening = false;
  }
  /* A close BEFORE the deferred 'listening' delivered cancels it — Node's
   * emitListeningNT checks the handle close() nulled, so the listen
   * callback never runs (test-net-listen-close-server's mustNotCall). */
  if (s->emit_listening) {
    s->emit_listening = false;
    scr_net_ls_drop(&s->listening_cbs);
  }
  s->closing = true; /* the sweep fires 'close' once nconns drains */
  if (s->proto_close && s->http_ctx) s->proto_close(s->http_ctx);
  scr_net_server_close_idle(s);
  /* Already drained: this is Node's _emitCloseIfDrained scheduling the
   * tick, so it is queued HERE (the destroy hop, in call order). */
  if (s->nconns == 0 && s->due_seq == 0 && !s->srv_queued) scr_net_idle_enqueue_server(s);
}

void scr_net_server_close(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/) {
  if (s->close_override != NULL && !s->close_emitted) {
    /* The override runs INSTEAD of the close; a close callback still
     * fires when the override's origClose completes the close — Node's
     * behavior with the callback passed through. */
    if (cb) scr_net_ls_add(&s->close_ls, cb, NULL, true);
    ScrClosure *ov = scr_closure_retain(s->close_override);
    ((void (*)(ScrClosure *))ov->fn)(ov);
    scr_closure_release(ov);
    return;
  }
  scr_net_server_close_direct(s, cb);
}

/* wrapper.close = fn: the override MOVES in (a compiler-emitted zero-arg
 * wrapper — see the struct comment); reassignment releases the old one,
 * matching JS's last-write-wins. */
void scr_net_server_set_close_override(ScrNetServer *s, ScrClosure *ov /*moves*/) {
  scr_closure_release(s->close_override);
  s->close_override = ov;
}

void scr_net_server_on_error(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn,
                              bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->err_ls, cb, (void *)fn, once);
}

void scr_net_server_on_close(ScrNetServer *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->close_ls, cb, NULL, once);
}

/* server.on('listening', cb): joins the deferred 'listening' list the
 * listen(port, cb) callback rides (the sweep fires it once after a
 * successful bind — Node's next-tick emit). A registration AFTER the
 * emit sits inert forever, exactly Node's once-per-listen event; a
 * settled (closed) server releases the closure unregistered. */
void scr_net_server_on_listening(ScrNetServer *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->listening_cbs, cb, NULL, once);
}

/* 'secureConnection': a TLS server's 'connection' list already fires at
 * handshake completion (defer_conn) — Node's secureConnection timing; on
 * a plain server the event never fires in Node, so the registration is
 * released unread. */
void scr_net_server_on_secure_connection(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                          ScrNetConnFn fn, bool once) {
  if (!s->defer_conn) {
    scr_closure_release(cb);
    return;
  }
  scr_net_server_on_connection(s, cb, fn, once);
}

void scr_net_server_on_connection(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrNetConnFn fn,
                                   bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->conn_ls, cb, (void *)fn, once);
}

/* Accept ONE connection per readiness event; its 'connection' listeners fire
 * directly (the accepted socket passes +1 per listener via the adapter).
 * Node's libuv listener returns after each connection_cb (measured on
 * v24.15.0: one accept4 per listen wake, the rest of that poll batch runs
 * before the next accept). The listener stays readable (level-triggered), so
 * the next connection comes in the next batch, and the drain between events
 * runs this connection's nextTicks and promise jobs before it, as Node's
 * MakeCallback scope does. */
static void scr_net_server_accept(ScrNetServer *srv) {
  for (;;) {
    if (!srv->listening || srv->fd < 0) return;
    int fd = accept(srv->fd, NULL, NULL);
    if (fd < 0) {
      if (errno == EINTR) continue;
      return; /* EAGAIN or a transient failure: the next wake retries */
    }
    if (srv->blocklist != NULL) {
      /* Node closes a blocked peer here, before there is a socket: no event */
      struct sockaddr_storage peer;
      socklen_t plen = sizeof peer;
      char ip[64] = "";
      if (getpeername(fd, (struct sockaddr *)&peer, &plen) == 0) {
        if (peer.ss_family == AF_INET) inet_ntop(AF_INET, &((struct sockaddr_in *)&peer)->sin_addr, ip, sizeof ip);
        else if (peer.ss_family == AF_INET6) inet_ntop(AF_INET6, &((struct sockaddr_in6 *)&peer)->sin6_addr, ip, sizeof ip);
      }
      if (ip[0] != '\0' && scr_net_blocklist_blocks(srv->blocklist, ip)) {
        close(fd);
        continue;
      }
    }
    scr_net_nonblock(fd);
#ifdef SCR_LAYOUT_PROFILE
    { extern void scr_layout_prof_net(int accepted); scr_layout_prof_net(1); }
#endif
    int one = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
    ScrNetSocket *sock = scr_net_sock_new();
    sock->fd = fd;
    sock->server = scr_net_server_retain(srv);
    srv->nconns++;
    sock->conn_counted = true;
    scr_net_sock_register(sock);
    if (srv->native_conn) {
      /* the protocol layer (scr_http.c / scr_tls.c) claims the connection */
      srv->native_conn(srv->native_ctx, sock);
      /* the creation reference is ours until the release below: an early
       * return must give it back too, or the socket outlives the program
       * (a throw from the protocol layer, e.g. server.timeout = -1). */
      if (scr_exc_pending()) {
        scr_net_sock_release(sock);
        return;
      }
    }
    if (srv->defer_conn) {
      /* 'connection' waits for the handshake (secureConnection timing) */
      sock->conn_pending = scr_net_server_retain(srv);
    }
    if (!srv->defer_conn) {
      ScrNetL *snap;
      size_t n = scr_net_ls_snapshot(&srv->conn_ls, &snap);
      scr_dyn_this_push(srv, SCR_DYNH_NET_SERVER);
      for (size_t i = 0; i < n; i++) {
        if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(sock));
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
    }
    /* Node's accepted-socket constructor ends with this.read(0) unless
     * pauseOnConnect: an accepted socket is watched from the moment the
     * 'connection' listeners have had their say, whether or not any of
     * them asked for data. Without this call a handler-less connection is
     * never watched at all, so the peer's FIN is never seen, the socket
     * never leaves the registry, and the loop never drains. The watch is
     * a peek while there is no consumer (see scr_net_sock_update_read). */
    scr_net_sock_update_read(sock);
    scr_net_sock_release(sock); /* registry + server-count refs remain */
    return;
  }
}

/* ── the client ──────────────────────────────────────────────────────── */

/* connect(port, host): numeric IPv4/IPv6 hosts, and names resolved with
 * getaddrinfo in Node's autoSelectFamily order ("localhost": ::1, then
 * 127.0.0.1). The connect callback registers as once('connect'). Never
 * throws: every failure is the async 'error' event, like Node.
 *
 * A name is looked up on the worker pool, as Node does it on libuv's: the
 * socket is "connecting" with no fd until the answer comes back through the
 * poll station, and a resolver that hangs holds up nothing else. An address
 * literal dials at call time. */
static bool scr_net_is_ip_literal(const char *h);

/* The `family` connect option as dns.lookup reads it: 0, 4 or 6, or -1 with the exception pending. */
static int scr_net_family_option(const ScrDyn *v) {
  if (v == NULL || v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) return 0;
  if (v->kind == SCR_DYN_NUM && (v->v.num == 0 || v->v.num == 4 || v->v.num == 6)) return (int)v->v.num;
  if (v->kind == SCR_DYN_STR && strcmp(v->v.str->data, "IPv4") == 0) return 4;
  if (v->kind == SCR_DYN_STR && strcmp(v->v.str->data, "IPv6") == 0) return 6;
  char detail[96], msg[220];
  const char *d = scr_dyn_specific_type(v, detail, sizeof detail);
  if (v->kind == SCR_DYN_NUM) {
    scr_num_received(v->v.num, detail);
    d = detail;
  }
  int len = snprintf(msg, sizeof msg, "The property 'options.family' must be one of: 0, 4, 6. Received %s", d);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)len, "ERR_INVALID_ARG_VALUE");
  return -1;
}

/* getaddrinfo's WHOLE answer for `host`, in Node's autoSelectFamily
 * order. Read off net.js (lookupAndConnectMultiple) and then MEASURED on
 * v25.9.0 with a synthetic lookup: the answers split into two family
 * groups, group 0 being the family of the FIRST answer; each group
 * dedupes by address text; the chain is then the two groups
 * INTERLEAVED — g0[0], g1[0], g0[1], g1[1], … — so a preference for a
 * family that cannot egress still costs only one attempt budget.
 *
 * The list is as long as the answer: the resolver bounds it, as it does
 * Node's. *out is the caller's to free (NULL when it answers 0).
 *
 * Answers 0 when the name does not resolve, with getaddrinfo's result in
 * *rc. Plain C memory only: it runs on a worker thread. */
static size_t scr_net_resolve(const char *host, int flags /* dns.lookup's hints */, char (**out)[INET6_ADDRSTRLEN], int *rc) {
  *out = NULL;
  struct addrinfo hints;
  memset(&hints, 0, sizeof hints);
  hints.ai_socktype = SOCK_STREAM;
  hints.ai_flags = flags;
  struct addrinfo *res = NULL;
  *rc = getaddrinfo(host, NULL, &hints, &res);
  if (*rc != 0 || res == NULL) {
    if (res) freeaddrinfo(res);
    return 0;
  }
  size_t count = 0;
  for (struct addrinfo *ai = res; ai != NULL; ai = ai->ai_next) count++;
  /* the two family groups, each with room for the whole answer */
  char (*g[2])[INET6_ADDRSTRLEN] = {malloc(count * sizeof *g[0]), malloc(count * sizeof *g[1])};
  char (*list)[INET6_ADDRSTRLEN] = malloc(count * sizeof *list);
  if (!g[0] || !g[1] || !list) scr_net_oom();
  size_t gn[2] = {0, 0};
  int lead = 0; /* the first answer's ai_family; 0 = none seen yet */
  for (struct addrinfo *ai = res; ai != NULL; ai = ai->ai_next) {
    char ip[INET6_ADDRSTRLEN] = "";
    const char *o = NULL;
    if (ai->ai_family == AF_INET) {
      o = inet_ntop(AF_INET, &((struct sockaddr_in *)ai->ai_addr)->sin_addr, ip, sizeof ip);
    } else if (ai->ai_family == AF_INET6) {
      o = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)ai->ai_addr)->sin6_addr, ip, sizeof ip);
    }
    if (o == NULL) continue; /* neither family, or unprintable: not a candidate */
    if (lead == 0) lead = ai->ai_family;
    size_t d = ai->ai_family == lead ? 0 : 1;
    bool dup = false;
    for (size_t i = 0; i < gn[d]; i++) {
      if (strcmp(g[d][i], ip) == 0) {
        dup = true;
        break;
      }
    }
    if (dup) continue; /* Node keeps each address once, within its group */
    memcpy(g[d][gn[d]++], ip, sizeof ip);
  }
  freeaddrinfo(res);
  size_t k = 0;
  size_t m = gn[0] > gn[1] ? gn[0] : gn[1];
  for (size_t i = 0; i < m; i++) {
    if (i < gn[0]) memcpy(list[k++], g[0][i], INET6_ADDRSTRLEN);
    if (i < gn[1]) memcpy(list[k++], g[1][i], INET6_ADDRSTRLEN);
  }
  free(g[0]);
  free(g[1]);
  if (k == 0) free(list);
  else *out = list;
  return k;
}

/* The dial itself (peer_ip/peer_port already set): the sockaddr arms,
 * socket(), and the nonblocking connect(). Shared by the immediate dial
 * (scr_net_connect) and the DEFERRED one (the http agent's maxSockets
 * queue — the socket exists, buffers writes, and dials when a slot
 * frees). */
static void scr_net_fd_keepalive(int fd, bool on, double ms) {
  int v = on ? 1 : 0;
  setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &v, sizeof v);
#if defined(TCP_KEEPIDLE)
  if (on && ms > 0) {
    int secs = (int)(ms / 1000.0);
    if (secs < 1) secs = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_KEEPIDLE, &secs, sizeof secs);
  }
#else
  (void)ms;
#endif
}

/* A connect or bind failure as Node reports it: the message, the code, and the
 * system error fields (errno, syscall, address, and the port when with_port). */
static ScrError *scr_net_sys_err(const char *msg, int err, const char *syscall, const char *address,
                                 bool with_port, int port) {
  ScrStr *m = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  scr_error_set_code(e, scr_net_errname(err));
  scr_error_set_ext_sys(e, err, syscall, address, with_port, (double)port);
  return e;
}

/* Node's connect failure text: "connect ECODE ip:port", or "connect ECODE path"
 * for an IPC dial. */
static void scr_net_connect_msg(const ScrNetSocket *s, int err, char *buf, size_t cap) {
  if (s->is_pipe && s->pipe_path != NULL) {
    snprintf(buf, cap, "connect %s %.*s", scr_net_errname(err), (int)s->pipe_path->len, s->pipe_path->data);
  } else {
    snprintf(buf, cap, "connect %s %s:%d", scr_net_errname(err), s->peer_ip, s->peer_port);
  }
}

/* The Error object behind a failed connect (the message stays pending_err, so
 * the sweep delivers the same text with the object's code and fields). */
static void scr_net_attach_connect_obj(ScrNetSocket *s, int err) {
  char msg[320];
  char addr[128];
  scr_net_connect_msg(s, err, msg, sizeof msg);
  if (s->is_pipe && s->pipe_path != NULL) {
    snprintf(addr, sizeof addr, "%.*s", (int)s->pipe_path->len, s->pipe_path->data);
  } else {
    snprintf(addr, sizeof addr, "%s", s->peer_ip);
  }
  ScrError *e = scr_net_sys_err(msg, err, "connect", addr, !s->is_pipe, s->peer_port);
  if (s->pending_obj != NULL) scr_error_release(s->pending_obj);
  s->pending_obj = e;
}

/* Fail a dial with the Error object: 'error', then 'close' (the sweep). */
static void scr_net_fail_connect(ScrNetSocket *s, ScrError *e /*moves*/) {
  scr_str_release(s->pending_err);
  s->pending_err = scr_str_retain(e->message);
  if (s->pending_obj != NULL) scr_error_release(s->pending_obj);
  s->pending_obj = e;
  s->had_error = true;
  if (s->connecting) s->died_connecting = true;
  s->connecting = false;
  if (s->fd >= 0) {
    scr_net_sock_close_fd(s);
  } else {
    s->emit_close = true;
    scr_net_sock_mark_closing(s);
  }
}

static void scr_net_sock_dial_peer(ScrNetSocket *s) {
  s->dial_batch = scr_net_batch;
  const char *h = s->peer_ip;
  struct sockaddr_in a4;
  struct sockaddr_in6 a6;
  struct sockaddr *sa = NULL;
  socklen_t salen = 0;
  memset(&a4, 0, sizeof a4);
  memset(&a6, 0, sizeof a6);
  if (inet_pton(AF_INET, h, &a4.sin_addr) == 1) {
    a4.sin_family = AF_INET;
    a4.sin_port = htons((uint16_t)s->peer_port);
    sa = (struct sockaddr *)&a4;
    salen = sizeof a4;
  } else if (inet_pton(AF_INET6, h, &a6.sin6_addr) == 1) {
    a6.sin6_family = AF_INET6;
    a6.sin6_port = htons((uint16_t)s->peer_port);
    sa = (struct sockaddr *)&a6;
    salen = sizeof a6;
  }
  if (sa != NULL && scr_net_blocklist_blocks(s->blocklist, h)) {
    ScrError *e = scr_net_blocked_error(h);
    if (s->pending_err == NULL) s->pending_err = scr_str_retain(e->message);
    if (s->pending_obj == NULL) s->pending_obj = e;
    else scr_error_release(e);
    s->had_error = true;
    s->emit_close = true;
    scr_net_sock_mark_closing(s);
    s->connecting = false;
    return;
  }
  if (!sa) {
    /* Non-numeric host: no resolver in this slice. Node's shape for a
     * failed lookup is ENOTFOUND; deliver it deferred. */
    char msg[160];
    snprintf(msg, sizeof msg, "getaddrinfo ENOTFOUND %s", h);
    s->pending_err = scr_str_new(msg, strlen(msg));
    s->had_error = true;
    s->emit_close = true;
    scr_net_sock_mark_closing(s);
    s->connecting = false;
    return;
  }
  int fd = socket(sa->sa_family, SOCK_STREAM, 0);
  if (fd < 0) {
    fputs("scriptc: socket() failed\n", stderr);
    abort();
  }
  scr_net_nonblock(fd);
  int one = 1;
  if (s->nodelay_set) one = s->nodelay_pref ? 1 : 0;   /* the caller's noDelay */
  else if (s->idle_origin) one = 0;                    /* Node: noDelay defaults off */
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
  if (s->keepalive_pref) scr_net_fd_keepalive(fd, true, s->keepalive_ms);
  if (s->has_local_ip || s->has_local_port) {
    /* localAddress / localPort: bind before the connect (Node's order) */
    struct sockaddr_storage ls;
    memset(&ls, 0, sizeof ls);
    socklen_t lsl = 0;
    bool built = false;
    const char *laddr = s->has_local_ip ? s->local_ip : (sa->sa_family == AF_INET6 ? "::" : "0.0.0.0");
    unsigned short lport = (unsigned short)(s->has_local_port ? s->local_port : 0);
    if (sa->sa_family == AF_INET && inet_pton(AF_INET, laddr, &((struct sockaddr_in *)&ls)->sin_addr) == 1) {
      ((struct sockaddr_in *)&ls)->sin_family = AF_INET;
      ((struct sockaddr_in *)&ls)->sin_port = htons(lport);
      lsl = sizeof(struct sockaddr_in);
      built = true;
    } else if (sa->sa_family == AF_INET6 && inet_pton(AF_INET6, laddr, &((struct sockaddr_in6 *)&ls)->sin6_addr) == 1) {
      ((struct sockaddr_in6 *)&ls)->sin6_family = AF_INET6;
      ((struct sockaddr_in6 *)&ls)->sin6_port = htons(lport);
      lsl = sizeof(struct sockaddr_in6);
      built = true;
    }
    if (!built) {
      scr_net_close_fd_raw(fd);
      char msg[200];
      snprintf(msg, sizeof msg, "bind EINVAL %s", laddr);
      scr_net_fail_connect(s, scr_net_sys_err(msg, EINVAL, "bind", laddr, false, 0));
      return;
    }
    if (bind(fd, (struct sockaddr *)&ls, lsl) != 0) {
      int be = errno;
      scr_net_close_fd_raw(fd);
      char msg[200];
      snprintf(msg, sizeof msg, "bind %s %s", scr_net_errname(be), laddr);
      scr_net_fail_connect(s, scr_net_sys_err(msg, be, "bind", laddr, false, 0));
      return;
    }
  }
  s->fd = fd;
  if (s->timeout_ms > 0) scr_net_sock_timer_arm(s); /* a pre-dial setTimeout arms now */
  int rc = connect(fd, sa, salen);
  if (rc == 0) {
    /* Immediate success (loopback can): still async — the write filter
     * fires at once and connect_done delivers 'connect' from dispatch. */
    s->connecting = true;
    scr_net_sock_update_write(s);
  } else if (errno == EINPROGRESS) {
    s->connecting = true;
    scr_net_sock_update_write(s);
  } else {
    int ce = errno;
    char msg[320];
    scr_net_connect_msg(s, ce, msg, sizeof msg);
    scr_net_fail_connect(s, scr_net_sys_err(msg, ce, "connect", s->peer_ip, true, s->peer_port));
  }
}

/* An IPC (path) dial: AF_UNIX, the path as the address; a missing or refused
 * path fails at once with Node's "connect ECODE path" (no port). */
static void scr_net_dial_pipe(ScrNetSocket *s) {
#ifdef _WIN32
  scr_net_fail_connect(s, scr_net_sys_err("connect ENOTSUP unix sockets", ENOTSUP, "connect", "", false, 0));
#else
  char path[160];
  snprintf(path, sizeof path, "%.*s", (int)s->pipe_path->len, s->pipe_path->data);
  struct sockaddr_un su;
  memset(&su, 0, sizeof su);
  su.sun_family = AF_UNIX;
  if (s->pipe_path->len >= sizeof su.sun_path) {
    char msg[320];
    snprintf(msg, sizeof msg, "connect ENAMETOOLONG %s", path);
    scr_net_fail_connect(s, scr_net_sys_err(msg, ENAMETOOLONG, "connect", path, false, 0));
    return;
  }
  memcpy(su.sun_path, s->pipe_path->data, s->pipe_path->len);
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) {
    int fe = errno;
    char msg[320];
    snprintf(msg, sizeof msg, "connect %s %s", scr_net_errname(fe), path);
    scr_net_fail_connect(s, scr_net_sys_err(msg, fe, "connect", path, false, 0));
    return;
  }
  scr_net_nonblock(fd);
  s->fd = fd;
  if (s->timeout_ms > 0) scr_net_sock_timer_arm(s); /* a pre-dial setTimeout arms now */
  int rc = connect(fd, (struct sockaddr *)&su, sizeof su);
  if (rc == 0 || errno == EINPROGRESS) {
    s->connecting = true;
    scr_net_sock_update_write(s);
    return;
  }
  int ce = errno;
  char msg[320];
  snprintf(msg, sizeof msg, "connect %s %s", scr_net_errname(ce), path);
  scr_net_fail_connect(s, scr_net_sys_err(msg, ce, "connect", path, false, 0));
#endif
}
/* net.connect(port, host): a name dials its whole answer in Node's order
 * (scr_net_connect_host), a literal or a single answer dials one address. */
static ScrNetSocket *scr_net_connect_one(double port, ScrStr *host, ScrClosure *cb);

ScrNetSocket *scr_net_connect(double port, ScrStr *host /*borrowed, nullable*/,
                              ScrClosure *cb /*moves, nullable*/) {
  /* an invalid port throws before anything is resolved (Node's validatePort) */
  if (!(trunc(port) == port && port >= 0 && port < 65536)) return scr_net_connect_one(port, host, cb);
  return scr_net_connect_host(port, host, cb);
}

/* net.createConnection({ port, host, timeout }) (Node's net.connect: `if
 * (options.timeout) socket.setTimeout(options.timeout)` before the dial).
 * The truthiness test is Node's: 0 and NaN are skipped silently, anything
 * else validates through getTimerDuration BEFORE the dial, so a throw
 * dials nothing; the delay is then armed on the new socket. */
ScrNetSocket *scr_net_connect_timed(double port, ScrStr *host /*borrowed, nullable*/,
                                    double ms, ScrClosure *cb /*moves, nullable*/) {
  double v = 0;
  if (ms != 0 && !isnan(ms)) {
    v = ms;
    if (!scr_net_timer_duration(&v, "msecs")) {
      if (cb) scr_closure_release(cb);
      return NULL;
    }
  }
  ScrNetSocket *s = scr_net_connect(port, host, cb);
  if (s != NULL && v > 0) scr_net_sock_set_timeout(s, v); /* v is clamped: no second warning */
  return s;
}

/* One dial of ONE address (a literal, or a name the resolver answered with one
 * address): the body the candidate chain collapses to. */
static ScrNetSocket *scr_net_connect_one(double port, ScrStr *host /*borrowed, nullable*/,
                                         ScrClosure *cb /*moves, nullable*/) {
  if (!(trunc(port) == port && port >= 0 && port < 65536)) {
    /* validatePort: Node throws before it creates anything. */
    ScrDyn *pv = scr_dyn_new_num(port);
    char detail[96], msg[200];
    const char *d = scr_dyn_specific_type(pv, detail, sizeof detail);
    int len = snprintf(msg, sizeof msg, "Port should be >= 0 and < 65536. Received %s.", d);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_SOCKET_BAD_PORT");
    scr_dyn_release(pv);
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  ScrNetSocket *s = scr_net_sock_new();
  if (cb) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  s->peer_port = (int)port;
  const char *h = host && host->len > 0 ? host->data : "localhost";
  if (strcmp(h, "localhost") == 0) h = "127.0.0.1";
  snprintf(s->peer_ip, sizeof s->peer_ip, "%s", h);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  scr_net_sock_dial_peer(s);
  scr_net_sock_register(s);
  return s;
}

/* ── new net.Socket(): Node's unconnected socket ─────────────────────────
 *
 * The life of a socket made by new net.Socket() (measured against Node
 * v24.15.0, lab/m1..m5): write() or end(data) before any connect destroys
 * it with ERR_SOCKET_CLOSED (end() after an idle end() answers
 * ERR_STREAM_WRITE_AFTER_END); destroy() emits 'close' with no error; a
 * bare end() emits 'finish' and nothing else; connect() revives it, and
 * a second connect() while the first is still connecting emits EALREADY
 * and destroys the socket. connect() on an open socket re-dials it
 * without any event for the old connection.
 *
 * Only the ERR_* codes and the errors' messages are modelled. The 'close'
 * argument Node gives for these idle paths is undefined; here it is the
 * usual boolean (documented in the slice report). */

static ScrNetSocket *scr_net_idle_head = NULL;
static bool scr_net_idle_hook_armed = false;

/* At exit the loop is over, so no further 'close' or 'error' can reach a
 * listener a settled idle-origin socket still holds. Their closures close
 * over the socket itself, a cycle the exit-time cycle collector cannot see
 * (it does not trace sockets), so the listeners go here, before the RC
 * audit counts them. Each socket is retained for the walk, so a drop that
 * frees another idle socket cannot leave a dangling link. */
static void scr_net_idle_exit_hook(void) {
  size_t n = 0;
  for (ScrNetSocket *x = scr_net_idle_head; x; x = x->idle_next) n++;
  if (n == 0) return;
  ScrNetSocket **all = malloc(n * sizeof *all);
  if (!all) scr_net_oom();
  size_t k = 0;
  for (ScrNetSocket *x = scr_net_idle_head; x; x = x->idle_next) all[k++] = scr_net_sock_retain(x);
  for (size_t i = 0; i < n; i++) {
    ScrNetSocket *x = all[i];
    scr_net_ls_drop(&x->data_ls);
    scr_net_ls_drop(&x->end_ls);
    scr_net_ls_drop(&x->close_ls);
    scr_net_ls_drop(&x->err_ls);
    scr_net_ls_drop(&x->conn_ls);
    scr_net_ls_drop(&x->timeout_ls);
    scr_net_ls_drop(&x->readable_ls);
    scr_net_ls_drop(&x->finish_ls);
    scr_net_ls_drop(&x->wcb_ls);
    scr_net_xev_drop(x);
  }
  for (size_t i = 0; i < n; i++) scr_net_sock_release(all[i]);
  free(all);
}

static void scr_net_idle_unlink(ScrNetSocket *s) {
  if (s->idle_prev) s->idle_prev->idle_next = s->idle_next;
  else if (scr_net_idle_head == s) scr_net_idle_head = s->idle_next;
  if (s->idle_next) s->idle_next->idle_prev = s->idle_prev;
  s->idle_prev = s->idle_next = NULL;
  s->keep_linked = false;
}

/* Link a socket that keeps its listeners into the exit hook's list (once). */
static void scr_net_keep_link(ScrNetSocket *s) {
  if (s->keep_linked) return;
  s->keep_linked = true;
  s->idle_prev = NULL;
  s->idle_next = scr_net_idle_head;
  if (scr_net_idle_head) scr_net_idle_head->idle_prev = s;
  scr_net_idle_head = s;
  if (!scr_net_idle_hook_armed) {
    scr_net_idle_hook_armed = true;
    atexit(scr_net_idle_exit_hook); /* armed after the audit's, so it runs first */
  }
}

ScrNetSocket *scr_net_sock_idle_new(void) {
  ScrNetSocket *s = scr_net_sock_new();
  s->idle_origin = true;
  s->ns_state = SCR_NET_NS_IDLE;
  scr_net_keep_link(s);
  return s;
}

static ScrError *scr_net_coded_err(const char *code, const char *msg) {
  ScrStr *m = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  e->code = scr_str_new(code, strlen(code));
  return e;
}

/* A coded error rides the existing pair: pending_err carries its message,
 * pending_obj the Error (with its code), delivered by the sweep as one. */
static void scr_net_sock_set_pending_obj(ScrNetSocket *s, ScrError *e) {
  if (s->pending_obj) scr_error_release(s->pending_obj);
  s->pending_obj = e;
  if (!s->pending_err) s->pending_err = scr_str_retain(e->message);
}

/* An idle socket has no fd, so its 'close' is queued for the next sweep;
 * it joins the registry for that sweep only (it holds the loop until the
 * settle unregisters it, never longer). */
/* Node defers an unconnected socket's 'close' to process.nextTick: a destroy
 * queues its close at the call (first hop, in call order), and a failed write
 * takes a second hop, so every destroy in a turn closes before any failed
 * write's 'error' (measured on v24.15.0). Each socket's error then close run
 * together. The sweep drains both queues before any socket event; the sockets
 * never sit in the registry or the close phase. */
typedef struct ScrIdleEv {
  ScrNetSocket *s;  /* +1 for the queue (kinds IDLE_CLOSE and IDLE_WRITE) */
  ScrNetServer *srv; /* +1 for the queue (kind IDLE_SERVER) */
  int kind;
  size_t clk; /* scr_net_clk when queued */
  ScrBytes *chunk;  /* IDLE_PUSHED: the pushed bytes (+1) */
  bool eof;         /* IDLE_PUSHED: push(null) */
  struct ScrIdleEv *next;
} ScrIdleEv;
enum { SCR_IDLE_CLOSE = 0, SCR_IDLE_WRITE = 1, SCR_IDLE_SERVER = 2, SCR_IDLE_FINISH = 3, SCR_IDLE_DESTROYERR = 4, SCR_IDLE_PUSHED = 5 };

static ScrIdleEv *scr_idle_q[2] = {NULL, NULL};  /* [0] destroys, [1] failed writes */
static ScrIdleEv *scr_idle_qt[2] = {NULL, NULL};

static void scr_net_idle_tick(void);

/* Each event takes a place in the nextTick queue at the call, as Node's process.nextTick does: it runs before the
 * promise reactions queued meanwhile. The sweep drains whatever the ticks have not. */
static void scr_net_idle_push(int q, ScrIdleEv *ev) {
  ev->clk = ++scr_net_clk;
  if (scr_idle_qt[q]) scr_idle_qt[q]->next = ev;
  else scr_idle_q[q] = ev;
  scr_idle_qt[q] = ev;
  scr_next_tick_raw(&scr_net_idle_tick);
}

/* destroy(err) on an unconnected socket: 'error' then 'close' on the DESTROY hop (Node queues emitErrorCloseNT at the call, in call order with every
 * other destroy; only a failed write takes the second hop). */
static void scr_net_idle_enqueue_destroy_err(ScrNetSocket *s) {
  ScrIdleEv *ev = (ScrIdleEv *)calloc(1, sizeof *ev);
  if (!ev) scr_net_oom();
  ev->s = scr_net_sock_retain(s);
  ev->kind = SCR_IDLE_DESTROYERR;
  s->idle_queued = true;
  scr_net_idle_push(0, ev);
}

static void scr_net_idle_enqueue(ScrNetSocket *s, bool err) {
  ScrIdleEv *ev = (ScrIdleEv *)calloc(1, sizeof *ev);
  if (!ev) scr_net_oom();
  ev->s = scr_net_sock_retain(s);
  ev->kind = err ? SCR_IDLE_WRITE : SCR_IDLE_CLOSE;
  s->idle_queued = true;
  scr_net_idle_push(err ? 1 : 0, ev);
}

/* An unconnected socket's end(): 'finish' is the first hop, like its close. */
static void scr_net_idle_enqueue_finish(ScrNetSocket *s) {
  ScrIdleEv *ev = (ScrIdleEv *)calloc(1, sizeof *ev);
  if (!ev) scr_net_oom();
  ev->s = scr_net_sock_retain(s);
  ev->kind = SCR_IDLE_FINISH;
  scr_net_idle_push(0, ev);
}

static void scr_net_sock_idle_close(ScrNetSocket *s, bool had_error);

/* push(): each chunk (and the null) reaches the consumers on a later tick, one 'data' per push. Without a
 * consumer it waits in the receive buffer, and the one that attaches gets it from a flush event. */
static bool scr_net_sock_flows(const ScrNetSocket *s) {
  return !s->user_paused && (s->data_ls.n > 0 || s->pipe_dst != NULL || s->native_data != NULL || s->flowing);
}

static void scr_net_sock_push_event(ScrNetSocket *s, ScrBytes *chunk /*moves*/, bool eof) {
  ScrIdleEv *ev = (ScrIdleEv *)calloc(1, sizeof *ev);
  if (!ev) scr_net_oom();
  ev->s = scr_net_sock_retain(s);
  ev->kind = SCR_IDLE_PUSHED;
  ev->chunk = chunk;
  ev->eof = eof;
  scr_net_idle_push(0, ev);
}

static void scr_net_sock_push_kick(ScrNetSocket *s) {
  if (s->push_queued || s->close_emitted || (s->rlen == s->rhead && !s->push_eof) || !scr_net_sock_flows(s)) return;
  s->push_queued = true;
  scr_net_sock_push_event(s, NULL, false);
}

static void scr_net_sock_push_deliver(ScrNetSocket *s, ScrBytes *chunk /*moves, nullable*/, bool eof) {
  if (chunk == NULL && !eof) s->push_queued = false;
  if (s->close_emitted) {
    if (chunk != NULL) scr_bytes_release(chunk);
    return;
  }
  while (s->rlen > s->rhead && scr_net_sock_flows(s)) {
    char buf[65536];
    size_t take = scr_net_sock_take_buffered(s, buf, sizeof buf);
    if (!scr_net_sock_deliver(s, buf, take)) break;
  }
  if (chunk != NULL) {
    if (!scr_exc_pending()) {
      if (s->rlen == s->rhead && scr_net_sock_flows(s)) scr_net_sock_deliver(s, (const char *)chunk->data, chunk->len);
      else scr_net_sock_append_rbuf(s, (const char *)chunk->data, chunk->len);
    }
    scr_bytes_release(chunk);
  }
  if (eof) s->push_eof = true;
  if (scr_exc_pending() || !s->push_eof || s->rlen > s->rhead || s->rd_eof || s->close_emitted || !scr_net_sock_flows(s))
    return;
  s->push_eof = false;
  s->pushed = false;
  scr_net_sock_eof(s);
  if (scr_exc_pending()) return;
  if (s->ns_state == SCR_NET_NS_IDLE && s->wr_done && !s->idle_queued) scr_net_sock_idle_close(s, false);
}

/* socket.push(chunk) / push(null): the program feeds the readable side. */
static bool scr_net_sock_push(ScrNetSocket *s, const ScrBytes *data) {
  if (s->close_emitted || s->readable_off || s->rd_eof || s->push_ended) return false;
  s->pushed = true;
  if (data == NULL) {
    s->push_ended = true;
    scr_net_sock_push_event(s, NULL, true);
    return false;
  }
  if (data->len > 0) {
    ScrBytes *copy = scr_bytes_new(SCR_BYTES_U8, (double)data->len);
    memcpy(copy->data, data->data, data->len);
    scr_net_sock_push_event(s, copy, false);
  }
  return data->len < 65536;
}

/* A server closed with no connection left: its 'close' is the destroy hop too. */
static void scr_net_idle_enqueue_server(ScrNetServer *srv) {
  ScrIdleEv *ev = (ScrIdleEv *)calloc(1, sizeof *ev);
  if (!ev) scr_net_oom();
  ev->srv = scr_net_server_retain(srv);
  ev->kind = SCR_IDLE_SERVER;
  srv->srv_queued = true;
  scr_net_idle_push(0, ev);
}

static void scr_net_sock_idle_close(ScrNetSocket *s, bool had_error) {
  s->ns_state = SCR_NET_NS_CLOSED;
  s->wr_ending = true;
  s->wr_done = true;
  s->rd_eof = true;
  s->had_error = had_error;
  s->close_undef = !s->handle_made; /* no handle yet: undefined; a failed connect has one: false */
  if (s->handle_made) {
    /* a handle closes in libuv's close phase (last, LIFO), not on the
     * nextTick queue: the ordinary close path settles it */
    scr_net_sock_register(s);
    if (!s->close_emitted) {
      s->emit_close = true;
      scr_net_sock_mark_closing(s);
    }
    return;
  }
  if (!s->idle_queued && !s->close_emitted) scr_net_idle_enqueue(s, false);
}

/* write(data) on an unconnected socket: Node destroys it with
 * ERR_SOCKET_CLOSED, or ERR_STREAM_WRITE_AFTER_END once end() has run. */
static void scr_net_sock_idle_write_fail(ScrNetSocket *s) {
  /* a failure is already on its way (Node: the socket is writable false
   * at once and destroyed only when the error is delivered): later writes
   * are silent */
  if (s->pending_obj) return;
  if (s->wr_ending) {
    scr_net_sock_set_pending_obj(s, scr_net_coded_err("ERR_STREAM_WRITE_AFTER_END", "write after end"));
  } else {
    scr_net_sock_set_pending_obj(s, scr_net_coded_err("ERR_SOCKET_CLOSED", "Socket is closed"));
  }
  s->wr_ending = true;
  s->wr_done = true;
  s->rd_eof = true;
  s->had_error = false;
  s->close_undef = true;
  if (!s->idle_queued) scr_net_idle_enqueue(s, true);
}

/* A socket with a handle (or dialing) is destroyed with `e` (moves): 'error' then 'close'. */
static void scr_net_sock_fail_live(ScrNetSocket *s, ScrError *e) {
  scr_net_sock_note_error(s, e->message, e);
  s->destroyed_by_call = true;
  s->wr_ending = true;
  s->wr_done = true;
  s->rd_eof = true;
  scr_net_fail_connect(s, e);
  if (scr_net_dyn_queue_errtick != NULL) scr_net_dyn_queue_errtick(s);
}

/* socket.destroy(err), and resetAndDestroy() on a socket with no handle (err NULL = ERR_SOCKET_CLOSED): the
 * socket is destroyed with that error, 'error' then 'close'. A socket already destroyed (or already failing)
 * ignores it, Node's. */
static void scr_net_sock_destroy_err(ScrNetSocket *s, ScrDyn *err) {
  if (scr_net_sock_destroyed(s) || s->close_emitted || s->pending_obj) return;
  ScrError *e = err == NULL ? scr_net_coded_err("ERR_SOCKET_CLOSED", "Socket is closed")
                : scr_dyn_instanceof_error(err) ? scr_error_from_dyn(err) : scr_error_wrap_nonerr(err);
  if (s->ns_state != SCR_NET_NS_IDLE) {
    scr_net_sock_fail_live(s, e);
    return;
  }
  scr_net_sock_note_error(s, e->message, e);
  s->destroyed_by_call = true;
  s->wr_ending = true;
  s->wr_done = true;
  s->rd_eof = true;
  {
    scr_net_sock_set_pending_obj(s, e);
    s->idle_destroyed = true;
    s->had_error = false;
    s->close_undef = true;
    if (!s->idle_queued) scr_net_idle_enqueue_destroy_err(s);
  }
}

/* connect() while the socket is connecting: Node emits 'error' with
 * EALREADY (its message names the in-flight attempt's local end) and the
 * socket is destroyed with that error. The first connect's 'connect' never
 * fires. */
static void scr_net_sock_already(ScrNetSocket *s) {
  char local[96] = "";
  struct sockaddr_storage ss;
  socklen_t len = sizeof ss;
  if (s->fd >= 0 && getsockname(s->fd, (struct sockaddr *)&ss, &len) == 0) {
    char ip[INET6_ADDRSTRLEN];
    const char *out = NULL;
    int port = 0;
    if (ss.ss_family == AF_INET) {
      out = inet_ntop(AF_INET, &((struct sockaddr_in *)&ss)->sin_addr, ip, sizeof ip);
      port = ntohs(((struct sockaddr_in *)&ss)->sin_port);
    } else if (ss.ss_family == AF_INET6) {
      out = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)&ss)->sin6_addr, ip, sizeof ip);
      port = ntohs(((struct sockaddr_in6 *)&ss)->sin6_port);
    }
    if (out) snprintf(local, sizeof local, "%s:%d", out, port);
  }
  /* The code for a second connect while the first is still in flight. Node
   * on Windows reports EISCONN (libuv's UV_EISCONN, -4069) for it; on POSIX
   * it is EALREADY. Measured: the corpus 14913 / 14922 expected text. */
#ifdef _WIN32
  const char *ecode = "EISCONN";
  double ealready = -4069; /* UV_EISCONN */
#else
  const char *ecode = "EALREADY";
  double ealready = -(double)EALREADY;
#endif
  char msg[220];
  snprintf(msg, sizeof msg, "connect %s %s:%d - Local (%s)", ecode, s->peer_ip, s->peer_port, local);
  ScrError *ea = scr_net_coded_err(ecode, msg);
  scr_error_set_ext_net(ea, ealready, "connect", s->peer_ip, (double)s->peer_port);
  scr_net_sock_set_pending_obj(s, ea);
  s->had_error = true;
  s->ns_state = SCR_NET_NS_CLOSED;
  scr_net_sock_register(s);
  if (s->fd >= 0) {
    scr_net_sock_close_fd(s);
  } else if (!s->close_emitted) {
    s->emit_close = true;
    scr_net_sock_mark_closing(s);
  }
  s->rd_eof = true;
  s->wr_done = true;
  s->wr_ending = true;
}

/* A connect() on an unconnected or closed socket: everything the previous
 * life left behind goes, the listeners stay (Node keeps them on the
 * object). An OPEN socket being re-dialed loses its old fd WITHOUT an
 * event, as Node does. */
static void scr_net_sock_revive(ScrNetSocket *s) {
  scr_net_sock_timer_cancel(s);
  scr_net_sock_attempt_cancel(s);
  if (s->fd >= 0) {
    scr_net_close_fd_raw(s->fd);
    s->fd = -1;
  }
  s->read_armed = s->write_armed = false;
  s->connecting = false;
  s->rd_eof = false;
  s->wr_ending = false;
  s->wr_done = false;
  s->finish_pending = false;
  s->destroy_on_finish = s->destroy_due = false;
  s->fin_sent = s->write_failed = s->died_connecting = s->destroyed_by_call = false;
  s->inflight_end = s->sent_at_death = s->done_end = s->bytes_written;
  s->past_end = false;
  s->had_error = false;
  s->close_undef = false;
  s->emit_close = false;
  s->close_emitted = false;
  s->close_seq = 0;
  s->close_epoch = 0;
  s->close_self = false;
  s->close_deferred = false;
  s->lookup_wait = false;
  s->lookup_gen++; /* a lookup still on the pool belongs to the connection before this one */
  s->dial_deferred = false;
  /* user_paused and flowing stay: Node keeps the stream's flowing state across connect(), so pause() or resume()
   * asked before it holds. */
  scr_str_release(s->pending_err);
  s->pending_err = NULL;
  if (s->pending_obj) {
    scr_error_release(s->pending_obj);
    s->pending_obj = NULL;
  }
  scr_str_release(s->dial_err);
  s->dial_err = NULL;
  for (size_t i = 0; i < s->dial_n; i++) scr_str_release(s->dial_ips[i]);
  free(s->dial_ips);
  s->dial_ips = NULL;
  s->dial_n = 0;
  s->dial_i = 0;
  s->wlen = s->whead = 0;
  s->rlen = s->rhead = 0;
  scr_str_release(s->remote_cache);
  s->remote_cache = NULL;
  s->ns_state = SCR_NET_NS_LIVE;
}

static void scr_net_dial_name(ScrNetSocket *s, const char *name, int family, int flags, bool single);

/* socket.connect(port, host?, cb?) on a socket made with new net.Socket()
 * (or any socket). Answers the socket, +1. */
ScrNetSocket *scr_net_sock_connect_cb(ScrNetSocket *s, double port, ScrStr *host /*borrowed, nullable*/,
                                      ScrClosure *cb /*moves, nullable*/) {
  if (!(trunc(port) == port && port >= 0 && port < 65536)) {
    ScrDyn *pv = scr_dyn_new_num(port);
    char detail[96], msg[200];
    const char *d = scr_dyn_specific_type(pv, detail, sizeof detail);
    int len = snprintf(msg, sizeof msg, "Port should be >= 0 and < 65536. Received %s.", d);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_SOCKET_BAD_PORT");
    scr_dyn_release(pv);
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  if (s->ns_state == SCR_NET_NS_LIVE && s->connecting) {
    /* the second connect's listener is dropped with the call (Node) */
    if (cb) scr_closure_release(cb);
    scr_net_sock_already(s);
    return scr_net_sock_retain(s);
  }
  scr_net_sock_revive(s);
  if (cb) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  s->peer_port = (int)port;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  scr_net_dial_name(s, host && host->len > 0 ? host->data : "localhost", 0, 0, false);
  scr_net_sock_register(s);
  return scr_net_sock_retain(s);
}

ScrNetSocket *scr_net_sock_connect(ScrNetSocket *s, double port, ScrStr *host /*borrowed, nullable*/) {
  return scr_net_sock_connect_cb(s, port, host, NULL);
}

ScrNetSocket *scr_net_sock_ref(ScrNetSocket *s) { return scr_net_sock_set_ref(s, true); }
ScrNetSocket *scr_net_sock_unref(ScrNetSocket *s) { return scr_net_sock_set_ref(s, false); }

/* socket.setKeepAlive(enable, initialDelay): stored for the next dial, and
 * applied at once to a live fd. Answers the socket, +1. */
ScrNetSocket *scr_net_sock_set_keepalive(ScrNetSocket *s, bool enable, double ms) {
  s->keepalive_pref = enable;
  s->keepalive_ms = ms;
  if (s->fd >= 0) scr_net_fd_keepalive(s->fd, enable, ms);
  return scr_net_sock_retain(s);
}

/* socket.ref() / unref(). Answers the socket, +1. */
ScrNetSocket *scr_net_sock_set_ref(ScrNetSocket *s, bool ref) {
  s->unref_flag = !ref;
  return scr_net_sock_retain(s);
}

/* Loop liveness for servers: a listening server keeps the loop alive unless
 * unref()'d (the registry holds closing servers too, until they settle). */
static bool scr_net_servers_hold_loop(void) {
  for (ScrNetServer *x = scr_net_servers; x; x = x->next) {
    if (!x->unref_flag) return true;
  }
  return false;
}

ScrNetServer *scr_net_server_set_ref(ScrNetServer *s, bool ref) {
  s->unref_flag = !ref;
  return scr_net_server_retain(s);
}

ScrNetServer *scr_net_server_ref(ScrNetServer *s) { return scr_net_server_set_ref(s, true); }
ScrNetServer *scr_net_server_unref(ScrNetServer *s) { return scr_net_server_set_ref(s, false); }

/* Loop liveness: a registered socket keeps the loop alive unless unref()'d. */
static bool scr_net_socks_hold_loop(void) {
  for (ScrNetSocket *x = scr_net_socks; x; x = x->next) {
    if (!x->unref_flag) return true;
  }
  /* A destroyed socket whose 'close' is still to fire holds the loop whether or not it is ref'd, as a closing libuv
   * handle does: an unref'd pooled socket the agent destroys must still close. Looked for only after a socket was
   * marked, so an idle loop over unref'd sockets pays one flag. */
  if (!scr_net_close_owed) return false;
  for (ScrNetSocket *x = scr_net_socks; x; x = x->next) {
    if (x->emit_close && !x->close_emitted) return true;
  }
  scr_net_close_owed = false;
  return false;
}

/* connect(port, HOSTNAME) with Node's autoSelectFamily — the entry every
 * protocol client that dials by name uses (the ws client, the http and
 * http2 clients, tls.connect). It keeps the whole answer and dials it on the
 * staggered schedule; a lone address gets no attempt budget, as on Node.
 * Only the DIAL takes the address: the caller keeps the name for the Host
 * header, SNI, and certificate verification. */
static ScrNetSocket *scr_net_connect_named(double port, ScrStr *host /*borrowed, nullable*/, int family,
                                           ScrClosure *cb /*moves, nullable*/) {
  if (!(trunc(port) == port && port >= 0 && port < 65536)) return scr_net_connect_one(port, host, cb);
  ScrNetSocket *s = scr_net_sock_new();
  if (cb) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  s->peer_port = (int)port;
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  scr_net_dial_name(s, host && host->len > 0 ? host->data : "localhost", family, 0, false);
  scr_net_sock_register(s);
  return s;
}

ScrNetSocket *scr_net_connect_host(double port, ScrStr *host /*borrowed, nullable*/,
                                    ScrClosure *cb /*moves, nullable*/) {
  return scr_net_connect_named(port, host, 0, cb);
}

/* A dial that names a `family`: a host name answers with that family's first address and no other (Node tries one
 * address then). An IP literal is used as it is, and a name with no address of the family is ENOTFOUND. */
ScrNetSocket *scr_net_connect_family(double port, ScrStr *host /*borrowed, nullable*/, const ScrDyn *family,
                                      ScrClosure *cb /*moves, nullable*/) {
  if (family == NULL || family->kind == SCR_DYN_UNDEF || family->kind == SCR_DYN_NULL ||
      (host != NULL && host->len > 0 && scr_net_is_ip_literal(host->data))) {
    return scr_net_connect_named(port, host, 0, cb);
  }
  const int want = scr_net_family_option(family);
  if (want < 0) {
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  return scr_net_connect_named(port, host, want, cb);
}

/* ── the connect option-bag validation ladders (checked-dynamic lane) ──
 * Node-order validation over dyn option values with Node's exact typed
 * errors; the honest tail (connect for the validated forms, the
 * compiler-rendered fence for bags with unmodeled keys) runs only after
 * every validation passes. */

static bool scr_net_attempt_timeout_chk(const ScrDyn *t, const char *name) {
  if (t->kind != SCR_DYN_NUM) {
    scr_dyn_prop_type_fail(name, "of type number", t);
    return false;
  }
  char recv[48], msg[192];
  if (!(isfinite(t->v.num) && trunc(t->v.num) == t->v.num)) {
    scr_num_received(t->v.num, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be an integer. Received %s",
                       name, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (t->v.num < 1 || t->v.num > 2147483647.0) {
    scr_num_received(t->v.num, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be >= 1 && <= 2147483647. Received %s",
                       name, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

/* connect({ ..., autoSelectFamilyAttemptTimeout }): the budget validates
 * (validateInt32 from 1, Node's exact texts) and is then inert — this
 * slice's single dial has nothing to time, the same simplification the
 * autoSelectFamily flag already takes. NULL with the throw pending. */
ScrNetSocket *scr_net_connect_attempt(double port, ScrStr *host, const ScrDyn *t) {
  if (!scr_net_attempt_timeout_chk(t, "options.autoSelectFamilyAttemptTimeout")) return NULL;
  ScrNetSocket *s = scr_net_connect(port, host, NULL);
  if (s != NULL) {
    s->dial_attempt_ms = t->v.num < 10 ? 10 : t->v.num; /* Node's floor */
    if (s->dial_timer_armed) scr_net_sock_attempt_arm(s);
  }
  return s;
}

/* A string that cannot be a port: connect("path") is a unix-socket dial. */
static void scr_net_missing_args(void) {
  static const char m[] = "The \"options\" or \"port\" or \"path\" argument must be specified";
  scr_throw_error_msg_code(SCR_ERR_TYPE, m, sizeof m - 1, "ERR_MISSING_ARGS");
}


static bool scr_net_is_ip_literal(const char *h) {
  struct in_addr a4;
  struct in6_addr a6;
  return inet_pton(AF_INET, h, &a4) == 1 || inet_pton(AF_INET6, h, &a6) == 1;
}

/* Node's Number(text) for a string: NaN when it is not a number at all. */
static double scr_net_str_number(const ScrStr *str) {
  ScrStr *ps = scr_str_retain((ScrStr *)str);
  double n = scr_string_to_number(ps);
  scr_str_release(ps);
  return n;
}

/* net.js normalizeArgs: a string is a PATH when Number(text) is NaN, a port
 * otherwise (so "17950", " 17950 ", "1e4" and "0x4a66" are ports). */
static bool scr_net_str_is_path(const ScrDyn *v) {
  return isnan(scr_net_str_number(v->v.str));
}

/* Node's validatePort for a number or a port string: an integer in [0, 65535];
 * a blank string or anything else throws ERR_SOCKET_BAD_PORT (RangeError) with
 * the value's Node description. */
static bool scr_net_dyn_port_val(const ScrDyn *v, double *out) {
  double n = v->kind == SCR_DYN_NUM ? v->v.num : scr_net_str_number(v->v.str);
  bool blank = false;
  if (v->kind == SCR_DYN_STR) {
    blank = true;
    for (size_t i = 0; i < v->v.str->len; i++) {
      char c = v->v.str->data[i];
      if (c != ' ' && c != '\t' && c != '\n' && c != '\r' && c != '\f' && c != '\v') { blank = false; break; }
    }
  }
  if (!blank && !isnan(n) && trunc(n) == n && n >= 0 && n <= 65535) {
    *out = n;
    return true;
  }
  char detail[96], msg[200];
  const char *d = scr_dyn_specific_type(v, detail, sizeof detail);
  int len = snprintf(msg, sizeof msg, "Port should be >= 0 and < 65536. Received %s.", d);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_SOCKET_BAD_PORT");
  return false;
}

/* options.port (or the first argument) that is neither a number nor a string:
 * ERR_INVALID_ARG_TYPE, as Node words it for options.port. */
static bool scr_net_dyn_port_arg(const ScrDyn *v, double *out) {
  if (v->kind != SCR_DYN_NUM && v->kind != SCR_DYN_STR) {
    char detail[96], msg[260];
    const char *d = scr_dyn_specific_type(v, detail, sizeof detail);
    int len = snprintf(msg, sizeof msg,
                       "The \"options.port\" property must be one of type number or string. Received %s", d);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)len, "ERR_INVALID_ARG_TYPE");
    return false;
  }
  return scr_net_dyn_port_val(v, out);
}

static void scr_net_dynh_srv_unsupported(const char *member, const char *why);

/* listen(port, host, backlog, callback) over run-time values, normalized as
 * Node's Server.prototype.listen does: the port is a number or numeric string
 * (undefined, null or a function listen on a free port), only a string second
 * argument is a host, the backlog is the first of the second and third that
 * converts to a positive number, and only a function fourth argument is the
 * 'listening' listener. The options-object and pipe-path first arguments are
 * not modeled and throw. All arguments borrowed. */
void scr_net_listen_node(ScrNetServer *s, ScrDyn *port, ScrDyn *host, ScrDyn *backlog, ScrDyn *cb) {
  double bl = 0;
  const ScrDyn *cand[2] = { host, backlog };
  for (int i = 0; i < 2 && bl == 0; i++) {
    double v = scr_dyn_to_number(cand[i]);
    if (scr_exc_pending()) return;
    if (v > 0) bl = v;
  }
  int queue = 511; /* Node's default */
  if (bl != 0) { /* ToInt32, what the handle's listen() applies */
    queue = isfinite(bl) ? (int)(uint32_t)fmod(trunc(bl), 4294967296.0) : 0;
  }
  double p = 0;
  if (port->kind == SCR_DYN_NUM || port->kind == SCR_DYN_STR) {
    if (port->kind == SCR_DYN_STR) {
      double n = scr_net_str_number(port->v.str);
      if (!(n >= 0)) {
        scr_net_dynh_srv_unsupported("listen", "a pipe path is not modeled");
        return;
      }
    }
    double n = port->kind == SCR_DYN_NUM ? port->v.num : scr_net_str_number(port->v.str);
    bool blank = port->kind == SCR_DYN_STR;
    for (size_t i = 0; blank && i < port->v.str->len; i++) {
      blank = strchr(" \t\n\r\f\v", port->v.str->data[i]) != NULL;
    }
    if (blank || !(trunc(n) == n && n >= 0 && n <= 65535)) {
      char detail[96], msg[220];
      const char *d = scr_dyn_specific_type(port, detail, sizeof detail);
      int len = snprintf(msg, sizeof msg, "options.port should be >= 0 and < 65536. Received %s.", d);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_SOCKET_BAD_PORT");
      return;
    }
    p = n;
  } else if (port->kind == SCR_DYN_OBJ || port->kind == SCR_DYN_ARR || port->kind == SCR_DYN_HANDLE) {
    scr_net_dynh_srv_unsupported("listen", "the options-object form on a dynamic value is not modeled");
    return;
  } else if (port->kind != SCR_DYN_UNDEF && port->kind != SCR_DYN_NULL && port->kind != SCR_DYN_FUNC) {
    char insp[160], msg[240];
    int len = snprintf(msg, sizeof msg, "The argument 'options' is invalid. Received { port: %s }",
                       scr_dyn_inspect_lite(port, insp, sizeof insp));
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)len, "ERR_INVALID_ARG_VALUE");
    return;
  }
  ScrStr *h = host->kind == SCR_DYN_STR ? host->v.str : NULL;
  scr_net_listen_at(s, p, h, false, queue, cb->kind == SCR_DYN_FUNC ? scr_dyn_listener_closure0(cb) : NULL);
}

/* An `all` answer naming several addresses is tried address by address (autoSelectFamily), in Node's order: the two
 * families interleaved starting with the first answer's, each address once. False when fewer than two of them are
 * IP literals: that answer is judged as a single one. */
static bool scr_net_dial_answers(ScrNetSocket *s, const ScrDyn *addrs) {
  const size_t count = (size_t)scr_dyn_arr_len(addrs);
  if (count < 2) return false;
  ScrStr **g[2];
  size_t gn[2] = {0, 0};
  g[0] = malloc(count * sizeof *g[0]);
  g[1] = malloc(count * sizeof *g[1]);
  if (!g[0] || !g[1]) scr_net_oom();
  int lead = 0;
  for (size_t i = 0; i < count; i++) {
    ScrDyn *item = scr_dyn_arr_at(addrs, i);
    const ScrDyn *addr = item->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(item, "address", 7) : NULL;
    if (addr != NULL && addr->kind == SCR_DYN_STR && addr->v.str->len < sizeof s->peer_ip && scr_net_is_ip_literal(addr->v.str->data)) {
      const int family = strchr(addr->v.str->data, ':') != NULL ? 6 : 4;
      if (lead == 0) lead = family;
      const size_t d = family == lead ? 0 : 1;
      bool dup = false;
      for (size_t k = 0; k < gn[d] && !dup; k++) {
        dup = g[d][k]->len == addr->v.str->len && memcmp(g[d][k]->data, addr->v.str->data, addr->v.str->len) == 0;
      }
      if (!dup) g[d][gn[d]++] = scr_str_retain(addr->v.str);
    }
    scr_dyn_release(item);
  }
  const size_t n = gn[0] + gn[1];
  if (n < 2) {
    for (size_t d = 0; d < 2; d++)
      for (size_t k = 0; k < gn[d]; k++) scr_str_release(g[d][k]);
    free(g[0]);
    free(g[1]);
    return false;
  }
  s->dial_ips = malloc(n * sizeof *s->dial_ips);
  if (!s->dial_ips) scr_net_oom();
  size_t j = 0;
  for (size_t k = 0; k < gn[0] || k < gn[1]; k++)
    for (size_t d = 0; d < 2; d++)
      if (k < gn[d]) s->dial_ips[j++] = g[d][k];
  free(g[0]);
  free(g[1]);
  s->dial_n = n;
  s->dial_i = 0;
  scr_net_sock_dial_next(s);
  return true;
}

/* The lookup callback's thunk (a dyn function over the socket): the first
 * answer decides. The user passes an error (fails the dial with that Error), or
 * an addresses array of { address, family } (Node's all:true answer). */
static ScrDyn *scr_net_lookup_cb_answer(ScrNetSocket *s, ScrDyn *const *args, size_t argc) {
  if (s == NULL || !s->lookup_wait || s->close_emitted || s->fd >= 0) return scr_dyn_retain(scr_dyn_undefined());
  s->lookup_wait = false;
  const ScrDyn *err = argc > 0 ? args[0] : NULL;
  if (err != NULL && err->kind != SCR_DYN_UNDEF && err->kind != SCR_DYN_NULL) {
    scr_net_fail_connect(s, scr_error_from_dyn(err));
    return scr_dyn_retain(scr_dyn_undefined());
  }
  const ScrDyn *addrs = argc > 1 ? args[1] : NULL;
  if (s->lookup_one) {
    /* the callback(err, address, family) answer of a lookup asked without `all` */
    const ScrStr *one = addrs != NULL && addrs->kind == SCR_DYN_STR ? addrs->v.str : NULL;
    if (one != NULL && scr_net_is_ip_literal(one->data) && one->len < sizeof s->peer_ip) {
      snprintf(s->peer_ip, sizeof s->peer_ip, "%.*s", (int)one->len, one->data);
      scr_net_sock_dial_peer(s);
    } else {
      char msg[200];
      snprintf(msg, sizeof msg, "Invalid IP address: %.*s", one != NULL ? (int)one->len : 9, one != NULL ? one->data : "undefined");
      ScrStr *m = scr_str_new(msg, strlen(msg));
      ScrError *e = scr_error_new(SCR_ERR_TYPE, m);
      scr_str_release(m);
      scr_error_set_code(e, "ERR_INVALID_IP_ADDRESS");
      scr_net_fail_connect(s, e);
    }
    return scr_dyn_retain(scr_dyn_undefined());
  }
  /* Node destructures addresses[0]: an empty or non-indexable answer throws
   * synchronously (out of the lookup), an element without an IP fails the dial */
  if (addrs == NULL || (addrs->kind != SCR_DYN_ARR && addrs->kind != SCR_DYN_STR) ||
      (addrs->kind == SCR_DYN_ARR && scr_dyn_arr_len(addrs) == 0)) {
    static const char m[] = "Cannot destructure property 'address' of 'addresses[0]' as it is undefined.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, m, sizeof m - 1, "");
    return scr_dyn_retain(scr_dyn_undefined());
  }
  const ScrStr *text = NULL;
  if (addrs->kind == SCR_DYN_ARR && scr_net_dial_answers(s, addrs)) return scr_dyn_retain(scr_dyn_undefined());
  if (addrs->kind == SCR_DYN_ARR) {
    ScrDyn *first = scr_dyn_arr_at(addrs, 0);
    const ScrDyn *addr = first->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(first, "address", 7) : NULL;
    if (addr != NULL && addr->kind == SCR_DYN_STR) text = addr->v.str;
    if (text != NULL && scr_net_is_ip_literal(text->data) && text->len < sizeof s->peer_ip) {
      char ip[64];
      snprintf(ip, sizeof ip, "%.*s", (int)text->len, text->data);
      snprintf(s->peer_ip, sizeof s->peer_ip, "%s", ip);
      scr_dyn_release(first);
      scr_net_sock_dial_peer(s);
      return scr_dyn_retain(scr_dyn_undefined());
    }
    char msg[200];
    if (text != NULL) snprintf(msg, sizeof msg, "Invalid IP address: %.*s", (int)text->len, text->data);
    else snprintf(msg, sizeof msg, "Invalid IP address: undefined");
    scr_dyn_release(first);
  } else {
    /* a string answer: addresses[0] is a character, whose address is undefined */
    char msg[64];
    snprintf(msg, sizeof msg, "Invalid IP address: undefined");
    text = NULL;
    ScrStr *m = scr_str_new(msg, strlen(msg));
    ScrError *e = scr_error_new(SCR_ERR_TYPE, m);
    scr_str_release(m);
    scr_error_set_code(e, "ERR_INVALID_IP_ADDRESS");
    scr_net_fail_connect(s, e);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  {
    char msg[200];
    snprintf(msg, sizeof msg, "Invalid IP address: %s", "undefined");
    if (text != NULL) snprintf(msg, sizeof msg, "Invalid IP address: %.*s", (int)text->len, text->data);
    ScrStr *m = scr_str_new(msg, strlen(msg));
    ScrError *e = scr_error_new(SCR_ERR_TYPE, m);
    scr_str_release(m);
    scr_error_set_code(e, "ERR_INVALID_IP_ADDRESS");
    scr_net_fail_connect(s, e);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The callback's thunk. scr_box_get_ref retains the socket (+1) for the
 * answer's duration; that reference is given back on every path, as
 * scr_net_lookup_answer does on the static lane. Without this release each
 * answered dyn lookup left one socket reference behind, which the RC audit
 * reported as a live net socket at exit (corpora 14926, 14928). */
static ScrDyn *scr_net_lookup_cb_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrNetSocket *s = (ScrNetSocket *)scr_box_get_ref(clo->caps[0]);
  ScrDyn *r = scr_net_lookup_cb_answer(s, args, argc);
  scr_net_sock_release(s);
  return r;
}

/* Ask the user's lookup(host, { hints, all: true }, callback) for the host. The
 * socket stays connecting until the callback answers (its answer dials). */
static bool scr_net_lookup_start(ScrNetSocket *s, const ScrDyn *lookup_fn, ScrStr *host, int family, int hints,
                                 bool single) {
  s->lookup_wait = true;
  s->lookup_one = single;
  s->connecting = true;
  scr_net_sock_register(s);
  ScrDyn *hostD = scr_dyn_new_str(host);
  ScrDyn *opts = scr_dyn_new_obj();
  /* Node's default dns hints: ADDRCONFIG (32) everywhere but Windows, where
   * it is not set (measured in the corpus 14928 expected text: 0). */
#ifndef _WIN32
  if (hints == 0 && family == 0) hints = 32;
#endif
  if (family != 0) scr_dyn_obj_set(opts, "family", 6, scr_dyn_new_num(family));
  scr_dyn_obj_set(opts, "hints", 5, scr_dyn_new_num(hints));
  if (!single) scr_dyn_obj_set(opts, "all", 3, scr_dyn_new_bool(true));
  ScrClosure *clo = scr_closure_new((void *)scr_net_lookup_cb_thunk, 1);
  ScrBox *box = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
  scr_box_set_ref(box, scr_net_sock_retain(s));
  clo->caps[0] = box;
  ScrDyn *cbD = scr_dyn_new_func(clo, scr_net_lookup_cb_thunk, 2, "(err, addresses)", "callback");
  ScrDyn *argv[3] = { hostD, opts, cbD };
  ScrDyn *r = scr_dyn_call(lookup_fn, argv, 3, "lookup");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(hostD);
  scr_dyn_release(opts);
  scr_dyn_release(cbD);
  return !scr_exc_pending();
}

/* dns.lookup's validation of `hints`. False with the exception pending. */
static bool scr_net_hints_option(const ScrDyn *v, int *out) {
  if (v == NULL || !scr_dyn_truthy(v)) return true;
  if (v->kind != SCR_DYN_NUM) {
    scr_dyn_prop_type_fail("options.hints", "of type number", v);
    return false;
  }
  if (((int)v->v.num & ~(AI_ADDRCONFIG | AI_ALL | AI_V4MAPPED)) != 0) {
    scr_dyn_arg_value_fail("hints", "is invalid", v);
    return false;
  }
  *out = (int)v->v.num;
  return true;
}

/* Node's connect() over a dyn value (net.js normalizeArgs, and the options it
 * reads): the socket method and net.connect(options) share it. A number or
 * numeric string is a port, a non-numeric string a path (IPC), an object the
 * options bag, and anything else reaches options.port. The trailing function
 * is the 'connect' listener. Keys Node ignores on connect() (timeout, signal,
 * onread, unknown keys) are ignored here too; `family` narrows a name's answers. Errors Node throws
 * synchronously are thrown before the socket changes. Answers the socket (+1),
 * or NULL with an exception pending. */
ScrNetSocket *scr_net_sock_connect_dyn(ScrNetSocket *s, ScrDyn *const *args, size_t argc) {
  size_t n = argc;
  bool auto_select = true;
  double attempt_ms = 0;
  int family = 0, hints = 0;
  ScrDyn *listener = NULL;
  if (n > 0 && args[n - 1]->kind == SCR_DYN_FUNC) {
    listener = args[n - 1];
    n--;
  }
  if (n == 0 || args[0]->kind == SCR_DYN_UNDEF) {
    scr_net_missing_args();
    return NULL;
  }
  const ScrDyn *a0 = args[0];
  bool is_pipe = false;
  ScrStr *pipe_path = NULL;   /* +1 */
  double port = 0;
  ScrStr *host = NULL;        /* +1, NULL = localhost */
  const ScrDyn *lookup_fn = NULL;
  bool has_lip = false, has_lport = false, ka_set = false, ka = false, nd_set = false, nd = false;
  double idle_ms = 0;
  char lip[64] = "";
  double lport = 0, ka_ms = 0;
  if (a0->kind == SCR_DYN_OBJ) {
    const ScrDyn *pathD = scr_dyn_obj_get(a0, "path", 4);
    if (pathD != NULL && pathD->kind == SCR_DYN_STR && pathD->v.str->len > 0) {
      is_pipe = true;
      pipe_path = scr_str_retain(pathD->v.str);
    } else {
      const ScrDyn *portD = scr_dyn_obj_get(a0, "port", 4);
      if (portD == NULL || portD->kind == SCR_DYN_UNDEF) {
        scr_net_missing_args();
        return NULL;
      }
      if (!scr_net_dyn_port_arg(portD, &port)) {
        s->handle_made = true;
        return NULL;
      }
      const ScrDyn *hostD = scr_dyn_obj_get(a0, "host", 4);
      if (hostD != NULL && hostD->kind != SCR_DYN_UNDEF && hostD->kind != SCR_DYN_STR) {
        char detail[96], msg[260];
        const char *d = scr_dyn_specific_type(hostD, detail, sizeof detail);
        int len = snprintf(msg, sizeof msg, "The \"options.host\" property must be of type string. Received %s", d);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)len, "ERR_INVALID_ARG_TYPE");
        s->handle_made = true;
        return NULL;
      }
      if (hostD != NULL && hostD->kind == SCR_DYN_STR && hostD->v.str->len > 0) host = scr_str_retain(hostD->v.str);
      const ScrDyn *laD = scr_dyn_obj_get(a0, "localAddress", 12);
      if (laD != NULL && laD->kind == SCR_DYN_STR && laD->v.str->len > 0 && laD->v.str->len < sizeof lip) {
        has_lip = true;
        snprintf(lip, sizeof lip, "%.*s", (int)laD->v.str->len, laD->v.str->data);
      }
      const ScrDyn *lpD = scr_dyn_obj_get(a0, "localPort", 9);
      if (lpD != NULL && lpD->kind == SCR_DYN_NUM) {
        has_lport = true;
        lport = lpD->v.num;
      }
      const ScrDyn *kaD = scr_dyn_obj_get(a0, "keepAlive", 9);
      if (kaD != NULL && kaD->kind != SCR_DYN_UNDEF) {
        ka_set = true;
        ka = scr_dyn_truthy(kaD);
        const ScrDyn *dlyD = scr_dyn_obj_get(a0, "keepAliveInitialDelay", 20);
        ka_ms = dlyD != NULL && dlyD->kind == SCR_DYN_NUM ? dlyD->v.num : 0;
      }
      /* Node: `if (options.timeout) this.setTimeout(options.timeout)` */
      const ScrDyn *toD = scr_dyn_obj_get(a0, "timeout", 7);
      if (toD != NULL && scr_dyn_truthy(toD)) {
        if (toD->kind != SCR_DYN_NUM) {
          scr_dyn_arg_type_fail("msecs", "of type number", toD);
          return NULL;
        }
        idle_ms = toD->v.num;
        if (!scr_net_timer_duration(&idle_ms, "msecs")) return NULL;
      }
      const ScrDyn *ndD = scr_dyn_obj_get(a0, "noDelay", 7);
      if (ndD != NULL && ndD->kind != SCR_DYN_UNDEF) {
        nd_set = true;
        nd = scr_dyn_truthy(ndD);
      }
      const ScrDyn *asfD = scr_dyn_obj_get(a0, "autoSelectFamily", 16);
      if (asfD != NULL && asfD->kind != SCR_DYN_UNDEF && asfD->kind != SCR_DYN_BOOL) {
        scr_dyn_prop_type_fail("options.autoSelectFamily", "of type boolean", asfD);
        return NULL;
      }
      const ScrDyn *attD = scr_dyn_obj_get(a0, "autoSelectFamilyAttemptTimeout", 30);
      if (attD != NULL && attD->kind != SCR_DYN_UNDEF &&
          !scr_net_attempt_timeout_chk(attD, "options.autoSelectFamilyAttemptTimeout")) {
        return NULL;
      }
      if (asfD != NULL && asfD->kind == SCR_DYN_BOOL) auto_select = scr_dyn_truthy(asfD);
      if (attD != NULL && attD->kind == SCR_DYN_NUM) attempt_ms = attD->v.num;
      family = scr_net_family_option(scr_dyn_obj_get(a0, "family", 6));
      if (family < 0) return NULL;
      if (!scr_net_hints_option(scr_dyn_obj_get(a0, "hints", 5), &hints)) return NULL;
      const ScrDyn *lk = scr_dyn_obj_get(a0, "lookup", 6);
      if (lk != NULL && lk->kind == SCR_DYN_FUNC) lookup_fn = lk;
    }
  } else if (a0->kind == SCR_DYN_STR && scr_net_str_is_path(a0)) {
    is_pipe = true;
    pipe_path = scr_str_retain(a0->v.str);
  } else if (a0->kind == SCR_DYN_NUM || a0->kind == SCR_DYN_STR) {
    if (!scr_net_dyn_port_val(a0, &port)) {
      s->handle_made = true;
      return NULL;
    }
    /* a positional host that is not a string (a number, say) is ignored: localhost */
    if (n >= 2 && args[1]->kind == SCR_DYN_STR && args[1]->v.str->len > 0) host = scr_str_retain(args[1]->v.str);
  } else {
    /* any other first argument reaches options.port (Node's normalizeArgs) */
    if (!scr_net_dyn_port_arg(a0, &port)) {
      s->handle_made = true;
      return NULL;
    }
  }
  /* a connecting socket asked to connect again: EALREADY, as the static form */
  if (s->ns_state == SCR_NET_NS_LIVE && s->connecting) {
    if (pipe_path != NULL) scr_str_release(pipe_path);
    if (host != NULL) scr_str_release(host);
    scr_net_sock_already(s);
    return scr_net_sock_retain(s);
  }
  ScrClosure *cb = listener ? scr_dyn_listener_closure0(listener) : NULL;
  scr_net_sock_revive(s);
  if (cb) scr_net_ls_add(&s->conn_ls, cb, NULL, true);
  s->has_local_ip = has_lip;
  if (has_lip) snprintf(s->local_ip, sizeof s->local_ip, "%s", lip);
  s->has_local_port = has_lport;
  s->local_port = (int)lport;
  if (ka_set) {
    s->keepalive_pref = ka;
    s->keepalive_ms = ka_ms;
  }
  if (nd_set) {
    s->nodelay_set = true;
    s->nodelay_pref = nd;
  }
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  scr_net_sock_register(s);
  if (idle_ms > 0) s->timeout_ms = idle_ms < 1 ? 1 : idle_ms; /* armed once the dial has an fd */
  if (is_pipe) {
    if (host != NULL) scr_str_release(host);
    scr_str_release(s->pipe_path);
    s->pipe_path = pipe_path;
    s->is_pipe = true;
    scr_net_dial_pipe(s);
  } else {
    if (pipe_path != NULL) scr_str_release(pipe_path);
    s->is_pipe = false;
    s->peer_port = (int)port;
    char hname[256];
    if (host != NULL) snprintf(hname, sizeof hname, "%.*s", (int)host->len, host->data);
    else snprintf(hname, sizeof hname, "%s", "localhost");
    /* Node tries every address of a name unless autoSelectFamily is off, or a family or a local address pins one */
    const bool single = !auto_select || family != 0 || has_lip;
    s->dial_attempt_ms = attempt_ms > 0 ? (attempt_ms < 10 ? 10 : attempt_ms) : scr_net_get_autosel_timeout();
    if (lookup_fn != NULL && !scr_net_is_ip_literal(hname)) {
      /* the user's lookup decides (it is not called for an IP literal) */
      ScrStr *hs = scr_str_new(hname, strlen(hname));
      bool ok = scr_net_lookup_start(s, lookup_fn, hs, family, hints, single);
      scr_str_release(hs);
      if (host != NULL) scr_str_release(host);
      if (!ok) return NULL;
      return scr_net_sock_retain(s);
    }
    scr_net_dial_name(s, hname, family, hints, single);
    if (host != NULL) scr_str_release(host);
  }
  return scr_net_sock_retain(s);
}

/* net.connect(options) over a run-time value: a fresh socket, dialed with the
 * same normalizer as the socket method. Answers the socket (+1), or NULL. */
ScrNetSocket *scr_net_connect_dyn(const ScrDyn *opts, const ScrDyn *a1, const ScrDyn *a2) {
  /* net.createConnection(bag) builds `new Socket(bag)` first, and the
   * Socket constructor throws for the objectMode trio when truthy (Node
   * 24.15: "The property 'options.objectMode' is not supported. Received
   * true"). connect(bag) on an existing socket does not check them. */
  if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
    static const char *const om[] = { "objectMode", "readableObjectMode", "writableObjectMode" };
    for (size_t i = 0; i < 3; i++) {
      const ScrDyn *v = scr_dyn_obj_get(opts, om[i], strlen(om[i]));
      if (v != NULL && scr_dyn_truthy(v)) {
        char name[48];
        snprintf(name, sizeof name, "options.%s", om[i]);
        scr_dyn_arg_value_fail(name, "is not supported", v);
        return NULL;
      }
    }
  }
  /* `new Socket(bag)` also reads signal and onread; neither is modelled, so a bag that asks for one is refused */
  if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
    const ScrDyn *sig = scr_dyn_obj_get(opts, "signal", 6);
    const ScrDyn *rd = scr_dyn_obj_get(opts, "onread", 6);
    const bool has_sig = sig != NULL && scr_dyn_truthy(sig);
    if (has_sig || (rd != NULL && rd->kind == SCR_DYN_OBJ)) {
      const char *msg = has_sig ? "net.connect: the 'signal' option of a run-time options record is not supported"
                                : "net.connect: the 'onread' option of a run-time options record is not supported";
      scr_throw_error(SCR_ERR_ERROR, scr_str_new(msg, strlen(msg)));
      return NULL;
    }
  }
  /* `new Socket(bag)` also reads these, and connecting without them would not be what the program asked for. */
  if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
    static const char *const unmodelled[] = { "fd", "handle", "typeOfService" };
    for (size_t i = 0; i < sizeof unmodelled / sizeof unmodelled[0]; i++) {
      const ScrDyn *v = scr_dyn_obj_get(opts, unmodelled[i], strlen(unmodelled[i]));
      if (v == NULL || v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) continue;
      char msg[96];
      snprintf(msg, sizeof msg, "net.connect: the '%s' option of a run-time options record is not supported", unmodelled[i]);
      scr_throw_error(SCR_ERR_ERROR, scr_str_new(msg, strlen(msg)));
      return NULL;
    }
  }
  ScrBlockList *blocked = NULL;
  if (!scr_net_blocklist_option(opts, &blocked)) return NULL;
  ScrNetSocket *s = scr_net_sock_idle_new();
  s->blocklist = blocked;
  if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
    const ScrDyn *half = scr_dyn_obj_get(opts, "allowHalfOpen", 13);
    if (half != NULL && scr_dyn_truthy(half)) s->allow_half = true;
  }
  ScrDyn *args[3] = { (ScrDyn *)opts, (ScrDyn *)a1, (ScrDyn *)a2 };
  size_t argc = 3;
  while (argc > 1 && args[argc - 1]->kind == SCR_DYN_UNDEF) argc--;
  ScrNetSocket *r = scr_net_sock_connect_dyn(s, args, argc);
  scr_net_sock_release(s);
  return r;
}

/* socket.connect(value) where only the value says which form it is. */
ScrNetSocket *scr_net_sock_connect_any(ScrNetSocket *s, const ScrDyn *a0, const ScrDyn *a1, const ScrDyn *a2) {
  ScrDyn *args[3] = { (ScrDyn *)a0, (ScrDyn *)a1, (ScrDyn *)a2 };
  size_t argc = 3;
  while (argc > 1 && args[argc - 1]->kind == SCR_DYN_UNDEF) argc--;
  return scr_net_sock_connect_dyn(s, args, argc);
}

/* A dial the caller starts LATER (the http agent's maxSockets queue):
 * the socket exists, registers, and buffers writes as "connecting" —
 * scr_net_sock_dial_start runs the actual dial when a slot frees. */
ScrNetSocket *scr_net_connect_deferred(double port, ScrStr *host /*borrowed, nullable*/) {
  ScrNetSocket *s = scr_net_sock_new();
  s->peer_port = (int)port;
  s->dial_host = host && host->len > 0 ? scr_str_retain(host) : NULL; /* NULL: localhost */
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  s->connecting = true; /* logically connecting while the dial waits */
  s->dial_deferred = true;
  scr_net_sock_register(s);
  return s;
}

void scr_net_sock_dial_start(ScrNetSocket *s) {
  if (!s->dial_deferred || s->close_emitted || s->emit_close || s->fd >= 0) return;
  s->dial_deferred = false;
  /* The name resolves HERE, at the moment the slot frees, which is where
   * Node creates the socket and looks the host up too. */
  ScrStr *queued = s->dial_host;
  s->dial_host = NULL;
  scr_net_dial_name(s, queued != NULL ? queued->data : "localhost", 0, 0, false);
  scr_str_release(queued);
}

/* ── the caller-lookup dial (net.connect with a lookup option) ─────────
 *
 * portless's createLoopbackConnection: connect({ host, port,
 * autoSelectFamily: true, lookup }) — the runtime invokes the caller's
 * resolver exactly as Node does (lookup(hostname, options, callback))
 * and dials its answered addresses IN ORDER: each connect failure closes
 * the fd and tries the next; the last failure's message is the socket's
 * 'error' (Node's AggregateError under autoSelectFamily is a documented
 * divergence). The answer callback is a runtime-minted closure over the
 * boxed socket whose fn is an emitter-synthesized per-shape thunk (the
 * SNI-answer pattern); late, repeated, or dead-socket answers are
 * ignored. */

/* a dyn string of `s` (+1) */
static ScrDyn *scr_net_dyn_str(const char *s, size_t n) {
  ScrStr *t = scr_str_new(s, n);
  ScrDyn *d = scr_dyn_new_str(t);
  scr_str_release(t);
  return d;
}

/* sets one own member of an error's bag and gives up the caller's reference */
static void scr_net_dial_prop(ScrError *e, const char *key, ScrDyn *value) {
  ScrStr *k = scr_str_new(key, strlen(key));
  scr_error_prop_set(e, k, value);
  scr_dyn_release(value);
  scr_str_release(k);
}

/* One failed attempt, kept as the Error Node puts in an AggregateError's
 * `errors`: message "connect CODE ip:port", code, errno (negative), syscall,
 * address, port. */
/* One more failed attempt of the chain; `e` moves in. */
static void scr_net_dial_log_push(ScrNetSocket *s, ScrError *e) {
  if (s->dial_nerrs == s->dial_ecap) {
    size_t cap = s->dial_ecap ? s->dial_ecap * 2 : 4;
    ScrError **grown = realloc(s->dial_errs, cap * sizeof *grown);
    if (!grown) scr_net_oom();
    s->dial_errs = grown;
    s->dial_ecap = cap;
  }
  s->dial_errs[s->dial_nerrs++] = e;
}

static void scr_net_dial_log(ScrNetSocket *s, int err, const char *ip, int port) {
  const char *code = scr_net_errname(err);
  char msg[160];
  snprintf(msg, sizeof msg, "connect %s %s:%d", code, ip, port);
  ScrStr *m = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m); /* retains the message */
  scr_str_release(m);
  scr_error_set_code(e, code);
  /* errno and syscall through the system-error side table: Node's own order is
   * errno, code, syscall, address, port, and the table places errno/syscall
   * exactly there in the dyn encoding */
  scr_error_set_ext(e, err, "connect", NULL, NULL);
  scr_net_dial_prop(e, "address", scr_net_dyn_str(ip, strlen(ip)));
  scr_net_dial_prop(e, "port", scr_dyn_new_num((double)port));
  scr_net_dial_log_push(s, e);
}

static void scr_net_dial_log_clear(ScrNetSocket *s) {
  for (size_t i = 0; i < s->dial_nerrs; i++) scr_error_release(s->dial_errs[i]);
  free(s->dial_errs);
  s->dial_errs = NULL;
  s->dial_nerrs = s->dial_ecap = 0;
}

/* Node's AggregateError for a chain of attempts that all failed: message "",
 * the FIRST attempt's code (NodeAggregateError), and `errors` (each attempt, in dial order). */
static ScrError *scr_net_dial_aggregate(ScrNetSocket *s) {
  ScrError *first = s->dial_errs[0];
  ScrStr *empty = scr_str_new("", 0);
  ScrError *e = scr_error_new(SCR_ERR_AGGREGATE, empty); /* retains the message */
  scr_str_release(empty);
  scr_error_set_code(e, (const char *)first->code->data);
  ScrDyn *arr = scr_dyn_new_arr();
  for (size_t i = 0; i < s->dial_nerrs; i++) {
    scr_dyn_arr_push(arr, scr_dyn_from_error(s->dial_errs[i])); /* arr takes the +1 */
  }
  scr_error_set_errors(e, arr);
  return e;
}

/* Dials one IP now. Success (established or in progress) answers true;
 * failure records the message (LAST-wins — the retry chain's contract),
 * closes any fd, and answers false without emitting. */
static bool scr_net_sock_dial_ip(ScrNetSocket *s, const ScrStr *ip) {
  s->dial_batch = scr_net_batch;
  char h[64];
  snprintf(h, sizeof h, "%.*s", (int)(ip->len < 63 ? ip->len : 63), ip->data);
  snprintf(s->peer_ip, sizeof s->peer_ip, "%s", h);
  if (scr_net_blocklist_blocks(s->blocklist, h)) {
    ScrError *e = scr_net_blocked_error(h);
    scr_str_release(s->dial_err);
    s->dial_err = scr_str_retain(e->message);
    scr_net_dial_log_push(s, e); /* moves */
    return false;
  }
  struct sockaddr_in a4;
  struct sockaddr_in6 a6;
  struct sockaddr *sa = NULL;
  socklen_t salen = 0;
  memset(&a4, 0, sizeof a4);
  memset(&a6, 0, sizeof a6);
  if (inet_pton(AF_INET, h, &a4.sin_addr) == 1) {
    a4.sin_family = AF_INET;
    a4.sin_port = htons((uint16_t)s->peer_port);
    sa = (struct sockaddr *)&a4;
    salen = sizeof a4;
  } else if (inet_pton(AF_INET6, h, &a6.sin6_addr) == 1) {
    a6.sin6_family = AF_INET6;
    a6.sin6_port = htons((uint16_t)s->peer_port);
    sa = (struct sockaddr *)&a6;
    salen = sizeof a6;
  }
  char msg[160];
  if (!sa) {
    /* a non-IP answer: the lookup was supposed to resolve — Node's
     * lookup-failure shape */
    snprintf(msg, sizeof msg, "getaddrinfo ENOTFOUND %s", h);
    scr_str_release(s->dial_err);
    s->dial_err = scr_str_new(msg, strlen(msg));
    return false;
  }
  int fd = socket(sa->sa_family, SOCK_STREAM, 0);
  if (fd < 0) {
    fputs("scriptc: socket() failed\n", stderr);
    abort();
  }
  scr_net_nonblock(fd);
  int one = 1;
  if (s->nodelay_set) one = s->nodelay_pref ? 1 : 0;   /* the caller's noDelay */
  else if (s->idle_origin) one = 0;                    /* Node: noDelay defaults off */
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
  if (s->keepalive_pref) scr_net_fd_keepalive(fd, true, s->keepalive_ms);
  int rc = connect(fd, sa, salen);
  if (rc == 0) scr_net_dial_log_clear(s); /* connected at once: no failed attempt to report */
  if (rc == 0 || errno == EINPROGRESS) {
    s->fd = fd;
    if (s->timeout_ms > 0) scr_net_sock_timer_arm(s); /* a pre-dial setTimeout arms now */
    s->connecting = true;
    scr_net_sock_update_write(s);
    return true;
  }
  int cerr = errno;
  scr_net_dial_log(s, cerr, s->peer_ip, s->peer_port);
  snprintf(msg, sizeof msg, "connect %s %s:%d", scr_net_errname(cerr), s->peer_ip, s->peer_port);
  scr_str_release(s->dial_err);
  s->dial_err = scr_str_new(msg, strlen(msg));
  close(fd);
  return false;
}

/* Dials the next answered addresses until one starts; exhaustion flags
 * the deferred 'error' + 'close' (the last dial's message stands).
 *
 * A started attempt with a candidate STILL BEHIND it gets the attempt
 * budget (Node: `if (current < context.addresses.length - 1)`); the last
 * one does not, so a chain whose tail is black-holed ends at the OS's
 * connect timeout rather than early. dial_i has already advanced past
 * the address just dialled, so `dial_i < dial_n` IS "one behind it". */
static void scr_net_sock_dial_next(ScrNetSocket *s) {
  while (s->dial_i < s->dial_n) {
    const ScrStr *ip = s->dial_ips[s->dial_i++];
    if (scr_net_sock_dial_ip(s, ip)) {
      if (s->dial_i < s->dial_n) scr_net_sock_attempt_arm(s);
      return;
    }
  }
  /* exhausted: the last failure surfaces now (a refused-by-blockList one carries its code on its Error) */
  if (s->blocklist != NULL && s->pending_obj == NULL && s->dial_nerrs == 1 && strcmp((const char *)s->dial_errs[0]->code->data, "ERR_IP_BLOCKED") == 0) {
    s->pending_obj = scr_error_retain(s->dial_errs[0]);
  }
  if (s->dial_err != NULL && s->pending_err == NULL) {
    s->pending_err = s->dial_err;
    s->dial_err = NULL;
  }
  s->connecting = false;
  s->had_error = true;
  s->emit_close = true;
  scr_net_sock_mark_closing(s);
}

/* The lookup's answer (on the main thread): the whole answer is dialed on the attempt schedule, or its first address
 * alone when `single` or a `family` is asked for (Node's lookup with that family). No address is the ENOTFOUND. */
static void scr_net_dial_answer(ScrNetSocket *s, const char *hname, char (*ips)[INET6_ADDRSTRLEN], size_t found, int family,
                                bool single, int rc) {
  size_t cnt = 0;
  for (size_t i = 0; i < found; i++) {
    bool v6 = strchr(ips[i], ':') != NULL;
    if (family != 0 && v6 != (family == 6)) continue;
    if (cnt != i) memcpy(ips[cnt], ips[i], INET6_ADDRSTRLEN);
    cnt++;
  }
  if (cnt >= 2 && family == 0 && !single) {
    ScrStr **list = malloc(cnt * sizeof *list);
    if (!list) scr_net_oom();
    for (size_t i = 0; i < cnt; i++) list[i] = scr_str_new(ips[i], strlen(ips[i]));
    s->dial_ips = list;
    s->dial_n = cnt;
    s->dial_i = 0;
    scr_net_sock_dial_next(s);
    return;
  }
  if (cnt > 0) {
    snprintf(s->peer_ip, sizeof s->peer_ip, "%.*s", 63, ips[0]);
    scr_net_sock_dial_peer(s);
    return;
  }
  /* Node's codes, as dns.lookup answers them: a name that is not there is
   * ENOTFOUND, a resolver that did not answer is EAI_AGAIN. */
  const char *code = "ENOTFOUND";
  int no = -3008;
  if (rc != 0 && rc != EAI_NONAME
#ifdef EAI_NODATA
      && rc != EAI_NODATA
#endif
  ) {
    code = rc == EAI_AGAIN ? "EAI_AGAIN" : "EAI_FAIL";
    no = rc == EAI_AGAIN ? -3001 : -3004;
  }
  char msg[300];
  snprintf(msg, sizeof msg, "getaddrinfo %s %s", code, hname);
  ScrStr *m = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  scr_error_set_code(e, code);
  scr_error_set_ext_dns(e, no, "getaddrinfo", hname);
  scr_net_fail_connect(s, e);
}

typedef struct {
  ScrWork w;
  ScrNetSocket *s; /* +1 */
  unsigned gen;    /* s->lookup_gen at submit: a redialed socket takes no stale answer */
  int family;
  int flags; /* dns.lookup's hints */
  bool single;
  size_t n;
  int rc; /* getaddrinfo's */
  char (*ips)[INET6_ADDRSTRLEN]; /* the answer, malloc'd by the worker */
  char host[];
} ScrDialJob;

static void scr_net_dial_job_run(ScrWork *w) {
  ScrDialJob *j = (ScrDialJob *)w;
  j->n = scr_net_resolve(j->host, j->flags, &j->ips, &j->rc);
}

static void scr_net_dial_job_done(ScrWork *w, bool ran) {
  ScrDialJob *j = (ScrDialJob *)w;
  ScrNetSocket *s = j->s;
  if (ran && s->lookup_wait && s->lookup_gen == j->gen && !s->emit_close && !s->close_emitted && s->fd < 0) {
    s->lookup_wait = false;
    scr_net_dial_answer(s, j->host, j->ips, j->n, j->family, j->single, j->rc);
  }
  free(j->ips);
  free(j);
  scr_net_sock_release(s);
}

/* The one dial by name, on a socket that exists: an IP literal dials now, a host name when the pool has looked it up
 * (Node's lookupAndConnect). */
static void scr_net_dial_name(ScrNetSocket *s, const char *hname, int family, int flags, bool single) {
  if (scr_net_is_ip_literal(hname)) {
    snprintf(s->peer_ip, sizeof s->peer_ip, "%s", hname);
    scr_net_sock_dial_peer(s);
    return;
  }
  size_t len = strlen(hname);
  ScrDialJob *j = malloc(sizeof *j + len + 1);
  if (!j) scr_net_oom();
  memcpy(j->host, hname, len + 1);
  j->w.name = "net.lookup";
  j->w.run = scr_net_dial_job_run;
  j->w.done = scr_net_dial_job_done;
  j->s = scr_net_sock_retain(s);
  j->gen = ++s->lookup_gen;
  j->family = family;
  j->flags = flags;
  j->single = single;
  j->ips = NULL;
  j->n = 0;
  j->rc = 0;
  s->peer_ip[0] = '\0';
  s->lookup_wait = true;
  s->connecting = true;
  scr_work_submit_slow(&j->w);
}

/* The attempt budget elapsed with the connect still unanswered — the
 * black-holed family, which is the whole reason this exists: a refusal
 * comes back as an error in milliseconds and never reaches here.
 *
 * Node abandons the attempt: `req.oncomplete = undefined`, an ETIMEDOUT
 * pushed onto the error list, and `handle.close()`. We do the same three
 * things — the fd is CLOSED before the next family starts, so at no
 * moment are two of this socket's sockets in flight, and a completion
 * that lands on the abandoned fd cannot surface (it is gone from the
 * poller and the fd is closed). The recorded failure is last-wins like
 * every other link in the chain: it surfaces only if the chain
 * EXHAUSTS, so a family that fails while the other succeeds is silent. */
static void scr_net_sock_attempt_timeout(ScrNetSocket *s) {
  s->dial_timer_armed = false;
  if (!s->connecting || s->fd < 0 || s->dial_i >= s->dial_n) return;
  /* The kernel may already hold this attempt's verdict (a refusal the readiness
   * poll has not reported yet): that verdict is the attempt's own Error, not
   * ETIMEDOUT. Same chain step as a verdict from the poll. */
  int so = 0;
  socklen_t sl = sizeof so;
  if (getsockopt(s->fd, SOL_SOCKET, SO_ERROR, &so, &sl) == 0 && so != 0) {
    scr_net_sock_connect_done_err(s, so);
    return;
  }
  /* The abandoned attempt is an entry of `errors` with the same fields as any
   * other attempt (errno, code, syscall, address, port), not a message alone. */
  scr_net_dial_log(s, ETIMEDOUT, s->peer_ip, s->peer_port);
  char msg[128];
  snprintf(msg, sizeof msg, "connect ETIMEDOUT %s:%d", s->peer_ip, s->peer_port);
  scr_str_release(s->dial_err);
  s->dial_err = scr_str_new(msg, strlen(msg));
  scr_net_close_fd_raw(s->fd); /* registrations dropped, then the fd */
  s->fd = -1;
  s->read_armed = s->write_armed = false;
  scr_net_sock_dial_next(s);
}

ScrNetSocket *scr_net_connect_lookup(double port, ScrStr *host /*borrowed*/,
                                      ScrClosure *lookup /*moves*/, void *answer_fn) {
  ScrNetSocket *s = scr_net_sock_new();
  s->peer_port = (int)port;
  snprintf(s->peer_ip, sizeof s->peer_ip, "%.*s",
           (int)(host->len < 63 ? host->len : 63), host->data);
  if (!scr_net_poller_init()) {
    fputs("scriptc: event poller init failed\n", stderr);
    abort();
  }
  s->connecting = true; /* logically connecting while the lookup decides */
  s->lookup_wait = true;
  scr_net_sock_register(s);
  ScrClosure *ans = scr_closure_new(answer_fn, 1);
  ScrBox *box = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
  scr_box_set_ref(box, scr_net_sock_retain(s));
  ans->caps[0] = box;
  /* the lookup owns its +1 params per the universal convention; options
   * crosses as the dyn undefined (Node passes its option bag — the
   * lowered resolver shape types it `unknown` and portless ignores it) */
  ((void (*)(ScrClosure *, ScrStr *, ScrDyn *, ScrClosure *))lookup->fn)(
      lookup, scr_str_retain(host), scr_dyn_undefined(), ans);
  scr_closure_release(lookup);
  /* a synchronous throw inside the lookup left the exception pending —
   * the emitter's may-throw check unwinds past this return */
  return s;
}

/* The answer closure's runtime half (its fn is the emitted per-shape
 * thunk; caps[0] boxes the socket). msg/ips are borrowed (nullable). */
void scr_net_lookup_answer(ScrClosure *self, bool has_err, ScrStr *msg /*borrowed, nullable*/,
                            ScrArr *ips /*borrowed, nullable*/) {
  ScrNetSocket *s = (ScrNetSocket *)scr_box_get_ref(self->caps[0]);
  if (s == NULL) return;
  if (!s->lookup_wait || s->close_emitted || s->fd >= 0) {
    scr_net_sock_release(s);
    return; /* late/repeated/dead-socket answers: the first decided */
  }
  s->lookup_wait = false;
  size_t n = ips != NULL ? (size_t)scr_arr_len(ips) : 0;
  if (has_err || n == 0) {
    /* lookup failure: the deferred 'error' (Node defers these too); an
     * EMPTY answer wears getaddrinfo's shape */
    if (msg != NULL && msg->len > 0) {
      scr_str_release(s->pending_err);
      s->pending_err = scr_str_retain(msg);
    } else if (s->pending_err == NULL) {
      char fb[160];
      snprintf(fb, sizeof fb, "getaddrinfo ENOTFOUND %s", s->peer_ip);
      s->pending_err = scr_str_new(fb, strlen(fb));
    }
    s->connecting = false;
    s->had_error = true;
    s->emit_close = true;
    scr_net_sock_mark_closing(s);
    scr_net_sock_release(s);
    return;
  }
  s->dial_ips = malloc(n * sizeof *s->dial_ips);
  if (!s->dial_ips) scr_net_oom();
  for (size_t i = 0; i < n; i++) s->dial_ips[i] = (ScrStr *)scr_arr_get_ref(ips, (double)i);
  s->dial_n = n;
  s->dial_i = 0;
  scr_net_sock_dial_next(s);
  scr_net_sock_release(s);
}

/* The answer thunk's work for a backend that does not spell the record in C: `err` is the callback's
 * `Error | null` and `addrs` its array of `{ address, family }` records, both owned and released here. */
void scr_net_lookup_answer_typed(ScrClosure *self, ScrUnion *err, ScrArr *addrs, int32_t null_tag, int64_t address_offset,
                                 void (*record_release)(void *)) {
  const bool has_err = err->tag != null_tag;
  ScrStr *msg = has_err ? scr_str_retain(((ScrError *)scr_union_peek(err))->message) : NULL;
  ScrArr *ips = NULL;
  if (!has_err) {
    const double n = scr_arr_len(addrs);
    ips = scr_arr_new(SCR_ELEM_STR, (size_t)n);
    for (double i = 0; i < n; i++) {
      void *record = scr_arr_get_ref(addrs, i);
      scr_arr_push_ref(ips, scr_str_retain(*(ScrStr **)((char *)record + address_offset)));
      record_release(record);
    }
  }
  scr_net_lookup_answer(self, has_err, msg, ips);
  scr_str_release(msg);
  scr_arr_release(ips);
  scr_union_release(err);
  scr_arr_release(addrs);
}

/* ── the socket surface ──────────────────────────────────────────────── */

static void scr_net_sock_fail_live(ScrNetSocket *s, ScrError *e);

/* The program's write() once the write half is ending: Node destroys the socket with an 'error' (with no listener, the
 * uncaught one). A socket already destroyed stays silent. */
static void scr_net_sock_write_after_end(ScrNetSocket *s) {
  if (s->ns_state == SCR_NET_NS_IDLE || s->destroyed_by_call || s->emit_close || s->close_emitted || s->pending_obj) return;
  ScrError *e = s->end_emitted && !s->allow_half
                    ? scr_net_coded_err("EPIPE", "This socket has been ended by the other party")
                    : scr_net_coded_err("ERR_STREAM_WRITE_AFTER_END", "write after end");
  s->finish_pending = false; /* an errored stream emits no 'finish' */
  s->past_end = !(s->end_emitted && !s->allow_half);
  scr_net_sock_fail_live(s, e);
}

void scr_net_sock_write_str(ScrNetSocket *s, ScrStr *data /*borrowed*/) {
  if (s->wr_ending) scr_net_sock_write_after_end(s);
  scr_net_sock_write_raw(s, data->data, data->len);
}

void scr_net_sock_write_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/) {
  if (s->wr_ending) scr_net_sock_write_after_end(s);
  scr_net_sock_write_raw(s, (const char *)data->data, data->len);
}

void scr_net_sock_end(ScrNetSocket *s) {
  if (s->ns_state == SCR_NET_NS_IDLE) {
    /* Node: a bare end() finishes the write half and nothing else; the
     * 'finish' is queued at the call (the first nextTick hop) */
    if (s->wr_ending) return;
    s->wr_ending = true;
    s->wr_done = true;
    scr_net_idle_enqueue_finish(s);
    return;
  }
  /* before the fd exists the end is only noted: the FIN follows the buffered bytes once the dial is through */
  if ((s->fd < 0 && !scr_net_sock_looking_up(s)) || s->wr_ending) return;
  s->wr_ending = true;
  if (s->cork_n > 0) { /* Node: end() uncorks fully */
    s->cork_n = 0;
    scr_net_sock_flush(s);
  }
  scr_net_sock_maybe_finish_write(s);
  if (s->rd_eof && s->wr_done) scr_net_sock_close_fd(s);
}

void scr_net_sock_end_str(ScrNetSocket *s, ScrStr *data /*borrowed*/) {
  scr_net_sock_write_str(s, data);
  scr_net_sock_end(s);
}

void scr_net_sock_end_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/) {
  scr_net_sock_write_bytes(s, data);
  scr_net_sock_end(s);
}

void scr_net_sock_hold(ScrNetSocket *s, bool hold) {
  s->http_hold = hold;
  scr_net_sock_update_read(s);
}

/* socket.pause(): reads stay off — the kernel buffer (and TCP flow
 * control) holds arrived bytes. Delivery restarts on
 * resume(), always from the poller/sweep, never this stack. Answers the
 * socket (+1) — Node's chaining. */
ScrNetSocket *scr_net_sock_pause(ScrNetSocket *s) {
  s->user_paused = true;
  scr_net_sock_update_read(s);
  return scr_net_sock_retain(s);
}

/* socket.resume(): flowing mode — a consumer even with no 'data'
 * listener (arrived bytes discard, so 'end' can be reached, Node's
 * resumed-but-unconsumed stream). Buffered bytes deliver from the next
 * sweep (flags_pending sees the flowing consumer), not this stack.
 * Answers the socket (+1) — Node's chaining. */
ScrNetSocket *scr_net_sock_resume(ScrNetSocket *s) {
  s->user_paused = false;
  s->flowing = true;
  scr_net_sock_update_read(s);
  return scr_net_sock_retain(s);
}

/* socket.setNoDelay(enable): TCP_NODELAY on the live fd (client dials
 * already set it — Node's default there is off, a documented divergence
 * in the dial path; this call makes the state explicit either way).
 * Answers the socket (+1) — Node's chaining. */
ScrNetSocket *scr_net_sock_set_nodelay(ScrNetSocket *s, bool enable) {
  s->nodelay_set = true; /* kept for a dial that has not made its socket yet (pg asks before connect) */
  s->nodelay_pref = enable;
  if (s->fd >= 0) {
    int v = enable ? 1 : 0;
    setsockopt(s->fd, IPPROTO_TCP, TCP_NODELAY, &v, sizeof v);
  }
  return scr_net_sock_retain(s);
}

/* socket.destroySoon(): end the write half now, destroy once the FIN is
 * actually out (buffered bytes flush first — Node's 'finish'-then-destroy). */
void scr_net_sock_destroy_soon(ScrNetSocket *s) {
  if (s->fd < 0 && !scr_net_sock_looking_up(s)) return;
  if (s->wr_done) {
    scr_net_sock_close_fd(s);
    return;
  }
  s->destroy_on_finish = true;
  s->wr_ending = true;
  /* Node's 'finish' is never raised inside end(): the socket still counts for its server until the loop turns */
  s->destroy_in_call = true;
  scr_net_sock_maybe_finish_write(s);
  s->destroy_in_call = false;
}

/* end(callback): fires once the FIN went out ('finish'), from the sweep. */
void scr_net_sock_on_finish_opt(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (LISTEN_DEAD(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_listen(s, &s->finish_ls, 7, cb, NULL, once);
  if (s->wr_done) s->finish_pending = true; /* already finished: next sweep */
}

/* end(callback): the FIN listener that fires once. */
void scr_net_sock_on_finish(ScrNetSocket *s, ScrClosure *cb /*moves*/) {
  scr_net_sock_on_finish_opt(s, cb, true);
}

/* write(chunk, callback): fires when the write buffer drains (this
 * surface's flush moment), from the sweep. */
/* wcb_ls holds write() and end() callbacks in call order: the entry's `fn` is the bytes_written offset the call ends at,
 * `once` is true for a write() and false for an end(), which waits for the FIN. */
static void scr_net_sock_await(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool is_write) {
  if (LISTEN_DEAD(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->wcb_ls, cb, (void *)(uintptr_t)s->bytes_written, is_write);
}

void scr_net_sock_on_write_flush(ScrNetSocket *s, ScrClosure *cb /*moves*/) {
  scr_net_sock_await(s, cb, true);
}

double scr_net_sock_bytes_written(ScrNetSocket *s) { return (double)s->bytes_written; }

/* socket.readable: true until the read half is done (peer FIN / destroy). */
bool scr_net_sock_readable(ScrNetSocket *s) { return !s->readable_off && (s->fd >= 0 || scr_net_sock_looking_up(s) || s->ns_state == SCR_NET_NS_IDLE) && !s->rd_eof; }

/* Node's getTimerDuration(msecs, name) (lib/internal/timers.js): the one
 * validator behind socket.setTimeout, the http request timeout option and
 * the request/response setTimeout surfaces. A negative, NaN or infinite
 * value throws ERR_OUT_OF_RANGE with the option's name; a value above
 * 2^31-1 defers the TimeoutOverflowWarning (process.emitWarning's nextTick)
 * and clamps. False with the throw pending. */
bool scr_net_timer_duration(double *ms, const char *name) {
  double v = *ms;
  if (v < 0 || !isfinite(v)) {
    char recv[48], msg[192];
    scr_num_received(v, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be a non-negative finite number. Received %s",
                       name, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (v > 2147483647.0) {
    char num[32], text[200];
    scr_f64_to_str(v, num);
    int len = snprintf(text, sizeof text,
                       "%s does not fit into a 32-bit signed integer.\nTimer duration was truncated to 2147483647.",
                       num);
    scr_proc_warn_defer("TimeoutOverflowWarning", text, (size_t)len);
    v = 2147483647.0;
  }
  *ms = v;
  return true;
}

/* socket.setTimeout(ms) (Node's setStreamTimeout): a destroyed stream
 * returns before any validation; otherwise the value is validated and
 * clamped, 0 disables, and 0 < ms < 1 is 1 (Node's Timeout). The clock
 * starts at the call; a socket not yet dialled arms at its dial instead. */
void scr_net_sock_set_timeout(ScrNetSocket *s, double ms) {
  if (scr_net_sock_destroyed(s)) return;
  if (!scr_net_timer_duration(&ms, "msecs")) return;
  if (ms > 0 && ms < 1) ms = 1;
  if (ms > 0) {
    s->timeout_ms = ms;
    scr_net_sock_timer_arm(s);
  } else {
    s->timeout_ms = 0;
    scr_net_sock_timer_cancel(s);
  }
}

void scr_net_sock_on_timeout(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (LISTEN_DEAD(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_listen(s, &s->timeout_ls, 5, cb, NULL, once);
}

/* socket.setTimeout(ms) as an expression: Node answers the socket (`return
 * this`). The +1 answer is what the lowering's temp owns. */
ScrNetSocket *scr_net_sock_set_timeout_ret(ScrNetSocket *s, double ms) {
  scr_net_sock_set_timeout(s, ms);
  if (scr_exc_pending()) return NULL;
  return scr_net_sock_retain(s);
}

/* socket.setTimeout(ms, cb) (Node's setStreamTimeout): a destroyed stream
 * returns with nothing validated or registered. Otherwise the delay is
 * validated first (a throw registers nothing), then the timer arms, and cb
 * registers as a once('timeout') listener only when the delay is nonzero
 * (Node's msecs === 0 branch removes it instead). */
ScrNetSocket *scr_net_sock_set_timeout_on(ScrNetSocket *s, double ms, ScrClosure *cb /*moves*/) {
  if (scr_net_sock_destroyed(s)) {
    scr_closure_release(cb);
    return scr_net_sock_retain(s);
  }
  double v = ms;
  if (!scr_net_timer_duration(&v, "msecs")) {
    scr_closure_release(cb);
    return NULL;
  }
  scr_net_sock_set_timeout(s, v); /* v is already clamped: no second warning */
  if (v == 0) scr_closure_release(cb);
  else scr_net_sock_on_timeout(s, cb, true);
  return scr_net_sock_retain(s);
}

/* socket.remoteAddress: the peer's address (+1), cached at first read
 * (Node's _getpeername cache: a value read while connected survives
 * destroy), or NULL — the undefined arm — for a never-read socket after
 * close. A dual-stack accept of an IPv4 peer reads "::ffff:a.b.c.d",
 * like Node. */
/* socket.encrypted: true iff the socket carries a TLS transport (Node
 * types `encrypted: true` on TLSSocket from construction; plain sockets
 * answer the undefined arm — the emitter maps false to it). */
bool scr_net_sock_encrypted(ScrNetSocket *s) { return s->tops != NULL; }

/* True when the connection was made by the first dial attempt (at most one
 * candidate address was dialled). A later attempt is Node's re-initialised
 * handle, which the TLS session event does not reach. */
bool scr_net_sock_first_attempt(ScrNetSocket *s) { return s->dial_i <= 1; }

/* Node's _getpeername: the first read while connected caches the whole peer
 * (address, port, family), which then survives destroy; a socket never read
 * while connected answers undefined after close. */
static bool scr_net_sock_peer_fill(ScrNetSocket *s) {
  if (s->peer_cached) return true;
  if (s->fd < 0 || s->connecting) return false; /* a dial still in flight has no peer yet (Node: getpeername fails) */
  struct sockaddr_storage ss;
  socklen_t len = sizeof ss;
  if (getpeername(s->fd, (struct sockaddr *)&ss, &len) != 0) return false;
  char buf[INET6_ADDRSTRLEN];
  const char *out = NULL;
  int port = 0, fam = 0;
  if (ss.ss_family == AF_INET) {
    out = inet_ntop(AF_INET, &((struct sockaddr_in *)&ss)->sin_addr, buf, sizeof buf);
    port = ntohs(((struct sockaddr_in *)&ss)->sin_port);
    fam = 4;
  } else if (ss.ss_family == AF_INET6) {
    out = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)&ss)->sin6_addr, buf, sizeof buf);
    port = ntohs(((struct sockaddr_in6 *)&ss)->sin6_port);
    fam = 6;
  }
  if (!out) return false;
  s->remote_cache = scr_str_new(out, strlen(out));
  s->rport = port;
  s->rfam = fam;
  s->peer_cached = true;
  return true;
}

ScrStr *scr_net_sock_remote_address(ScrNetSocket *s) {
  if (s->remote_cache) return scr_str_retain(s->remote_cache);
  if (!scr_net_sock_peer_fill(s)) return NULL;
  return scr_str_retain(s->remote_cache);
}

/* The local end, read live (Node's _getsockname answers while a handle is
 * connected; a closed socket and a dial still in flight answer nothing). */
static bool scr_net_sock_local(ScrNetSocket *s, char *ip, size_t cap, int *port, int *fam) {
  if (s->fd < 0 || s->connecting) return false;
  struct sockaddr_storage ss;
  socklen_t len = sizeof ss;
  if (getsockname(s->fd, (struct sockaddr *)&ss, &len) != 0) return false;
  const char *out = NULL;
  if (ss.ss_family == AF_INET) {
    out = inet_ntop(AF_INET, &((struct sockaddr_in *)&ss)->sin_addr, ip, (socklen_t)cap);
    *port = ntohs(((struct sockaddr_in *)&ss)->sin_port);
    *fam = 4;
  } else if (ss.ss_family == AF_INET6) {
    out = inet_ntop(AF_INET6, &((struct sockaddr_in6 *)&ss)->sin6_addr, ip, (socklen_t)cap);
    *port = ntohs(((struct sockaddr_in6 *)&ss)->sin6_port);
    *fam = 6;
  }
  return out != NULL;
}

void scr_net_sock_destroy(ScrNetSocket *s) {
  if (s->ns_state == SCR_NET_NS_IDLE) {
    scr_net_sock_idle_close(s, false); /* Node: 'close' with no error */
    return;
  }
  if (s->fd < 0 && !s->in_registry) return;
  s->rd_eof = true;
  s->wr_done = true;
  s->destroyed_by_call = true;
  scr_net_sock_close_fd(s); /* 'close' fires at the next sweep */
}

/* ── the paused-mode surface (the demux path: once('readable') +
 * read(1) + unshift) ─────────────────────────────────────────────────── */

/* Append arrived bytes to the receive buffer (paused-mode reads). */
static void scr_net_sock_append_rbuf(ScrNetSocket *s, const char *data, size_t len) {
  if (len == 0) return;
  if (s->rhead > 0) {
    memmove(s->rbuf, s->rbuf + s->rhead, s->rlen - s->rhead);
    s->rlen -= s->rhead;
    s->rhead = 0;
  }
  if (s->rlen + len > s->rcap) {
    size_t cap = s->rcap ? s->rcap : 4096;
    while (cap < s->rlen + len) cap *= 2;
    s->rbuf = realloc(s->rbuf, cap);
    if (!s->rbuf) scr_net_oom();
    s->rcap = cap;
  }
  memcpy(s->rbuf + s->rlen, data, len);
  s->rlen += len;
}

void scr_net_sock_on_readable(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (LISTEN_DEAD(s) || (s->rd_eof && !scr_net_keeps_listeners(s))) {
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_listen(s, &s->readable_ls, 6, cb, NULL, once);
  scr_net_sock_update_read(s);
}

/* socket.read(n): n > 0 answers exactly n buffered bytes or NULL (Node's
 * less-than-n-buffered answer); n <= 0 (the read() form) drains the
 * whole buffer, NULL when empty. Always +1. */
ScrBytes *scr_net_sock_read_bytes(ScrNetSocket *s, double n) {
  size_t avail = s->rlen - s->rhead;
  size_t want = n > 0 ? (size_t)n : avail;
  if (avail == 0 || want == 0 || want > avail) return NULL;
  ScrBytes *out = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)want));
  size_t took = scr_net_sock_take_buffered(s, (char *)out->data, want);
  (void)took;
  s->did_read = true;
  return out;
}

/* socket.unshift(buf): the bytes re-enter the FRONT of the receive
 * buffer — every consumer (data listeners, an http parser, a TLS bio)
 * sees them before anything still in the kernel. */
void scr_net_sock_unshift_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/) {
  if (data->len == 0) return;
  size_t avail = s->rlen - s->rhead;
  if (s->rhead >= data->len) {
    /* room at the front (the read(1)-then-unshift shape: the byte slots
     * straight back where it came from) */
    s->rhead -= data->len;
    memcpy(s->rbuf + s->rhead, data->data, data->len);
    return;
  }
  size_t total = data->len + avail;
  char *fresh = malloc(total > 0 ? total : 1);
  if (!fresh) scr_net_oom();
  memcpy(fresh, data->data, data->len);
  if (avail > 0) memcpy(fresh + data->len, s->rbuf + s->rhead, avail);
  free(s->rbuf);
  s->rbuf = fresh;
  s->rhead = 0;
  s->rlen = total;
  s->rcap = total > 0 ? total : 1;
}

/* server.emit('connection', socket): route an accepted socket into
 * ANOTHER server — the demux pattern (portless's first-byte TLS peek).
 * The target's protocol layer claims the socket (the http parser, or
 * the TLS transport whose deferred 'connection' fires post-handshake);
 * the socket's owning server stays the accepting one, exactly Node's
 * connection accounting. */
void scr_net_server_emit_connection(ScrNetServer *srv, ScrNetSocket *sock) {
  if (srv->close_emitted) return;
  if (srv->native_conn) {
    srv->native_conn(srv->native_ctx, sock);
    if (scr_exc_pending()) return;
  }
  if (srv->defer_conn) {
    if (sock->conn_pending) scr_net_server_release(sock->conn_pending);
    sock->conn_pending = scr_net_server_retain(srv);
    return;
  }
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&srv->conn_ls, &snap);
  scr_dyn_this_push(srv, SCR_DYNH_NET_SERVER);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(sock));
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

/* The accepting server of a server-side socket (BORROWED; NULL on client
 * sockets) — the protocol layer binds it as the ambient receiver when
 * firing server-level events ('request': Node's this === server). */
ScrNetServer *scr_net_sock_server(ScrNetSocket *s) { return s->server; }

/* socket.setEncoding(enc) — the req twin (scr_http_req_set_encoding's
 * contract: utf8 flips 'data' to strings, real-but-unsupported encodings
 * fence loudly, unknown names throw ERR_UNKNOWN_ENCODING). */
void scr_net_sock_set_encoding(ScrNetSocket *s, ScrStr *enc /*borrowed*/) {
  if ((enc->len == 4 && memcmp(enc->data, "utf8", 4) == 0) ||
      (enc->len == 5 && memcmp(enc->data, "utf-8", 5) == 0)) {
    s->enc_utf8 = true;
    return;
  }
  static const char *const known[] = { "ascii", "latin1", "binary", "base64",
    "base64url", "hex", "ucs2", "ucs-2", "utf16le", "utf-16le", NULL };
  for (size_t i = 0; known[i]; i++) {
    if (enc->len == strlen(known[i]) && memcmp(enc->data, known[i], enc->len) == 0) {
      char msg[128];
      int n = snprintf(msg, sizeof msg, "setEncoding('%s') is not supported yet (only 'utf8' here)",
                       known[i]);
      scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
      return;
    }
  }
  char msg[128];
  int n = snprintf(msg, sizeof msg, "Unknown encoding: %.*s",
                   (int)(enc->len < 64 ? enc->len : 64), enc->data);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_UNKNOWN_ENCODING");
}

/* pipe(dst): every arrived chunk forwards to dst; src EOF end()s dst
 * (Node's default). Also arms the read side — a pipe is a consumer. */
void scr_net_sock_pipe(ScrNetSocket *src, ScrNetSocket *dst) {
  if (src->pipe_dst) scr_net_sock_release(src->pipe_dst);
  src->pipe_dst = scr_net_sock_retain(dst);
  scr_net_sock_update_read(src);
}

void scr_net_sock_on_data(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrNetDataFn fn,
                           bool once) {
  if (s->close_emitted || s->rd_eof) {
    scr_closure_release(cb);
    return;
  }
  /* the first 'data' listener of a stream whose flow was never decided starts it: Node's 'resume' follows a tick later */
  const bool starts_flow = !s->user_paused && !s->flowing && s->data_ls.n == 0 && !s->pipe_dst && s->readable_ls.n == 0;
  scr_net_sock_listen(s, &s->data_ls, 0, cb, (void *)fn, once);
  scr_net_sock_update_read(s);
  if (starts_flow && s->nxev > 0 && scr_net_dyn_queue_resume != NULL) scr_net_dyn_queue_resume(s);
}

void scr_net_sock_on_end(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted || s->rd_eof) {
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_listen(s, &s->end_ls, 1, cb, NULL, once);
}

void scr_net_sock_on_close(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrNetCloseFn fn,
                            bool once) {
  if (LISTEN_DEAD(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_listen(s, &s->close_ls, 2, cb, (void *)fn, once);
}

/* The `hadError` adapter. The listener owns a plain bool -- nothing to
 * retain, so the thunk is the one cast (the data/conn thunk pattern). */
void scr_net_close_thunk_bool(ScrClosure *cb, bool had_error) {
  ((void (*)(ScrClosure *, bool))cb->fn)(cb, had_error);
}

/* The dyn adapter: the listener owns its +1 param (undefined or a boolean). */
void scr_net_close_thunk_dyn(ScrClosure *cb, ScrDyn *had_error) {
  ((void (*)(ScrClosure *, ScrDyn *))cb->fn)(cb, had_error);
}


void scr_net_sock_on_error(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn,
                            bool once) {
  if (LISTEN_DEAD(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_listen(s, &s->err_ls, 3, cb, (void *)fn, once);
}

void scr_net_sock_on_connect(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once) {
  if (scr_net_keeps_listeners(s)) {
    /* a listener on an unconnected socket waits for the connect() that is
     * still to come (or comes again after a close); only an socket that
     * is ALREADY connected has passed its 'connect' */
    if (s->ns_state == SCR_NET_NS_LIVE && s->fd >= 0 && !s->connecting) {
      scr_closure_release(cb);
      return;
    }
    scr_net_sock_listen(s, &s->conn_ls, 4, cb, NULL, once);
    return;
  }
  if (s->close_emitted || (!s->connecting && s->fd < 0)) {
    scr_closure_release(cb);
    return;
  }
  if (!s->connecting) {
    /* already connected: Node fires a late once('connect')… never — the
     * event is past. Release, like listeners after 'exit'. */
    scr_closure_release(cb);
    return;
  }
  scr_net_sock_listen(s, &s->conn_ls, 4, cb, NULL, once);
}

/* tls.connect over an open socket: the listener waits for the handshake, which fires the connect list. */
/* A TLS layer takes over the stream (tls.connect over this socket): Node's readers of the old object get nothing
 * from then on, and here the two objects are one, so they leave. So do the 'connect' listeners of a socket that has
 * connected: they have had their event, and the handshake fires this list again. */
void scr_net_sock_drop_readers(ScrNetSocket *s) {
  scr_net_ls_drop(&s->data_ls);
  if (!s->connecting) scr_net_ls_drop(&s->conn_ls);
}

void scr_net_sock_on_established(ScrNetSocket *s, ScrClosure *cb /*moves*/) {
  if (s->close_emitted) scr_closure_release(cb);
  else scr_net_ls_add(&s->conn_ls, cb, NULL, true);
}

/* The runtime-provided data adapters (the child/stdin thunk pattern). */
void scr_net_data_thunk0(ScrClosure *cb, ScrBytes *chunk) {
  (void)chunk;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_net_data_thunk_bytes(ScrClosure *cb, ScrBytes *chunk) {
  /* the listener owns its +1 param per the universal convention */
  ((void (*)(ScrClosure *, ScrBytes *))cb->fn)(cb, scr_bytes_retain(chunk));
}

/* The checked-dynamic data listener (a dynCheck-adapted (dyn) => void
 * closure): the chunk boxes BUFFER-flavored — Node hands Buffers to
 * 'data', so toString()/string coercion decode utf8 (the stream lane's
 * box-by-tag stance). The adapter owns its +1 dyn param. */
void scr_net_data_thunk_dyn(ScrClosure *cb, ScrBytes *chunk) {
  ScrDyn *d = scr_dyn_new_chunk(chunk);
  ((void (*)(ScrClosure *, ScrDyn *))cb->fn)(cb, d);
}

/* The string-TYPED data listener ((chunk: string) => void — the
 * setEncoding('utf8') shape): the chunk decodes as UTF-8 (WHATWG
 * replacement, Buffer.toString's algorithm) into the string the
 * annotation promises. Without setEncoding Node would hand a Buffer —
 * a string-typed listener there mistypes its own input, and the decode
 * is the honest reading of the annotation. */
void scr_net_data_thunk_str(ScrClosure *cb, ScrBytes *chunk) {
  ScrStr *enc = scr_str_new("utf8", 4);
  ScrStr *text = scr_bytes_to_str(chunk, enc);
  scr_str_release(enc);
  ((void (*)(ScrClosure *, ScrStr *))cb->fn)(cb, text);
}

/* The connection-handler adapters: the socket arrives +1 from the firing
 * site; the zero-param shape releases it. */
void scr_net_conn_thunk0(ScrClosure *cb, ScrNetSocket *sock) {
  scr_net_sock_release(sock);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_net_conn_thunk_sock(ScrClosure *cb, ScrNetSocket *sock) {
  ((void (*)(ScrClosure *, ScrNetSocket *))cb->fn)(cb, sock);
}

/* ── the protocol-layer hooks (scr_http.c) ───────────────────────────── */

void scr_net_server_set_native_conn(ScrNetServer *s, ScrNetNativeConnFn fn, void *ctx,
                                     void (*ctx_free)(void *)) {
  s->native_conn = fn;
  s->native_ctx = ctx;
  s->native_ctx_free = ctx_free;
}

void scr_net_server_set_proto_close(ScrNetServer *s, void (*fn)(void *)) {
  s->proto_close = fn;
}

void scr_net_server_set_proto_settle(ScrNetServer *s, void (*fn)(void *)) {
  s->proto_settle = fn;
}

bool scr_net_server_settled(ScrNetServer *s) { return s->close_emitted; }

void scr_net_server_set_http_ctx(ScrNetServer *s, void *ctx) { s->http_ctx = ctx; }
void *scr_net_server_get_http_ctx(ScrNetServer *s) { return s->http_ctx; }

void scr_net_sock_set_native_reader(ScrNetSocket *s, ScrNetNativeDataFn data,
                                     ScrNetNativeEventFn eof, ScrNetNativeEventFn closed,
                                     void *ctx, void (*ctx_free)(void *)) {
  /* a reader that stepped aside (scr_net_sock_clear_native_reader) left its ctx for whoever comes next to free */
  if (s->native_data == NULL && s->native_closed == NULL && s->native_ctx != NULL && s->native_ctx != ctx && s->native_ctx_free) {
    s->native_ctx_free(s->native_ctx);
  }
  s->native_data = data;
  s->native_eof = eof;
  s->native_closed = closed;
  s->native_ctx = ctx;
  s->native_ctx_free = ctx_free;
  scr_net_sock_update_read(s);
}

void scr_net_sock_set_role(ScrNetSocket *s, int role) {
  s->role = (unsigned char)(role == SCR_NET_ROLE_DIALED ? s->role | role : (s->role & SCR_NET_ROLE_DIALED) | role);
}

void scr_net_sock_set_native_idle(ScrNetSocket *s, ScrNetNativeIdleFn idle) {
  s->native_idle = idle;
}

size_t scr_net_epoch_now(void) { return scr_net_epoch; }

/* The upgrade handover: clear the native reader's FN POINTERS but keep
 * the ctx (still freed at socket death as registered) — the protocol
 * parser steps aside mid-call and 'data'/pipe consumers take the raw
 * stream from the next byte on. The error and idle hooks go too: Node
 * removes its 'error' listener from an upgraded socket (the program's
 * listeners, or the uncaught-'error' exit, get the error) and server.close()
 * no longer counts it as an idle connection. */
void scr_net_sock_clear_native_reader(ScrNetSocket *s) {
  s->native_data = NULL;
  s->native_eof = NULL;
  s->native_closed = NULL;
  s->native_err = NULL;
  s->native_idle = NULL;
  s->role = SCR_NET_ROLE_PLAIN; /* Node removes its own listeners from a socket it hands over */
  scr_net_sock_update_read(s);
}

/* socket.destroyed — true once the fd is gone (destroy() or full close),
 * Node's flag for "this stream is done". */
bool scr_net_sock_destroyed(ScrNetSocket *s) {
  /* A socket whose name is still being looked up has no fd yet and is not destroyed. */
  /* An idle socket destroyed through destroy(err) is destroyed from that call on: its 'error' and 'close' are only QUEUED. */
  return s->ns_state == SCR_NET_NS_CLOSED || (s->ns_state == SCR_NET_NS_LIVE && s->fd < 0 && !scr_net_sock_looking_up(s)) || s->idle_destroyed;
}

/* socket.writable — Node's stream flag: the write half is open (no end()
 * yet, no FIN sent, fd alive). Connecting sockets answer true — writes
 * queue, exactly Node. */
bool scr_net_sock_writable(ScrNetSocket *s) {
  return !s->writable_off && (s->fd >= 0 || scr_net_sock_looking_up(s) || s->ns_state == SCR_NET_NS_IDLE) && !s->wr_ending &&
         !s->wr_done;
}

/* `socket.readable = v` / `socket.writable = v` (which 2 = writable): Node's setters store the flag the getter
 * reads; a side that already ended stays ended. */
void scr_net_sock_set_side(ScrNetSocket *s, double which, bool value) {
  if (which == 2) s->writable_off = !value;
  else s->readable_off = !value;
}

/* One option of new net.Socket(options), in the order the literal wrote it; +1 for chaining.
 * 1 readable, 2 writable, 3 allowHalfOpen, 4 noDelay, 5 keepAlive, 6 keepAliveInitialDelay. */
ScrNetSocket *scr_net_sock_option(ScrNetSocket *s, double code, double value) {
  switch ((int)code) {
    case 1:
      if (value == 0) s->rd_eof = s->end_emitted = s->readable_off = true;
      break;
    case 2:
      /* a Duplex built unwritable is one already ended and finished */
      if (value == 0) s->wr_ending = s->wr_done = s->finished = true;
      break;
    case 3: s->allow_half = value != 0; break;
    case 4: s->nodelay_pref = value != 0; break;
    case 5: s->keepalive_pref = value != 0; break;
    default: s->keepalive_ms = value > 0 ? value : 0; break;
  }
  return scr_net_sock_retain(s);
}

/* The protocol layer's timeout/error hooks (scr_http.c's client and the
 * server parser's error swallowing). */
void scr_net_sock_set_native_events(ScrNetSocket *s, ScrNetNativeEventFn timeout,
                                     ScrNetNativeErrFn err) {
  s->native_timeout = timeout;
  s->native_err = err;
}

/* Client connect completion for the protocol layer (the h2 session's
 * 'connect' moment) — fires before the socket's own conn_ls. */
void scr_net_sock_set_native_established(ScrNetSocket *s, ScrNetNativeEventFn fn) {
  s->native_established = fn;
}

/* Raw bytes from the protocol layer (head/framing text). */
void scr_net_sock_write_native(ScrNetSocket *s, const char *buf, size_t n) {
  scr_net_sock_write_raw(s, buf, n);
}

/* ── the transport hooks (scr_tls.c) ─────────────────────────────────── */

/* DIAGNOSTIC ONLY, never lands: what every socket holds when a program has not finished after 10 s. */
void (*scr_diag_layers)(void *tctx);
void (*scr_diag_http)(void);
#ifndef _WIN32
#include <signal.h>
#include <sys/ioctl.h>
static void scr_diag_alarm(int sig) {
  (void)sig;
  for (ScrNetSocket *s = scr_net_socks; s; s = s->next) {
    int k = 0;
    if (s->fd >= 0) (void)ioctl(s->fd, FIONREAD, &k);
    fprintf(stderr, "diag S fd=%d paused=%d hold=%d armed=%d eof=%d native=%d flowing=%d rbuf=%zu kernel=%d est=%d\n", s->fd,
            (int)s->user_paused, (int)s->http_hold, (int)s->read_armed, (int)s->rd_eof, s->native_data != NULL, (int)s->flowing,
            s->rlen - s->rhead, k, (int)s->t_est);
    if (s->tops && scr_diag_layers) scr_diag_layers(s->tctx);
  }
  if (scr_diag_http) scr_diag_http();
  fflush(stderr);
  _exit(3);
}
#endif

void scr_net_sock_set_transport(ScrNetSocket *s, const ScrNetTransportOps *ops, void *tctx) {
#ifndef _WIN32
  if (s->tops != NULL) {
    signal(SIGALRM, scr_diag_alarm);
    alarm(10);
  }
#endif
  s->tops = ops;
  s->tctx = tctx;
  s->t_est = false;
  scr_net_sock_update_read(s); /* the handshake is a consumer */
  scr_net_sock_update_write(s);
}

int scr_net_sock_fd(ScrNetSocket *s) { return s->fd; }

bool scr_net_sock_has_handle(ScrNetSocket *s) {
  return s->fd >= 0 || s->connecting || ((s->dial_deferred || s->lookup_wait) && !s->close_emitted);
}

/* Drain up to n bytes of the receive buffer (peeked/unshifted bytes) —
 * consumers call this BEFORE the fd so re-queued bytes keep their
 * position in the stream. */
size_t scr_net_sock_take_buffered(ScrNetSocket *s, char *buf, size_t n) {
  size_t avail = s->rlen - s->rhead;
  if (avail == 0) return 0;
  size_t take = n < avail ? n : avail;
  memcpy(buf, s->rbuf + s->rhead, take);
  s->rhead += take;
  if (s->rhead == s->rlen) {
    s->rhead = s->rlen = 0;
    scr_net_buf_release(&s->rbuf, &s->rcap);
  }
  return take;
}

void scr_net_sock_transport_want_write(ScrNetSocket *s) {
  s->t_want_write = true;
  scr_net_sock_update_write(s);
}

/* The transport context, guarded by ops identity — the SNI answer path
 * re-finds its engine from the boxed socket, which may have died (or
 * been re-routed) between the callback and the answer. */
void *scr_net_sock_transport_ctx_for(ScrNetSocket *s, const ScrNetTransportOps *ops) {
  return s->tops == ops ? s->tctx : NULL;
}

/* Re-drive a parked handshake (the asynchronous SNI answer arrived; no
 * fd readiness is coming — the client is waiting for the ServerHello). */
void scr_net_sock_transport_resume(ScrNetSocket *s) { scr_net_sock_transport_pump(s); }

/* Replay raw bytes at the FRONT of the receive buffer (the SNI
 * pre-parse handing the consumed ClientHello back to the TLS bio) —
 * unshift's shape over a raw span. */
void scr_net_sock_replay(ScrNetSocket *s, const char *data, size_t len) {
  if (len == 0) return;
  size_t avail = s->rlen - s->rhead;
  if (s->rhead >= len) {
    s->rhead -= len;
    memcpy(s->rbuf + s->rhead, data, len);
    return;
  }
  size_t total = len + avail;
  char *fresh = malloc(total);
  if (!fresh) scr_net_oom();
  memcpy(fresh, data, len);
  if (avail > 0) memcpy(fresh + len, s->rbuf + s->rhead, avail);
  free(s->rbuf);
  s->rbuf = fresh;
  s->rhead = 0;
  s->rlen = total;
  s->rcap = total;
}

void scr_net_sock_transport_error_obj(ScrNetSocket *s, ScrError *e) {
  if (!s->pending_err) s->pending_err = scr_str_retain(e->message);
  scr_error_release(s->pending_obj);
  s->pending_obj = e; /* moves */
  s->had_error = true;
  scr_net_sock_close_fd(s);
}

/* The Error object a transport set behind the pending message (a verification failure's Node error with its code and reason), borrowed; NULL when
 * the failure is only a message. The http client reads it to fire the OBJECT on the request, as Node's socket error reaches it. */
ScrError *scr_net_sock_pending_obj(ScrNetSocket *s) { return s->cur_err_obj; }

void scr_net_sock_transport_error(ScrNetSocket *s, const char *msg) {
  if (msg != NULL) {
    if (!s->pending_err) s->pending_err = scr_str_new(msg, strlen(msg));
    s->had_error = true;
  }
  scr_net_sock_close_fd(s); /* the sweep delivers 'error' (if any) then 'close' */
}

void scr_net_server_defer_connections(ScrNetServer *s) { s->defer_conn = true; }

void scr_net_server_get_native_conn(ScrNetServer *s, ScrNetNativeConnFn *fn, void **ctx,
                                     void (**ctx_free)(void *)) {
  *fn = s->native_conn;
  *ctx = s->native_ctx;
  *ctx_free = s->native_ctx_free;
}

/* ── the sweep: deferred emits ───────────────────────────────────────── */

/* The protocol layer's deferred-emit hook (scr_http.c: response/request
 * 'close' events and the client teardown queue fire from the sweep, one
 * pass after the work that flagged them — Node's later-than-the-handler
 * emits). Registered once by scr_http install-time code. */
enum { SCR_NET_PROTO_SLOTS = 4 };
static bool (*scr_net_proto_pendings[SCR_NET_PROTO_SLOTS])(void);
static void (*scr_net_proto_sweeps[SCR_NET_PROTO_SLOTS])(void);
static size_t scr_net_proto_n = 0;

/* ADDITIVE registration (each protocol unit — scr_http.c, scr_http2.c —
 * claims a slot at its install; both can co-link in one binary). */
void scr_net_set_proto_sweep(bool (*pending)(void), void (*sweep)(void)) {
  if (scr_net_proto_n == SCR_NET_PROTO_SLOTS) abort();
  scr_net_proto_pendings[scr_net_proto_n] = pending;
  scr_net_proto_sweeps[scr_net_proto_n] = sweep;
  scr_net_proto_n++;
}

static bool scr_net_proto_pending(void) {
  for (size_t i = 0; i < scr_net_proto_n; i++) {
    if (scr_net_proto_pendings[i]()) return true;
  }
  return false;
}

static void scr_net_proto_sweep(void) {
  for (size_t i = 0; i < scr_net_proto_n; i++) {
    scr_net_proto_sweeps[i]();
    if (scr_exc_pending()) return;
  }
}

/* Set by the checked-dynamic path, the only one that registers write()/end() callbacks. Takes `err` (may be NULL). */
static void (*scr_net_wcb_call)(ScrNetSocket *, ScrClosure *, ScrError *) = NULL;

/* The head of wcb_ls can be answered now: its bytes are out (an end(): the FIN too), or the socket is dead. */
static bool scr_net_wcb_ready(const ScrNetSocket *s) {
  /* 'error' goes first, except when a write is what failed: Node calls that write's callback before it emits the error */
  if (s->wcb_ls.n == 0 || (s->pending_err && !s->write_failed)) return false;
  if (s->emit_close || s->close_emitted) return !s->died_connecting || s->close_emitted; /* never connected: after 'close' */
  if (s->wlen != s->whead) return s->wcb_ls.ls[0].once && (size_t)(uintptr_t)s->wcb_ls.ls[0].fn <= s->done_end;
  return s->wcb_ls.ls[0].once || s->fin_sent;
}

/* The error a callback is called with on a dead socket, NULL when its call had completed. */
static ScrError *scr_net_wcb_error(ScrNetSocket *s, size_t at, bool is_write) {
  if (s->died_connecting) {
    return scr_net_coded_err("ERR_SOCKET_CLOSED_BEFORE_CONNECTION", "Socket closed before the connection was established");
  }
  if (is_write) {
    if (at <= s->sent_at_death) return NULL;
  } else {
    if (s->fin_sent && !s->destroyed_by_call) return NULL;
    if (s->inflight_end <= s->sent_at_death) return scr_net_coded_err("ERR_STREAM_DESTROYED", "Cannot call end after a stream was destroyed");
    at = s->inflight_end;
  }
  /* Node: the write in flight is cancelled (or meets the write error itself); those held behind it get the socket's error,
   * which without one is the same cancellation */
  /* a failed write's callback runs before 'error', while the error is still pending */
  ScrError *died = s->errored_obj != NULL ? s->errored_obj : s->write_failed ? s->pending_obj : NULL;
  if (died != NULL && (at > s->inflight_end || s->write_failed)) return scr_error_retain(died);
  ScrError *e = scr_net_coded_err("ECANCELED", "write ECANCELED");
  scr_error_set_ext_sys(e, ECANCELED, "write", NULL, false, 0);
  return e;
}

static void scr_net_sock_fire_writes(ScrNetSocket *s) {
  /* a callback that writes again waits for the next pass */
  for (size_t left = s->wcb_ls.n; left > 0 && scr_net_wcb_ready(s); left--) {
    ScrNetL head = s->wcb_ls.ls[0];
    memmove(s->wcb_ls.ls, s->wcb_ls.ls + 1, --s->wcb_ls.n * sizeof *s->wcb_ls.ls);
    ScrError *e = s->emit_close || s->close_emitted ? scr_net_wcb_error(s, (size_t)(uintptr_t)head.fn, head.once) : NULL;
    scr_net_wcb_call(s, head.cb, e);
    if (e) scr_error_release(e);
    scr_closure_release(head.cb);
    if (scr_exc_pending()) return;
  }
}

static bool scr_net_flags_pending(void) {
  if (scr_net_proto_pending()) return true;
  for (ScrNetSocket *s = scr_net_socks; s; s = s->next) {
    if (s->pending_err || (s->emit_close && !s->close_emitted)) return true;
    if (s->destroy_due || (s->finish_pending && s->finish_ls.n > 0)) return true;
    if (scr_net_wcb_ready(s)) return true;
    /* bytes already out of the kernel with a consumer waiting — decrypted
     * plaintext inside a transport, or unshifted bytes in the receive
     * buffer: the poller can't re-signal them, the sweep must deliver */
    bool consumers = (s->data_ls.n > 0 || s->pipe_dst || s->native_data || s->flowing) &&
                     !s->user_paused;
    if (consumers && s->fd >= 0) {
      if (s->tops && s->t_est && s->tops->pending && s->tops->pending(s->tctx)) return true;
      if (!s->tops && s->rlen > s->rhead) return true;
    }
  }
  for (ScrNetServer *s = scr_net_servers; s; s = s->next) {
    if (s->pending_err || s->emit_listening) return true;
    if (s->closing && s->nconns == 0 && !s->close_emitted) return true;
  }
  return false;
}

/* Settles a server whose 'close' is due: fires the close callbacks and
 * listeners, drops every listener list (the cycle story), and leaves the
 * registry. Shared by the server sweep and the socket settle below —
 * Node emits a DRAINED server's 'close' before the dying socket's own
 * 'close', so the socket settle calls this mid-flight. */
static void scr_net_server_settle(ScrNetServer *srv) {
  srv->close_emitted = true;
  scr_net_fire0_this(&srv->close_ls, srv, SCR_DYNH_NET_SERVER);
  scr_net_ls_drop(&srv->conn_ls);
  scr_net_ls_drop(&srv->err_ls);
  scr_net_ls_drop(&srv->close_ls);
  scr_net_ls_drop(&srv->listening_cbs);
  if (srv->proto_settle && srv->http_ctx) srv->proto_settle(srv->http_ctx);
  scr_net_server_unregister(srv);
}

/* Every drained closing server whose 'close' is DUE, settled now, in the
 * order they BECAME due (due_seq) rather than registry order — which for
 * servers that were all drained when close() ran is close-request order,
 * Node's emission order when several drain in one turn.
 *
 * Called at BOTH ends of the sweep, and the leading call is the load-
 * bearing one. Node's Server.close() on an already-drained server runs
 * _emitCloseIfDrained, which schedules emitCloseNT on a NEXT TICK: the
 * 'close' lands before any further I/O is delivered. This runtime has no
 * per-server tick; the settle is polled out of the sweep. Settling only
 * at the sweep's END put that 'close' AFTER every socket serviced in the
 * same pass — after their 'close' events, and after any OTHER server
 * those sockets drained through the mid-sweep settle below. So a program
 * that closes a busy server and then a drained one saw the drained one's
 * 'close' last, where Node emits it first.
 *
 * The shape that found it (tests/fixtures/server/cases/http-proxy-pipe,
 * and the deterministic tests/corpus/6010 witness): proxy.close() with the
 * request's own connection still up, then backend.close() already drained.
 * Whether the proxy's connection died in the SAME sweep pass as the
 * backend's pending settle decided the order, so the program printed
 * "backend closed" then "proxy closed" most of the time and the reverse
 * the rest — a silent wrong answer at a rate, invisible to any gate that
 * runs the case once. Settling first thing in the pass removes the pass
 * from the question: a 'close' that was already due beats every socket
 * event the pass is about to deliver, which is exactly what a next tick
 * buys Node. */
static void scr_net_idle_step(int q);

static void scr_net_settle_due_after(size_t floor) {
  for (;;) {
    ScrNetServer *due = NULL;
    for (ScrNetServer *it = scr_net_servers; it; it = it->next) {
      if (it->closing && it->nconns == 0 && !it->close_emitted && it->due_seq > floor &&
          (due == NULL || it->due_seq < due->due_seq)) {
        due = it;
      }
    }
    if (due == NULL) return;
    /* An idle event queued before this server came due runs first (nextTick order). */
    if (scr_idle_q[0] != NULL && scr_idle_q[0]->clk < due->due_clk) {
      scr_net_idle_step(0);
      if (scr_exc_pending()) return;
      continue;
    }
    scr_net_server_retain(due);
    scr_net_server_settle(due);
    scr_net_server_release(due);
    if (scr_exc_pending()) return;
  }
}

static void scr_net_settle_due_servers(void) { scr_net_settle_due_after(0); }

/* The settle at the HEAD of a sweep pass, which is where a 'close' that
 * came due in an earlier turn beats the socket events this pass is about
 * to deliver. It skips a server that came due in a LATER epoch than a
 * socket 'close' already waiting to be emitted.
 *
 * Node's rule is unconditional -- the tick queue always outruns the close
 * phase -- and within one loop iteration this is that rule, because a
 * callback that destroys sockets and drains servers stamps all of them
 * with one epoch. Across iterations it is not, and the difference is
 * visible:
 *
 *   a client socket reads its peer's FIN, ends, and is destroyed; the
 *   server-side socket reads the client's FIN in a LATER iteration and
 *   drains its closing server.
 *
 * Node prints the client socket's 'close' first, because it belonged to
 * the earlier iteration's close phase and the server's tick had not been
 * scheduled yet. This runtime often sees both readiness events in ONE
 * poller drain, so without the epoch test the server's 'close' would
 * overtake a socket 'close' that was already queued -- an ordering Node
 * never produces. The epoch is what keeps the two apart. */
static void scr_net_idle_step(int q);

static void scr_net_settle_due_head(void) {
  size_t oldest = (size_t)-1;
  for (ScrNetSocket *s = scr_net_socks; s; s = s->next) {
    if (!s->emit_close || s->close_emitted || s->fd >= 0) continue;
    if (s->close_deferred) s->close_epoch = scr_net_epoch; /* it waits for THIS pass */
    if (s->close_epoch < oldest) oldest = s->close_epoch;
  }
  for (;;) {
    ScrNetServer *due = NULL;
    for (ScrNetServer *it = scr_net_servers; it; it = it->next) {
      if (it->closing && it->nconns == 0 && !it->close_emitted && !it->srv_queued && it->due_epoch <= oldest &&
          (due == NULL || it->due_seq < due->due_seq)) {
        due = it;
      }
    }
    if (due == NULL) return;
    /* An idle event queued BEFORE this server came due is a nextTick hop
     * that Node runs first: run that event, then look again. */
    if (scr_idle_q[0] != NULL && scr_idle_q[0]->clk < due->due_clk) {
      scr_net_idle_step(0);
      if (scr_exc_pending()) return;
      continue;
    }
    scr_net_server_retain(due);
    scr_net_server_settle(due);
    scr_net_server_release(due);
    if (scr_exc_pending()) return;
  }
}

/* One socket's 'close': the tick queue first (every server already due
 * emits before any close callback — see scr_net_settle_due_servers), then
 * the protocol layer's teardown, the listeners, and the settle that drops
 * every list and leaves the registry. Answers false if a callback left an
 * exception pending; the caller stops the phase. The socket is retained by
 * the caller. */
static bool scr_net_sock_emit_close(ScrNetSocket *sock, size_t due_floor) {
  sock->close_emitted = true;
  sock->emit_close = false;
  if (sock->ns_state == SCR_NET_NS_LIVE) sock->ns_state = SCR_NET_NS_CLOSED;
  scr_net_sock_detach_server(sock); /* belt and braces: a socket that
                                     * reached emit_close without a
                                     * close_fd (a failed dial) */
  /* Node drains the tick queue BETWEEN close callbacks, so a server this
   * phase's earlier close handlers drained emits before the next socket's
   * 'close'. Measured: two clients destroyed in one turn, the first
   * close handler destroying the last connection of a closing server, and
   * Node v25.9.0 prints y closed / srv closed / x closed 5/5.
   *
   * The FLOOR is what keeps that from also dragging forward a server that
   * came due earlier in the same sweep pass, out in the poll phase. It
   * should not need to: Node runs those ticks before the close phase too.
   * But this runtime delivers a half-closed server socket's EOF a whole
   * turn earlier than Node does (see the q3 note in
   * tests/fixtures/server/cases/net-close-order-drain), so a server it
   * drains is due here while Node's is not yet, and settling it would
   * print the server's 'close' ahead of a client socket's that Node puts
   * first. Until that EOF timing is fixed, servers due before the phase
   * settle at the sweep's tail, where they landed before. */
  scr_net_settle_due_after(due_floor);
  if (scr_exc_pending()) return false;
  if (sock->server) {
    ScrNetServer *srv = sock->server;
    sock->server = NULL;
    scr_net_server_release(srv);
  }
  if (sock->native_closed) {
    sock->native_closed(sock->native_ctx);
    if (scr_exc_pending()) return false;
  }
  /* Node counts what reached the handle: the write in flight whole, nothing held behind it */
  if (!sock->died_connecting && sock->wlen > sock->whead && sock->inflight_end > sock->sent_at_death) {
    sock->bytes_written = sock->inflight_end;
  }
  /* write callbacks come before 'close', but after it on a socket that never connected */
  if (!sock->died_connecting) scr_net_sock_fire_writes(sock);
  if (scr_exc_pending()) return false;
  scr_net_sock_drop_buffers(sock); /* before the listeners: Node shows them writableLength 0 */
  scr_net_fire_close(&sock->close_ls, sock, SCR_DYNH_NET_SOCKET, sock->had_error, sock->close_undef);
  if (sock->died_connecting && !scr_exc_pending()) scr_net_sock_fire_writes(sock);
  /* a 'close' listener that connect()ed this socket again (Node: the same
   * object lives on): the new life is registered and owns the state, so
   * the settle below must not drop its listeners or unregister it */
  if (scr_net_keeps_listeners(sock) && sock->ns_state == SCR_NET_NS_LIVE) return !scr_exc_pending();
  /* settle: the listeners stay on the socket (see scr_net_keeps_listeners);
   * the exit hook drops them, after every event has fired */
  scr_net_keep_link(sock);
  /* A closed socket waits in a ring through its own listeners for the cycle collector, which does not count the bytes
   * behind it: what the transport holds goes now, as Node drops its handle at destroy(). */
  if (sock->tops && sock->tops->release) sock->tops->release(sock->tctx);
  if (sock->pipe_dst) {
    scr_net_sock_release(sock->pipe_dst);
    sock->pipe_dst = NULL;
  }
  if (sock->conn_pending) {
    scr_net_server_release(sock->conn_pending);
    sock->conn_pending = NULL;
  }
  scr_net_sock_unregister(sock);
  return !scr_exc_pending();
}

/* The CLOSE PHASE, run once per sweep pass after every other socket event
 * — libuv's uv__run_closing_handles, modelled where it is observable.
 *
 * Two properties of it show through to JavaScript and neither held before.
 * First, it comes LAST: 'close' is a close-phase callback, while 'data',
 * 'error' and the write/finish callbacks come out of the poll phase, so in
 * Node every one of those beats every 'close' of the same turn. Emitting
 * the close inline in the socket walk fired one socket's 'close' before
 * the next socket's 'data'.
 *
 * Second, ON WIN32 ONLY, a socket destroyed while ITS OWN event was being
 * delivered goes FIRST, ahead of everything else the same turn destroyed.
 * uv_tcp_close there can only run the handle's endgame once its
 * outstanding overlapped requests have completed; the socket whose read
 * completion just fired has none left, so its close callback runs in this
 * iteration while the others wait for their cancelled reads to come back
 * and close in the next. Measured against a Windows Node v25.9.0 -- four
 * sockets, all destroyed inside socket K's own 'data' callback, two runs
 * of each cell:
 *
 *   K=0 destroyed 0,1,2,3 -> 'close' 0,3,2,1     K=0 destroyed 3,2,1,0 -> 0,1,2,3
 *   K=2 destroyed 0,1,2,3 -> 'close' 2,3,1,0     K=2 destroyed 3,2,1,0 -> 2,0,1,3
 *   K=3 destroyed 0,1,2,3 -> 'close' 3,2,1,0     K=3 destroyed 3,2,1,0 -> 3,0,1,2
 *
 * K first every time, the rest in reverse destroy order. With no socket
 * event on the stack -- the same four destroyed from a timer -- it is
 * plain reverse destroy order, 3/3 on each of three destroy orders.
 *
 * K does not merely go first: it goes a whole ITERATION first, and that is
 * observable whenever the intervening poll produces anything. Three
 * clients destroyed inside s1's own 'data' handler, with the server closed
 * in the same handler, print
 *
 *   s1 closed / srv closed / s2 closed / s0 closed
 *
 * under a Windows Node -- the server drains in the poll phase BETWEEN
 * s1's close and the other two. So on win32 the phase emits the self
 * sockets and leaves the rest for the next sweep pass rather than ordering
 * them all in one batch. POSIX libuv has no overlapped I/O for a handle to
 * wait on, so there is no self/iteration split there: uv_close() just
 * prepends to loop->closing_handles and uv__run_closing_handles() runs
 * every handle queued in the same turn together, plain LIFO. Measured
 * against a real Node v25.9.0 on a real Linux sandbox (kernel 6.18.49):
 * the net-close-order-many/self/tick-between fixtures all print reverse-
 * destroy-order with no self exception (e.g. net-close-order-many destroys
 * c2,c0,c1 and Node prints client1/client0/client2 -- the exact reverse,
 * c2 last, not first). any_self below is therefore gated to _WIN32; on
 * every other platform the barrier loop runs unconditionally LIFO, which
 * is this same third property on its own.
 *
 * Third, it is LIFO on every platform. uv_close pushes onto the FRONT of
 * loop->closing_handles and uv__run_closing_handles walks that list, so
 * one iteration's callbacks run in the reverse of the destroy order:
 *
 *   sockets destroyed 0,1,2,3  ->  'close' 3,2,1,0
 *   sockets destroyed 3,2,0,1  ->  'close' 1,0,2,3
 *
 * (measured against Node v25.9.0, four sockets, both orders, three runs
 * each). Walking the socket registry forwards gave the opposite of that
 * for any two connections destroyed in one turn.
 *
 * The BARRIER is the other half of libuv's shape: uv__run_closing_handles
 * takes the whole list and nulls it before running a single callback, so a
 * handle closed BY a close callback belongs to the next iteration and not
 * to this batch. Without it, LIFO would let a socket that a 'close'
 * handler destroys jump ahead of sockets that were already waiting.
 * Sockets stamped after the phase began are left for the next sweep pass;
 * the loop keeps running while any socket is registered, so nothing is
 * stranded.
 *
 * O(n^2) in the sockets closing at once, like the due-server settle beside
 * it. Nothing here has closed more than a handful in one pass; a program
 * that closed hundreds would want a stamped list rather than a scan. */
static void scr_net_sock_close_phase(void) {
  const size_t due_floor = scr_net_due_seq; /* what was already due when the phase began */
  size_t barrier = 0;
  bool any_self = false;
  for (ScrNetSocket *it = scr_net_socks; it; it = it->next) {
    if (it->emit_close && !it->close_emitted && it->fd < 0) {
      if (it->close_seq > barrier) barrier = it->close_seq;
#if defined(_WIN32)
      if (it->close_self) any_self = true;
#endif
    }
  }
  if (barrier == 0) return;
#if defined(_WIN32)
  /* The self-ahead-an-iteration split above is a Win32/IOCP artifact (see
   * the phase's header comment: uv_tcp_close waits for a handle's
   * outstanding OVERLAPPED requests, and the handle whose completion just
   * fired has none). POSIX libuv has no overlapped I/O to wait for --
   * uv_close() just prepends to loop->closing_handles and
   * uv__run_closing_handles() runs the whole list in one pass, LIFO, with
   * no exception for whichever handle's callback is on the stack. Gating
   * this to _WIN32 is not a guess: tests/fixtures/server/cases/
   * net-close-order-many, net-close-order-self and the net-close-order-
   * tick-between / net-read-arm-tick-between pair were measured against a
   * real Node v25.9.0 on a real Linux sandbox (Vercel Sandbox, kernel
   * 6.18.49) and all four print plain reverse-destroy-order LIFO with no
   * self exception, byte for byte what the barrier loop below already
   * produces once any_self is forced false -- e.g. net-close-order-many
   * destroys c2,c0,c1 and Node prints client1/client0/client2 (reverse of
   * the destroy order), not client2 first. any_self stays false on every
   * non-Windows build, so this split, and close_deferred's re-stamp in
   * scr_net_settle_due_head, are dead code there by construction. */
  if (any_self) {
    /* the others belong to the next iteration -- their epoch is re-stamped
     * at the sweep head so a server that drains in between still emits
     * ahead of them, which is where Node puts it */
    for (ScrNetSocket *it = scr_net_socks; it; it = it->next) {
      if (it->emit_close && !it->close_emitted && it->fd < 0 && !it->close_self) {
        it->close_deferred = true;
      }
    }
  }
#endif
  for (;;) {
    ScrNetSocket *pick = NULL;
    for (ScrNetSocket *it = scr_net_socks; it; it = it->next) {
      if (!it->emit_close || it->close_emitted || it->fd >= 0 || it->close_seq > barrier) continue;
      if (any_self && !it->close_self) continue;
      if (pick == NULL || it->close_seq > pick->close_seq) pick = it;
    }
    if (pick == NULL) return;
    scr_net_sock_retain(pick);
    ScrNetSocket *outer = scr_net_cur_sock;
    scr_net_cur_sock = pick;
    bool ok = scr_net_sock_emit_close(pick, due_floor);
    scr_net_cur_sock = outer;
    scr_net_sock_release(pick);
    scr_loop_drain_callback();
    if (!ok || scr_loop_stopping()) return;
  }
}

/* Sockets first (a dying connection may drain its server), servers after.
 * Every fire checks for a pending exception and bails — the loop surfaces
 * it as an uncaught throw. */
static bool scr_net_idle_pending(void) { return scr_idle_q[0] != NULL || scr_idle_q[1] != NULL; }

/* Drain the idle queues: the destroy hop first, then the failed-write hop,
 * each in call order. */
static void scr_net_idle_step(int q) {
  {
    ScrIdleEv *ev = scr_idle_q[q];
    scr_idle_q[q] = ev->next;
    if (scr_idle_q[q] == NULL) scr_idle_qt[q] = NULL;
    if (ev->kind == SCR_IDLE_FINISH) {
      ScrNetSocket *fs = ev->s;
      free(ev);
      fs->finished = true;
      if (!fs->close_emitted) scr_net_fire0_this(&fs->finish_ls, fs, SCR_DYNH_NET_SOCKET);
      scr_net_sock_release(fs);
      return;
    }
    if (ev->kind == SCR_IDLE_PUSHED) {
      ScrNetSocket *ps = ev->s;
      ScrBytes *chunk = ev->chunk;
      const bool eof = ev->eof;
      free(ev);
      scr_net_sock_push_deliver(ps, chunk, eof);
      scr_net_sock_release(ps);
      return;
    }
    if (ev->kind == SCR_IDLE_SERVER) {
      ScrNetServer *srv = ev->srv;
      free(ev);
      srv->srv_queued = false;
      if (!srv->close_emitted) scr_net_server_settle(srv);
      scr_net_server_release(srv);
      return;
    }
    ScrNetSocket *s = ev->s;
    const bool err = ev->kind == SCR_IDLE_WRITE || ev->kind == SCR_IDLE_DESTROYERR;
    free(ev);
    s->idle_queued = false;
    if (s->ns_state == SCR_NET_NS_IDLE) s->ns_state = SCR_NET_NS_CLOSED;
    if (err) {
      ScrStr *msg = s->pending_err;
      s->pending_err = NULL;
      ScrError *obj = s->pending_obj;
      s->pending_obj = NULL;
      if (msg != NULL) {
        scr_net_sock_note_error(s, msg, obj);
        s->error_emitted = true;
        if (obj != NULL) scr_net_fire_err_impl(&s->err_ls, msg, obj, s, SCR_DYNH_NET_SOCKET);
        else scr_net_fire_err_this(&s->err_ls, msg, s, SCR_DYNH_NET_SOCKET);
        scr_str_release(msg);
      }
      if (obj != NULL) scr_error_release(obj);
    }
    if (!scr_exc_pending() && !s->close_emitted) scr_net_sock_emit_close(s, scr_net_due_seq);
    scr_net_sock_release(s);
  }
}

/* Deliver the socket's pending error to its listeners (the protocol layer first). False when a callback threw. */
static bool scr_net_sock_fire_pending_error(ScrNetSocket *sock) {
  ScrStr *msg = sock->pending_err;
  sock->pending_err = NULL;
  ScrError *obj = sock->pending_obj;
  sock->pending_obj = NULL;
  /* Node: an error from an unconnected socket finds it destroyed */
  if (sock->ns_state == SCR_NET_NS_IDLE) sock->ns_state = SCR_NET_NS_CLOSED;
  if (obj == NULL && sock->dial_n >= 2 && sock->dial_nerrs >= 1) {
    /* autoSelectFamily tried several addresses and every one failed: Node's
     * AggregateError (empty message, the attempts in `errors`). Keyed on the
     * chain's length, not on the logged count: an attempt that was never
     * logged still makes the chain an AggregateError. */
    obj = scr_net_dial_aggregate(sock);
    scr_str_release(msg);
    msg = scr_str_new("", 0);
  }
  scr_net_dial_log_clear(sock);
  scr_net_sock_note_error(sock, msg, obj);
  /* the protocol layer gets first claim (the http conn/client owns
   * the error story: 'error' on the req, or Node's silent server-side
   * teardown). The listeners the program put on the socket hear it either way,
   * after the protocol's own, as Node's run in the order they were added; an
   * error nothing consumed and nothing listens for is the unhandled-'error' exit */
  bool consumed = false;
  sock->cur_err_obj = obj;
  if (sock->native_err) consumed = sock->native_err(sock->native_ctx, msg);
  sock->cur_err_obj = NULL;
  if ((!consumed || sock->err_ls.n > 0) && !scr_exc_pending()) {
    sock->error_emitted = true;
    if (obj != NULL) scr_net_fire_err_impl(&sock->err_ls, msg, obj, sock, SCR_DYNH_NET_SOCKET);
    else scr_net_fire_err_this(&sock->err_ls, msg, sock, SCR_DYNH_NET_SOCKET);
  }
  scr_error_release(obj);
  scr_str_release(msg);
  if (scr_exc_pending()) return false;
  return true;
}

static void scr_net_idle_tick(void) {
  if (scr_net_idle_pending() && !scr_loop_stopping()) scr_net_idle_step(scr_idle_q[0] != NULL ? 0 : 1);
}

static void scr_net_idle_drain(void) {
  while (scr_net_idle_pending() && !scr_loop_stopping()) {
    scr_net_idle_step(scr_idle_q[0] != NULL ? 0 : 1);
    scr_loop_drain_callback();
  }
}

static void scr_net_sweep(void) {
  scr_net_epoch++;
  scr_net_cur_sock = NULL; /* an unwound pass leaves no receiver behind */
  /* Ticks before I/O: a 'close' that came due in an earlier turn fires
   * before this pass delivers a single socket event (see the helper). */
  scr_net_settle_due_head();
  if (scr_exc_pending()) return;
  /* the unconnected sockets' nextTick queue, in call order */
  scr_net_idle_drain();
  if (scr_exc_pending()) return;
  scr_net_proto_sweep();
  if (scr_exc_pending()) return;
  ScrNetSocket *sock = scr_net_socks;
  while (sock) {
    ScrNetSocket *next = sock->next; /* may unregister below */
    scr_net_sock_retain(sock);      /* callbacks may drop every other ref */
    scr_net_cur_sock = sock;
    if (sock->fd >= 0 && !sock->user_paused &&
        (sock->data_ls.n > 0 || sock->pipe_dst || sock->native_data || sock->flowing) &&
        ((sock->tops && sock->t_est && sock->tops->pending && sock->tops->pending(sock->tctx)) ||
         (!sock->tops && sock->rlen > sock->rhead))) {
      /* deliver bytes the kernel can't re-signal (see flags_pending) */
      scr_net_sock_read(sock);
      if (scr_exc_pending()) {
        scr_net_sock_release(sock);
        return;
      }
    }
    /* write(chunk, cb) and end(cb) fire off the sweep, never the writing stack */
    scr_net_sock_fire_writes(sock);
    if (scr_exc_pending()) {
      scr_net_sock_release(sock);
      return;
    }
    if (sock->wr_done) sock->finished = true; /* the FIN went a sweep ago: Node's 'finish' has run */
    if (sock->finish_pending) {
      sock->finish_pending = false;
      scr_net_fire0_this(&sock->finish_ls, sock, SCR_DYNH_NET_SOCKET);
      if (scr_exc_pending()) {
        scr_net_sock_release(sock);
        return;
      }
    }
    if (sock->destroy_due) { /* destroySoon's destroy, after the 'finish' listeners */
      sock->destroy_due = false;
      scr_net_sock_close_fd(sock);
    }
    if (sock->pending_err) {
      if (!scr_net_sock_fire_pending_error(sock)) {
        scr_net_sock_release(sock);
        return;
      }
      scr_net_sock_fire_writes(sock); /* the callbacks an 'error' held back */
      if (scr_exc_pending()) {
        scr_net_sock_release(sock);
        return;
      }
    }
    scr_net_cur_sock = NULL;
    /* The unit's callbacks are done: its ticks and jobs run before the next
     * socket. `next` is held across the drain, since a tick may close it. */
    if (next) scr_net_sock_retain(next);
    scr_net_sock_release(sock);
    scr_loop_drain_callback();
    if (next) scr_net_sock_release(next);
    if (scr_loop_stopping()) return;
    sock = next;
  }
  scr_net_sock_close_phase(); /* libuv's close phase: last, and LIFO */
  if (scr_exc_pending()) return;
  ScrNetServer *srv = scr_net_servers;
  while (srv) {
    ScrNetServer *next = srv->next;
    scr_net_server_retain(srv);
    if (srv->emit_listening) {
      srv->emit_listening = false;
      scr_net_fire0_this(&srv->listening_cbs, srv, SCR_DYNH_NET_SERVER);
      if (scr_exc_pending()) {
        scr_net_server_release(srv);
        return;
      }
    }
    if (srv->pending_err) {
      ScrStr *msg = srv->pending_err;
      srv->pending_err = NULL;
      scr_net_fire_err_this(&srv->err_ls, msg, srv, SCR_DYNH_NET_SERVER);
      scr_str_release(msg);
      /* A failed listen SETTLES the handle: listeners drop (an error
       * listener capturing its own server would otherwise cycle forever —
       * the RC audit caught exactly that) and it leaves the registry. A
       * later listen() starts fresh; pre-failure listeners are gone,
       * where Node's would survive (SEMANTICS.md divergence 48). */
      if (!srv->listening && !srv->closing) {
        scr_net_ls_drop(&srv->conn_ls);
        scr_net_ls_drop(&srv->err_ls);
        scr_net_ls_drop(&srv->close_ls);
        scr_net_ls_drop(&srv->listening_cbs);
        scr_net_server_unregister(srv);
      }
      if (scr_exc_pending()) {
        scr_net_server_release(srv);
        return;
      }
    }
    if (next) scr_net_server_retain(next); /* a tick may close it */
    scr_net_server_release(srv);
    scr_loop_drain_callback();
    if (next) scr_net_server_release(next);
    if (scr_loop_stopping()) return;
    srv = next;
  }
  scr_net_settle_due_servers();
  /* the callbacks above may have destroyed unconnected sockets: their
   * nextTick closes run before the loop takes another turn (Node's queue) */
  scr_net_idle_drain();
}

/* ── the loop hooks (scr_async.c) ────────────────────────────────────── */

static bool scr_net_pending(void) {
  if (scr_net_servers_hold_loop() || scr_net_socks_hold_loop() || scr_net_idle_pending()) return true;
  return scr_net_proto_pending();
}

static int scr_net_pollfd(void) {
  return scr_net_poller != NULL ? scrp_poller_fd(scr_net_poller) : -1;
}

/* Does the nextTick queue run between two poller events of ONE drain?
 *
 * On POSIX it does, and it is observable. One epoll_wait/kevent batch is one
 * libuv poll phase, and uv__io_poll runs each ready handle's callback
 * through its own MakeCallback scope, so the tick queue (where a drained
 * server's _emitCloseIfDrained schedules its 'close') empties after EVERY
 * callback and before the next handle's. A server drained by socket A's
 * EOF therefore emits 'close' before socket B's 'data'/'end' in the same
 * batch, and before any 'close' callback, since those wait for the
 * iteration's closing phase. Measured against Node v24.15.0 on Linux with
 * strace: net-close-order-drain's server socket reads "hello" and, because
 * both directions are already shut down (EPOLLHUP), libuv synthesizes its
 * EOF in that same callback; the epoll batch also holds the client's
 * readable event, and Node prints 'srv closed' before 'client end'.
 *
 * Windows is left as it was: there a half-closed peer's EOF arrives an
 * iteration later (IOCP), the epoch gate in scr_net_settle_due_head is what
 * encodes that ordering, and it was measured only on a Windows Node, so
 * this change is not applied there unmeasured. */
static bool scr_net_ticks_between_events(void) {
#if defined(_WIN32)
  return false;
#else
  return true;
#endif
}

/* Unref'd handles with a watch armed (a pooled keep-alive socket): Node polls them while the loop runs. */
static bool scr_net_watching(void) {
  for (ScrNetSocket *x = scr_net_socks; x; x = x->next) {
    if (x->fd >= 0 && x->read_armed) return true;
  }
  for (ScrNetServer *v = scr_net_servers; v; v = v->next) {
    if (v->fd >= 0) return true;
  }
  return false;
}

static void scr_net_dispatch(void) {
  if (!scr_net_servers_hold_loop() && !scr_net_socks_hold_loop() && !scr_net_idle_pending() &&
      !scr_net_proto_pending() && !scr_net_watching()) {
    return;
  }
  for (;;) {
    scr_net_sweep();
    if (scr_exc_pending()) return;
    if (scr_net_poller == NULL) return;
    ScrPollerEvent evs[64];
    int n = scrp_drain(scr_net_poller, evs, 64);
    scr_net_batch++;
    for (int i = 0; i < n; i++) {
      if (i > 0) {
        /* Node's MakeCallback scope closes after each delivered event: the
         * user tick queue, then the promise jobs, before the next event. */
        scr_loop_drain_callback();
        if (scr_loop_stopping()) return;
      }
      if (i > 0 && scr_net_ticks_between_events()) {
        scr_net_settle_due_servers(); /* the tick queue between libuv callbacks */
        if (scr_exc_pending()) return;
      }
      scr_net_epoch++; /* one delivered event = one callback turn */
      void *udata = evs[i].udata;
      if (!udata) continue;
      int kind = *(int *)udata;
      if (kind == SCR_NET_K_SERVER) {
        scr_net_server_accept((ScrNetServer *)udata);
      } else if (kind == SCR_NET_K_DIAL) {
        /* the attempt budget: only ever a timer, never fd readiness */
        scr_net_sock_attempt_timeout(((ScrNetDialTimer *)udata)->sock);
      } else if (kind == SCR_NET_K_SOCKET) {
        ScrNetSocket *s = scr_net_sock_of_udata(udata);
        scr_net_cur_sock = s;
        /* A callback earlier in this batch may have closed this fd
         * (destroy inside a data listener) — its remaining events are
         * stale; the handle itself stays alive until the sweep. */
        /* The idle timer also runs while a name is looked up: that socket has no fd yet. */
        if (s->fd < 0 && !((evs[i].events & SCRP_TIMER) && s->lookup_wait && !s->close_emitted)) continue;
        if (evs[i].events & SCRP_TIMER) {
          /* the idle period elapsed: 'timeout' fires once (one-shot — the
           * next activity re-arms); the socket stays open, like Node */
          s->timeout_armed = false;
          if (s->native_timeout) {
            s->native_timeout(s->native_ctx);
            if (scr_exc_pending()) return;
          }
          scr_net_fire0_this(&s->timeout_ls, s, SCR_DYNH_NET_SOCKET);
        }
        /* A socket dialed while this batch was being delivered (the next address of a chain, a reconnect in a
         * listener) has a fresh fd: the rest of the batch is about the old one. Its own readiness is level-triggered
         * and comes with the next drain. */
        if (s->dial_batch == scr_net_batch) continue;
        /* kqueue delivers one direction per event (today's exact order);
         * epoll may coalesce both into one — writes first (connect
         * completion, flushes), then reads, re-checking the fd a write
         * failure may have closed. With an error or a hang-up pending the
         * read goes first, as in libuv: the call that meets the reset is the
         * one the 'error' names (read ECONNRESET, not write), and bytes that
         * arrived before it are delivered. */
        const bool read_first = (evs[i].events & SCRP_ERROR) != 0 && !s->connecting && !(s->tops && !s->t_est);
        for (int turn = 0; turn < 2; turn++) {
          if ((turn == 0) == read_first) {
            if ((evs[i].events & SCRP_READABLE) && !scr_exc_pending() && s->fd >= 0 && s->dial_batch != scr_net_batch) {
              if (s->connecting) {
                /* Readiness on a socket still dialing without the write bit (a failed connect that the poller reports as
                 * hang-up alone) is the connect's verdict, not data: reading here would answer ENOTCONN for a refusal. */
                scr_net_sock_connect_done(s);
              } else if (s->tops && !s->t_est) scr_net_sock_transport_pump(s);
              else {
                s->hup_read = (evs[i].events & SCRP_HUP) != 0;
                scr_net_sock_read(s);
                s->hup_read = false;
              }
            }
          } else {
            if ((evs[i].events & SCRP_WRITABLE) && !scr_exc_pending() && s->fd >= 0 && s->dial_batch != scr_net_batch) {
              if (s->connecting) scr_net_sock_connect_done(s);
              else if (s->tops && !s->t_est) {
                s->t_want_write = false;
                scr_net_sock_transport_pump(s);
                if (!scr_exc_pending() && s->fd >= 0) scr_net_sock_update_write(s);
              } else {
                s->t_want_write = false;
                scr_net_sock_flush(s);
                /* A write that went out here is answered here: left to the sweep, its callback came after the rest of the
                 * batch, and a peer in this process could read the bytes and the end behind them first. A failure keeps the
                 * sweep's order, after the 'error' is made. */
                if (!scr_exc_pending() && s->fd >= 0 && s->wlen == s->whead && !s->pending_err && !s->emit_close) {
                  scr_net_sock_fire_writes(s);
                }
              }
            }
          }
        }
      }
      scr_net_cur_sock = NULL;
      if (scr_exc_pending()) return;
    }
    if (n > 0) {
      scr_loop_drain_callback();
      if (scr_loop_stopping()) return;
    }
    if (n > 0 && scr_net_ticks_between_events()) {
      scr_net_settle_due_servers();
      if (scr_exc_pending()) return;
    }
    if (!scr_net_flags_pending()) return;
    if (scr_loop_has_ready()) return; /* microtasks interleave first */
  }
}

/* Exit-time registry cleanup (the events-unit precedent): handles a
 * program legitimately leaves live at exit — a server running until
 * SIGTERM, sockets the peer never closed — release their listeners and
 * registry references so the RC audit sees a clean heap. */
static void scr_net_cleanup_atexit(void) {
  while (scr_net_socks) {
    ScrNetSocket *s = scr_net_socks;
    scr_net_ls_drop(&s->data_ls);
    scr_net_ls_drop(&s->end_ls);
    scr_net_ls_drop(&s->close_ls);
    scr_net_ls_drop(&s->err_ls);
    scr_net_ls_drop(&s->conn_ls);
    scr_net_ls_drop(&s->timeout_ls);
    scr_net_ls_drop(&s->readable_ls);
    scr_net_xev_drop(s);
    /* Tear down the protocol layer's parser NOW: an in-flight http
     * exchange (a handler that threw before res.end()) holds req/res,
     * and the res holds this socket back — a cycle the lean untraced
     * handles cannot collect, visible only to the RC audit. No reads
     * follow at exit, so the parser hooks unhook first and the ctx
     * frees (scr_http_conn_free drops the in-flight pair; its close
     * emits are discarded at exit — the http unit's exiting flag). */
    if (s->native_ctx_free) {
      void (*ctx_free)(void *) = s->native_ctx_free;
      void *ctx = s->native_ctx;
      s->native_ctx_free = NULL;
      s->native_ctx = NULL;
      s->native_data = NULL;
      s->native_eof = NULL;
      s->native_closed = NULL;
      s->native_timeout = NULL;
      s->native_established = NULL;
      s->native_err = NULL;
      ctx_free(ctx);
    }
    if (s->pipe_dst) {
      scr_net_sock_release(s->pipe_dst);
      s->pipe_dst = NULL;
    }
    if (s->conn_pending) {
      scr_net_server_release(s->conn_pending);
      s->conn_pending = NULL;
    }
    if (s->server) {
      if (s->conn_counted) {
        s->conn_counted = false;
        s->server->nconns--;
      }
      scr_net_server_release(s->server);
      s->server = NULL;
    }
    scr_net_sock_unregister(s);
  }
  while (scr_net_servers) {
    ScrNetServer *s = scr_net_servers;
    scr_net_ls_drop(&s->conn_ls);
    scr_net_ls_drop(&s->err_ls);
    scr_net_ls_drop(&s->close_ls);
    scr_net_ls_drop(&s->listening_cbs);
    scr_closure_release(s->close_override);
    s->close_override = NULL;
    scr_net_server_unregister(s);
  }
}

#ifdef SCR_LOOP_WHY
/* What the net unit is holding, for the loop's SCR_LOOP_WHY line: a socket
 * only leaves the registry at its 'close' settle (emit_close && fd < 0), so
 * a socket whose fd is already -1 and whose close never got queued is
 * exactly the shape that keeps the loop alive with nothing left to do. */
static size_t scr_net_why(char *buf, size_t cap) {
  size_t socks = 0, srvs = 0, open_fd = 0, closed_no_emit = 0, connecting = 0;
  for (ScrNetSocket *s = scr_net_socks; s; s = s->next) {
    socks++;
    if (s->fd >= 0) open_fd++;
    if (s->connecting) connecting++;
    if (s->fd < 0 && !s->emit_close && !s->close_emitted) closed_no_emit++;
  }
  for (ScrNetServer *s = scr_net_servers; s; s = s->next) srvs++;
  int n = snprintf(buf, cap, "socks=%zu(openfd=%zu connecting=%zu closed-no-emit=%zu) servers=%zu proto=%d",
                   socks, open_fd, connecting, closed_no_emit, srvs,
                   scr_net_proto_pending() ? 1 : 0);
  if (n < 0) return 0;
  return (size_t)n < cap ? (size_t)n : cap;
}
#endif

/* A finalizer of one collection may drop the last outside hold on another cycle (a collected socket's transport releasing
 * what a listener held): pass until no candidate is left. Here so programs without sockets carry none of it. */
static void scr_net_collect_at_exit(void) {
  for (int i = 0; i < 8; i++) scr_collect_cycles();
}

void scr_net_install(void) {
  static bool installed = false;
  if (installed) return;
  installed = true;
  atexit(scr_net_collect_at_exit); /* registered first, so it runs after the cleanup */
  atexit(scr_net_cleanup_atexit);
  scr_loop_set_net(&scr_net_pending, &scr_net_dispatch, &scr_net_pollfd);
  scr_loop_set_net_watching(&scr_net_watching);
#ifdef SCR_LOOP_WHY
  scr_loop_why_register("net", &scr_net_why);
#endif
}

/* ── checked-dynamic handle dispatch (SCR_DYNH_NET_SOCKET ops) ─────────
 * The socket half of the HANDLE crossing (scr_http.c hosts the req/res
 * half and the shared design comment): members dispatch onto the same
 * entry points the static lowerings use; real-but-unmodeled members meet
 * the loud "not supported yet" ladder; unknown names answer Node's own
 * shapes ("<what> is not a function" / the undefined singleton). */

static void scr_net_dynh_unsupported(const char *member, const char *why) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "'Socket.prototype.%s' on a dynamic value is not supported yet%s%s",
                   member, why ? " — " : "", why ? why : "");
  scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
}

/* The TLS-member hooks (scr_tls.c registers them when linked): TLSSocket
 * property reads, event names, and method names layer over the plain
 * socket dispatch without this unit naming that one's symbols. */
static const ScrNetDynhTlsHooks *scr_net_dynh_tls = NULL;
void scr_net_set_dynh_tls(const ScrNetDynhTlsHooks *hooks) { scr_net_dynh_tls = hooks; }

static bool scr_net_dynh_name_is(const ScrDyn *name, const char *lit) {
  size_t n = strlen(lit);
  return name->kind == SCR_DYN_STR && name->v.str->len == n &&
         memcmp(name->v.str->data, lit, n) == 0;
}

/* removeListener / off / removeAllListeners over one list. `fn` NULL removes every entry; otherwise the LAST entry registered
 * through the dyn surface with that very function (Node removes the most recently added instance). */
static bool scr_net_ls_remove_dyn(ScrNetLs *l, const ScrDyn *fn) {
  if (fn == NULL) {
    bool any = l->n > 0;
    scr_net_ls_drop(l);
    return any;
  }
  for (size_t i = l->n; i > 0; i--) {
    ScrNetL *e = &l->ls[i - 1];
    if (!scr_dyn_listener_is(e->cb)) continue;
    ScrDyn *have = scr_dyn_listener_fn(e->cb);
    bool same = scr_dyn_strict_eq(have, fn);
    scr_dyn_release(have);
    if (!same) continue;
    scr_closure_release(e->cb);
    memmove(e, e + 1, (l->n - i) * sizeof *e);
    l->n--;
    return true;
  }
  return false;
}

/* The fixed event lists a socket's lowerings know, by index (the order of evseq[]). */
static const char *const scr_net_sock_fixed_names[8] = {"data", "end", "close", "error", "connect", "timeout", "readable", "finish"};

static ScrNetLs *scr_net_sock_fixed_ls(ScrNetSocket *s, int i) {
  switch (i) {
    case 0: return &s->data_ls;
    case 1: return &s->end_ls;
    case 2: return &s->close_ls;
    case 3: return &s->err_ls;
    case 4: return &s->conn_ls;
    case 5: return &s->timeout_ls;
    case 6: return &s->readable_ls;
    default: return &s->finish_ls;
  }
}

static int scr_net_sock_fixed_idx(const ScrDyn *name) {
  for (int i = 0; i < 8; i++) {
    if (scr_net_dynh_name_is(name, scr_net_sock_fixed_names[i])) return i;
  }
  return -1;
}

/* The checked-dynamic listeners registered under an event name the fixed lists do not cover. */
static ScrNetXEv *scr_net_xev_get(ScrNetSocket *s, const ScrDyn *name, bool create) {
  if (name->kind != SCR_DYN_STR) return NULL;
  for (size_t i = 0; i < s->nxev; i++) {
    ScrStr *n = s->xev[i].name;
    if (n->len == name->v.str->len && memcmp(n->data, name->v.str->data, n->len) == 0) return &s->xev[i];
  }
  if (!create) return NULL;
  ScrNetXEv *grown = realloc(s->xev, (s->nxev + 1) * sizeof *grown);
  if (!grown) scr_net_oom();
  s->xev = grown;
  ScrNetXEv *x = &s->xev[s->nxev++];
  memset(x, 0, sizeof *x);
  x->name = scr_str_retain(name->v.str);
  return x;
}

static ScrNetLs *scr_net_sock_ls_named(ScrNetSocket *s, const ScrDyn *name) {
  int i = scr_net_sock_fixed_idx(name);
  if (i >= 0) return scr_net_sock_fixed_ls(s, i);
  ScrNetXEv *x = scr_net_xev_get(s, name, false);
  return x ? &x->ls : NULL;
}

/* An address passed as `scr_dyn_call` argument vector entry is borrowed; the listener list a name
 * resolves to, plus whether the list is a fixed (typed-adapter) one. */
static bool scr_net_sock_ls_fixed(ScrNetSocket *s, const ScrNetLs *l) {
  for (int i = 0; i < 8; i++) {
    if (scr_net_sock_fixed_ls(s, i) == l) return true;
  }
  return false;
}

/* Call a dyn-registered listener with raw arguments, `this` the emitting socket. */
static void scr_net_call_dyn_listener(ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *r = scr_dyn_call(fn, args, argc, "listener");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(fn);
}

static ScrBytes *scr_net_emit_bytes_arg(const ScrDyn *d, bool *owned) {
  *owned = false;
  if (d->kind == SCR_DYN_BYTES) return d->v.bytes;
  if (d->kind == SCR_DYN_STR) {
    ScrStr *enc = scr_str_new("utf8", 4);
    ScrBytes *b = scr_bytes_stamp_buffer(scr_bytes_from_str(d->v.str, enc));
    scr_str_release(enc);
    *owned = true;
    return b;
  }
  return NULL;
}

/* emit(name, ...args): every listener of the name runs now, in order, `this` the socket; answers whether there
 * was one. Typed (static-lane) listeners are reached through the same adapter their event fires with. An
 * 'error' nobody listens to throws, Node's way. False with the exception pending. */
static bool scr_net_sock_emit_args(ScrNetSocket *s, const ScrDyn *name, ScrDyn *const *args, size_t argc, bool *had) {
  ScrNetLs *ls = scr_net_sock_ls_named(s, name);
  *had = ls != NULL && ls->n > 0;
  if (!*had) {
    if (scr_net_dynh_name_is(name, "error")) {
      ScrDyn *payload = argc ? args[0] : scr_dyn_undefined();
      if (scr_dyn_instanceof_error(payload)) {
        scr_throw_dyn(scr_dyn_retain(payload));
      } else {
        ScrError *u = scr_nonerr_unhandled_fn != NULL ? scr_nonerr_unhandled_fn(payload) : NULL;
        if (u == NULL) {
          ScrStr *m = scr_str_new("Unhandled error.", 16);
          u = scr_error_new(SCR_ERR_ERROR, m);
          scr_str_release(m);
          u->code = scr_str_new("ERR_UNHANDLED_ERROR", 19);
        }
        scr_throw_obj(scr_error_retain(u), &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
        scr_error_release(u);
      }
      return false;
    }
    return true;
  }
  const bool fixed = scr_net_sock_ls_fixed(s, ls);
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(ls, &snap);
  scr_dyn_this_push(s, SCR_DYNH_NET_SOCKET);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      if (scr_dyn_listener_is(snap[i].cb)) {
        scr_net_call_dyn_listener(snap[i].cb, args, argc);
      } else if (fixed && ls == &s->data_ls) {
        bool owned;
        ScrBytes *b = argc ? scr_net_emit_bytes_arg(args[0], &owned) : NULL;
        if (b == NULL) {
          scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", argc ? args[0] : scr_dyn_undefined());
        } else {
          ((ScrNetDataFn)snap[i].fn)(snap[i].cb, b);
          if (owned) scr_bytes_release(b);
        }
      } else if (fixed && ls == &s->err_ls) {
        ScrDyn *payload = argc ? args[0] : scr_dyn_undefined();
        ScrError *e = scr_dyn_instanceof_error(payload) ? scr_error_from_dyn(payload) : scr_error_wrap_nonerr(payload);
        if (snap[i].fn == (void *)&scr_child_err_thunk_error) {
          ((void (*)(ScrClosure *, ScrError *))snap[i].cb->fn)(snap[i].cb, scr_error_retain(e));
        } else {
          ((ScrChildErrFn)snap[i].fn)(snap[i].cb, e->message);
        }
        scr_error_release(e);
      } else if (fixed && ls == &s->close_ls) {
        if (snap[i].fn != NULL) ((ScrNetCloseFn)snap[i].fn)(snap[i].cb, argc > 0 && scr_dyn_truthy(args[0]));
        else ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
      } else {
        ((void (*)(ScrClosure *))snap[i].cb->fn)(snap[i].cb);
      }
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
  return !scr_exc_pending();
}

/* The events unit is linked only by programs that use it: its default-max is read through a weak symbol. */
extern double scr_emitter_default_max __attribute__((weak));
static double scr_net_default_max(void) { return &scr_emitter_default_max != NULL ? scr_emitter_default_max : 10; }

static bool scr_net_sock_emit_named(ScrNetSocket *s, const char *name, ScrDyn *const *args, size_t argc) {
  ScrDyn *nm = scr_net_dyn_str(name, strlen(name));
  ScrNetLs *l = scr_net_sock_ls_named(s, nm);
  bool ok = true;
  if (l != NULL && l->n > 0) {
    bool had;
    ok = scr_net_sock_emit_args(s, nm, args, argc, &had);
  }
  scr_dyn_release(nm);
  return ok;
}

void scr_net_sock_emit_free(ScrNetSocket *s) { scr_net_sock_emit_named(s, "free", NULL, 0); }

/* readable.resume() raises 'resume' one nextTick later (Node's resume_). */
static ScrNetSocket *scr_net_resume_q = NULL;
static bool scr_net_resume_tick_armed = false;

static void scr_net_resume_tick(void) {
  scr_net_resume_tick_armed = false;
  while (scr_net_resume_q != NULL && !scr_exc_pending()) {
    ScrNetSocket *s = scr_net_resume_q;
    scr_net_resume_q = s->resume_next;
    s->resume_next = NULL;
    s->resume_queued = false;
    scr_net_sock_emit_named(s, "resume", NULL, 0);
    scr_net_sock_release(s);
  }
}

static void scr_net_queue_resume(ScrNetSocket *s) {
  if (s->resume_queued) return;
  s->resume_queued = true;
  scr_net_sock_retain(s);
  ScrNetSocket **pp = &scr_net_resume_q;
  while (*pp) pp = &(*pp)->resume_next;
  *pp = s;
  if (!scr_net_resume_tick_armed) {
    scr_net_resume_tick_armed = true;
    scr_next_tick_raw(&scr_net_resume_tick);
  }
}

/* Whether an Agent put its listeners on the socket: Node's Agent, compiled from its own source, registers them as any
 * program would, so they are in the lists already. */
static bool scr_net_agent_listens(const ScrNetSocket *s) {
  for (size_t i = 0; i < s->nxev; i++) {
    if (strcmp((const char *)s->xev[i].name->data, "free") == 0) return s->xev[i].ls.n > 0;
  }
  return false;
}

/* How many listeners Node itself keeps on a socket for `name` beyond those in the lists, measured on Node 24.15: they
 * count towards the leak warning and listenerCount(). An HTTP client socket has the client's own and its Agent's. */
static size_t scr_net_node_listeners(const ScrNetSocket *s, const char *name) {
  const bool tls = s->tops != NULL, accepted = s->server != NULL;
  const int role = s->role & ~SCR_NET_ROLE_DIALED;
  const bool server = role == SCR_NET_ROLE_HTTP_SERVER;
  const bool answered = role == SCR_NET_ROLE_HTTP_CLIENT_RESPONSE;
  const bool client = role == SCR_NET_ROLE_HTTP_CLIENT || answered;
  const bool pooled = role == SCR_NET_ROLE_HTTP_FREE;
  const bool idle = server && s->native_idle != NULL && s->native_idle(s->native_ctx);
  /* the default Agent's listeners, where the runtime stands in for it */
  const size_t agent = (client || pooled) && !(s->role & SCR_NET_ROLE_DIALED) && !scr_net_agent_listens(s) ? 1 : 0;
  if (strcmp(name, "end") == 0) {
    if (server || client) return 2;
    if (pooled) return 1;
    return tls && !accepted ? 2 : 1;
  }
  if (strcmp(name, "close") == 0) {
    size_t n = server ? (idle ? 1 : 2) : (client ? 1 : 0) + agent;
    if (tls) n += server || client || pooled || accepted ? 2 : 1;
    return n;
  }
  if (strcmp(name, "error") == 0) {
    size_t n = server || client ? 1 : pooled ? agent : 0;
    if (tls && accepted) n++;
    return n;
  }
  if (strcmp(name, "data") == 0) {
    size_t n = server || client || (role == SCR_NET_ROLE_PLAIN && s->native_data != NULL) ? 1 : 0;
    return n + (s->pipe_dst != NULL ? 1 : 0);
  }
  if (strcmp(name, "drain") == 0) return server || client ? 1 : 0;
  /* Node's default Agent carries a timeout option, which adds a listener of its own */
  if (strcmp(name, "timeout") == 0) return server ? 1 : (answered ? 1 : 0) + (client ? 2 : 1) * agent;
  if (strcmp(name, "resume") == 0 || strcmp(name, "pause") == 0) return server ? 1 : 0;
  if (strcmp(name, "free") == 0 || strcmp(name, "agentRemove") == 0) return agent;
  if (strcmp(name, "connect") == 0) return client && s->connecting ? 1 : 0;
  return 0;
}

/* Node's one-time leak warning, after a registration on `ls`. The name is checked again when the list is new. */
static void scr_net_leak_check(ScrNetSocket *s, const ScrNetLs *ls, const char *name, int fixed, bool *warned) {
  const double max = s->max_set ? s->max_listeners : scr_net_default_max();
  if (max <= 0 || (double)(ls->n + 4) <= max) return; /* Node keeps at most four of its own */
  const size_t n = ls->n + scr_net_node_listeners(s, name);
  if (n <= 2) { /* a list that was a single function starts over, as Node's does */
    if (warned != NULL) *warned = false;
    else s->fwarned &= ~(1u << fixed);
  }
  if ((double)n <= max) return;
  if (warned != NULL ? *warned : ((s->fwarned >> fixed) & 1u) != 0) return;
  if (warned != NULL) *warned = true;
  else s->fwarned |= 1u << fixed;
  char msg[512];
  int len = snprintf(msg, sizeof msg,
                     "Possible EventEmitter memory leak detected. %zu %s listeners added to [%s]. "
                     "MaxListeners is %g. Use emitter.setMaxListeners() to increase limit",
                     n, name, s->tops != NULL ? "TLSSocket" : "Socket", max);
  if (len >= (int)sizeof msg) len = (int)sizeof msg - 1;
  scr_proc_warn_defer("MaxListenersExceededWarning", msg, (size_t)len);
}

/* The typed registrations: one add to a fixed list, then the leak check. */
static void scr_net_sock_listen(ScrNetSocket *s, ScrNetLs *ls, int fixed, ScrClosure *cb, void *fn, bool once) {
  scr_net_ls_add(ls, cb, fn, once);
  scr_net_leak_check(s, ls, scr_net_sock_fixed_names[fixed], fixed, NULL);
}

/* After a registration: the order stamp eventNames() reads, and the leak warning for a name outside the fixed lists
 * (a fixed list warned as it took the listener). */
static void scr_net_sock_after_reg(ScrNetSocket *s, const ScrDyn *name) {
  int fi = scr_net_sock_fixed_idx(name);
  if (fi >= 0) {
    if (scr_net_sock_fixed_ls(s, fi)->n == 1) s->evseq[fi] = ++s->evctr;
    return;
  }
  ScrNetXEv *x = scr_net_xev_get(s, name, false);
  if (x == NULL) return;
  if (x->ls.n == 1) x->seq = ++s->evctr;
  scr_net_leak_check(s, &x->ls, (const char *)x->name->data, 0, &x->warned);
}

/* A meta event ('newListener' / 'removeListener') over two arguments, when somebody listens to it. */
static bool scr_net_sock_meta_event(ScrNetSocket *s, const char *meta, ScrDyn *a0, ScrDyn *a1) {
  ScrDyn *nm = scr_net_dyn_str(meta, strlen(meta));
  ScrNetLs *l = scr_net_sock_ls_named(s, nm);
  bool ok = true;
  if (l != NULL && l->n > 0) {
    ScrDyn *args[2] = {a0, a1};
    bool had;
    ok = scr_net_sock_emit_args(s, nm, args, 2, &had);
  }
  scr_dyn_release(nm);
  return ok;
}

/* The Error a write() is refused with, NULL when the stream takes it. */
static ScrError *scr_net_sock_write_refusal(const ScrNetSocket *s) {
  if (s->end_emitted && !s->allow_half) return scr_net_coded_err("EPIPE", "This socket has been ended by the other party");
  if (s->past_end || (!s->destroyed_by_call && s->wr_ending)) return scr_net_coded_err("ERR_STREAM_WRITE_AFTER_END", "write after end");
  if (s->destroyed_by_call || s->emit_close || s->close_emitted) {
    return scr_net_coded_err("ERR_STREAM_DESTROYED", "Cannot call write after a stream was destroyed");
  }
  return NULL;
}

static void scr_net_wcb_apply(ScrDyn *fn, const ScrError *e) {
  ScrDyn *arg = e ? scr_dyn_from_error(e) : scr_dyn_new_null();
  ScrDyn *r = scr_dyn_call(fn, &arg, 1, "callback");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(arg);
}

static void scr_net_wcb_call_dyn(ScrNetSocket *s, ScrClosure *cb, ScrError *e) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  scr_dyn_this_push(s, SCR_DYNH_NET_SOCKET);
  scr_net_wcb_apply(fn, e);
  scr_dyn_this_pop();
  scr_dyn_release(fn);
}

static void scr_net_wcb_tick_run(ScrClosure *clo) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(clo->caps[0]); /* +1 */
  ScrDyn *arg = (ScrDyn *)scr_box_get_ref(clo->caps[1]); /* +1 */
  ScrDyn *r = scr_dyn_call(fn, &arg, 1, "callback");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(fn);
  scr_dyn_release(arg);
}

static void scr_net_wcb_tick(ScrDyn *cb, ScrError *e /*moves*/) {
  ScrClosure *clo = scr_closure_new((void *)scr_net_wcb_tick_run, 2);
  clo->caps[0] = scr_box_new_dyn();
  scr_box_set_ref(clo->caps[0], scr_dyn_retain(cb));
  clo->caps[1] = scr_box_new_dyn();
  scr_box_set_ref(clo->caps[1], scr_dyn_from_error(e));
  scr_error_release(e);
  scr_next_tick(clo);
}

static ScrDyn *scr_net_dynh_sock_invoke(void *h, ScrDyn *self, const char *method,
                                        ScrDyn *const *args, size_t argc, const char *what) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  bool reg = false, once = false, prepend = false;
  if (strcmp(method, "on") == 0 || strcmp(method, "addListener") == 0) reg = true;
  else if (strcmp(method, "once") == 0) { reg = true; once = true; }
  else if (strcmp(method, "prependListener") == 0) { reg = true; prepend = true; }
  else if (strcmp(method, "prependOnceListener") == 0) { reg = true; once = true; prepend = true; }
  if (reg) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (!scr_net_sock_meta_event(s, "newListener", (ScrDyn *)name, (ScrDyn *)cb)) return NULL;
    /* Node: the first 'data' listener of a stream whose flow was never decided starts it, and 'resume' follows a tick later */
    const bool starts_flow = scr_net_dynh_name_is(name, "data") && !s->user_paused && !s->flowing && s->data_ls.n == 0 && !s->pipe_dst && s->readable_ls.n == 0;
    if (scr_net_dynh_name_is(name, "data")) {
      scr_net_sock_on_data(s, scr_dyn_listener_closure_data(cb), (ScrNetDataFn)&scr_dyn_listener_fire_data, once);
    } else if (scr_net_dynh_name_is(name, "end")) {
      scr_net_sock_on_end(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "close")) {
      scr_net_sock_on_close(s, scr_dyn_listener_closure_close(cb), (ScrNetCloseFn)&scr_net_close_thunk_dyn, once);
    } else if (scr_net_dynh_name_is(name, "error")) {
      scr_net_sock_on_error(s, scr_dyn_listener_closure_err(cb), (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (scr_net_dynh_name_is(name, "connect")) {
      scr_net_sock_on_connect(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "timeout")) {
      scr_net_sock_on_timeout(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "readable")) {
      scr_net_sock_on_readable(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "finish")) {
      /* the FIN event: once() takes one, on() keeps every life's */
      scr_net_sock_on_finish_opt(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_tls != NULL && name->kind == SCR_DYN_STR &&
               scr_net_dynh_tls->on(s, name->v.str->data, cb, once)) {
      /* a TLS event name ('secureConnect'), handled by the TLS unit */
    } else if (name->kind == SCR_DYN_STR) {
      /* any other name ('drain', 'lookup', 'ready', a user's own): the generic list. The event itself fires when
       * the runtime raises it or the program emit()s it. */
      ScrNetXEv *x = scr_net_xev_get(s, name, true);
      scr_net_ls_add(&x->ls, scr_dyn_listener_closure0(cb), NULL, once);
    } else {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "listening for '");
      if (name->kind == SCR_DYN_STR) {
        for (size_t i = 0; i < name->v.str->len; i++) scr_jb_putc(&b, name->v.str->data[i]);
      }
      scr_jb_puts(&b, "' on a dynamic Socket is not supported yet");
      scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
      return NULL;
    }
    scr_net_sock_after_reg(s, name);
    if (starts_flow) scr_net_queue_resume(s);
    if (prepend) {
      /* prependListener / prependOnceListener: the registration just made is the LAST entry of its list; it fires first. */
      ScrNetLs *pl = scr_net_sock_ls_named(s, name);
      if (pl != NULL && pl->n > 1) {
        ScrNetL last = pl->ls[pl->n - 1];
        memmove(pl->ls + 1, pl->ls, (pl->n - 1) * sizeof *pl->ls);
        pl->ls[0] = last;
      }
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "removeListener") == 0 || strcmp(method, "off") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    ScrNetLs *l = scr_net_sock_ls_named(s, name);
    if (l == &s->data_ls && l->n > 0) s->flowing = true; /* a 'data' listener made the stream flow; removing it leaves it flowing */
    if (l != NULL && scr_net_ls_remove_dyn(l, cb) && !scr_net_sock_meta_event(s, "removeListener", (ScrDyn *)name, (ScrDyn *)cb)) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "removeAllListeners") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    if (name->kind == SCR_DYN_UNDEF) {
      static const char *const all[] = {"data", "end", "close", "error", "connect", "timeout", "readable", "finish", NULL};
      for (size_t i = 0; all[i]; i++) {
        ScrStr *nm = scr_str_new(all[i], strlen(all[i]));
        ScrDyn *nd = scr_dyn_new_str(nm);
        scr_str_release(nm);
        ScrNetLs *l = scr_net_sock_ls_named(s, nd);
        if (l == &s->data_ls && l->n > 0) s->flowing = true;
        if (l != NULL) scr_net_ls_remove_dyn(l, NULL);
        scr_dyn_release(nd);
      }
      for (size_t i = 0; i < s->nxev; i++) scr_net_ls_remove_dyn(&s->xev[i].ls, NULL);
    } else {
      ScrNetLs *l = scr_net_sock_ls_named(s, name);
      if (l == &s->data_ls && l->n > 0) s->flowing = true;
      if (l != NULL) scr_net_ls_remove_dyn(l, NULL);
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "write") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (chunk->kind != SCR_DYN_STR && chunk->kind != SCR_DYN_BYTES) {
      scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
      return NULL;
    }
    ScrDyn *cb = argc > 1 && args[1]->kind == SCR_DYN_FUNC ? args[1] : NULL;
    /* a write() the stream refuses answers its callback on the next tick */
    ScrError *refused = NULL;
    if (cb != NULL && s->ns_state != SCR_NET_NS_IDLE) refused = scr_net_sock_write_refusal(s);
    if (refused != NULL) scr_net_wcb_tick(cb, refused); /* before the 'error' the write raises */
    if (chunk->kind == SCR_DYN_STR) scr_net_sock_write_str(s, chunk->v.str);
    else scr_net_sock_write_bytes(s, chunk->v.bytes);
    if (refused == NULL && cb != NULL) {
      scr_net_wcb_call = &scr_net_wcb_call_dyn;
      scr_net_sock_await(s, scr_dyn_listener_closure0(cb), true);
    }
    return scr_dyn_new_bool(true); /* backpressure is not modeled (SEMANTICS.md) */
  }
  if (strcmp(method, "end") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = NULL;
    if (chunk->kind == SCR_DYN_FUNC) { /* end(callback) */
      cb = chunk;
      chunk = scr_dyn_undefined();
    } else if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) {
      cb = args[1]; /* end(chunk, callback) */
    }
    /* Node never calls end(cb) on a destroyed stream */
    const bool destroyed = s->destroyed_by_call || s->emit_close || s->close_emitted;
    if (cb != NULL && s->ns_state == SCR_NET_NS_IDLE) scr_net_sock_on_finish(s, scr_dyn_listener_closure0(cb));
    else if (cb != NULL && !destroyed) {
      scr_net_wcb_call = &scr_net_wcb_call_dyn;
      scr_net_sock_await(s, scr_dyn_listener_closure0(cb), false);
    }
    if (chunk->kind == SCR_DYN_STR) scr_net_sock_end_str(s, chunk->v.str);
    else if (chunk->kind == SCR_DYN_BYTES) scr_net_sock_end_bytes(s, chunk->v.bytes);
    else if (chunk->kind == SCR_DYN_UNDEF || argc == 0) scr_net_sock_end(s);
    else {
      scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "pause") == 0) {
    bool was_paused = s->user_paused;
    scr_net_sock_release(scr_net_sock_pause(s)); /* the chaining +1; self answers */
    if (!was_paused && !scr_net_sock_emit_named(s, "pause", NULL, 0)) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "resume") == 0) {
    bool was_flowing = !s->user_paused && (s->flowing || s->data_ls.n > 0 || s->pipe_dst);
    scr_net_sock_release(scr_net_sock_resume(s));
    if (!was_flowing) scr_net_queue_resume(s);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setNoDelay") == 0) {
    /* setNoDelay([enable]) — missing/undefined means true, Node */
    bool enable = argc == 0 || args[0]->kind == SCR_DYN_UNDEF || scr_dyn_truthy(args[0]);
    scr_net_sock_release(scr_net_sock_set_nodelay(s, enable));
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "ref") == 0 || strcmp(method, "unref") == 0) {
    scr_net_sock_release(strcmp(method, "ref") == 0 ? scr_net_sock_ref(s) : scr_net_sock_unref(s));
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setKeepAlive") == 0) {
    /* setKeepAlive([enable], [initialDelay]) — enable defaults false */
    bool enable = argc > 0 && args[0]->kind != SCR_DYN_UNDEF && scr_dyn_truthy(args[0]);
    double ms = argc > 1 && args[1]->kind == SCR_DYN_NUM ? scr_dyn_to_number(args[1]) : 0;
    scr_net_sock_release(scr_net_sock_set_keepalive(s, enable, ms));
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "connect") == 0) {
    ScrNetSocket *r = scr_net_sock_connect_dyn(s, args, (size_t)argc);
    if (r == NULL) return NULL; /* the throw is pending */
    scr_net_sock_release(r);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "destroySoon") == 0) {
    scr_net_sock_destroy_soon(s);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "destroy") == 0) {
    if (argc > 0 && args[0]->kind != SCR_DYN_UNDEF && args[0]->kind != SCR_DYN_NULL) {
      scr_net_sock_destroy_err(s, args[0]);
      return scr_dyn_retain(self);
    }
    scr_net_sock_destroy(s);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setTimeout") == 0) {
    const ScrDyn *ms = argc > 0 ? args[0] : scr_dyn_undefined();
    if (ms->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("msecs", "of type number", ms);
      return NULL;
    }
    scr_net_sock_set_timeout(s, ms->v.num);
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) {
      scr_net_sock_on_timeout(s, scr_dyn_listener_closure0(args[1]), true);
    } else if (argc > 1 && args[1]->kind != SCR_DYN_UNDEF) {
      scr_dyn_check_listener(args[1], "callback");
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "setEncoding") == 0) {
    const ScrDyn *enc = argc > 0 ? args[0] : scr_dyn_undefined();
    if (enc->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("encoding", "of type string", enc);
      return NULL;
    }
    scr_net_sock_set_encoding(s, enc->v.str);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "pipe") == 0) {
    const ScrDyn *dst = argc > 0 ? args[0] : scr_dyn_undefined();
    if (dst->kind == SCR_DYN_HANDLE && dst->v.handle.tag == SCR_DYNH_NET_SOCKET) {
      scr_net_sock_pipe(s, (ScrNetSocket *)dst->v.handle.ptr);
      {
        ScrDyn *pa[1] = {self};
        if (!scr_net_sock_emit_named((ScrNetSocket *)dst->v.handle.ptr, "pipe", pa, 1)) return NULL;
      }
      return scr_dyn_retain((ScrDyn *)dst);
    }
    if (dst->kind == SCR_DYN_HANDLE) {
      /* Cross-unit destinations (a ServerResponse) accept the source
       * through their pipe_from hook — this unit cannot name theirs. */
      const ScrDynHandleOps *dops = scr_dyn_handle_ops_of(dst);
      if (dops->pipe_from && dops->pipe_from(dst->v.handle.ptr, self)) {
        return scr_dyn_retain((ScrDyn *)dst);
      }
    }
    scr_net_dynh_unsupported("pipe", "only Socket and ServerResponse destinations are modeled");
    return NULL;
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *str = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(str);
    scr_str_release(str);
    return d;
  }
  if (strcmp(method, "address") == 0) {
    /* socket.address(): { address, family, port } of the LOCAL end; {} without a connected handle */
    ScrDyn *o = scr_dyn_new_obj();
    char ip[INET6_ADDRSTRLEN];
    int port = 0, fam = 0;
    if (scr_net_sock_local(s, ip, sizeof ip, &port, &fam)) {
      scr_dyn_obj_set(o, "address", 7, scr_net_dyn_str(ip, strlen(ip)));
      scr_dyn_obj_set(o, "family", 6, scr_net_dyn_str(fam == 6 ? "IPv6" : "IPv4", 4));
      scr_dyn_obj_set(o, "port", 4, scr_dyn_new_num((double)port));
    }
    return o;
  }
  if (strcmp(method, "cork") == 0) {
    s->cork_n++;
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "uncork") == 0) {
    if (s->cork_n > 0 && --s->cork_n == 0) {
      scr_net_sock_update_write(s);
      scr_net_sock_flush(s);
    }
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "read") == 0) {
    double n = argc > 0 && args[0]->kind == SCR_DYN_NUM ? args[0]->v.num : 0;
    ScrBytes *b = scr_net_sock_read_bytes(s, n);
    if (b == NULL) return scr_dyn_new_null();
    ScrDyn *d;
    if (s->enc_utf8) {
      ScrStr *str = scr_str_new((const char *)b->data, b->len);
      d = scr_dyn_new_str(str);
      scr_str_release(str);
    } else {
      d = scr_dyn_new_bytes_ref(b);
    }
    scr_bytes_release(b);
    return d;
  }
  if (strcmp(method, "unpipe") == 0) {
    const ScrDyn *dst = argc > 0 ? args[0] : scr_dyn_undefined();
    if (s->pipe_dst != NULL &&
        (dst->kind == SCR_DYN_UNDEF || (dst->kind == SCR_DYN_HANDLE && dst->v.handle.tag == SCR_DYNH_NET_SOCKET &&
                                        dst->v.handle.ptr == (void *)s->pipe_dst))) {
      ScrNetSocket *d = s->pipe_dst;
      s->pipe_dst = NULL;
      ScrDyn *pa[1] = {self};
      /* Node's unpipe: the last pipe gone pauses the source, then the destination hears 'unpipe' */
      bool was_paused = s->user_paused;
      scr_net_sock_release(scr_net_sock_pause(s));
      bool ok = (was_paused || scr_net_sock_emit_named(s, "pause", NULL, 0)) && scr_net_sock_emit_named(d, "unpipe", pa, 1);
      scr_net_sock_release(d);
      if (!ok) return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "isPaused") == 0) return scr_dyn_new_bool(s->user_paused);
  if (strcmp(method, "setDefaultEncoding") == 0) return scr_dyn_retain(self); /* writes are bytes/utf8 here */
  if (strcmp(method, "push") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    if (chunk->kind == SCR_DYN_NULL) return scr_dyn_new_bool(scr_net_sock_push(s, NULL));
    bool owned;
    ScrBytes *b = scr_net_emit_bytes_arg(chunk, &owned);
    if (b == NULL) {
      scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
      return NULL;
    }
    bool more = scr_net_sock_push(s, b);
    if (owned) scr_bytes_release(b);
    return scr_dyn_new_bool(more);
  }
  if (strcmp(method, "unshift") == 0) {
    const ScrDyn *chunk = argc > 0 ? args[0] : scr_dyn_undefined();
    bool owned;
    ScrBytes *b = scr_net_emit_bytes_arg(chunk, &owned);
    if (b == NULL) {
      scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", chunk);
      return NULL;
    }
    scr_net_sock_unshift_bytes(s, b);
    if (owned) scr_bytes_release(b);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "emit") == 0) {
    if (argc == 0) {
      /* emit() with no name: the event is "undefined" and nobody listens to it */
      return scr_dyn_new_bool(false);
    }
    bool had = false;
    if (!scr_net_sock_emit_args(s, args[0], argc > 1 ? args + 1 : NULL, argc - 1, &had)) return NULL;
    return scr_dyn_new_bool(had);
  }
  if (strcmp(method, "listenerCount") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    ScrNetLs *l = scr_net_sock_ls_named(s, name);
    /* Node's own listeners count too, unless a particular function is asked about */
    const size_t own = name->kind == SCR_DYN_STR ? scr_net_node_listeners(s, (const char *)name->v.str->data) : 0;
    const bool any = argc < 2 || args[1]->kind == SCR_DYN_UNDEF;
    if (l == NULL) return scr_dyn_new_num(any ? (double)own : 0);
    if (argc > 1 && args[1]->kind != SCR_DYN_UNDEF) {
      size_t c = 0;
      for (size_t i = 0; i < l->n; i++) {
        if (!scr_dyn_listener_is(l->ls[i].cb)) continue;
        ScrDyn *have = scr_dyn_listener_fn(l->ls[i].cb);
        if (scr_dyn_strict_eq(have, args[1])) c++;
        scr_dyn_release(have);
      }
      return scr_dyn_new_num((double)c);
    }
    return scr_dyn_new_num((double)(l->n + own));
  }
  if (strcmp(method, "listeners") == 0 || strcmp(method, "rawListeners") == 0) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    ScrNetLs *l = scr_net_sock_ls_named(s, name);
    if (scr_net_dynh_name_is(name, "end")) {
      scr_net_dynh_unsupported(method, "'end' holds Node's internal onReadableStreamEnd listener, which has no function value here");
      return NULL;
    }
    ScrDyn *arr = scr_dyn_new_arr();
    for (size_t i = 0; l != NULL && i < l->n; i++) {
      if (!scr_dyn_listener_is(l->ls[i].cb)) {
        scr_dyn_release(arr);
        scr_net_dynh_unsupported(method, "a listener registered by statically typed code has no function value here");
        return NULL;
      }
      if (method[0] == 'r' && l->ls[i].once) {
        scr_dyn_release(arr);
        scr_net_dynh_unsupported(method, "a once() wrapper function has no value here");
        return NULL;
      }
      scr_dyn_arr_push(arr, scr_dyn_listener_fn(l->ls[i].cb));
    }
    return arr;
  }
  if (strcmp(method, "eventNames") == 0) {
    /* Node's key order: the names its stream constructors seed first (a fixed order), then the rest as registered.
     * 'end' is always present (the socket's own onReadableStreamEnd). */
    static const char *const seeded[] = {"close", "error", "prefinish", "finish", "drain", "data", "end", "readable"};
    ScrDyn *arr = scr_dyn_new_arr();
    for (size_t k = 0; k < 8; k++) {
      ScrDyn *nm = scr_net_dyn_str(seeded[k], strlen(seeded[k]));
      ScrNetLs *l = scr_net_sock_ls_named(s, nm);
      if ((l != NULL && l->n > 0) || k == 6) scr_dyn_arr_push(arr, nm);
      else scr_dyn_release(nm);
    }
    long last = 0;
    for (;;) {
      long best = 0;
      int bi = -2;
      size_t bx = 0;
      for (int i = 0; i < 8; i++) {
        bool seeded_name = i == 0 || i == 1 || i == 2 || i == 3 || i == 6 || i == 7; /* data end close error readable finish */
        if (!seeded_name && scr_net_sock_fixed_ls(s, i)->n > 0 && s->evseq[i] > last && (bi == -2 || s->evseq[i] < best)) {
          best = s->evseq[i];
          bi = i;
        }
      }
      for (size_t i = 0; i < s->nxev; i++) {
        const char *xn = (const char *)s->xev[i].name->data;
        if (strcmp(xn, "prefinish") == 0 || strcmp(xn, "drain") == 0) continue;
        if (s->xev[i].ls.n > 0 && s->xev[i].seq > last && (bi == -2 || s->xev[i].seq < best)) {
          best = s->xev[i].seq;
          bi = -1;
          bx = i;
        }
      }
      if (bi == -2) break;
      if (bi >= 0) scr_dyn_arr_push(arr, scr_net_dyn_str(scr_net_sock_fixed_names[bi], strlen(scr_net_sock_fixed_names[bi])));
      else scr_dyn_arr_push(arr, scr_net_dyn_str((const char *)s->xev[bx].name->data, s->xev[bx].name->len));
      last = best;
    }
    return arr;
  }
  if (strcmp(method, "getMaxListeners") == 0) return scr_dyn_new_num(s->max_set ? s->max_listeners : scr_net_default_max());
  if (strcmp(method, "setMaxListeners") == 0) {
    const ScrDyn *v = argc > 0 ? args[0] : scr_dyn_undefined();
    if (v->kind != SCR_DYN_NUM || v->v.num < 0 || v->v.num != v->v.num) {
      scr_dyn_arg_type_fail("n", "of type number", v);
      return NULL;
    }
    s->max_set = true;
    s->max_listeners = v->v.num;
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "resetAndDestroy") == 0) {
    if (s->fd >= 0 && scr_net_sock_encrypted(s)) {
      /* Node: a TLS wrap is no TCP handle to reset */
      static const char msg[] = "This handle type cannot be sent";
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_HANDLE_TYPE");
      return NULL;
    }
    if (s->fd >= 0) {
      /* an RST, not a FIN: SO_LINGER 0 then close */
      struct linger lg = {1, 0};
      setsockopt(s->fd, SOL_SOCKET, SO_LINGER, (const char *)&lg, sizeof lg);
      scr_net_sock_destroy(s);
    } else {
      scr_net_sock_destroy_err(s, NULL); /* no handle: Node destroys it with ERR_SOCKET_CLOSED */
    }
    return scr_dyn_retain(self);
  }
  if (scr_net_dynh_tls != NULL) {
    ScrDyn *out = NULL;
    if (scr_net_dynh_tls->invoke(s, method, args, argc, &out)) return out;
  }
  {
    char msg[160];
    int n = snprintf(msg, sizeof msg, "%s is not a function", what);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  }
  return NULL;
}

static bool scr_net_name_in(const char *key, const char *const *list, size_t n) {
  for (size_t i = 0; i < n; i++) {
    if (strcmp(key, list[i]) == 0) return true;
  }
  return false;
}
#define SCR_NET_NAME_IN(key, list) scr_net_name_in(key, list, sizeof list / sizeof *list)

/* The methods a socket hands out as values; the TLS ones only on a TLS socket. */
static const char *const scr_net_sock_methods[] = {
    "on", "addListener", "once", "off", "removeListener", "removeAllListeners", "prependListener", "prependOnceListener",
    "emit", "listenerCount", "listeners", "rawListeners", "eventNames", "setMaxListeners", "getMaxListeners", "write",
    "end", "destroy", "destroySoon", "pause", "resume", "isPaused", "read", "unshift", "setEncoding", "pipe", "unpipe",
    "push", "cork", "uncork", "setDefaultEncoding", "setNoDelay", "setKeepAlive", "setTimeout", "ref", "unref", "connect",
    "address", "resetAndDestroy"};
static const char *const scr_net_tls_methods[] = {"getPeerCertificate", "isSessionReused", "getSession", "getCipher", "getProtocol"};
/* Members Node's Socket has that no value here stands for: a read refuses rather than answer undefined. */
static const char *const scr_net_sock_unmodeled[] = {
    "wrap", "_write", "_writev", "_read", "_final", "_destroy", "_undestroy", "_reset", "_getpeername",
    "_getsockname", "_onTimeout", "_unrefTimer", "_writeGeneric", "_bytesDispatched", "_handle", "_server", "server",
    "_parent", "_host", "_hadError", "_sockname", "_pendingData", "_pendingEncoding", "_events", "_eventsCount",
    "_maxListeners", "constructor", "iterator", "compose", "drop", "filter", "flatMap", "map", "take", "every",
    "forEach", "reduce", "toArray", "some", "find", "writableBuffer", "readableBuffer", "setTypeOfService",
    "getTypeOfService"};
static const char *const scr_net_tls_unmodeled[] = {
    "getCertificate", "getTLSTicket", "getEphemeralKeyInfo", "getFinished",
    "getPeerFinished", "getSharedSigalgs", "getPeerX509Certificate", "getX509Certificate", "exportKeyingMaterial",
    "renegotiate", "setMaxSendFragment", "enableTrace", "disableRenegotiation", "setServername", "setSession",
    "_tlsOptions", "_secureEstablished", "_securePending", "_newSessionPending", "_controlReleased",
    "secureConnecting", "_SNICallback", "servername", "alpnProtocol", "ssl", "_requestCert", "_rejectUnauthorized"};
/* The state a socket answers itself: a write to one stays refused, as the modeled field would not move. */
static const char *const scr_net_sock_state[] = {
    "destroyed", "writable", "readable", "remoteAddress", "remotePort", "remoteFamily", "localAddress", "localPort",
    "localFamily", "encrypted", "authorized", "authorizationError", "bytesWritten", "bytesRead", "connecting",
    "pending", "timeout", "readyState", "bufferSize", "writableLength", "readableLength", "closed", "errored",
    "allowHalfOpen", "readableFlowing", "readableEnded", "writableEnded", "writableFinished", "writableNeedDrain",
    "readableAborted", "readableDidRead", "readableEncoding", "readableObjectMode", "writableObjectMode",
    "writableCorked", "autoSelectFamilyAttemptedAddresses", "writableHighWaterMark", "readableHighWaterMark",
    "_readableState", "_writableState"};

static ScrDyn *scr_net_dynh_sock_get(void *h, const char *key, size_t key_len);

/* socket._readableState / _writableState: the fields that name something the runtime keeps. */
static ScrDyn *scr_net_sock_state_read(void *h, bool writable, const char *key) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_net_sock_destroyed(s));
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(s->close_emitted);
  if (strcmp(key, "objectMode") == 0) return scr_dyn_new_bool(false);
  if (strcmp(key, "constructed") == 0) return scr_dyn_new_bool(true);
  if (strcmp(key, "errorEmitted") == 0) return scr_dyn_new_bool(s->error_emitted);
  if (strcmp(key, "highWaterMark") == 0) return scr_net_dynh_sock_get(h, "writableHighWaterMark", 21);
  if (writable) {
    if (strcmp(key, "length") == 0) return scr_dyn_new_num((double)(s->wlen - s->whead));
    if (strcmp(key, "ended") == 0 || strcmp(key, "ending") == 0) return scr_dyn_new_bool(s->wr_ending);
    if (strcmp(key, "finished") == 0) return scr_dyn_new_bool(s->finished || (s->close_emitted && s->wr_done));
    if (strcmp(key, "needDrain") == 0) return scr_dyn_new_bool(false); /* write() never reports backpressure here */
    if (strcmp(key, "corked") == 0) return scr_dyn_new_num((double)s->cork_n);
    return NULL;
  }
  if (strcmp(key, "length") == 0) return scr_dyn_new_num((double)(s->rlen - s->rhead));
  if (strcmp(key, "ended") == 0) return scr_dyn_new_bool(s->rd_eof);
  if (strcmp(key, "endEmitted") == 0) return scr_dyn_new_bool(s->end_emitted);
  if (strcmp(key, "flowing") == 0) return scr_net_dynh_sock_get(h, "readableFlowing", 15);
  return NULL;
}
static void scr_net_sock_state_release(void *h) { scr_net_sock_release((ScrNetSocket *)h); }

static ScrDyn *scr_net_dynh_sock_get(void *h, const char *key, size_t key_len) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  (void)key_len;
  if (s->sym_bag != NULL) { /* a property the program assigned: it wins over the class */
    ScrDyn *own = scr_dyn_obj_get(s->sym_bag, key, key_len);
    if (own != NULL) return scr_dyn_retain(own);
  }
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_net_sock_destroyed(s));
  if (strcmp(key, "writable") == 0) return scr_dyn_new_bool(scr_net_sock_writable(s));
  if (strcmp(key, "remoteAddress") == 0) {
    ScrStr *a = scr_net_sock_remote_address(s);
    if (!a) return NULL; /* the undefined arm, the static lane's split */
    ScrDyn *d = scr_dyn_new_str(a);
    scr_str_release(a);
    return d;
  }
  if (strcmp(key, "remotePort") == 0) return scr_net_sock_peer_fill(s) ? scr_dyn_new_num((double)s->rport) : NULL;
  if (strcmp(key, "remoteFamily") == 0) {
    if (!scr_net_sock_peer_fill(s)) return NULL;
    return scr_net_dyn_str(s->rfam == 6 ? "IPv6" : "IPv4", 4);
  }
  if (strcmp(key, "localAddress") == 0 || strcmp(key, "localPort") == 0 || strcmp(key, "localFamily") == 0) {
    char ip[INET6_ADDRSTRLEN];
    int port = 0, fam = 0;
    if (!scr_net_sock_local(s, ip, sizeof ip, &port, &fam)) return NULL;
    if (strcmp(key, "localAddress") == 0) return scr_net_dyn_str(ip, strlen(ip));
    if (strcmp(key, "localPort") == 0) return scr_dyn_new_num((double)port);
    return scr_net_dyn_str(fam == 6 ? "IPv6" : "IPv4", 4);
  }
  if (strcmp(key, "encrypted") == 0) {
    /* Node types `encrypted: true` on TLSSocket only; plain sockets read
     * undefined — the static lane's false→undefined mapping. */
    return scr_net_sock_encrypted(s) ? scr_dyn_new_bool(true) : NULL;
  }
  if (strcmp(key, "bytesWritten") == 0) return scr_dyn_new_num(scr_net_sock_bytes_written(s));
  if (strcmp(key, "bytesRead") == 0) return scr_dyn_new_num((double)s->bytes_read);
  if (strcmp(key, "readable") == 0) return scr_dyn_new_bool(scr_net_sock_readable(s));
  /* socket.connecting: true while the dial is in flight (Node's own flag). socket.pending: no handle yet, or connecting. socket.timeout: the idle
   * timeout in ms once set, undefined otherwise. */
  if (strcmp(key, "connecting") == 0) return scr_dyn_new_bool(s->connecting);
  if (strcmp(key, "pending") == 0) return scr_dyn_new_bool(s->fd < 0 || s->connecting);
  if (strcmp(key, "timeout") == 0) return s->timeout_ms > 0 ? scr_dyn_new_num(s->timeout_ms) : NULL;
  if (strcmp(key, "readyState") == 0) {
    bool dialing = s->connecting || (s->fd < 0 && (s->dial_deferred || s->lookup_wait) && !s->close_emitted);
    bool r = scr_net_sock_readable(s), w = scr_net_sock_writable(s);
    const char *v = dialing ? "opening" : r && w ? "open" : r ? "readOnly" : w ? "writeOnly" : "closed";
    return scr_net_dyn_str(v, strlen(v));
  }
  /* bufferSize is writableLength while a handle exists (Node's deprecated alias), undefined before and after */
  if (strcmp(key, "bufferSize") == 0) {
    bool handle = scr_net_sock_has_handle(s);
    return handle ? scr_dyn_new_num((double)(s->wlen - s->whead)) : NULL;
  }
  if (strcmp(key, "writableLength") == 0) return scr_dyn_new_num((double)(s->wlen - s->whead));
  if (strcmp(key, "readableLength") == 0) return scr_dyn_new_num((double)(s->rlen - s->rhead));
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(s->close_emitted);
  if (strcmp(key, "errored") == 0) {
    if (s->errored_dyn) return scr_dyn_retain(s->errored_dyn);
    ScrError *e = s->errored_obj ? scr_error_retain(s->errored_obj) : NULL;
    if (e == NULL && s->errored_msg != NULL) e = scr_error_new(SCR_ERR_ERROR, s->errored_msg);
    if (e == NULL) return scr_dyn_new_null();
    s->errored_dyn = scr_dyn_from_error(e);
    scr_error_release(e);
    return scr_dyn_retain(s->errored_dyn);
  }
  if (strcmp(key, "allowHalfOpen") == 0) return scr_dyn_new_bool(s->allow_half);
  if (strcmp(key, "readableFlowing") == 0) {
    if (s->user_paused || s->readable_ls.n > 0) return scr_dyn_new_bool(false); /* a 'readable' listener turns flow off */
    if (s->flowing || s->data_ls.n > 0 || s->pipe_dst) return scr_dyn_new_bool(true);
    return scr_dyn_new_null();
  }
  if (strcmp(key, "readableEnded") == 0) return scr_dyn_new_bool(s->end_emitted);
  if (strcmp(key, "writableEnded") == 0) return scr_dyn_new_bool(s->wr_ending);
  if (strcmp(key, "writableFinished") == 0) return scr_dyn_new_bool(s->finished || (s->close_emitted && s->wr_done));
  if (strcmp(key, "writableNeedDrain") == 0) return scr_dyn_new_bool(false); /* write() never reports backpressure here */
  if (strcmp(key, "readableAborted") == 0) return scr_dyn_new_bool((scr_net_sock_destroyed(s) || s->errored_msg != NULL) && !s->end_emitted);
  if (strcmp(key, "readableDidRead") == 0) return scr_dyn_new_bool(s->did_read);
  if (strcmp(key, "readableEncoding") == 0) return s->enc_utf8 ? scr_net_dyn_str("utf8", 4) : scr_dyn_new_null();
  if (strcmp(key, "readableObjectMode") == 0 || strcmp(key, "writableObjectMode") == 0) return scr_dyn_new_bool(false);
  if (strcmp(key, "writableCorked") == 0) return scr_dyn_new_num((double)s->cork_n);
  if (strcmp(key, "autoSelectFamilyAttemptedAddresses") == 0) {
    /* set only by Node's multi-address (happy eyeballs) dial: one "ip:port" per attempt made so far */
    if (s->dial_n < 2 || s->dial_i == 0) return NULL;
    ScrDyn *arr = scr_dyn_new_arr();
    for (size_t i = 0; i < s->dial_i && i < s->dial_n; i++) {
      char buf[160];
      int n = snprintf(buf, sizeof buf, "%s:%d", s->dial_ips[i]->data, s->peer_port);
      scr_dyn_arr_push(arr, scr_net_dyn_str(buf, (size_t)n));
    }
    return arr;
  }
  if (strcmp(key, "writableHighWaterMark") == 0 || strcmp(key, "readableHighWaterMark") == 0) {
    /* The default stream highWaterMark of a Socket, a constant here (backpressure is not modeled; SEMANTICS.md). MEASURED on the
     * CI oracle, Node v24.15.0: 65536 on Linux and 16384 on Windows (CI 42628729371, row 25010: every stage line of the Windows
     * lane reads 16384 on both marks). */
#ifdef _WIN32
    return scr_dyn_new_num(16384);
#else
    return scr_dyn_new_num(65536);
#endif
  }
  if (scr_net_dynh_tls != NULL) {
    ScrDyn *out = NULL;
    if (scr_net_dynh_tls->get(s, key, &out)) return out;
  }
  if (strcmp(key, "_readableState") == 0 || strcmp(key, "_writableState") == 0) {
    return scr_dyn_state_view(scr_net_sock_retain(s), &scr_net_sock_state_release, &scr_net_sock_state_read, key[1] == 'w');
  }
  if (SCR_NET_NAME_IN(key, scr_net_sock_methods)) return scr_dyn_method_value(key);
  const bool tls = scr_net_sock_encrypted(s);
  if (tls && SCR_NET_NAME_IN(key, scr_net_tls_methods)) return scr_dyn_method_value(key);
  if (SCR_NET_NAME_IN(key, scr_net_sock_unmodeled) || (tls && SCR_NET_NAME_IN(key, scr_net_tls_unmodeled))) {
    char msg[160];
    int n = snprintf(msg, sizeof msg, "reading '%s' on a dynamic Socket is not supported yet", key);
    scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
  }
  return NULL;
}

/* A property of the program's own is stored on the socket. A name the socket itself answers, or one of its methods, stays
 * refused: storing it would be silently shadowed by the builtin. */
static bool scr_net_dynh_sock_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  /* 'emit' and the stream hooks are called by the runtime itself: an assigned one would never run. */
  static const char *const internal[] = {"emit", "push", "_read", "_write", "_writev", "_destroy", "_final"};
  if (key_len == 8 && (memcmp(key, "readable", 8) == 0 || memcmp(key, "writable", 8) == 0)) {
    scr_net_sock_set_side(s, key[0] == 'w' ? 2 : 1, scr_dyn_truthy(value));
    return true;
  }
  if (SCR_NET_NAME_IN(key, scr_net_sock_state) || SCR_NET_NAME_IN(key, internal)) return false;
  if (s->sym_bag == NULL) s->sym_bag = scr_dyn_new_obj();
  scr_dyn_obj_set(s->sym_bag, key, key_len, scr_dyn_retain((ScrDyn *)value));
  return true;
}

static bool scr_net_dynh_sock_has(void *h, const char *key, size_t key_len) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  if (s->sym_bag != NULL && scr_dyn_obj_get(s->sym_bag, key, key_len) != NULL) return true;
  const bool tls = scr_net_sock_encrypted(s);
  if (SCR_NET_NAME_IN(key, scr_net_sock_methods) || SCR_NET_NAME_IN(key, scr_net_sock_unmodeled)) return true;
  if (tls && (SCR_NET_NAME_IN(key, scr_net_tls_methods) || SCR_NET_NAME_IN(key, scr_net_tls_unmodeled))) return true;
  if (!tls && (strcmp(key, "encrypted") == 0 || strncmp(key, "authoriz", 8) == 0)) return false;
  return SCR_NET_NAME_IN(key, scr_net_sock_state);
}

/* A call by name runs the program's own property when it assigned one. */
static ScrDyn *scr_net_dynh_sock_call(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                      const char *what) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  if (s->sym_bag != NULL) {
    ScrDyn *own = scr_dyn_obj_get(s->sym_bag, method, strlen(method));
    if (own != NULL) {
      ScrDyn *fn = scr_dyn_retain(own);
      scr_dyn_this_push_dyn(self);
      ScrDyn *r = scr_dyn_call(fn, args, argc, what);
      scr_dyn_this_pop();
      scr_dyn_release(fn);
      return r;
    }
  }
  return scr_net_dynh_sock_invoke(h, self, method, args, argc, what);
}

static ScrDyn *scr_net_dynh_sock_sym_bag(void *h, bool create) {
  ScrNetSocket *s = (ScrNetSocket *)h;
  if (s->sym_bag == NULL && create) s->sym_bag = scr_dyn_new_obj();
  return s->sym_bag;
}

static bool scr_net_dynh_sock_cyc(void *h) {
  (void)h;
  return true;
}

static const ScrDynHandleOps scr_net_dynh_sock_ops = {
  .cls = "Socket",
  .retain = &scr_net_sock_retain_v,
  .release = &scr_net_sock_release_v,
  .invoke = &scr_net_dynh_sock_call,
  .get = &scr_net_dynh_sock_get,
  .set = &scr_net_dynh_sock_set,
  .pipe_from = NULL,
  .own_props = NULL,
  .sym_bag = &scr_net_dynh_sock_sym_bag,
  .builtin = &scr_net_dynh_sock_invoke,
  .has = &scr_net_dynh_sock_has,
  .iterate = NULL, /* iterate: a socket is not iterable */
  .cyc = &scr_net_dynh_sock_cyc,
};

/* ── checked-dynamic handle dispatch (SCR_DYNH_NET_SERVER ops) ─────────
 * The server half: `let server; server = createServer(...)` puts the
 * handle into a dyn binding, and every listener body's `this` answers
 * the emitting server (the ambient receiver) — both dispatch here.
 * Members ride the same entry points the static lowerings use. HTTP
 * server events ('request') route through the hook scr_http.c registers
 * at its dyn install — this unit cannot name http entry points without
 * breaking the link gate. */

static bool (*scr_net_dynh_http_on)(ScrNetServer *s, const char *event, const ScrDyn *cb,
                                    bool once);
void scr_net_set_dynh_http_on(bool (*fn)(ScrNetServer *, const char *, const ScrDyn *, bool)) {
  scr_net_dynh_http_on = fn;
}

static ScrNetLs *(*scr_net_dynh_http_ls)(ScrNetServer *s, const char *event);
void scr_net_set_dynh_http_ls(ScrNetLs *(*fn)(ScrNetServer *, const char *)) { scr_net_dynh_http_ls = fn; }

static bool scr_net_ls_remove_dyn(ScrNetLs *l, const ScrDyn *fn);
static bool scr_net_dynh_name_is(const ScrDyn *name, const char *lit);

/* The listener list of a server for `name`; NULL when nothing can be registered under it. */
static ScrNetLs *scr_net_dynh_srv_ls(ScrNetServer *s, const ScrDyn *name) {
  if (name->kind != SCR_DYN_STR) return NULL;
  if (scr_net_dynh_name_is(name, "listening")) return &s->listening_cbs;
  if (scr_net_dynh_name_is(name, "close")) return &s->close_ls;
  if (scr_net_dynh_name_is(name, "error")) return &s->err_ls;
  if (scr_net_dynh_name_is(name, "connection") || (s->defer_conn && scr_net_dynh_name_is(name, "secureConnection"))) return &s->conn_ls;
  return scr_net_dynh_http_ls ? scr_net_dynh_http_ls(s, name->v.str->data) : NULL;
}

static void scr_net_dynh_srv_unsupported(const char *member, const char *why) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "'Server.prototype.%s' on a dynamic value is not supported yet%s%s",
                   member, why ? " — " : "", why ? why : "");
  scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
}

/* The 'connection' fire for a dyn listener: box the socket by reference
 * and call through the checked-dynamic machinery (the ScrNetConnFn ABI —
 * sock arrives +1 and the adapter owns it, like the static adapters). */
static void scr_net_dynh_fire_conn(ScrClosure *cb, ScrNetSocket *sock /* +1 */) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dsock = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
  ScrDyn *args[1] = { dsock };
  ScrDyn *r = scr_dyn_call(fn, args, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dsock);
  scr_dyn_release(fn);
  scr_net_sock_release(sock);
}

/* server.address() — Node's { address, family, port } object, null while
 * not listening (never bound, or already closed). */
static ScrDyn *scr_net_dynh_srv_address(ScrNetServer *s) {
  if (!s->listening || s->fd < 0) return scr_dyn_new_null();
  ScrDyn *o = scr_dyn_new_obj();
  {
    ScrStr *a = s->bound_host ? scr_str_retain(s->bound_host)
                              : scr_str_new(s->bound_v6 ? "::" : "0.0.0.0", s->bound_v6 ? 2 : 7);
    scr_dyn_obj_set(o, "address", 7, scr_dyn_new_str(a));
    scr_str_release(a);
  }
  {
    const char *fam = s->bound_v6 ? "IPv6" : "IPv4";
    ScrStr *f = scr_str_new(fam, 4);
    scr_dyn_obj_set(o, "family", 6, scr_dyn_new_str(f));
    scr_str_release(f);
  }
  scr_dyn_obj_set(o, "port", 4, scr_dyn_new_num((double)s->port));
  return o;
}

static ScrDyn *scr_net_dynh_srv_invoke(void *h, ScrDyn *self, const char *method,
                                       ScrDyn *const *args, size_t argc, const char *what) {
  ScrNetServer *s = (ScrNetServer *)h;
  bool reg = false, once = false;
  if (strcmp(method, "on") == 0 || strcmp(method, "addListener") == 0) reg = true;
  else if (strcmp(method, "once") == 0) { reg = true; once = true; }
  if (reg) {
    const ScrDyn *name = argc > 0 ? args[0] : scr_dyn_undefined();
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    if (scr_net_dynh_name_is(name, "listening")) {
      scr_net_server_on_listening(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "close")) {
      scr_net_server_on_close(s, scr_dyn_listener_closure0(cb), once);
    } else if (scr_net_dynh_name_is(name, "error")) {
      scr_net_server_on_error(s, scr_dyn_listener_closure_err(cb),
                              (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (scr_net_dynh_name_is(name, "connection")) {
      scr_net_server_on_connection(s, scr_dyn_listener_closure_fn(cb, (void *)&scr_net_dynh_fire_conn),
                                   (ScrNetConnFn)&scr_net_dynh_fire_conn, once);
    } else if (scr_net_dynh_name_is(name, "secureConnection") && s->defer_conn) {
      /* a TLS server's 'connection' list IS post-handshake (deferred) —
       * exactly Node's secureConnection timing; on a plain server the
       * name falls through to the fence below */
      scr_net_server_on_connection(s, scr_dyn_listener_closure_fn(cb, (void *)&scr_net_dynh_fire_conn),
                                   (ScrNetConnFn)&scr_net_dynh_fire_conn, once);
    } else if (name->kind == SCR_DYN_STR && scr_net_dynh_http_on &&
               scr_net_dynh_http_on(s, name->v.str->data, cb, once)) {
      /* the http layer accepted the event ('request') */
    } else {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "listening for '");
      if (name->kind == SCR_DYN_STR) {
        for (size_t i = 0; i < name->v.str->len; i++) scr_jb_putc(&b, name->v.str->data[i]);
      }
      scr_jb_puts(&b, "' on a dynamic Server is not supported yet");
      scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "removeListener") == 0 || strcmp(method, "off") == 0) {
    const ScrDyn *cb = argc > 1 ? args[1] : scr_dyn_undefined();
    scr_dyn_check_listener(cb, "listener");
    if (scr_exc_pending()) return NULL;
    ScrNetLs *l = scr_net_dynh_srv_ls(s, argc > 0 ? args[0] : scr_dyn_undefined());
    if (l != NULL) scr_net_ls_remove_dyn(l, cb);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "removeAllListeners") == 0 && argc > 0) {
    ScrNetLs *l = scr_net_dynh_srv_ls(s, args[0]);
    if (l != NULL) scr_net_ls_remove_dyn(l, NULL);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "listenerCount") == 0 && argc == 1) {
    ScrNetLs *l = scr_net_dynh_srv_ls(s, args[0]);
    return scr_dyn_new_num(l != NULL ? (double)l->n : 0);
  }
  if (strcmp(method, "listen") == 0) {
    if (argc == 4) {
      scr_net_listen_node(s, args[0], args[1], args[2], args[3]);
      return scr_exc_pending() ? NULL : scr_dyn_retain(self);
    }
    /* listen([port][, host][, cb]) — the static lowering's shapes over
     * dyn arguments; the options-object form fences loudly. */
    double port = 0;
    ScrStr *host = NULL;
    const ScrDyn *cb = NULL;
    size_t i = 0;
    if (i < argc && args[i]->kind == SCR_DYN_NUM) { port = args[i]->v.num; i++; }
    else if (i < argc && args[i]->kind == SCR_DYN_STR && args[i]->v.str->len > 0 &&
             args[i]->v.str->data[0] >= '0' && args[i]->v.str->data[0] <= '9') {
      /* Node coerces a numeric port string */
      port = strtod(args[i]->v.str->data, NULL);
      i++;
    } else if (i < argc && args[i]->kind == SCR_DYN_OBJ) {
      scr_net_dynh_srv_unsupported("listen", "the options-object form on a dynamic value is not modeled (use listen(port[, host][, cb]))");
      return NULL;
    }
    if (i < argc && args[i]->kind == SCR_DYN_STR) { host = args[i]->v.str; i++; }
    if (i < argc && args[i]->kind == SCR_DYN_FUNC) { cb = args[i]; i++; }
    if (i < argc && args[i]->kind != SCR_DYN_UNDEF && args[i]->kind != SCR_DYN_NULL) {
      scr_net_dynh_srv_unsupported("listen", "unrecognized arguments (the modeled shape is listen(port[, host][, cb]))");
      return NULL;
    }
    ScrClosure *clo = cb ? scr_dyn_listener_closure0(cb) : NULL;
    if (host) scr_net_listen_opts(s, port, host, false, clo);
    else scr_net_listen(s, port, clo);
    return scr_dyn_retain(self); /* Node's `return this` chaining */
  }
  if (strcmp(method, "close") == 0) {
    const ScrDyn *cb = argc > 0 ? args[0] : scr_dyn_undefined();
    if (cb->kind == SCR_DYN_FUNC) {
      scr_net_server_close(s, scr_dyn_listener_closure0(cb));
    } else if (cb->kind == SCR_DYN_UNDEF || argc == 0) {
      scr_net_server_close(s, NULL);
    } else {
      scr_dyn_check_listener(cb, "callback");
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "address") == 0) {
    return scr_net_dynh_srv_address(s);
  }
  if (strcmp(method, "emit") == 0 && argc > 0 && scr_net_dynh_name_is(args[0], "connection")) {
    const ScrDyn *sockd = argc > 1 ? args[1] : scr_dyn_undefined();
    if (sockd->kind == SCR_DYN_HANDLE && sockd->v.handle.tag == SCR_DYNH_NET_SOCKET) {
      scr_net_server_emit_connection(s, (ScrNetSocket *)sockd->v.handle.ptr);
      return scr_dyn_new_bool(true);
    }
    scr_dyn_arg_type_fail("socket", "an instance of Socket", sockd);
    return NULL;
  }
  if (strcmp(method, "toString") == 0) {
    ScrStr *str = scr_str_new("[object Object]", 15);
    ScrDyn *d = scr_dyn_new_str(str);
    scr_str_release(str);
    return d;
  }
  {
    static const char *const known[] = { "ref", "unref", "setTimeout", "getConnections",
      "removeAllListeners", "emit", "prependListener",
      "prependOnceListener", "listenerCount", "listeners", "closeAllConnections",
      "closeIdleConnections", NULL };
    for (size_t i = 0; known[i]; i++) {
      if (strcmp(method, known[i]) == 0) {
        scr_net_dynh_srv_unsupported(method, NULL);
        return NULL;
      }
    }
  }
  {
    char msg[160];
    int n = snprintf(msg, sizeof msg, "%s is not a function", what);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  }
  return NULL;
}

static ScrDyn *scr_net_dynh_srv_get(void *h, const char *key, size_t key_len) {
  ScrNetServer *s = (ScrNetServer *)h;
  (void)key_len;
  if (strcmp(key, "listening") == 0) return scr_dyn_new_bool(s->listening);
  {
    static const char *const known[] = { "maxConnections", "connections", "maxHeadersCount",
      "timeout", "keepAliveTimeout", "headersTimeout", "requestTimeout", NULL };
    for (size_t i = 0; known[i]; i++) {
      if (strcmp(key, known[i]) == 0) {
        scr_net_dynh_srv_unsupported(key, NULL);
        return NULL;
      }
    }
  }
  return NULL;
}

static bool scr_net_dynh_srv_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h; (void)key; (void)key_len; (void)value;
  return false;
}

static const ScrDynHandleOps scr_net_dynh_srv_ops = {
  .cls = "Server",
  .retain = &scr_net_server_retain_v,
  .release = &scr_net_server_release_v,
  .invoke = &scr_net_dynh_srv_invoke,
  .get = &scr_net_dynh_srv_get,
  .set = &scr_net_dynh_srv_set,
  .pipe_from = NULL,
};

static ScrNetSocket *scr_net_errtick_q = NULL;
static bool scr_net_errtick_armed = false;

static void scr_net_errtick_run(void) {
  scr_net_errtick_armed = false;
  while (scr_net_errtick_q != NULL && !scr_exc_pending()) {
    ScrNetSocket *s = scr_net_errtick_q;
    scr_net_errtick_q = s->errtick_next;
    s->errtick_next = NULL;
    s->errtick_queued = false;
    if (s->pending_err) scr_net_sock_fire_pending_error(s);
    scr_net_sock_release(s);
  }
}

static void scr_net_queue_errtick(ScrNetSocket *s) {
  if (s->errtick_queued) return;
  s->errtick_queued = true;
  scr_net_sock_retain(s);
  ScrNetSocket **pp = &scr_net_errtick_q;
  while (*pp) pp = &(*pp)->errtick_next;
  *pp = s;
  if (!scr_net_errtick_armed) {
    scr_net_errtick_armed = true;
    scr_next_tick_raw(&scr_net_errtick_run);
  }
}

static bool scr_net_dyn_ready_impl(ScrNetSocket *s) { return scr_net_sock_emit_named(s, "ready", NULL, 0); }

/* â”€â”€ net.BlockList (SCR_DYNH_BLOCKLIST) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
 * Node's BlockList, Node 24.15. Every address is held as 16 bytes, an IPv4 one as its IPv4-mapped IPv6 form, which is
 * how Node's own comparison matches `::ffff:1.2.3.4` against an IPv4 rule and an IPv4 address against an IPv6 one. A
 * list holds only bytes and strings, so reference counting frees it. */
typedef struct ScrBlockRule {
  int kind; /* 0 address, 1 range, 2 subnet */
  unsigned char a[16], b[16];
  int bits; /* subnet: prefix length in the 16-byte form */
  ScrStr *text;
} ScrBlockRule;

struct ScrBlockList {
  size_t rc, n, cap;
  ScrBlockRule *rules;
};

ScrBlockList *scr_net_blocklist_retain(ScrBlockList *l) {
  if (l != NULL) l->rc++;
  return l;
}

void scr_net_blocklist_release(ScrBlockList *l) {
  if (l == NULL || --l->rc != 0) return;
  for (size_t i = 0; i < l->n; i++) scr_str_release(l->rules[i].text);
  free(l->rules);
  free(l);
}

static void *scr_net_blocklist_retain_v(void *p) { return scr_net_blocklist_retain((ScrBlockList *)p); }
static void scr_net_blocklist_release_v(void *p) { scr_net_blocklist_release((ScrBlockList *)p); }

/* `text` as an address of the family (4 or 6): its mapped form and Node's canonical spelling. */
static bool scr_bl_parse(const char *text, size_t len, int fam, unsigned char out[16], char canon[64]) {
  char h[64];
  if (len >= sizeof h || memchr(text, '\0', len) != NULL) return false;
  memcpy(h, text, len);
  h[len] = '\0';
  if (fam == 4) {
    struct in_addr a4;
    if (inet_pton(AF_INET, h, &a4) != 1) return false;
    memset(out, 0, 10);
    out[10] = out[11] = 0xff;
    memcpy(out + 12, &a4, 4);
    if (canon != NULL) inet_ntop(AF_INET, &a4, canon, 64);
  } else {
    struct in6_addr a6;
    if (inet_pton(AF_INET6, h, &a6) != 1) return false;
    memcpy(out, &a6, 16);
    if (canon != NULL) inet_ntop(AF_INET6, &a6, canon, 64);
  }
  return true;
}

static bool scr_bl_has(const ScrBlockList *l, const unsigned char ip[16]) {
  for (size_t i = 0; i < l->n; i++) {
    const ScrBlockRule *r = &l->rules[i];
    if (r->kind == 0) {
      if (memcmp(ip, r->a, 16) == 0) return true;
    } else if (r->kind == 1) {
      if (memcmp(ip, r->a, 16) >= 0 && memcmp(ip, r->b, 16) <= 0) return true;
    } else {
      const int whole = r->bits / 8, rest = r->bits % 8;
      if (memcmp(ip, r->a, (size_t)whole) == 0 && (rest == 0 || ((ip[whole] ^ r->a[whole]) >> (8 - rest)) == 0)) return true;
    }
  }
  return false;
}

/* The dial's and the accept's question, over an address in text form. */
static bool scr_net_blocklist_blocks(const ScrBlockList *l, const char *ip) {
  unsigned char a[16];
  if (l == NULL) return false;
  const int fam = strchr(ip, ':') != NULL ? 6 : 4;
  return scr_bl_parse(ip, strlen(ip), fam, a, NULL) && scr_bl_has(l, a);
}

static void scr_bl_add(ScrBlockList *l, int kind, const unsigned char a[16], const unsigned char *b, int bits, const char *text) {
  if (l->n == l->cap) {
    size_t cap = l->cap ? l->cap * 2 : 4;
    ScrBlockRule *grown = realloc(l->rules, cap * sizeof *grown);
    if (grown == NULL) scr_net_oom();
    l->rules = grown;
    l->cap = cap;
  }
  ScrBlockRule *r = &l->rules[l->n++];
  r->kind = kind;
  memcpy(r->a, a, 16);
  if (b != NULL) memcpy(r->b, b, 16);
  r->bits = bits;
  r->text = scr_str_new(text, strlen(text));
}

static const ScrDyn *scr_bl_arg(ScrDyn *const *args, size_t argc, size_t i) { return i < argc ? args[i] : scr_dyn_undefined(); }

/* "ipv4" / "ipv6" in any case, else 0. */
static int scr_bl_family_name(const ScrStr *s) {
  if (s->len != 4 || (s->data[0] | 32) != 'i' || (s->data[1] | 32) != 'p' || (s->data[2] | 32) != 'v') return 0;
  return s->data[3] == '4' ? 4 : s->data[3] == '6' ? 6 : 0;
}

/* validateString, then `family` as new SocketAddress reads it: 4, 6, or 0 with its error pending. */
static int scr_bl_family(const ScrDyn *d) {
  if (d->kind == SCR_DYN_UNDEF) return 4;
  if (d->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("family", "of type string", d);
    return 0;
  }
  const int fam = scr_bl_family_name(d->v.str);
  if (fam == 0) {
    char msg[160];
    const int n = snprintf(msg, sizeof msg, "The property 'options.family' is invalid. Received '%.*s'",
                           (int)(d->v.str->len < 80 ? d->v.str->len : 80), d->v.str->data);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_ARG_VALUE");
  }
  return fam;
}

static bool scr_bl_address(const ScrDyn *d, const char *name, int fam, unsigned char out[16], char canon[64]) {
  if (d->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail(name, "of type string", d);
    return false;
  }
  if (fam == 0) return false;
  if (!scr_bl_parse(d->v.str->data, d->v.str->len, fam, out, canon)) {
    static const char msg[] = "Invalid socket address";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_INVALID_ADDRESS");
    return false;
  }
  return true;
}

/* addAddress / addRange / addSubnet. false = an error is pending. */
static bool scr_bl_add_call(ScrBlockList *l, int kind, ScrDyn *const *args, size_t argc) {
  unsigned char a[16], b[16];
  char ca[64], cb[64], text[200];
  const ScrDyn *first = scr_bl_arg(args, argc, 0);
  const ScrDyn *famD = scr_bl_arg(args, argc, kind == 0 ? 1 : 2);
  const char *name = kind == 0 ? "address" : kind == 1 ? "start" : "network";
  if (first->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail(name, "of type string", first);
    return false;
  }
  const int fam = scr_bl_family(famD);
  if (fam == 0 || !scr_bl_address(first, name, fam, a, ca)) return false;
  const char *F = fam == 4 ? "IPv4" : "IPv6";
  if (kind == 0) {
    snprintf(text, sizeof text, "Address: %s %s", F, ca);
    scr_bl_add(l, 0, a, NULL, 0, text);
  } else if (kind == 1) {
    if (!scr_bl_address(scr_bl_arg(args, argc, 1), "end", fam, b, cb)) return false;
    if (memcmp(a, b, 16) > 0) {
      char msg[240];
      const int n = snprintf(msg, sizeof msg,
                             "The argument 'start' must come before end. Received SocketAddress { address: '%s', port: 0, family: 'ipv%d', flowlabel: 0 }",
                             ca, fam);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_ARG_VALUE");
      return false;
    }
    snprintf(text, sizeof text, "Range: %s %s-%s", F, ca, cb);
    scr_bl_add(l, 1, a, b, 0, text);
  } else {
    const ScrDyn *p = scr_bl_arg(args, argc, 1);
    if (p->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("prefix", "of type number", p);
      return false;
    }
    const int max = fam == 4 ? 32 : 128;
    const double v = p->v.num;
    if (v != floor(v) || v < 0 || v > max) {
      char want[40], got[40], msg[200];
      if (v != floor(v)) snprintf(want, sizeof want, "an integer");
      else snprintf(want, sizeof want, ">= 0 && <= %d", max);
      ScrStr *gs = scr_f64_to_scrstr(v);
      snprintf(got, sizeof got, "%.*s", (int)gs->len, gs->data);
      scr_str_release(gs);
      const int n = snprintf(msg, sizeof msg, "The value of \"prefix\" is out of range. It must be %s. Received %s", want, got);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
      return false;
    }
    snprintf(text, sizeof text, "Subnet: %s %s/%d", F, ca, (int)v);
    scr_bl_add(l, 2, a, NULL, (fam == 4 ? 96 : 0) + (int)v, text);
  }
  return true;
}

/* Newest rule first, a fresh array each read. */
static ScrDyn *scr_bl_rules(const ScrBlockList *l) {
  ScrDyn *arr = scr_dyn_new_arr();
  for (size_t i = l->n; i > 0; i--) scr_dyn_arr_push(arr, scr_dyn_new_str(l->rules[i - 1].text));
  return arr;
}

/* One rule text as toJSON writes it; anything else is skipped, as Node skips it. */
static bool scr_bl_from_text(ScrBlockList *l, const ScrStr *s) {
  char t[200];
  if (s->len >= sizeof t) return true;
  memcpy(t, s->data, s->len);
  t[s->len] = '\0';
  char *p = strchr(t, ':');
  if (p == NULL || p[1] != ' ') return true;
  *p = '\0';
  const int kind = strcmp(t, "Address") == 0 ? 0 : strcmp(t, "Range") == 0 ? 1 : strcmp(t, "Subnet") == 0 ? 2 : -1;
  char *fam = p + 2, *x = strchr(fam, ' ');
  if (kind < 0 || x == NULL) return true;
  *x++ = '\0';
  if (strcmp(fam, "IPv4") != 0 && strcmp(fam, "IPv6") != 0) return true;
  char *y = kind == 0 ? NULL : strchr(x, kind == 1 ? '-' : '/');
  if (kind != 0 && y == NULL) return true;
  if (y != NULL) *y++ = '\0';
  ScrStr *sx = scr_str_new(x, strlen(x));
  ScrStr *sf = scr_str_new(fam[3] == '4' ? "ipv4" : "ipv6", 4);
  ScrDyn *args[3] = { scr_dyn_new_str(sx), NULL, scr_dyn_new_str(sf) };
  if (kind == 1) {
    ScrStr *sy = scr_str_new(y, strlen(y));
    args[1] = scr_dyn_new_str(sy);
    scr_str_release(sy);
  } else if (kind == 2) {
    args[1] = scr_dyn_new_num(strtod(y, NULL));
  }
  bool ok;
  if (kind == 0) {
    ScrDyn *two[2] = { args[0], args[2] };
    ok = scr_bl_add_call(l, 0, two, 2);
  } else {
    ok = scr_bl_add_call(l, kind, args, 3);
  }
  for (int i = 0; i < 3; i++)
    if (args[i] != NULL) scr_dyn_release(args[i]);
  scr_str_release(sx);
  scr_str_release(sf);
  return ok;
}

static void scr_bl_data_fail(const ScrDyn *d) {
  char detail[96], msg[240];
  const char *got = scr_dyn_specific_type(d, detail, sizeof detail);
  const int n = snprintf(msg, sizeof msg, "The \"data\" argument must be of type string or string[]. Received %s", got);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_ARG_TYPE");
}

static bool scr_bl_from_json(ScrBlockList *l, const ScrDyn *data) {
  ScrDyn *parsed = NULL;
  if (data->kind == SCR_DYN_STR) {
    parsed = scr_json_parse(data->v.str);
    if (parsed == NULL) return false;
  } else if (data->kind != SCR_DYN_ARR) {
    scr_bl_data_fail(data);
    return false;
  }
  const ScrDyn *arr = parsed != NULL ? parsed : data;
  bool ok = arr->kind == SCR_DYN_ARR;
  for (size_t i = 0; ok && i < arr->v.arr.len; i++) ok = arr->v.arr.items[i]->kind == SCR_DYN_STR;
  if (!ok) scr_bl_data_fail(data);
  for (size_t i = 0; ok && i < arr->v.arr.len; i++) ok = scr_bl_from_text(l, arr->v.arr.items[i]->v.str);
  if (parsed != NULL) scr_dyn_release(parsed);
  return ok;
}

static ScrDyn *scr_bl_dynh_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc, const char *what) {
  ScrBlockList *l = (ScrBlockList *)h;
  (void)self;
  const int kind = strcmp(method, "addAddress") == 0 ? 0 : strcmp(method, "addRange") == 0 ? 1 : strcmp(method, "addSubnet") == 0 ? 2 : -1;
  if (kind >= 0) return scr_bl_add_call(l, kind, args, argc) ? scr_dyn_retain(scr_dyn_undefined()) : NULL;
  if (strcmp(method, "check") == 0) {
    const ScrDyn *a = scr_bl_arg(args, argc, 0);
    const ScrDyn *f = scr_bl_arg(args, argc, 1);
    if (a->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("address", "of type string", a);
      return NULL;
    }
    if (f->kind != SCR_DYN_UNDEF && f->kind != SCR_DYN_STR) {
      scr_dyn_arg_type_fail("family", "of type string", f);
      return NULL;
    }
    /* an address or a family Node cannot make a SocketAddress of answers false */
    const int fam = f->kind == SCR_DYN_STR ? scr_bl_family_name(f->v.str) : 4;
    if (fam == 0) return scr_dyn_new_bool(false);
    unsigned char ip[16];
    return scr_dyn_new_bool(scr_bl_parse(a->v.str->data, a->v.str->len, fam, ip, NULL) && scr_bl_has(l, ip));
  }
  if (strcmp(method, "toJSON") == 0) return scr_bl_rules(l);
  if (strcmp(method, "fromJSON") == 0) return scr_bl_from_json(l, scr_bl_arg(args, argc, 0)) ? scr_dyn_retain(scr_dyn_undefined()) : NULL;
  char msg[160];
  const int n = snprintf(msg, sizeof msg, "%s is not a function", what);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  return NULL;
}

static ScrDyn *scr_bl_dynh_get(void *h, const char *key, size_t key_len) {
  (void)key_len;
  return strcmp(key, "rules") == 0 ? scr_bl_rules((const ScrBlockList *)h) : NULL;
}

static bool scr_bl_dynh_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h; (void)key; (void)key_len; (void)value;
  return false;
}

static const ScrDynHandleOps scr_bl_dynh_ops = {
  .cls = "BlockList",
  .retain = &scr_net_blocklist_retain_v,
  .release = &scr_net_blocklist_release_v,
  .invoke = &scr_bl_dynh_invoke,
  .get = &scr_bl_dynh_get,
  .set = &scr_bl_dynh_set,
};

/* new net.BlockList() */
ScrDyn *scr_net_blocklist_new(void) {
  ScrBlockList *l = (ScrBlockList *)calloc(1, sizeof *l);
  if (l == NULL) scr_net_oom();
  l->rc = 1;
  scr_dyn_handle_install(SCR_DYNH_BLOCKLIST, &scr_bl_dynh_ops);
  ScrDyn *d = scr_dyn_new_handle(l, SCR_DYNH_BLOCKLIST);
  scr_net_blocklist_release(l);
  return d;
}

/* net.BlockList.isBlockList(v) */
bool scr_net_blocklist_is(const ScrDyn *v) { return v != NULL && v->kind == SCR_DYN_HANDLE && v->v.handle.tag == SCR_DYNH_BLOCKLIST; }

/* A `blockList` option value, validated as Node's constructors do: a falsy one asks for none. */
static bool scr_net_blocklist_value(const ScrDyn *v, ScrBlockList **slot) {
  if (!scr_dyn_truthy(v)) return true;
  if (!scr_net_blocklist_is(v)) {
    scr_dyn_prop_type_fail("options.blockList", "an net.BlockList", v);
    return false;
  }
  ScrBlockList *l = scr_net_blocklist_retain((ScrBlockList *)v->v.handle.ptr);
  scr_net_blocklist_release(*slot);
  *slot = l;
  return true;
}

/* `new net.Socket({ blockList })` and `net.createServer({ blockList })`: the same receiver, +1. NULL = it threw. */
ScrNetSocket *scr_net_sock_block_list(ScrNetSocket *s, const ScrDyn *v) {
  return scr_net_blocklist_value(v, &s->blocklist) ? scr_net_sock_retain(s) : NULL;
}

ScrNetServer *scr_net_server_block_list(ScrNetServer *s, const ScrDyn *v) {
  return scr_net_blocklist_value(v, &s->blocklist) ? scr_net_server_retain(s) : NULL;
}


/* The `blockList` member of a socket's or server's options, validated as Node's constructors do: *out is retained,
 * or stays NULL when none is given. false = ERR_INVALID_ARG_TYPE pending. */
static bool scr_net_blocklist_option(const ScrDyn *opts, ScrBlockList **out) {
  if (opts == NULL || opts->kind != SCR_DYN_OBJ) return true;
  const ScrDyn *v = scr_dyn_obj_get(opts, "blockList", 9);
  return v == NULL || scr_net_blocklist_value(v, out);
}

static ScrError *scr_net_blocked_error(const char *ip) {
  char msg[160];
  snprintf(msg, sizeof msg, "IP(%s) is blocked by net.BlockList", ip);
  return scr_net_coded_err("ERR_IP_BLOCKED", msg);
}

void scr_net_dyn_install(void) {
  scr_net_dyn_ready = &scr_net_dyn_ready_impl;
  scr_net_dyn_queue_resume = &scr_net_queue_resume;
  scr_net_dyn_queue_errtick = &scr_net_queue_errtick;
  scr_dyn_handle_install(SCR_DYNH_NET_SOCKET, &scr_net_dynh_sock_ops);
  scr_dyn_handle_install(SCR_DYNH_NET_SERVER, &scr_net_dynh_srv_ops);
}

/* Checked-dynamic chunks into a TYPED socket (an untyped JS payload
 * flowing into socket.write/end — the static lowering's dyn-data arm):
 * STR/BYTES dispatch onto the typed entries; undefined/null end()s plain
 * (Node accepts them); anything else throws Node's ERR_INVALID_ARG_TYPE
 * chunk TypeError. Both borrowed. */
void scr_net_sock_destroy_errv(ScrNetSocket *s, const ScrDyn *err) {
  if (err->kind == SCR_DYN_UNDEF || err->kind == SCR_DYN_NULL) scr_net_sock_destroy(s);
  else scr_net_sock_destroy_err(s, (ScrDyn *)err);
}

void scr_net_sock_write_dynv(ScrNetSocket *s, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_net_sock_write_str(s, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_net_sock_write_bytes(s, d->v.bytes);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}

void scr_net_sock_end_dynv(ScrNetSocket *s, const ScrDyn *d) {
  if (d->kind == SCR_DYN_STR) scr_net_sock_end_str(s, d->v.str);
  else if (d->kind == SCR_DYN_BYTES) scr_net_sock_end_bytes(s, d->v.bytes);
  else if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL) scr_net_sock_end(s);
  else scr_dyn_arg_type_fail("chunk", "of type string or an instance of Buffer or Uint8Array", d);
}
