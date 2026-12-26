#include "scr_runtime.h"

#include <signal.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#ifdef _WIN32
#include <fcntl.h> /* _O_BINARY */
#include <io.h>    /* _setmode, _fileno */
#endif

/* Set by scr_async.c at loop exhaustion; lives here (unconditionally) so
 * binaries that link the console without the async runtime still link, and
 * plain builds satisfy scr_async's reference. */
static long scr_abandoned_fibers = 0;
void scr_note_abandoned_fibers(long n) { scr_abandoned_fibers = n; }

#ifdef SCR_RC_AUDIT
/* LIVE COROUTINE FRAMES, owned here for the same reason the fiber flag is:
 * a binary may link the console without the stackless runtime. scr_coro.c
 * pushes; nothing pulls, so there is no cross-unit reference to resolve.
 *
 * Audit builds only. A shipping binary compiles byte-for-byte as before.
 *
 * WHY THIS EXISTS. A coroutine parked on a promise nothing settles is never
 * resumed, and every release of its owned frame slots sits AFTER the resume
 * label, so the frame and what it owns are still held at exit. That is the
 * same deliberate abandonment the fiber lane already exempts (see the note
 * on scr_rc_audit_at_exit) -- but the fiber lane does not exempt it in
 * SILENCE, it prints a skip notice. This is the stackless half of that
 * symmetry: the audit keeps looking, keeps measuring, and says what it
 * found on a line of its own. */
static long scr_coros_live = 0;
void scr_note_coro_alloc(void) { scr_coros_live++; }
void scr_note_coro_free(void) { scr_coros_live--; }
/* Of those, the frames parked on an await (or a hop) and not yet resumed. A
 * frame is parked from scr_coro_park/scr_coro_hop until scr_coro_resume_entry,
 * so at loop exhaustion every one still counted here is waiting on something
 * that will never settle: the coroutine twin of an abandoned fiber. */
static long scr_coros_parked = 0;
void scr_note_coro_park(void) { scr_coros_parked++; }
void scr_note_coro_unpark(void) { scr_coros_parked--; }
#endif

#ifndef SCR_LIB
#ifdef SCR_RC_AUDIT
extern long scr_str_live_count(void);     /* scr_string.c */
extern long scr_arr_live_count(void);     /* scr_array.c */
extern long scr_map_live_count(void);     /* scr_map.c */
extern long scr_box_live_count(void);     /* scr_closure.c */
extern long scr_closure_live_count(void); /* scr_closure.c */
extern long scr_obj_live_count(void);     /* scr_object.c */
extern long scr_union_live_count(void);   /* scr_union.c */
extern long scr_dyn_live_count(void);     /* scr_json.c */
extern void scr_smallint_audit(void);     /* scr_json.c */
extern long scr_bytes_live_count(void);   /* scr_bytes.c */
extern long scr_timers_live_count(void); /* scr_object.c (mirrored by scr_async.c) */
extern long scr_netsock_live_count(void); /* scr_object.c */
extern long scr_netsrv_live_count(void); /* scr_object.c */
extern long scr_tlsctx_live_count(void); /* scr_object.c */
extern long scr_tlssock_live_count(void); /* scr_object.c */
extern long scr_httpconn_live_count(void); /* scr_object.c */
extern long scr_httpmsg_live_count(void); /* scr_object.c */
extern long scr_h2sess_live_count(void); /* scr_object.c */
extern long scr_h2stream_live_count(void); /* scr_object.c */
extern long scr_dgram_live_count(void); /* scr_object.c */
extern long scr_watcher_live_count(void); /* scr_object.c */
extern long scr_child_live_count(void); /* scr_object.c */
extern long scr_childstream_live_count(void); /* scr_object.c */
#ifdef SCR_DYNAMIC
extern long scr_jsval_live_count(void); /* scr_island.c */
#endif

static void scr_rc_audit_at_exit(void) {
  if (scr_audit_release_hook != NULL) scr_audit_release_hook();
  scr_smallint_audit();
  /* COROUTINES, reported and NOT exempted. The noun is the whole claim: this
   * counts FRAMES, never the values inside them -- the runtime is handed a
   * frame's size, never its owned-slot count, so a value total cannot be
   * honestly produced here. It is named `coroutine(s)` rather than carrying a
   * caveat beside it, because a caveat is the first thing deleted and a noun
   * is not. When the emitter can report slots, this line GAINS a term; it
   * does not have a wrong meaning corrected. */
  if (scr_coros_live > 0) {
    fprintf(stderr, "scriptc RC audit: %ld coroutine(s) abandoned\n",
            scr_coros_live);
  }
  /* Coroutines parked forever at loop exhaustion are the stackless twin of
   * the fibers below: awaits nobody settles (Node exits 0 there too) leave
   * the frame, and every value it owns across the park, held by design.
   * Exempted ONLY when every live frame is a parked one: a frame that is
   * alive but NOT parked (a finished frame nobody released, an abandoned
   * generator frame) is still a candidate leak and keeps the audit running.
   * The skip is announced on the fiber lane's own line, never silent. */
  if (scr_coros_live > 0 && scr_coros_parked >= scr_coros_live) {
    fprintf(stderr, "scriptc RC audit skipped: %ld coroutine(s) parked forever\n",
            scr_coros_parked);
    return;
  }
  /* Fibers suspended forever at loop exhaustion (awaits nobody resolves —
   * Node exits 0 there too) still hold their stacks and owned values by
   * design; a strict audit would only report that deliberate abandonment. */
  if (scr_abandoned_fibers > 0) {
    fprintf(stderr, "scriptc RC audit skipped: %ld fiber(s) never resumed\n",
            scr_abandoned_fibers);
    return;
  }
  long strings = scr_str_live_count();
  long arrays = scr_arr_live_count();
  long maps = scr_map_live_count();
  long boxes = scr_box_live_count();
  long closures = scr_closure_live_count();
  long objects = scr_obj_live_count();
  long unions = scr_union_live_count();
  long dyns = scr_dyn_live_count();
  long bytes = scr_bytes_live_count();
#ifdef SCR_DYNAMIC
  long jsvals = scr_jsval_live_count();
#else
  long jsvals = 0;
#endif
  /* The handle kinds. Counted in scr_object.c because three of the five
   * live in optional link units -- see scr_runtime.h. The ten counters
   * above keep their order and spelling, so a snapshot taken before these
   * five existed still reads field for field. */
  long bigints = scr_bigint_live_count();
  long keyobjs = scr_keyobj_live_count();
  long hashes = scr_hash_live_count();
  long hmacs = scr_hmac_live_count();
  long ciphers = scr_cipher_live_count();
  /* The abort pair. AbortSignal was invisible to this audit until it had
   * values to leak: a signal that outlives its program held a listener
   * vector, and that showed up -- if at all -- as a nonzero CLOSURE count
   * one indirection from its cause. */
  long abortsigs = scr_abortsig_live_count();
  long abortctls = scr_abortctl_live_count();
  long events = scr_event_live_count();
  /* The handle kinds of the socket, TLS, HTTP, HTTP/2, dgram, fs-watch and
   * child-process units, plus pending timers. Their units are link-gated, so
   * the counters live in scr_object.c (always linked) and the notes are
   * nothing off the audit lane. Each one is a handle a program can leak
   * without a string, a closure or an object being left behind. */
  long netsocks = scr_netsock_live_count();
  long netsrvs = scr_netsrv_live_count();
  long tlsctxs = scr_tlsctx_live_count();
  long tlssocks = scr_tlssock_live_count();
  long httpconns = scr_httpconn_live_count();
  long httpmsgs = scr_httpmsg_live_count();
  long h2sessions = scr_h2sess_live_count();
  long h2streams = scr_h2stream_live_count();
  long dgrams = scr_dgram_live_count();
  long watchers = scr_watcher_live_count();
  long childprocs = scr_child_live_count();
  long childstreams = scr_childstream_live_count();
  long timers = scr_timers_live_count();
  if (strings != 0 || arrays != 0 || maps != 0 || boxes != 0 || closures != 0 ||
      objects != 0 || unions != 0 || dyns != 0 || bytes != 0 || jsvals != 0 ||
      bigints != 0 || keyobjs != 0 || hashes != 0 || hmacs != 0 ||
      ciphers != 0 || abortsigs != 0 || abortctls != 0 || events != 0 || netsocks != 0 ||
      netsrvs != 0 || tlsctxs != 0 || tlssocks != 0 || httpconns != 0 ||
      httpmsgs != 0 || h2sessions != 0 || h2streams != 0 || dgrams != 0 ||
      watchers != 0 || childprocs != 0 || childstreams != 0 || timers != 0) {
    fflush(stdout);
    fprintf(stderr,
            "scriptc RC AUDIT FAILED: %ld heap string(s), %ld array(s), "
            "%ld map(s), %ld box(es), %ld closure(s), %ld object(s), "
            "%ld union(s), %ld dyn value(s), %ld bytes value(s), "
            "%ld island value(s), %ld bigint(s), %ld key object(s), "
            "%ld hash(es), %ld hmac(s), %ld cipher(s), %ld abort signal(s), "
            "%ld abort controller(s), %ld event(s), "
            "%ld net socket(s), %ld net server(s), %ld tls context(s), "
            "%ld tls socket(s), %ld http connection(s), %ld http message(s), "
            "%ld http2 session(s), %ld http2 stream(s), %ld dgram socket(s), "
            "%ld fs watcher(s), %ld child process(es), %ld child stream(s), "
            "%ld timer(s) live at exit\n",
            strings, arrays, maps, boxes, closures, objects, unions, dyns,
            bytes, jsvals, bigints, keyobjs, hashes, hmacs, ciphers,
            abortsigs, abortctls, events, netsocks, netsrvs, tlsctxs, tlssocks,
            httpconns, httpmsgs, h2sessions, h2streams, dgrams, watchers,
            childprocs, childstreams, timers);
    /* The line above counts by TYPE, which is where a leak hunt stops:
     * it names no call site. The tables below name one -- live closures
     * by the source position of the lambda that made them, and live dyn
     * values by kind. See scr_runtime.h's ScrClosureSite. */
    scr_rc_audit_sites_report();
    _Exit(99);
  }
}
#endif

static void scr_flush_at_exit(void) { fflush(stdout); }

/* A finalizer of one pass may drop the last outside hold on another cycle (a collected socket's transport releasing what a
 * listener held), and nothing runs after this to look at it: pass until no candidate is left. */
static void scr_collect_cycles_at_exit(void) {
  for (int i = 0; i < 8; i++) scr_collect_cycles();
}

void scr_init(void) {
#ifdef SIGPIPE
  /* Node ignores SIGPIPE for the whole process (node::InitializeOncePerProcess):
   * a write to a closed peer then answers EPIPE, which the socket surfaces as an
   * 'error' event, instead of killing the process. Children reset it to the
   * default at spawn (scr_child.c), as libuv does. Windows has no SIGPIPE. */
  signal(SIGPIPE, SIG_IGN);
#endif
#ifdef _WIN32
  /* The CRT opens std streams in TEXT mode, which writes \n as \r\n. Node
   * on Windows does NOT translate — console.log emits \n whether stdout is
   * a pipe or the console (libuv writes the bytes as given) — so the
   * streams switch to binary here or every line would differ from the
   * oracle by a byte. stdin too: readFileSync(0) must see the bytes on the
   * pipe, not a CRLF-collapsed view. */
  _setmode(_fileno(stdout), _O_BINARY);
  _setmode(_fileno(stderr), _O_BINARY);
  _setmode(_fileno(stdin), _O_BINARY);
#endif
  /* A private formatting buffer coalesces the several stdio calls needed to
   * render one console line. Every JavaScript-visible stdout write flushes
   * before returning, so this buffer is never observable as delayed output:
   * Node hands each console.log/process.stdout.write chunk to its backing
   * stream immediately. */
  static char outbuf[1 << 16];
  setvbuf(stdout, outbuf, _IOFBF, sizeof outbuf);
  /* atexit is LIFO; registration order makes exit run: library cleanup
   * (registered later, in scr_lib_init) → cycle collection → RC audit →
   * flush. The final collection frees cycles the program dropped, so the
   * audit (and ASan's leak check) see them as freed, not leaked. */
  /* The status handler goes FIRST so it runs LAST (process.exitCode, which
   * the 'exit' listeners may still assign): see scr_exitcode_at_exit. */
  atexit(scr_exitcode_at_exit);
  atexit(scr_flush_at_exit);
#ifdef SCR_RC_AUDIT
  atexit(scr_rc_audit_at_exit);
#endif
  atexit(scr_collect_cycles_at_exit);
}
#endif /* !SCR_LIB — a library artifact never touches host stdio modes/buffering and
        * registers no atexit handlers: scr_init and its exit hooks (the
        * audit's _Exit(99) included) are executable-lane machinery; the
        * library session reset lives in scr_library.c. */

/* ONE formatter for both console streams — console.error/warn print
 * byte-identically to console.log in Node (same inspect rendering), only
 * the stream differs. */
static void scr_console_write(FILE *out, size_t n, const ScrLogArg *args) {
  char numbuf[32];
  for (size_t i = 0; i < n; i++) {
    if (i > 0) fputc(' ', out);
    const ScrLogArg *a = &args[i];
    switch (a->tag) {
    case SCR_ARG_F64: {
      /* console.log renders numbers via inspect, which distinguishes -0
       * (String(-0) is "0", but console.log(-0) prints "-0"). */
      if (a->v.f == 0 && signbit(a->v.f)) {
        fputs("-0", out);
        break;
      }
      size_t len = scr_f64_to_str(a->v.f, numbuf);
      fwrite(numbuf, 1, len, out);
      break;
    }
    case SCR_ARG_STR:
      /* The absent string (a regex or split capture that did not participate) is Node's undefined. */
      if (scr_str_is_absent(a->v.s)) fputs("undefined", out);
      else fwrite(a->v.s->data, 1, a->v.s->len, out);
      break;
    case SCR_ARG_BOOL:
      fputs(a->v.b ? "true" : "false", out);
      break;
    }
  }
  fputc('\n', out);
  /* Console methods submit one formatted chunk to their backing stream.
   * Keep the C buffer only as a formatter coalescing detail: a caller
   * observing a live child must see this line before the next JS turn. */
  fflush(out);
}

void scr_console_log(size_t n, const ScrLogArg *args) {
#ifdef SCR_ARRCEN_ON
  /* tests/perf/arrcensus/scr_arr_census.h. Inert -- the switch is
   * undefined -- unless that header is -include'd. The bench prints
   * `[phase-begin] <label>` / `[phase-end] <label>` here, and
   * cpuphase.exe and tests/perf/sampler bracket the phase on those
   * same two lines from outside the process; reading them here scopes
   * the census to the identical interval by construction rather than
   * by agreement. */
  if (n > 0 && args[0].tag == SCR_ARG_STR)
    scr_arrcen_phase_line(args[0].v.s->data, (unsigned long long)args[0].v.s->len);
#endif
  scr_console_write(stdout, n, args);
}

/* console.error and console.warn. Flush stdout first so runtime-internal
 * output that is still being assembled cannot cross this stderr line under
 * a merged redirection (2>&1); JavaScript-visible stdout writes have already
 * flushed themselves. */
void scr_console_error(size_t n, const ScrLogArg *args) {
  fflush(stdout);
  scr_console_write(stderr, n, args);
}

/* One JavaScript-visible raw write. Node's global console and process stream
 * methods hand each chunk to the backing stream when called; they do not
 * retain stdout until a later stderr write, a 64 KiB threshold, or process
 * exit. The runtime remains synchronous internally, so its backpressure
 * surface is still constantly true, but the bytes are observable promptly.
 *
 * stderr flushes any runtime-internal stdout fragment first to preserve the
 * existing merged-fd ordering convention. */
void scr_stdio_write(int fd, const void *data, size_t len) {
  FILE *out = fd == 2 ? stderr : stdout;
  if (fd == 2) fflush(stdout);
  if (len > 0) fwrite(data, 1, len, out);
  fflush(out);
}
