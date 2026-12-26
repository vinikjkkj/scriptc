/* node:stream — the runtime-provided stream classes behind the
 * options-object constructor forms (`new Readable({ read() {} })` et al).
 * This translation unit links ONLY into binaries whose IR touches the
 * stream surface (moduleUsesStream — the scr_events_emitter.c gating
 * precedent); stream-free binaries keep their exact link line.
 *
 * ONE layout for all five classes (ScrStream: the ScrEmitter prefix plus
 * a state block), so upcasts among them and to ScrEmitter are pointer
 * reinterprets. Events dispatch through the embedded emitter registry —
 * scr_emitter_emit's variadic core — with the frontend's PER-BASE forced
 * tuples guaranteeing every 'data' listener reads one ScrBytes*, every
 * 'pipe'/'unpipe' listener one ScrStream*, and the lifecycle events
 * nothing.
 *
 * EVENT TIMING. Node schedules most stream emissions on process.nextTick;
 * here each deferral enqueues on the stream tick FIFO AND posts a raw
 * marker on the USER nextTick queue (scr_next_tick_raw), so stream
 * emissions and user nextTicks run in true FIFO enqueue order — Node's,
 * where they are the same queue. The scr_loop_set_stream station remains
 * as the drain of anything a marker never reached (and the uncaught-throw
 * cleanup). The implemented orderings follow lib/internal/streams:
 *   - on('data') starts flowing on a TICK (resume_): synchronous code
 *     after the registration runs before the first 'data'.
 *   - push() while flowing with an empty buffer emits 'data'
 *     SYNCHRONOUSLY (addChunk's direct-emit fast path).
 *   - 'readable' is emitted on a tick (emitReadable_), collapsed while
 *     one is already scheduled (emittedReadable).
 *   - push(null) → 'end' fires on a tick once the buffer drains, then
 *     autoDestroy (default) destroys and 'close' follows on the NEXT
 *     tick.
 *   - write() calls the user write synchronously; a SYNCHRONOUS
 *     completion defers afterWrite (the user cb + 'drain') to a tick
 *     (Node's onwrite sync guard), an async completion runs it directly.
 *   - end() → (buffer drains) → _final → 'prefinish' (sync) → 'finish'
 *     on a tick → autoDestroy → 'close' on the next tick.
 *   - destroy(err) calls _destroy synchronously; 'error' then 'close'
 *     fire on ticks (error first, close after — Node's order).
 * An unhandled 'error' event throws its payload through the exception
 * cell (scr_emitter_emit_error) — the loop's dispatch surfaces it as the
 * uncaught crash, Node's contract.
 *
 * DOCUMENTED DIVERGENCES (SEMANTICS.md, the stream block): tick-vs-
 * microtask interleaving (Node runs nextTick callbacks before promise
 * jobs; this queue drains after the fiber ready-queue), pipe() without
 * registry-visible listeners (listenerCount('data') does not count the
 * C-side pipe hookup), and Transform completing writes without read-side
 * backpressure. */
#include "scr_runtime.h"
#include "scr_winfs.h" /* scr_sys_open / scr_sys_fopen: UTF-8 paths over the wide APIs on Windows */

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <io.h>
#else
#include <unistd.h>
#endif

/* The `start` option seeks to a byte offset Node validates up to 2^53-1,
 * so the seek must be 64-bit: mingw's off_t is 32 bits unless
 * _FILE_OFFSET_BITS is set, and a silent truncation there is exactly the
 * off-by-a-lot this option must not have. */
#ifdef _WIN32
#define SCR_LSEEK(fd, off) _lseeki64((fd), (__int64)(off), SEEK_SET)
#define SCR_LSEEK_BAD ((__int64)-1)
#else
#define SCR_LSEEK(fd, off) lseek((fd), (off_t)(off), SEEK_SET)
#define SCR_LSEEK_BAD ((off_t)-1)
#endif

/* O_BINARY: Windows-only (CRT text mode would translate \n on fd writes);
 * zero elsewhere so the POSIX open flags are unchanged — scr_lib.c's
 * spelling, for the fs-backed streams at the end of this file. */
#ifndef O_BINARY
#define O_BINARY 0
#endif

/* The "rs"/"sa" flag spellings: the Windows CRT has no O_SYNC, and
 * scr_lib.c's openSync degrades it to a non-sync open for exactly the
 * same reason (the difference is durability, not observable output).
 * Spelled #ifndef here so a platform that HAS it keeps it. */
#ifndef O_SYNC
#define O_SYNC 0
#endif


static void scr_stream_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

/* ── state ────────────────────────────────────────────────────────────── */

typedef struct ScrWEntry {
  ScrBytes *chunk; /* owned */
  ScrClosure *cb;  /* owned or NULL (the user's write(chunk, cb) callback) */
} ScrWEntry;

struct ScrStreamState {
  bool has_r, has_w;
  bool passthrough;  /* identity transform (PassThrough) */
  bool is_transform; /* the writable side routes through transform/flush */
  bool allow_half_open;
  bool auto_destroy, emit_close;

  /* shared lifecycle */
  bool destroyed, destroy_calling, error_emitted, close_emitted, error_scheduled, close_scheduled;
  /* a parked for-await consumed the error as its rejection: the 'error'
   * EVENT is suppressed unless a user listener exists (Node's iterator
   * registers its own handler, so no unhandled-'error' crash occurs) */
  bool next_err_consumed;
  ScrError *errored; /* owned */

  /* readable side. The buffer holds owned ScrBytes* chunks — or, once an
   * encoding is set (setEncoding / the encoding option), owned ScrStr*
   * entries: pushes decode through the StringDecoder machinery, lengths
   * count JS string units (Node's encoded accounting), and head_off
   * counts CHARS consumed of buf[0] instead of bytes. */
  struct {
    size_t hwm, length;
    void **buf; /* queue of owned chunks; buf[0] read from head_off */
    size_t n, cap, head_off;
    int flowing; /* -1 null, 0 paused, 1 flowing */
    bool reading, in_read_sync, ended, end_emitted, end_scheduled;
    bool need_readable, emitted_readable, readable_listening;
    bool resume_scheduled, maybe_more_scheduled;
    bool encoded;       /* string-chunk mode (decoder active) */
    ScrStr *enc;        /* owned canonical encoding name, or NULL */
    double dec_pending; /* scr_strdec packed pending state */
    /* The defaultEncoding option's push-side effect: how push(string)
     * DECODES string chunks into bytes (Node's Buffer.from(chunk,
     * state.defaultEncoding)). Owned canonical name; NULL = utf8. */
    ScrStr *push_enc;
    /* Readable.from mode: entries are whole OBJECTS (each counts 1
     * toward length/hwm and delivers undivided — Node's objectMode
     * accounting for the from() surface; hwm is 1). */
    bool object_entries;
    /* objectMode (readable side): entries are owned ScrDyn* values — any
     * JS value, delivered undivided (Node's objectMode chunk). Implies
     * object_entries (one entry = one unit of length). Set only by
     * scr_stream_set_objmode; byte and string streams never set it. */
    bool dyn_entries;
    /* Readable.from's UNDELIVERED source. Node's from() wraps the
     * iterable in an async generator and pulls ONE value per _read, so a
     * freshly constructed stream has NOTHING buffered and has NOT ended;
     * seeding the whole array at construction answered `_readableState
     * .ended` true and `.length` <n> where Node answers false and 0.
     * The entries are retained at construction exactly as before (the
     * source array is borrowed, and stays borrowed) — they are parked
     * here instead of in r.buf, and r.buf gets one at a time. from_open
     * is the "EOF not pushed yet" bit, which an EMPTY source needs to
     * tell itself from a stream that has already ended. */
    void **pend;
    size_t pend_n, pend_i;
    bool from_open;
    /* Readable.from over an ASYNC GENERATOR. Same objectMode delivery as
     * the parked array above, but the entries do not exist yet: each
     * _read resumes the generator and the answer arrives a microtask
     * later. `agen` is OWNED (+1 on the handle). The generator's own
     * back-pointer to this stream is BORROWED and untraced — see
     * scr_agen_sink_detach, which the teardown below calls.
     *   agen_reading  a pull is in flight (Node's from() `reading` flag)
     *   agen_closing  destroy() is waiting on the generator's close
     *   agen_close_err the error destroy() carried (owned), replayed to
     *                  scr_stream_destroy_done once the generator settles */
    ScrGen *agen;
    bool agen_reading, agen_closing;
    /* Did the LAST push answer true (Node's from() loop would have gone
     * round again)? It decides one thing only, and see the close sink for
     * why it has to: whether a `.return()` the generator answered
     * done:false gets the extra `.next()` that runs the rest of its
     * `finally`. */
    bool agen_more;
    ScrError *agen_close_err;
    /* The parked for-await next() promise (at most one — the loop awaits
     * each chunk before asking again). next_dyn picks the resolution
     * shape: a dyn boxed by tag (the JS lane), or bytes. */
    ScrPromise *next_waiter;
    bool next_dyn;
    /* A wake tick is queued for this waiter: content (or the end) turned
     * up while the loop was parked, and Node answers such a waiter from
     * emitReadable_'s nextTick, never from the push itself. */
    bool next_wake;
    /* Re-entrancy guard for the iterator read's own `_read` kick: a
     * synchronous push from inside it settles through the same path. */
    bool next_kicking;
    ScrClosure *read_cb;
    ScrStreamReadInv read_inv;
  } r;

  /* writable side */
  struct {
    size_t hwm, length, inflight_len;
    ScrWEntry *q;
    size_t n, cap, head;
    int corked;
    bool writing, wsync, need_drain, after_scheduled;
    /* Transform (Node's kCallback): the readable length at _write entry,
     * and whether a completed transform callback is parked until the
     * readable side is read below its highWaterMark */
    size_t tlen_entry;
    bool theld;
    bool ending, finished, prefinished, final_called, finish_scheduled;
    bool finish_committed; /* the tick follows a completed _final/_flush: a later destroy() does not cancel 'finish' */
    ScrClosure *inflight_cb; /* owned or NULL */
    ScrClosure *write_cb;
    ScrStreamChunkInv write_inv;
    ScrClosure *final_cb;
    ScrStreamPlainInv final_inv;
    ScrClosure **end_cbs; /* owned end(cb) callbacks, fired at 'finish' */
    size_t end_cbs_n, end_cbs_cap;
  } w;

  /* transform */
  ScrClosure *transform_cb;
  ScrStreamChunkInv transform_inv;
  ScrClosure *flush_cb;
  ScrStreamPlainInv flush_inv;
  bool flush_called;

  /* destroy */
  ScrClosure *destroy_cb;
  ScrStreamErrInv destroy_inv;

  /* finished()/pipeline() watchers: fired once at the terminal point
   * (the 'close' tick — or a registration-time tick when already closed)
   * with the stream's finish status (NULL / the error / premature close).
   * A watcher's presence marks lifecycle errors HANDLED (Node's eos and
   * pipeline both register 'error' listeners, so no unhandled crash). */
  struct {
    ScrClosure **cb;
    ScrStreamErrInv *inv;
    size_t n, cap;
  } fin;

  /* pipes (src side): owned destination refs */
  struct {
    ScrStream **dst;
    bool *end;
    size_t n, cap;
  } pipes;
  size_t await_drain; /* pipe destinations we are waiting on */

  /* pipe sources awaiting THIS stream's drain (dst side): owned refs */
  struct {
    ScrStream **src;
    size_t n, cap;
  } drain_srcs;

  /* fs.createReadStream/createWriteStream's file backing, or NULL for
   * every other stream (see the fs-backed section at the end of this
   * file). Owned; the state drop closes a still-open fd. */
  struct ScrFsBacking *fs;

  /* The GENERIC native backing: an opaque pointer owned by whichever
   * unit constructed the stream, plus its destructor. Unlike `fs` above
   * this unit knows nothing about the payload, which is the point --
   * node:zlib's streaming inflaters live in scr_zlib_stream.c and hang
   * their persistent z_stream here, so scr_stream.c never names a zlib
   * symbol and a gunzipSync-only program keeps its exact link line.
   * NULL (with a NULL drop) on every other stream. */
  void *ext;
  void (*ext_drop)(void *ext);

  /* cold, kept behind every field the data path reads */
  ScrDyn *sym_bag;                  /* symbol-keyed properties a program stores on the stream; NULL until the first */
  ScrDyn *dyn_self;                 /* the boxed stream: `this` of option functions the constructor got at run time, or NULL */
  const ScrStreamNativeOps *native; /* the backing's extra members (zlib), or NULL */
};

/* ── vtables and RC ───────────────────────────────────────────────────── */

/* The five runtime vtables start with the EMPTY preorder interval
 * (pre 1 > post 0): main() stamps the real interval exactly when the
 * class def rides the module, and an unstamped vt must never claim a
 * user class whose preorder number happens to collide (scr_stream_is
 * below tests interval membership for compiler-emitted subclasses). */
static void scr_stream_release_direct(void *obj);
ScrVt scr_readable_vt = {1, 0, &scr_stream_release_direct};
ScrVt scr_writable_vt = {1, 0, &scr_stream_release_direct};
ScrVt scr_duplex_vt = {1, 0, &scr_stream_release_direct};
ScrVt scr_transform_vt = {1, 0, &scr_stream_release_direct};
ScrVt scr_passthrough_vt = {1, 0, &scr_stream_release_direct};

static bool scr_vt_within(const ScrVt *vt, const ScrVt *cls) {
  return cls->pre <= vt->pre && vt->pre <= cls->post;
}

/* True for the five runtime classes AND compiler-emitted user subclasses
 * (their structs embed the full ScrStream prefix, and their vtable's
 * preorder number sits inside a stream class's stamped interval — the
 * instanceof machinery). Duplex/Transform/PassThrough intervals nest
 * inside Readable's, so two tests cover the forest. */
static bool scr_stream_is(const ScrEmitter *em) {
  const ScrVt *vt = em->vt;
  if (vt == &scr_readable_vt || vt == &scr_writable_vt || vt == &scr_duplex_vt ||
      vt == &scr_transform_vt || vt == &scr_passthrough_vt) {
    return true;
  }
  return scr_vt_within(vt, &scr_readable_vt) || scr_vt_within(vt, &scr_writable_vt) ||
         scr_vt_within(vt, &scr_duplex_vt) || scr_vt_within(vt, &scr_transform_vt) ||
         scr_vt_within(vt, &scr_passthrough_vt);
}

/* Readable-buffer entry accessors: bytes chunks, or strings once an
 * encoding is set (lengths then count JS string units, Node's encoded
 * accounting). */
static size_t scr_stream_entry_len(const ScrStreamState *st, void *e) {
  if (st->r.object_entries) return 1; /* objectMode-style accounting */
  return st->r.encoded ? (size_t)scr_str_utf16_len((ScrStr *)e) : ((ScrBytes *)e)->len;
}

static void scr_stream_entry_release(const ScrStreamState *st, void *e) {
  if (st->r.dyn_entries) scr_dyn_release((ScrDyn *)e);
  else if (st->r.encoded) scr_str_release((ScrStr *)e);
  else scr_bytes_release((ScrBytes *)e);
}

static void scr_fs_backing_drop(struct ScrFsBacking *fb);

static void scr_stream_state_drop(ScrStreamState *st, bool gc) {
  if (!st) return;
  if (st->errored) scr_error_release(st->errored);
  for (size_t i = 0; i < st->r.n; i++) scr_stream_entry_release(st, st->r.buf[i]);
  free(st->r.buf);
  /* Readable.from's undelivered tail: retained at construction, same as
   * the buffered entries above and released the same way. */
  for (size_t i = st->r.pend_i; i < st->r.pend_n; i++) scr_stream_entry_release(st, st->r.pend[i]);
  free(st->r.pend);
  if (st->r.agen) {
    /* The sink's ctx is THIS stream: clear it before the memory goes, so a
     * request still in flight settles into nothing instead of a dangling
     * pointer. The request holds its own reference to the handle, so this
     * release cannot free a generator whose fiber is still parked. */
    scr_agen_sink_detach(st->r.agen);
    scr_gen_release(st->r.agen);
  }
  if (st->r.agen_close_err) scr_error_release(st->r.agen_close_err);
  if (st->r.enc) scr_str_release(st->r.enc);
  if (st->r.push_enc) scr_str_release(st->r.push_enc);
  if (!gc && st->r.next_waiter) scr_promise_release(st->r.next_waiter);
  if (!gc) {
    if (st->r.read_cb) scr_closure_release(st->r.read_cb);
    if (st->w.write_cb) scr_closure_release(st->w.write_cb);
    if (st->w.final_cb) scr_closure_release(st->w.final_cb);
    if (st->w.inflight_cb) scr_closure_release(st->w.inflight_cb);
    if (st->transform_cb) scr_closure_release(st->transform_cb);
    if (st->flush_cb) scr_closure_release(st->flush_cb);
    if (st->destroy_cb) scr_closure_release(st->destroy_cb);
    for (size_t i = 0; i < st->w.end_cbs_n; i++) scr_closure_release(st->w.end_cbs[i]);
    for (size_t i = 0; i < st->fin.n; i++) scr_closure_release(st->fin.cb[i]);
    for (size_t i = 0; i < st->pipes.n; i++) scr_stream_release(st->pipes.dst[i]);
    for (size_t i = 0; i < st->drain_srcs.n; i++) scr_stream_release(st->drain_srcs.src[i]);
  }
  for (size_t i = st->w.head; i < st->w.n; i++) {
    scr_bytes_release(st->w.q[i].chunk);
    if (!gc && st->w.q[i].cb) scr_closure_release(st->w.q[i].cb);
  }
  free(st->w.q);
  free(st->w.end_cbs);
  free(st->fin.cb);
  free(st->fin.inv);
  free(st->pipes.dst);
  free(st->pipes.end);
  free(st->drain_srcs.src);
  scr_fs_backing_drop(st->fs); /* closes a still-open fd — no leak on any path */
  if (!gc) scr_dyn_release(st->sym_bag); /* traced below: the collector accounts for it itself */
  if (!gc) scr_dyn_release(st->dyn_self);
  /* The generic native backing (scr_zlib_stream.c's inflater today):
   * runs on BOTH teardown paths, so an inflateEnd is never skipped. */
  if (st->ext_drop != NULL) st->ext_drop(st->ext);
  free(st);
}

/* The compiler-emitted subclass RC/trace entry points: a user `extends
 * Readable` struct embeds the ScrStream prefix (vt, registry, display
 * name, state pointer), so its emitted teardown/trace delegate the STATE
 * here (the registry rides scr_emitter_reg_* like any emitter subclass).
 * NULL-safe: an exception before super(options) leaves st unset. */
void scr_stream_st_release(ScrStreamState *st) { scr_stream_state_drop(st, false); }
void scr_stream_st_gcfree(ScrStreamState *st) { scr_stream_state_drop(st, true); }

void scr_stream_st_trace(ScrStreamState *st, ScrTraceVisit visit, void *ctx) {
  if (!st) return;
  if (st->r.next_waiter) visit(st->r.next_waiter, ctx);
  if (st->sym_bag) visit(st->sym_bag, ctx);
  if (st->dyn_self) visit(st->dyn_self, ctx);
  if (st->r.read_cb) visit(st->r.read_cb, ctx);
  if (st->w.write_cb) visit(st->w.write_cb, ctx);
  if (st->w.final_cb) visit(st->w.final_cb, ctx);
  if (st->w.inflight_cb) visit(st->w.inflight_cb, ctx);
  if (st->transform_cb) visit(st->transform_cb, ctx);
  if (st->flush_cb) visit(st->flush_cb, ctx);
  if (st->destroy_cb) visit(st->destroy_cb, ctx);
  for (size_t i = 0; i < st->w.end_cbs_n; i++) visit(st->w.end_cbs[i], ctx);
  for (size_t i = 0; i < st->fin.n; i++) visit(st->fin.cb[i], ctx);
  for (size_t i = st->w.head; i < st->w.n; i++) {
    if (st->w.q[i].cb) visit(st->w.q[i].cb, ctx);
  }
  for (size_t i = 0; i < st->pipes.n; i++) visit(st->pipes.dst[i], ctx);
  for (size_t i = 0; i < st->drain_srcs.n; i++) visit(st->drain_srcs.src[i], ctx);
}

void scr_stream_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  ScrStream *s = obj;
  scr_emitter_reg_trace(s->reg, visit, ctx);
  scr_stream_st_trace(s->st, visit, ctx);
}

static void scr_stream_gcfree(void *obj) {
  ScrStream *s = obj;
  scr_emitter_reg_gcfree(s->reg);
  scr_stream_state_drop(s->st, true);
  scr_obj_free_note();
  scr_cyc_free(obj);
}

static void scr_stream_release_direct(void *obj) {
  ScrStream *s = obj;
  if (--s->rc == 0) {
    scr_cyc_on_dead(s);
    scr_emitter_reg_drop(s->reg);
    scr_stream_state_drop(s->st, false);
    scr_obj_free_note();
    scr_cyc_free(s);
  } else {
    scr_cyc_on_release(s);
  }
}

ScrStream *scr_stream_retain(ScrStream *s) {
  if (s && s->rc != SIZE_MAX) {
    s->rc++;
    scr_cyc_mark_live(s);
  }
  return s;
}

void scr_stream_release(ScrStream *s) {
  if (!s || s->rc == SIZE_MAX) return;
  s->vt->release(s);
}

void *scr_stream_retain_v(void *s) { return scr_stream_retain(s); }
void scr_stream_release_v(void *s) { scr_stream_release(s); }

/* ── the tick queue (the nextTick stand-in) ───────────────────────────── */

typedef enum {
  SCR_ST_RESUME,        /* resume_: read(0) kick, 'resume', flow */
  SCR_ST_READABLE,      /* emitReadable_: 'readable', then flow */
  SCR_ST_END,           /* endReadableNT: 'end', autoDestroy/half-open */
  SCR_ST_MAYBE_MORE,    /* maybeReadMore_: refill toward hwm */
  SCR_ST_AFTER_WRITE,   /* deferred afterWrite (sync completion) */
  SCR_ST_FINISH,        /* 'finish', end cbs, autoDestroy */
  SCR_ST_ERROR,         /* 'error' with the owned payload */
  SCR_ST_CLOSE,         /* 'close' (when emitClose) */
  SCR_ST_END_W,         /* half-open: end the writable side */
  SCR_ST_WCB_ERR,       /* a failed write's user cb (called plain) */
  SCR_ST_NEXT_WAKE,     /* emitReadable_'s wake of a parked for-await: the
                         * READ happens here, not at the push */
  SCR_ST_NEXT_EOF,      /* a parked for-await's EOF sentinel, AFTER 'end' */
  SCR_ST_FIN,           /* notify finished()/pipeline watchers (already-
                         * terminal registration) */
} ScrStreamTickOp;

typedef struct ScrStreamTick {
  ScrStream *s; /* owned */
  ScrStreamTickOp op;
  ScrError *err;   /* owned or NULL (SCR_ST_ERROR) */
  ScrClosure *cb;  /* owned or NULL (SCR_ST_AFTER_WRITE / SCR_ST_WCB_ERR) */
  struct ScrStreamTick *next;
} ScrStreamTick;

static ScrStreamTick *scr_st_head = NULL;
static ScrStreamTick *scr_st_tail = NULL;

static void scr_stream_dispatch_one(void);

static void scr_st_tick(ScrStream *s, ScrStreamTickOp op, ScrError *err /*moves*/,
                        ScrClosure *cb /*moves*/) {
  ScrStreamTick *t = calloc(1, sizeof *t);
  if (!t) scr_stream_oom();
  t->s = scr_stream_retain(s);
  t->op = op;
  t->err = err;
  t->cb = cb;
  if (scr_st_tail) scr_st_tail->next = t;
  else scr_st_head = t;
  scr_st_tail = t;
  /* One marker per tick on the USER nextTick queue: stream emissions are
   * process.nextTicks in Node (resume_, emitReadable_, endReadableNT,
   * afterWrite, ...), so they must interleave with user nextTicks in
   * enqueue order — a `push(); on('data'); process.nextTick(assert)`
   * sequence sees its data before the assert runs. The station dispatch
   * below stays as the drain of anything a marker never reached. */
  scr_next_tick_raw(&scr_stream_dispatch_one);
}

static bool scr_stream_ticks_pending(void) { return scr_st_head != NULL; }

/* ── emit helpers ─────────────────────────────────────────────────────── */

static bool scr_stream_emit0(ScrStream *s, const char *name) {
  ScrStr *n = scr_str_new(name, strlen(name));
  bool had = scr_emitter_emit((ScrEmitter *)s, n);
  scr_str_release(n);
  return had;
}

static void scr_stream_emit_stream(ScrStream *s, const char *name, ScrStream *payload) {
  ScrStr *n = scr_str_new(name, strlen(name));
  scr_emitter_emit((ScrEmitter *)s, n, payload);
  scr_str_release(n);
}

/* 'error': unhandled throws the payload (Node's crash), via the emitter's
 * error contract. Borrows err. */
static void scr_stream_emit_error(ScrStream *s, ScrError *err) {
  ScrStr *n = scr_str_new("error", 5);
  scr_emitter_emit_error((ScrEmitter *)s, n, err);
  scr_str_release(n);
}

static ScrError *scr_stream_mkerr(const char *code, const char *msg) {
  ScrStr *m = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  scr_error_set_code(e, code);
  return e;
}

/* ── forward decls ────────────────────────────────────────────────────── */

static void scr_stream_flow(ScrStream *s);
static void scr_stream_emit_readable_now(ScrStream *s);
static void scr_stream_maybe_read_more(ScrStream *s);
static void scr_stream_finish_maybe(ScrStream *s);
static void scr_stream_clear_buffer(ScrStream *s);
static void scr_stream_do_destroy(ScrStream *s, ScrError *err /*borrowed*/);
static void scr_stream_notify_finished(ScrStream *s);
static void *scr_stream_read_n(ScrStream *s, double size);
static void scr_stream_settle_next(ScrStream *s);
static void scr_stream_agen_read(ScrStream *s);
static void scr_stream_agen_close(ScrStream *s, ScrError *err /*borrowed*/);
static ScrStream *scr_stream_alloc(const ScrVt *vt, const char *cls, bool has_r, bool has_w,
                                    double rhwm, double whwm, bool auto_destroy,
                                    bool emit_close, bool allow_half_open);

/* errorOrDestroy: autoDestroy (the default) destroys with the error;
 * otherwise the error emits on a tick. Borrows err. */
static void scr_stream_error_or_destroy(ScrStream *s, ScrError *err) {
  ScrStreamState *st = s->st;
  if (st->destroyed) return; /* err stays the caller's borrow */
  if (st->auto_destroy) {
    scr_stream_do_destroy(s, err);
  } else {
    if (!st->errored) st->errored = scr_error_retain(err);
    if (!st->error_scheduled) {
      st->error_scheduled = true;
      scr_st_tick(s, SCR_ST_ERROR, scr_error_retain(err), NULL);
    }
    scr_stream_settle_next(s); /* a parked for-await takes its wake tick */
  }
}

/* ── readable internals ───────────────────────────────────────────────── */

static void scr_stream_rbuf_push(ScrStreamState *st, void *chunk /*moves*/, bool front) {
  if (st->r.n == st->r.cap) {
    st->r.cap = st->r.cap ? st->r.cap * 2 : 4;
    st->r.buf = realloc(st->r.buf, st->r.cap * sizeof *st->r.buf);
    if (!st->r.buf) scr_stream_oom();
  }
  if (front) {
    /* unshift: head_off must be zero (only buf[0] is partially consumed,
     * and unshift with a part-read head keeps the remainder intact by
     * materializing it first — the caller slices). */
    memmove(st->r.buf + 1, st->r.buf, st->r.n * sizeof *st->r.buf);
    st->r.buf[0] = chunk;
  } else {
    st->r.buf[st->r.n] = chunk;
  }
  st->r.n++;
  st->r.length += scr_stream_entry_len(st, chunk);
}

/* Takes n units (n <= length; bytes, or chars once encoded) off the
 * buffer head as one +1 Buffer / string.
 *
 * `fresh` (optional) answers WHICH of the three return paths ran, and it
 * has to be answered HERE because no caller can re-derive it: the take
 * destroys the very state the test would read (head_off, buf[0] and its
 * length). The three paths differ in who else can still observe the
 * payload, which is the only thing a sharing boxer may depend on:
 *
 *   whole-chunk fast path  the buffered entry handed out AS-IS. The
 *                          array's +1 moves to the caller, but that entry
 *                          was built as `scr_bytes_retain(chunk)` in
 *                          scr_stream_add_chunk, so the PRODUCER still
 *                          holds the same payload; it may be a VIEW
 *                          (ScrBytes.backing, an interior pointer into a
 *                          larger owner that it keeps alive); and its
 *                          flavor is whatever the producer stamped, which
 *                          for a socket or fs read is UNKNOWN. ALIASED —
 *                          `fresh` stays false.
 *   string path            a +1 ScrStr, not a bytes answer at all; the
 *                          callers' `encoded` arm takes it. false.
 *   bytes concat path      a buffer built right here out of scr_bytes_new
 *                          + scr_bytes_stamp_buffer, filled by memcpy from
 *                          entries this call then drops: rc 1, backing
 *                          NULL, flavor BUFFER, referenced by nobody else.
 *                          `fresh` is true ONLY here.
 *
 * Note the fast path precedes the `encoded` test, so it answers for BOTH
 * element kinds; that is why `fresh` is a property of the path and not of
 * the buffer mode. */
static void *scr_stream_rbuf_take_f(ScrStreamState *st, size_t n, bool *fresh) {
  if (fresh) *fresh = false;
  void *first = st->r.n > 0 ? st->r.buf[0] : NULL;
  if (first && st->r.head_off == 0 && scr_stream_entry_len(st, first) == n) {
    /* whole-chunk fast path: hand the buffered chunk out as-is */
    memmove(st->r.buf, st->r.buf + 1, (st->r.n - 1) * sizeof *st->r.buf);
    st->r.n--;
    st->r.length -= n;
    return first;
  }
  if (st->r.encoded) {
    /* string mode: slice by JS string units (Node's fromList over
     * strings), concatenating across entries. */
    ScrStr *out = NULL;
    size_t at = 0;
    while (at < n) {
      ScrStr *head = st->r.buf[0];
      size_t head_len = (size_t)scr_str_utf16_len(head);
      size_t avail = head_len - st->r.head_off;
      size_t take = avail < n - at ? avail : n - at;
      ScrStr *piece = scr_str_slice(head, (double)st->r.head_off, (double)(st->r.head_off + take));
      if (out == NULL) {
        out = piece;
      } else {
        ScrStr *joined = scr_str_concat(out, piece);
        scr_str_release(out);
        scr_str_release(piece);
        out = joined;
      }
      at += take;
      st->r.head_off += take;
      if (st->r.head_off == head_len) {
        scr_str_release(head);
        memmove(st->r.buf, st->r.buf + 1, (st->r.n - 1) * sizeof *st->r.buf);
        st->r.n--;
        st->r.head_off = 0;
      }
    }
    st->r.length -= n;
    return out;
  }
  ScrBytes *out = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)n));
  if (fresh) *fresh = true; /* built here, out of entries this call drops */
  size_t at = 0;
  while (at < n) {
    ScrBytes *head = st->r.buf[0];
    size_t avail = head->len - st->r.head_off;
    size_t take = avail < n - at ? avail : n - at;
    memcpy(out->data + at, head->data + st->r.head_off, take);
    at += take;
    st->r.head_off += take;
    if (st->r.head_off == head->len) {
      scr_bytes_release(head);
      memmove(st->r.buf, st->r.buf + 1, (st->r.n - 1) * sizeof *st->r.buf);
      st->r.n--;
      st->r.head_off = 0;
    }
  }
  st->r.length -= n;
  return out;
}

static void *scr_stream_rbuf_take(ScrStreamState *st, size_t n) {
  return scr_stream_rbuf_take_f(st, n, NULL);
}

/* emit('data', chunk) + pipe delivery. Borrows chunk (a Buffer, or a
 * string once encoded). The emit ABI carries BOTH payload slots — the
 * bytes chunk and the string chunk, exactly one non-NULL — and the
 * compiler's stream-data listener thunks dispatch on which (typed
 * listeners unwrap their declared side; dyn listeners box by tag). */
/* The objectMode payload of the 'data' emission in flight (BORROWED, NULL
 * outside one). An object chunk rides no bytes/string slot: the compiler's
 * 'data' thunks read it through scr_stream_data_dyn_cur (a dyn listener
 * boxes it; a typed Buffer/string listener refuses it with a TypeError). */
static ScrDyn *scr_stream_data_dyn = NULL;
ScrDyn *scr_stream_data_dyn_cur(void) { return scr_stream_data_dyn; }

static void scr_stream_emit_data_dyn(ScrStream *s, ScrDyn *d) {
  ScrStreamState *st = s->st;
  ScrStr *n = scr_str_new("data", 4);
  ScrDyn *saved = scr_stream_data_dyn;
  scr_stream_data_dyn = d;
  scr_emitter_emit((ScrEmitter *)s, n, NULL, NULL);
  scr_stream_data_dyn = saved;
  scr_str_release(n);
  if (scr_exc_pending()) return;
  /* Pipe destinations are byte writables (objectMode writables are not
   * lowered): Node's Writable.write refuses the object with
   * ERR_INVALID_ARG_TYPE, and the error lands on the DESTINATION
   * (errorOrDestroy: 'error' then 'close'); the pipe unhooks it and the
   * source pauses. Measured on $NODE_CI (v24.15.0): see readobj2 lab. */
  for (size_t i = 0; i < st->pipes.n;) {
    ScrStream *dst = st->pipes.dst[i];
    if (dst->st->destroyed) {
      scr_stream_release(scr_stream_unpipe(s, dst));
      if (scr_exc_pending()) return;
      continue;
    }
    char detail[256];
    const char *got = scr_dyn_specific_type(d, detail, sizeof detail);
    char msg[400];
    int ml = snprintf(msg, sizeof msg,
        "The \"chunk\" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received %s", got);
    ScrStr *ms = scr_str_new(msg, (size_t)ml);
    ScrError *e = scr_error_new(SCR_ERR_TYPE, ms);
    scr_str_release(ms);
    e->code = scr_str_new("ERR_INVALID_ARG_TYPE", 20);
    scr_stream_error_or_destroy(dst, e);
    scr_error_release(e);
    if (scr_exc_pending()) return;
    /* the destination is destroyed now: the next pass unhooks it (unpipe
     * pauses the source, as Node's does when no pipe remains) */
  }
}

static void scr_stream_emit_data(ScrStream *s, void *chunk) {
  ScrStreamState *st = s->st;
  if (st->r.dyn_entries) {
    scr_stream_emit_data_dyn(s, (ScrDyn *)chunk);
    return;
  }
  ScrBytes *b = st->r.encoded ? NULL : (ScrBytes *)chunk;
  ScrStr *str = st->r.encoded ? (ScrStr *)chunk : NULL;
  ScrStr *n = scr_str_new("data", 4);
  scr_emitter_emit((ScrEmitter *)s, n, b, str);
  scr_str_release(n);
  if (scr_exc_pending()) return;
  /* pipe delivery, with backpressure: a full destination pauses us until
   * its 'drain'. Encoded sources write the string (utf8 bytes at the
   * destination — Node writes the decoded string through). */
  for (size_t i = 0; i < st->pipes.n;) {
    ScrStream *dst = st->pipes.dst[i];
    if (dst->st->destroyed) {
      /* Node's pipe cleanup: a destroyed destination unhooks (the
       * onerror/onclose → unpipe path) and pauses the source — writing
       * after destroy would drop the error silently and spin an infinite
       * synchronous flow over an endless source. */
      scr_stream_release(scr_stream_unpipe(s, dst));
      if (scr_exc_pending()) return;
      continue; /* the pipes array shifted down over i */
    }
    bool ok = b ? scr_stream_write(dst, b, NULL) : scr_stream_write_str(dst, str, NULL);
    if (scr_exc_pending()) return;
    i++;
    if (!ok && !dst->st->destroyed) {
      ScrStreamState *dstt = dst->st;
      /* register once */
      bool already = false;
      for (size_t j = 0; j < dstt->drain_srcs.n; j++) {
        if (dstt->drain_srcs.src[j] == s) already = true;
      }
      if (!already) {
        if (dstt->drain_srcs.n == dstt->drain_srcs.cap) {
          dstt->drain_srcs.cap = dstt->drain_srcs.cap ? dstt->drain_srcs.cap * 2 : 2;
          dstt->drain_srcs.src = realloc(dstt->drain_srcs.src, dstt->drain_srcs.cap * sizeof *dstt->drain_srcs.src);
          if (!dstt->drain_srcs.src) scr_stream_oom();
        }
        dstt->drain_srcs.src[dstt->drain_srcs.n++] = scr_stream_retain(s);
        st->await_drain++;
        st->r.flowing = 0;
      }
    }
  }
}

static void scr_stream_emit_readable_nt(ScrStream *s) {
  ScrStreamState *st = s->st;
  st->r.need_readable = false; /* Node's emitReadable clears the ask */
  if (!st->r.emitted_readable) {
    st->r.emitted_readable = true;
    scr_st_tick(s, SCR_ST_READABLE, NULL, NULL);
  }
}

static void scr_stream_end_readable(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->r.end_emitted || st->r.end_scheduled) return;
  st->r.end_scheduled = true;
  scr_st_tick(s, SCR_ST_END, NULL, NULL);
}

/* A user `_read` that THREW. Node's Readable.prototype.read wraps the
 * `this._read(...)` call in try/catch and hands what it threw to
 * errorOrDestroy — the stream emits 'error' then 'close' and the process
 * keeps running; the exception never escapes read(). scriptc let it
 * escape, so a throwing _read crashed the process with the uncaught
 * report while Node exited 0 (corpus 4781 pins the difference).
 *
 * ONLY an Error payload lands here: the stream's error slot is an
 * ScrError (st->errored, scr_stream_error_or_destroy), so a thrown
 * number/string/bool has no representation as a stream error and keeps
 * propagating exactly as every payload did before. Node emits those
 * unchanged; naming that gap is honest, inventing an Error around them
 * would not be. */
static void scr_stream_read_threw(ScrStream *s) {
  if (!scr_exc_pending()) return;
  ScrExcCell *cell = scr_exc_current_cell();
  if (cell->kind != SCR_EXC_OBJ || cell->payload == NULL) return;
  if (!scr_error_is(cell->payload)) return;
  ScrError *e = scr_error_retain((ScrError *)cell->payload);
  scr_exc_clear();
  scr_stream_error_or_destroy(s, e);
  scr_error_release(e);
}

/* The user _read call (reading guard + sync flag). Absent read cb means
 * ERR_METHOD_NOT_IMPLEMENTED, Node's contract. */
static void scr_stream_call_read(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->r.read_cb == NULL && st->r.agen != NULL) {
    /* Readable.from(asyncGenerator): one pull per _read, and only while
     * none is in flight — Node's from() guards with the same `reading`
     * flag. The answer arrives through scr_stream_agen_sink, which is
     * where the push (and the decision to pull again) lives. */
    st->r.in_read_sync = true;
    scr_stream_agen_read(s);
    st->r.in_read_sync = false;
    return;
  }
  if (st->r.read_cb == NULL && st->r.object_entries && !st->r.dyn_entries) {
    /* Readable.from: the parked source IS the generator — one entry per
     * _read, then EOF, which is what Node's from() wrapper does. The
     * push side is add_chunk's tail minus the decode (these entries are
     * already in their final form) and minus the direct-emit fast path
     * (a _read push is never the async case that one is for). */
    if (!st->r.from_open) {
      st->r.in_read_sync = false;
      return;
    }
    st->r.in_read_sync = true;
    if (st->r.pend_i < st->r.pend_n) {
      scr_stream_rbuf_push(st, st->r.pend[st->r.pend_i++], false);
      if (st->r.need_readable) scr_stream_emit_readable_nt(s);
      scr_stream_maybe_read_more(s);
      if (!scr_exc_pending()) scr_stream_settle_next(s);
    } else {
      st->r.from_open = false;
      scr_stream_push_null(s);
    }
    st->r.in_read_sync = false;
    return;
  }
  if (st->r.read_cb == NULL && !st->is_transform && !st->passthrough) {
    ScrError *e = scr_stream_mkerr("ERR_METHOD_NOT_IMPLEMENTED", "The _read() method is not implemented");
    scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return;
  }
  if (st->r.read_cb == NULL) {
    /* transform reads are push-driven; the attempt still clears the
     * initial sync flag (Node's Transform._read ran). Node's _read also
     * releases a parked transform callback (kCallback) below the hwm. */
    st->r.in_read_sync = false;
    if (st->w.theld && st->r.length < st->r.hwm) {
      st->w.theld = false;
      scr_stream_write_done(s, NULL);
    }
    return;
  }
  st->r.reading = true;
  st->r.in_read_sync = true;
  st->r.read_inv(st->r.read_cb, s, (double)st->r.hwm);
  st->r.in_read_sync = false;
  /* Node's read() catches what _read threw (see scr_stream_read_threw):
   * the caller's `if (scr_exc_pending())` bail-outs then never fire for
   * an Error, which is what lets read() continue exactly as Node's does
   * after its catch. */
  scr_stream_read_threw(s);
}

/* readableAddChunk. Borrows chunk (retains its own ref). Returns the
 * below-hwm answer. Encoded streams decode the bytes through the
 * StringDecoder first (Node decodes at push); an empty decode (a partial
 * multi-byte tail held pending) adds nothing but still clears the
 * reading flag. */
static bool scr_stream_add_chunk(ScrStream *s, ScrBytes *chunk, bool front) {
  ScrStreamState *st = s->st;
  if (!st->has_r) {
    ScrError *e = scr_stream_mkerr("ERR_STREAM_PUSH_AFTER_EOF", "push on a Writable (no readable side)");
    scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return false;
  }
  if (st->r.ended && !front) {
    ScrError *e = scr_stream_mkerr("ERR_STREAM_PUSH_AFTER_EOF", "stream.push() after EOF");
    scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return false;
  }
  if (st->destroyed) return false;
  if (!front) st->r.reading = false;
  void *entry;
  size_t entry_len;
  if (st->r.encoded) {
    ScrStr *dec = scr_strdec_write(st->r.enc, st->r.dec_pending, chunk);
    st->r.dec_pending = scr_strdec_next(st->r.enc, st->r.dec_pending, chunk);
    entry_len = (size_t)scr_str_utf16_len(dec);
    if (entry_len == 0) {
      scr_str_release(dec);
      if (!front) scr_stream_maybe_read_more(s);
      return !st->r.ended && (st->r.length < st->r.hwm || st->r.length == 0);
    }
    entry = dec; /* owned */
  } else {
    entry = scr_bytes_retain(chunk);
    entry_len = chunk->len;
  }
  if (entry_len > 0 &&
      st->r.flowing == 1 && st->r.length == 0 && !st->r.in_read_sync && !front &&
      (scr_emitter_has((ScrEmitter *)s, "data") || st->pipes.n > 0)) {
    /* the direct-emit fast path: flowing, empty buffer, async push */
    if (st->r.emitted_readable) st->r.emitted_readable = false;
    scr_stream_emit_data(s, entry);
    scr_stream_entry_release(st, entry);
    if (scr_exc_pending()) return false;
  } else {
    scr_stream_rbuf_push(st, entry, front);
    if (st->r.need_readable) scr_stream_emit_readable_nt(s);
  }
  if (!front) scr_stream_maybe_read_more(s);
  scr_stream_settle_next(s); /* a parked for-await takes its wake tick */
  return !st->r.ended && (st->r.length < st->r.hwm || st->r.length == 0);
}

static void scr_stream_maybe_read_more(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->r.maybe_more_scheduled || st->r.reading || st->r.ended || st->destroyed) return;
  if (!(st->r.length < st->r.hwm && (st->r.flowing == 1 || st->r.need_readable))) return;
  st->r.maybe_more_scheduled = true;
  scr_st_tick(s, SCR_ST_MAYBE_MORE, NULL, NULL);
}

/* howMuchToRead + fromList + the doRead discipline: readable.read().
 * Answers a +1 Buffer — or a +1 string once encoded (lengths and the
 * size argument then count JS string units, Node's encoded accounting). */
static void *scr_stream_read_n(ScrStream *s, double size) {
  ScrStreamState *st = s->st;
  bool absent = size < 0;
  size_t n = 0;
  if (!absent) {
    n = (size_t)size;
    if (n > st->r.hwm) {
      /* Node grows hwm to the next power of two above n */
      size_t h = st->r.hwm;
      while (h < n) h *= 2;
      st->r.hwm = h;
    }
  }
  /* Node's read(): `if (n !== 0) state.emittedReadable = false` — the
   * absent form is NaN there, which also clears; only read(0) keeps it. */
  if (absent || n != 0) st->r.emitted_readable = false;
  if (!absent && n == 0 && st->r.need_readable &&
      (st->r.length >= st->r.hwm || st->r.ended)) {
    if (st->r.length == 0 && st->r.ended) scr_stream_end_readable(s);
    else scr_stream_emit_readable_nt(s);
    return NULL;
  }
  /* howMuchToRead */
  size_t want;
  if (st->r.object_entries) {
    /* objectMode-style: one whole entry per read, whatever n says */
    want = st->r.length > 0 ? 1 : 0;
  } else if (absent) {
    want = st->r.flowing == 1 && st->r.n > 0
        ? scr_stream_entry_len(st, st->r.buf[0]) - st->r.head_off
        : st->r.length;
  } else {
    want = n <= st->r.length ? n : (st->r.ended ? st->r.length : 0);
  }
  if (want == 0 && st->r.ended) {
    if (st->r.length == 0) scr_stream_end_readable(s);
    return NULL;
  }
  bool do_read = st->r.need_readable || st->r.length == 0 ||
                 st->r.length - want < st->r.hwm;
  if (st->r.ended || st->r.reading || st->destroyed || st->errored) do_read = false;
  if (do_read) {
    if (st->r.length == 0) st->r.need_readable = true;
    scr_stream_call_read(s);
    if (scr_exc_pending()) return NULL;
    /* a synchronous push may have refilled */
    if (!st->r.reading) {
      if (st->r.object_entries) {
        want = st->r.length > 0 ? 1 : 0;
      } else if (absent) {
        want = st->r.flowing == 1 && st->r.n > 0
            ? scr_stream_entry_len(st, st->r.buf[0]) - st->r.head_off
            : st->r.length;
      } else {
        want = n <= st->r.length ? n : (st->r.ended ? st->r.length : 0);
      }
    }
  }
  void *ret = want > 0 && want <= st->r.length ? scr_stream_rbuf_take(st, want) : NULL;
  if (ret == NULL) {
    st->r.need_readable = st->r.length <= st->r.hwm;
  } else if (st->r.flowing == 1 && st->r.length == 0) {
    st->r.need_readable = true;
  }
  if (st->r.length == 0) {
    if (!st->r.ended) st->r.need_readable = true;
    if (st->r.ended && !absent && n != want) scr_stream_end_readable(s);
    if (st->r.ended && absent) scr_stream_end_readable(s);
  }
  if (ret != NULL && !st->error_emitted && !st->close_emitted) {
    scr_stream_emit_data(s, ret);
    if (scr_exc_pending()) {
      scr_stream_entry_release(st, ret);
      return NULL;
    }
  }
  return ret;
}

static void scr_stream_flow(ScrStream *s) {
  ScrStreamState *st = s->st;
  while (st->r.flowing == 1 && !scr_exc_pending()) {
    void *b = scr_stream_read_n(s, -1);
    if (b == NULL) break;
    scr_stream_entry_release(st, b);
  }
}

static void scr_stream_resume_kick(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->r.resume_scheduled) return;
  st->r.resume_scheduled = true;
  scr_st_tick(s, SCR_ST_RESUME, NULL, NULL);
}

/* ── the dyn-flavored completion callbacks (the JS lane) ──────────────── */

/* The JS lane's option callbacks and underscore methods declare their
 * parameters implicitly-any: the compiler-emitted invoke thunks box the
 * chunk/encoding/error into dyn, and the COMPLETION callback arrives as
 * a callable dyn function whose glue lands here — arguments arrive as
 * borrowed dyn values: the error is null/undefined (none), an
 * error-shaped object ({message}), or a string; transform/flush data is
 * bytes, a string, or absent. clo->caps[0] boxes the retained stream. */

static ScrError *scr_stream_dyn_err(ScrDyn *const *args, size_t argc) {
  if (argc < 1) return NULL;
  const ScrDyn *a = args[0];
  if (a->kind == SCR_DYN_UNDEF || a->kind == SCR_DYN_NULL) return NULL;
  if (a->kind == SCR_DYN_STR) {
    ScrError *e = scr_error_new(SCR_ERR_ERROR, a->v.str);
    return e;
  }
  /* An Error instance is the error itself (same object, class and message). */
  if ((a->kind == SCR_DYN_OBJ || a->kind == SCR_DYN_OBJINST) && scr_dyn_instanceof_error(a)) return scr_error_from_dyn(a);
  if (a->kind == SCR_DYN_OBJ) {
    ScrDyn *m = scr_dyn_obj_get((ScrDyn *)a, "message", 7);
    ScrStr *msg = m && m->kind == SCR_DYN_STR ? scr_str_retain(m->v.str) : scr_str_new("", 0);
    ScrError *e = scr_error_new(SCR_ERR_ERROR, msg);
    scr_str_release(msg);
    return e;
  }
  /* any other truthy value: Node would wrap it — approximate with "" */
  ScrStr *empty = scr_str_new("", 0);
  ScrError *e = scr_error_new(SCR_ERR_ERROR, empty);
  scr_str_release(empty);
  return e;
}

static ScrStream *scr_stream_dyn_recv(ScrClosure *clo) {
  return scr_box_get_ref(clo->caps[0]);
}

static ScrDyn *scr_stream_done_dyn_ret(void) { return scr_dyn_retain(scr_dyn_undefined()); }

ScrDyn *scr_stream_done_dyn_w(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrStream *s = scr_stream_dyn_recv(clo);
  scr_stream_write_done(s, scr_stream_dyn_err(args, argc));
  scr_stream_release(s);
  return scr_stream_done_dyn_ret();
}

ScrDyn *scr_stream_done_dyn_f(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrStream *s = scr_stream_dyn_recv(clo);
  scr_stream_final_done(s, scr_stream_dyn_err(args, argc));
  scr_stream_release(s);
  return scr_stream_done_dyn_ret();
}

ScrDyn *scr_stream_done_dyn_d(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrStream *s = scr_stream_dyn_recv(clo);
  scr_stream_destroy_done(s, scr_stream_dyn_err(args, argc));
  scr_stream_release(s);
  return scr_stream_done_dyn_ret();
}

static void scr_stream_dyn_data(ScrDyn *const *args, size_t argc,
                                ScrBytes **data, ScrStr **data_str) {
  *data = NULL;
  *data_str = NULL;
  if (argc < 2) return;
  const ScrDyn *a = args[1];
  if (a->kind == SCR_DYN_BYTES) *data = scr_dyn_bytes_copy_out(a);
  else if (a->kind == SCR_DYN_STR) *data_str = scr_str_retain(a->v.str);
}

ScrDyn *scr_stream_done_dyn_t(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrStream *s = scr_stream_dyn_recv(clo);
  ScrBytes *data;
  ScrStr *data_str;
  scr_stream_dyn_data(args, argc, &data, &data_str);
  scr_stream_transform_done(s, scr_stream_dyn_err(args, argc), data, data_str);
  scr_stream_release(s);
  return scr_stream_done_dyn_ret();
}

ScrDyn *scr_stream_done_dyn_l(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrStream *s = scr_stream_dyn_recv(clo);
  ScrBytes *data;
  ScrStr *data_str;
  scr_stream_dyn_data(args, argc, &data, &data_str);
  scr_stream_flush_done(s, scr_stream_dyn_err(args, argc), data, data_str);
  scr_stream_release(s);
  return scr_stream_done_dyn_ret();
}

/* The completion callback of a parameter TYPED `Function` (a JSDoc
 * `@param {Function} cb` -- ws's Receiver._write): a closure of
 * func(...dyn)=>dyn, whose ABI is one owned dyn ARRAY packing the call's
 * arguments. Only the first two entries are ever read (error, data), so
 * the pack is unpacked into the borrowed-args shape the dyn glue above
 * already takes and the pack is released here. */
#define SCR_STREAM_DONE_PACK(K)                                                      \
  ScrDyn *scr_stream_done_pack_##K(ScrClosure *clo, ScrDyn *pack) {                  \
    size_t argc = (size_t)scr_dyn_arr_len(pack);                                     \
    if (argc > 2) argc = 2;                                                          \
    ScrDyn *args[2] = {NULL, NULL};                                                  \
    for (size_t i = 0; i < argc; i++) args[i] = scr_dyn_arr_at(pack, (double)i);     \
    ScrDyn *r = scr_stream_done_dyn_##K(clo, args, argc);                            \
    scr_dyn_release(pack);                                                           \
    return r;                                                                        \
  }
SCR_STREAM_DONE_PACK(w)
SCR_STREAM_DONE_PACK(f)
SCR_STREAM_DONE_PACK(d)
SCR_STREAM_DONE_PACK(t)
SCR_STREAM_DONE_PACK(l)
#undef SCR_STREAM_DONE_PACK

/* Checked-dynamic chunks (the JS lane's push/write of any-typed values):
 * dispatch by dyn tag — bytes copy out, strings convert utf8, null takes
 * the null path (EOF for push; ERR_STREAM_NULL_VALUES for write), and
 * anything else throws the write TypeError (Node would throw
 * ERR_INVALID_ARG_TYPE — approximated by the same shape). Borrow d. */
/* objectMode push: the value itself is the entry (any JS value; Node's
 * objectMode accounting counts it as one). Mirrors scr_stream_add_chunk. */
static bool scr_stream_add_obj(ScrStream *s, const ScrDyn *d) {
  ScrStreamState *st = s->st;
  if (st->r.ended) {
    ScrError *e = scr_stream_mkerr("ERR_STREAM_PUSH_AFTER_EOF", "stream.push() after EOF");
    scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return false;
  }
  if (st->destroyed) return false;
  st->r.reading = false;
  ScrDyn *entry = scr_dyn_retain((ScrDyn *)d);
  if (st->r.flowing == 1 && st->r.length == 0 && !st->r.in_read_sync &&
      (scr_emitter_has((ScrEmitter *)s, "data") || st->pipes.n > 0)) {
    if (st->r.emitted_readable) st->r.emitted_readable = false;
    scr_stream_emit_data(s, entry);
    scr_stream_entry_release(st, entry);
    if (scr_exc_pending()) return false;
  } else {
    scr_stream_rbuf_push(st, entry, false);
    if (st->r.need_readable) scr_stream_emit_readable_nt(s);
  }
  scr_stream_maybe_read_more(s);
  scr_stream_settle_next(s);
  return !st->r.ended && (st->r.length < st->r.hwm || st->r.length == 0);
}

bool scr_stream_push_dyn(ScrStream *s, const ScrDyn *d) {
  if (s->st->r.dyn_entries && d->kind != SCR_DYN_NULL) return scr_stream_add_obj(s, d);
  switch (d->kind) {
  case SCR_DYN_BYTES: {
    ScrBytes *b = scr_dyn_bytes_copy_out(d);
    bool r = scr_stream_push(s, b);
    scr_bytes_release(b);
    return r;
  }
  case SCR_DYN_STR:
    return scr_stream_push_str(s, d->v.str);
  case SCR_DYN_NULL:
    return scr_stream_push_null(s);
  case SCR_DYN_UNDEF: {
    /* Node: readableAddChunk takes undefined as "no chunk" (not an error):
     * nothing is buffered; the answer is the push predicate. */
    ScrStreamState *st = s->st;
    if (!st->has_r) return false;
    st->r.reading = false;
    scr_stream_maybe_read_more(s);
    return !st->r.ended && (st->r.length < st->r.hwm || st->r.length == 0);
  }
  default: {
    /* Node (byte stream): ERR_INVALID_ARG_TYPE is emitted on the stream
     * ('error', asynchronously) and push answers false. Measured on $NODE_CI. */
    char detail[256];
    const char *got = scr_dyn_specific_type(d, detail, sizeof detail);
    char msg[400];
    int ml = snprintf(msg, sizeof msg,
        "The \"chunk\" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received %s", got);
    ScrStr *ms = scr_str_new(msg, (size_t)ml);
    ScrError *e = scr_error_new(SCR_ERR_TYPE, ms);
    scr_str_release(ms);
    e->code = scr_str_new("ERR_INVALID_ARG_TYPE", 20);
    if (s->st->has_r) scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return false;
  }
  }
}

bool scr_stream_write_dyn(ScrStream *s, const ScrDyn *d, ScrClosure *cb) {
  switch (d->kind) {
  case SCR_DYN_BYTES: {
    ScrBytes *b = scr_dyn_bytes_copy_out(d);
    bool r = scr_stream_write(s, b, cb);
    scr_bytes_release(b);
    return r;
  }
  case SCR_DYN_STR:
    return scr_stream_write_str(s, d->v.str, cb);
  default:
    if (cb) scr_closure_release(cb);
    return scr_stream_write_null(s);
  }
}

/* ── the settle delay (Node's async-iterator turn count) ─────────────── */

/* `for await (const c of stream)` is NOT `await stream.read()` in Node:
 * `Readable.prototype[Symbol.asyncIterator]` is itself an
 * `async function*` (lib/internal/streams/readable.js,
 * createAsyncIterator), so every chunk it hands out pays that wrapper's
 * cost before the loop body runs. Fulfilling the waiter the moment the
 * buffer can answer delivered every chunk EARLY — a skew no byte
 * comparison sees, and one that reorders any program whose loop races
 * another promise chain.
 *
 * Counted against node v25.9.0 with a microtask ruler (a self-chaining
 * `Promise.resolve().then`) rather than read off the spec, in the two
 * states the wrapper can be in:
 *
 *   INLINE — `stream.read()` answered during the iterator's own next():
 *     the buffer held content, or the `_read` it kicked pushed
 *     synchronously. The wrapper reaches `yield chunk`, whose
 *     AsyncGeneratorYield awaits the operand (turn 1) before resolving
 *     the next() promise (turn 2), and the loop's own await IS that
 *     second turn. Two turns; we owe ONE on top of the await.
 *
 *   PARKED — read() answered null and the wrapper is sitting on
 *     `await new Promise(next)` with 'readable'/'end' handlers
 *     registered. The push does not wake it: emitReadable_ does, and
 *     that is a process.nextTick. Three turns follow it, so we owe a
 *     TICK plus TWO on top of the await.
 *
 * The delay is on the settling side, not the consumer's, so it costs the
 * caller no stack and applies identically to the C and LLVM lanes (both
 * emit a call to scr_stream_next_chunk).
 *
 * The two states are held as the STREAM being answered, not as plain
 * flags: a synchronous `_read` may run user code that pushes to a
 * DIFFERENT stream, and that stream's parked loop is still parked — it
 * owes the wake's tick, not this one's inline turn. */
static ScrStream *scr_next_inline = NULL; /* inside its own next_chunk */
static ScrStream *scr_next_waking = NULL; /* on its wake tick */

typedef struct ScrNextSettle {
  ScrPromise *p; /* owned */
  void *v;       /* owned, moved into the fulfil; NULL when err is set */
  void *(*retain)(void *);
  void (*release)(void *);
  ScrError *err; /* owned or NULL: reject with this instead of fulfilling */
  ScrStream *end_after; /* owned or NULL: end the readable side as this fires */
  int hops;      /* microtask turns still owed */
  struct ScrNextSettle *next; /* the tick queue link */
} ScrNextSettle;

static ScrNextSettle *scr_ns_head = NULL;
static ScrNextSettle *scr_ns_tail = NULL;

static void scr_next_settle_fire(ScrNextSettle *ns) {
  if (ns->end_after != NULL) {
    /* Node's endReadable runs inside the read() that EMPTIED the buffer,
     * and for a parked iterator that read is here, not at the push: the
     * 'end' nextTick is enqueued from a microtask and so lands behind
     * every microtask already queued. Enqueuing it at push time put
     * 'end' a whole phase early. */
    scr_stream_end_readable(ns->end_after);
    scr_stream_release(ns->end_after);
    ns->end_after = NULL;
  }
  if (ns->err != NULL) {
    scr_throw_obj(ns->err, &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    scr_promise_reject_pending(ns->p);
  } else {
    scr_promise_fulfill_ref(ns->p, ns->v, ns->retain, ns->release, NULL);
  }
  scr_promise_release(ns->p);
  free(ns);
}

static void scr_next_settle_micro(void *arg) {
  ScrNextSettle *ns = (ScrNextSettle *)arg;
  if (--ns->hops > 0) {
    scr_queue_microtask_raw(&scr_next_settle_micro, ns, NULL);
    return;
  }
  scr_next_settle_fire(ns);
}

/* One marker per parked settle on the user tick queue, so the wake keeps
 * its FIFO place among the stream's own emissions (emitReadable_ is
 * enqueued first, by the push that produced the content) and among user
 * nextTicks. */
static void scr_next_settle_tick(void) {
  ScrNextSettle *ns = scr_ns_head;
  if (ns == NULL) return; /* dropped by teardown */
  scr_ns_head = ns->next;
  if (scr_ns_head == NULL) scr_ns_tail = NULL;
  ns->next = NULL;
  scr_queue_microtask_raw(&scr_next_settle_micro, ns, NULL);
}

static void scr_next_settle_schedule(ScrNextSettle *ns, bool inline_answer,
                                     bool on_wake) {
  if (inline_answer) {
    ns->hops = 1;
    scr_queue_microtask_raw(&scr_next_settle_micro, ns, NULL);
    return;
  }
  if (on_wake) {
    /* already ON the wake tick: only the three turns that follow it. */
    ns->hops = 2;
    scr_queue_microtask_raw(&scr_next_settle_micro, ns, NULL);
    return;
  }
  /* Neither: a settlement the gate in scr_stream_settle_next did not
   * route (a direct fulfil from a stream tick). It still owes the wake's
   * shape, so it takes its own tick. */
  ns->hops = 2;
  if (scr_ns_tail) scr_ns_tail->next = ns;
  else scr_ns_head = ns;
  scr_ns_tail = ns;
  scr_next_tick_raw(&scr_next_settle_tick);
}

/* Fulfil `w` with `v` (moves) once the owed turns have passed. `end_after`
 * (borrowed, may be NULL) is a readable whose 'end' this settlement
 * empties the buffer for. */
static void scr_next_settle_value(ScrStream *s, ScrPromise *w /*moves*/, void *v /*moves*/,
                                  void *(*retain)(void *),
                                  void (*release)(void *),
                                  ScrStream *end_after) {
  ScrNextSettle *ns = (ScrNextSettle *)calloc(1, sizeof *ns);
  if (!ns) scr_stream_oom();
  ns->p = w;
  ns->v = v;
  ns->retain = retain;
  ns->release = release;
  if (end_after) ns->end_after = scr_stream_retain(end_after);
  scr_next_settle_schedule(ns, scr_next_inline == s, scr_next_waking == s);
}

/* The parked iterator read the stream empty and ended: it now enqueues
 * endReadable and parks AGAIN on 'end'. Both of those happen in Node from
 * the microtask the wake resumed, not from the wake tick itself, so the
 * turns are owed BEFORE the 'end' tick is queued rather than after. */
typedef struct ScrNextRepark {
  ScrStream *s; /* owned */
  int hops;
} ScrNextRepark;

static void scr_next_repark_micro(void *arg) {
  ScrNextRepark *rp = (ScrNextRepark *)arg;
  if (--rp->hops > 0) {
    scr_queue_microtask_raw(&scr_next_repark_micro, rp, NULL);
    return;
  }
  ScrStream *s = rp->s;
  free(rp);
  ScrStreamState *st = s->st;
  if (st->r.next_waiter) {
    if (st->r.length == 0 && st->r.ended && !st->r.end_emitted) {
      scr_stream_end_readable(s);
      scr_st_tick(s, SCR_ST_NEXT_EOF, NULL, NULL);
    } else {
      /* content raced in, or 'end' already went out: answer as the wake */
      ScrStream *outer = scr_next_waking;
      scr_next_waking = s;
      scr_stream_settle_next(s);
      scr_next_waking = outer;
    }
  } else {
    st->r.next_wake = false;
  }
  scr_stream_release(s);
}

static void scr_next_repark(ScrStream *s) {
  ScrNextRepark *rp = (ScrNextRepark *)calloc(1, sizeof *rp);
  if (!rp) scr_stream_oom();
  rp->s = scr_stream_retain(s);
  rp->hops = 2;
  scr_queue_microtask_raw(&scr_next_repark_micro, rp, NULL);
}

/* Reject `w` with `err` (moves) once the owed turns have passed. */
static void scr_next_settle_error(ScrStream *s, ScrPromise *w /*moves*/, ScrError *err /*moves*/) {
  ScrNextSettle *ns = (ScrNextSettle *)calloc(1, sizeof *ns);
  if (!ns) scr_stream_oom();
  ns->p = w;
  ns->err = err;
  scr_next_settle_schedule(ns, scr_next_inline == s, scr_next_waking == s);
}

/* ── the for-await surface (readable.nextChunk) ───────────────────────── */

/* Answer the parked waiter with a taken chunk (moves), the EOF sentinel,
 * or dyn-boxed content per next_dyn. The VALUE is built here, at the
 * moment the stream could answer — the buffer take must not slide — and
 * the promise settles the turns later scr_next_settle_value owes. */
static void scr_stream_next_fulfill(ScrStream *s, ScrPromise *w /*moves*/, void *chunk /*moves or NULL=EOF*/,
                                    bool fresh, ScrStream *end_after /*borrowed or NULL*/) {
  ScrStreamState *st = s->st;
  if (st->r.next_dyn) {
    ScrDyn *d;
    if (chunk == NULL) {
      d = scr_dyn_retain(scr_dyn_undefined()); /* the EOF sentinel */
    } else if (st->r.dyn_entries) {
      d = (ScrDyn *)chunk; /* objectMode: the entry IS the value (owned) */
    } else if (st->r.encoded) {
      d = scr_dyn_new_str((ScrStr *)chunk);
      scr_str_release((ScrStr *)chunk);
    } else {
      /* The dyn box of a `for await` chunk. The BOUNDARY constructor
       * shares one refcounted payload where the copying one allocates a
       * second of the same size (scr_runtime.h:5436-5443: "one refcounted
       * payload, two views of it ... exactly Node, which has no copy at
       * all"). Sharing is sound only when nothing else can observe the
       * payload, and that is a property of which scr_stream_rbuf_take_f
       * path ran — not of the chunk, which carries no mark of its origin.
       *
       * `fresh` is the bytes CONCAT path: the take built that buffer out
       * of entries it then released, so the move this function already
       * owns is the only reference, and the stamp the take applies makes
       * scr_dyn_new_bytes_ref's DERIVED `buffer` flag agree with
       * scr_dyn_new_buffer_copy's forced one. (The two constructors are
       * not otherwise interchangeable: the copy forces Buffer-ness on,
       * precisely for producers whose ScrBytes is stamped UNKNOWN.)
       *
       * The whole-chunk fast path is the opposite on every count — the
       * producer still holds the payload, so a write through the JS
       * Buffer would land in it — and keeps the copy.
       *
       * The three predicates RE-CHECK the invariant the flag asserts
       * instead of trusting it. An edit to the take that broke any one of
       * them would publish an aliased payload to JS with no diagnostic,
       * and three compares against a memcpy of the whole chunk cost
       * nothing; they can only ever fall back to the copy. */
      ScrBytes *cb = (ScrBytes *)chunk;
      if (fresh && cb->rc == 1 && scr_bytes_backing(cb) == NULL &&
          cb->flavor == SCR_BF_BUFFER) {
        d = scr_dyn_new_bytes_ref(cb); /* +1; the release below returns to 1 */
      } else {
        d = scr_dyn_new_buffer_copy(cb);
      }
      scr_bytes_release(cb);
    }
    scr_next_settle_value(s, w, d, scr_dyn_retain_v, scr_dyn_release_v, end_after);
  } else {
    ScrBytes *b = chunk ? (ScrBytes *)chunk : scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
    scr_next_settle_value(s, w, b, scr_bytes_retain_v, scr_bytes_release_v, end_after);
  }
}

/* The iterator's read(), and the gate in front of it. Called from every
 * push/eof/destroy transition, but only the two windows that ARE the
 * read — inside the loop's own next_chunk, or on the wake tick that
 * emitReadable_ stands for — go past the gate; every other caller just
 * queues that wake. Past it: an error rejects, buffered content fulfills
 * (one whole entry in from mode, the whole buffer otherwise — Node's
 * iterator read()), EOF fulfills the sentinel, and the settlement itself
 * lands the turns Node's async-generator wrapper costs. */
static void scr_stream_settle_next(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (!st->r.next_waiter) return;
  if (scr_next_inline != s && scr_next_waking != s) {
    /* The push does NOT answer a parked iterator in Node: the wrapper is
     * sitting on `await new Promise(next)` and emitReadable_ — a
     * process.nextTick — is what resumes it, with stream.read() running
     * THERE. Answering from the push both delivered the chunk a whole
     * phase early and emptied the buffer before any 'readable' listener
     * could see it. */
    if (!st->r.next_wake) {
      st->r.next_wake = true;
      scr_st_tick(s, SCR_ST_NEXT_WAKE, NULL, NULL);
    }
    return;
  }
  if (st->errored) {
    ScrPromise *w = st->r.next_waiter;
    st->r.next_waiter = NULL;
    st->r.next_wake = false;
    st->next_err_consumed = true;
    scr_next_settle_error(s, w, scr_error_retain(st->errored));
    return;
  }
  /* Node's read() runs doRead FIRST — the `_read` kick happens while the
   * buffer still holds only what is already there — and takes from the
   * list only afterwards. For a from(asyncGenerator) source that kick IS
   * the next pull, so starting it after the take (or at the loop's next
   * call, which is where it used to start) runs the generator a whole
   * settlement behind the consumer. Reached only from the two windows
   * that ARE the iterator's read: inline, and on the wake. */
  if (!st->r.next_kicking && !st->r.reading && !st->r.ended && !st->destroyed &&
      !st->errored) {
    st->r.next_kicking = true;
    if (st->r.length == 0) st->r.need_readable = true;
    scr_stream_call_read(s);
    st->r.next_kicking = false;
    if (scr_exc_pending()) {
      ScrPromise *w = st->r.next_waiter;
      if (w) {
        st->r.next_waiter = NULL;
        st->r.next_wake = false;
        scr_promise_reject_pending(w);
        scr_promise_release(w);
      }
      return;
    }
    if (!st->r.next_waiter) return; /* a re-entrant settle answered it */
    if (st->errored) {
      ScrPromise *w = st->r.next_waiter;
      st->r.next_waiter = NULL;
      st->r.next_wake = false;
      st->next_err_consumed = true;
      scr_next_settle_error(s, w, scr_error_retain(st->errored));
      return;
    }
  }
  if (st->r.length > 0) {
    ScrPromise *w = st->r.next_waiter;
    st->r.next_waiter = NULL;
    st->r.next_wake = false;
    bool fresh = false;
    void *chunk = scr_stream_rbuf_take_f(st, st->r.object_entries ? 1 : st->r.length, &fresh);
    bool drained = st->r.ended && st->r.length == 0;
    /* inline: this IS the consumer's read(), so 'end' is enqueued now,
     * exactly where Node enqueues it; parked: it rides the settlement. */
    scr_stream_next_fulfill(s, w, chunk, fresh, (drained && scr_next_inline != s) ? s : NULL);
    if (drained && scr_next_inline == s) scr_stream_end_readable(s);
    return;
  }
  if (st->r.ended || st->destroyed) {
    if (st->r.ended && !st->r.end_emitted) {
      /* Node's iterator completes AFTER 'end' (and its autoDestroy):
       * queue the sentinel BEHIND the pending 'end' tick, so code after
       * the loop reads readableEnded/destroyed true.
       *
       * WHERE endReadable is enqueued from decides a whole phase. Node
       * enqueues it inside the read() that found the stream empty and
       * ended — and on the parked path that read runs on the wake, from
       * the microtask the wake resumed, so the 'end' tick lands behind
       * every microtask already queued. Reached inline, the read IS the
       * consumer's, and enqueuing now is exactly right. */
      if (scr_next_inline == s) {
        scr_stream_end_readable(s);
        scr_st_tick(s, SCR_ST_NEXT_EOF, NULL, NULL);
      } else {
        scr_next_repark(s);
      }
      return;
    }
    ScrPromise *w = st->r.next_waiter;
    st->r.next_waiter = NULL;
    st->r.next_wake = false;
    scr_stream_next_fulfill(s, w, NULL, false, NULL);
  }
}

static ScrPromise *scr_stream_next_chunk_impl(ScrStream *s, bool dyn) {
  ScrStreamState *st = s->st;
  ScrPromise *p = scr_promise_new();
  /* Everything settled before this call returns is what Node's read()
   * answers INLINE, and owes the yield's turns rather than the parked
   * wake's tick. Saved and restored: a synchronous _read may itself run
   * user code that iterates another stream. */
  ScrStream *outer_inline = scr_next_inline;
  scr_next_inline = s;
  if (!st->has_r) {
    st->r.next_dyn = dyn;
    scr_stream_next_fulfill(s, scr_promise_retain(p), NULL, false, NULL);
    scr_next_inline = outer_inline;
    return p;
  }
  if (st->r.next_waiter) {
    /* the desugared loop awaits each chunk before asking again */
    static const char msg[] = "concurrent for-await iteration of one stream is not supported yet";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
    scr_promise_reject_pending(p);
    scr_next_inline = outer_inline;
    return p;
  }
  st->r.next_dyn = dyn;
  /* Node's iterator watches the stream with finished() for as long as the
   * stream lives, so an 'error' after the loop was left (destroy(err) then
   * throw, in the body) is never unhandled. */
  st->next_err_consumed = true;
  st->r.next_waiter = scr_promise_retain(p);
  st->r.next_wake = false;
  /* kick a _read and answer from what the stream can give, or park */
  scr_stream_settle_next(s);
  scr_next_inline = outer_inline;
  return p;
}

ScrPromise *scr_stream_next_chunk(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->has_r && st->r.encoded) {
    /* the typed lane's chunk is a Buffer; string chunks would confuse */
    ScrPromise *p = scr_promise_new();
    static const char msg[] =
        "for-await over a stream with an encoding set is not supported yet in "
        "typed code (chunks are Buffers here)";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
    scr_promise_reject_pending(p);
    return p;
  }
  return scr_stream_next_chunk_impl(s, false);
}

ScrPromise *scr_stream_next_chunk_dyn(ScrStream *s) {
  return scr_stream_next_chunk_impl(s, true);
}

/* ── Readable.from over an ASYNC GENERATOR ──────────────────────
 *
 * Node's from() wraps the source in a pull loop (lib/internal/streams/
 * from.js): `_read` starts it if it is not already running, each pass
 * awaits one `iterator.next()`, and the loop CONTINUES only while
 * `readable.push(value)` answers true. With objectMode + highWaterMark 1
 * that answer is false as soon as one entry sits in the buffer, so a
 * paused consumer stops the generator after exactly one chunk -- the
 * back-pressure this bridge exists to preserve. Draining the generator
 * into push() instead would buffer the whole source, and a sticker pack
 * is the whole point of the call site.
 *
 * The three events a byte comparison cannot see, and where each lives:
 *   ORDER          every settlement lands one microtask turn out
 *                  (scr_agen_next_native's contract), so a chunk is never
 *                  delivered earlier than JS delivers it;
 *   BACK-PRESSURE  scr_stream_agen_push answers Node's push() predicate
 *                  and the sink pulls again only on true;
 *   ERRORS         a rejection mid-stream reaches the consumer AT the
 *                  chunk it replaced, through destroy(err) -- not at the
 *                  end, and not as a silently short stream.
 */

/* One entry from the generator into the readable buffer. This is
 * scr_stream_add_chunk's tail: the entry is already in its final form (no
 * decode), and the direct-emit fast path DOES apply -- unlike the parked
 * array branch, this push is the async case that path is for (Node pushes
 * from a promise continuation, with state.sync false). Answers Node's
 * push() return: false means stop pulling. Moves entry. */
static bool scr_stream_agen_push(ScrStream *s, void *entry /*moves*/) {
  ScrStreamState *st = s->st;
  st->r.reading = false;
  if (st->r.flowing == 1 && st->r.length == 0 && !st->r.in_read_sync &&
      (scr_emitter_has((ScrEmitter *)s, "data") || st->pipes.n > 0)) {
    if (st->r.emitted_readable) st->r.emitted_readable = false;
    scr_stream_emit_data(s, entry);
    scr_stream_entry_release(st, entry);
    if (scr_exc_pending()) return false;
  } else {
    scr_stream_rbuf_push(st, entry, false);
    if (st->r.need_readable) scr_stream_emit_readable_nt(s);
  }
  scr_stream_maybe_read_more(s);
  scr_stream_settle_next(s); /* a parked for-await takes its wake tick */
  return !st->r.ended && (st->r.length < st->r.hwm || st->r.length == 0);
}

static void scr_stream_agen_sink(void *ctx, ScrGen *g, bool failed);
static void scr_stream_agen_close_sink(void *ctx, ScrGen *g, bool failed);

/* An in-flight request is a ROOT on the stream, and holds a reference for
 * exactly that reason. In Node the pump is a promise chain that CLOSES
 * OVER the readable, so a `Readable.from(gen())` whose last user-visible
 * reference has gone still finishes: the pending job holds it. Without
 * this the stream was freed the moment its local went out of scope, the
 * settlement arrived with a detached sink, and the source stalled with
 * one chunk delivered — silently, exit 0.
 *
 * The reference is deliberately NOT a traced edge from the generator.
 * A counted edge the collector cannot walk, INTO a cycle-collected
 * object, is what makes a ring through that object read as externally
 * referenced; here that reading is the true one, because a pending job is
 * exactly an external root, and it lasts only until the request settles. */
static void scr_stream_agen_request(ScrStream *s) {
  scr_stream_retain(s);
}

static void scr_stream_agen_request_done(ScrStream *s) {
  scr_stream_release(s);
}

/* Node's from(): `_read` starts the loop unless one is already running. */
static void scr_stream_agen_read(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->r.agen_reading || st->r.agen_closing) return;
  if (st->destroyed || st->r.ended || st->errored) return;
  st->r.agen_reading = true;
  scr_stream_agen_request(s);
  scr_agen_next_native(st->r.agen, &scr_stream_agen_sink, s);
}

/* Node's catch arm: `readable.destroy(err)`. Only an ERROR payload has a
 * representation in the stream's error slot, exactly as in
 * scr_stream_read_threw -- a thrown number/string keeps propagating and
 * surfaces as this microtask's uncaught report. That is the loud answer;
 * inventing an Error around it would be the quiet one. */
static void scr_stream_agen_failed(ScrStream *s) {
  if (!scr_exc_pending()) return;
  ScrExcCell *cell = scr_exc_current_cell();
  if (cell->kind != SCR_EXC_OBJ || cell->payload == NULL) return;
  if (!scr_error_is(cell->payload)) return;
  ScrError *e = scr_error_retain((ScrError *)cell->payload);
  scr_exc_clear();
  scr_stream_error_or_destroy(s, e);
  scr_error_release(e);
}

/* One settled pull, on the main stack. */
static void scr_stream_agen_sink(void *ctx, ScrGen *g, bool failed) {
  ScrStream *s = (ScrStream *)ctx;
  ScrStreamState *st = s->st;
  st->r.agen_reading = false;
  if (st->r.agen_closing) {
    /* destroy() arrived while this pull was in flight and parked itself
     * behind it (the runtime keeps no request queue). Whatever came back
     * is discarded -- the consumer is gone -- and the close goes out now. */
    if (failed) scr_exc_clear();
    scr_gen_out_drop(g);
    scr_stream_agen_close(s, st->r.agen_close_err);
  } else if (failed) {
    scr_gen_out_drop(g);
    scr_stream_agen_failed(s);
  } else if (scr_gen_done(g)) {
    /* the generator's RETURN value, which Node's from() discards */
    scr_gen_out_drop(g);
    scr_stream_push_null(s);
  } else {
    /* The frontend builds this bridge only for a generator whose yield
     * type is bytes or string, both reference kinds, so OUT is always a
     * REF here and NULL would mean the two sides disagree on the shape. */
    void *entry = scr_gen_take_out_ref(g);
    if (entry == NULL) {
      fputs("scriptc: internal error: Readable.from generator yielded no value\n", stderr);
      abort();
    }
    if (st->destroyed || st->r.ended) {
      scr_stream_entry_release(st, entry);
    } else {
      st->r.agen_more = scr_stream_agen_push(s, entry);
      if (st->r.agen_more && !scr_exc_pending()) scr_stream_agen_read(s);
    }
  }
  scr_stream_agen_request_done(s);
}

/* destroy()'s close step. Node's from()._destroy awaits close(error): with
 * an error it calls `iterator.throw(error)` -- the generator's own
 * catch/finally sees it at the suspension point -- and otherwise
 * `iterator.return()`. Either way 'error'/'close' wait for the answer,
 * which is why destroy_done is called from the close sink and not here.
 * Borrows err. */
static void scr_stream_agen_close(ScrStream *s, ScrError *err) {
  ScrStreamState *st = s->st;
  st->r.agen_closing = false;
  if (st->r.agen_close_err != NULL && st->r.agen_close_err == err) {
    /* the parked copy IS the argument: its reference moves on */
    st->r.agen_close_err = NULL;
  } else if (err != NULL) {
    err = scr_error_retain(err);
  }
  ScrGen *g = st->r.agen;
  if (scr_gen_done(g)) {
    scr_stream_destroy_done(s, err); /* moves */
    return;
  }
  scr_stream_agen_request(s);
  if (err != NULL) {
    st->r.agen_close_err = err; /* replayed by the close sink */
    /* the injected payload: pending in the cell, scr_agen_throw's contract */
    scr_throw_obj(scr_error_retain(err), &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    scr_agen_throw_native(g, &scr_stream_agen_close_sink, s);
    return;
  }
  scr_agen_return_native(g, &scr_stream_agen_close_sink, s);
}

/* The close request settled: the generator has run its finallys (or
 * rethrown). Node hands `e || error` to the destroy callback -- a
 * generator that rethrows what it was given lands the SAME error. */
static void scr_stream_agen_close_sink(void *ctx, ScrGen *g, bool failed) {
  ScrStream *s = (ScrStream *)ctx;
  ScrStreamState *st = s->st;
  if (!failed && !scr_gen_done(g) && st->r.agen_more) {
    /* The close answered done:false, which means the generator YIELDED
     * OUT OF ITS `finally` and is still suspended there. Node runs the
     * rest of that finally, and not by design: its from() pump had
     * already gone round the loop past the push that destroyed the
     * stream, so an `iterator.return()` is followed by exactly one more
     * `iterator.next()` -- measured against v25.9.0 with a hand-written
     * async iterator that logs each call, which answers
     * `next#1, return(), next#2`. Reproduced here under the same
     * condition (that push answered true) and bounded the same way: one
     * extra pull, because Node's next push lands on a destroyed stream,
     * answers false, and ends its loop.
     *
     * It also keeps the RC audit meaningful for this shape: a generator
     * abandoned mid-finally leaves a fiber that never resumes, and the
     * audit returns without auditing when one exists. */
    st->r.agen_more = false;
    scr_gen_out_drop(g);
    scr_stream_agen_request(s);
    scr_agen_next_native(g, &scr_stream_agen_close_sink, s);
    scr_stream_agen_request_done(s); /* the close request's own reference */
    return;
  }
  scr_gen_out_drop(g);
  ScrError *err = st->r.agen_close_err;
  st->r.agen_close_err = NULL;
  if (failed) {
    ScrExcCell *cell = scr_exc_current_cell();
    if (cell->kind == SCR_EXC_OBJ && cell->payload != NULL && scr_error_is(cell->payload)) {
      if (err) scr_error_release(err);
      err = scr_error_retain((ScrError *)cell->payload);
      scr_exc_clear();
    }
    /* a non-Error rejection out of the close keeps propagating
     * (scr_stream_agen_failed's stance) and the destroy error still speaks */
  }
  scr_stream_destroy_done(s, err); /* moves */
  scr_stream_agen_request_done(s);
}

/* +1 stream pulling one entry at a time from `g` (borrowed). objectMode
 * accounting with hwm 1, like the array form; `strings` says the yielded
 * entries are ScrStr rather than ScrBytes. */
ScrStream *scr_stream_from_agen(ScrGen *g, bool strings) {
  ScrStream *s = scr_stream_alloc(&scr_readable_vt, "Readable", true, false,
                                   1, -1, true, true, true);
  ScrStreamState *st = s->st;
  st->r.object_entries = true;
  st->r.encoded = strings;
  if (strings) st->r.enc = scr_str_new("utf8", 4);
  st->r.agen = scr_gen_retain(g);
  return s;
}

/* ── Readable.from (array-seeded object-entry streams) ────────────────── */

/* +1 stream fully seeded from the array's elements (strings or Buffers —
 * one WHOLE entry per element, Node's objectMode delivery; hwm 1) and
 * already EOF'd. Borrows arr. */
ScrStream *scr_stream_from_arr(ScrArr *arr, bool strings) {
  ScrStream *s = scr_stream_alloc(&scr_readable_vt, "Readable", true, false,
                                   1, -1, true, true, true);
  ScrStreamState *st = s->st;
  st->r.object_entries = true;
  st->r.encoded = strings;
  if (strings) st->r.enc = scr_str_new("utf8", 4);
  /* Park the whole source; _read hands over one entry at a time. Same
   * retains as the eager form took, one array over. */
  if (arr->len > 0) {
    st->r.pend = malloc(arr->len * sizeof *st->r.pend);
    if (!st->r.pend) scr_stream_oom();
    for (size_t i = 0; i < arr->len; i++) {
      st->r.pend[i] = scr_arr_get_ref(arr, (double)i);
    }
    st->r.pend_n = arr->len;
  }
  st->r.from_open = true;
  return s;
}

/* ── the registration hook ('data'/'readable' listeners kick flow) ────── */

static void scr_stream_on_listener(ScrEmitter *em, ScrStr *name) {
  if (!scr_stream_is(em)) return;
  ScrStream *s = (ScrStream *)em;
  ScrStreamState *st = s->st;
  if (!st || !st->has_r) return;
  if (name->len == 4 && memcmp(name->data, "data", 4) == 0) {
    st->r.readable_listening = scr_emitter_has(em, "readable");
    if (st->r.flowing != 0) {
      st->r.flowing = 1;
      scr_stream_resume_kick(s);
    }
  } else if (name->len == 8 && memcmp(name->data, "readable", 8) == 0) {
    if (!st->r.end_emitted && !st->r.readable_listening) {
      st->r.readable_listening = true;
      st->r.need_readable = true;
      st->r.flowing = 0;
      st->r.emitted_readable = false;
      if (st->r.length > 0) {
        scr_stream_emit_readable_nt(s);
      } else if (!st->r.reading) {
        /* nReadingNextTick: a read(0) kick on a tick */
        scr_st_tick(s, SCR_ST_MAYBE_MORE, NULL, NULL);
        st->r.maybe_more_scheduled = true;
      }
    }
  }
}

/* ── writable internals ───────────────────────────────────────────────── */

static void scr_stream_wq_push(ScrStreamState *st, ScrBytes *chunk /*moves*/, ScrClosure *cb /*moves*/) {
  if (st->w.n == st->w.cap) {
    st->w.cap = st->w.cap ? st->w.cap * 2 : 4;
    st->w.q = realloc(st->w.q, st->w.cap * sizeof *st->w.q);
    if (!st->w.q) scr_stream_oom();
  }
  st->w.q[st->w.n].chunk = chunk;
  st->w.q[st->w.n].cb = cb;
  st->w.n++;
}

static void scr_stream_do_write(ScrStream *s, ScrBytes *chunk /*moves*/, ScrClosure *cb /*moves*/) {
  ScrStreamState *st = s->st;
  st->w.writing = true;
  st->w.wsync = true;
  st->w.inflight_len = chunk->len;
  st->w.inflight_cb = cb;
  if (st->passthrough && st->transform_cb == NULL) {
    /* identity: push through, complete synchronously */
    scr_stream_add_chunk(s, chunk, false);
    scr_bytes_release(chunk);
    if (!scr_exc_pending()) scr_stream_write_done(s, NULL);
    st->w.wsync = false;
    return;
  }
  if (st->is_transform || st->passthrough) {
    if (st->transform_cb == NULL) {
      scr_bytes_release(chunk);
      ScrError *e = scr_stream_mkerr("ERR_METHOD_NOT_IMPLEMENTED", "The _transform() method is not implemented");
      st->w.wsync = false;
      scr_stream_error_or_destroy(s, e);
      scr_error_release(e);
      return;
    }
    st->w.tlen_entry = st->r.length;
    st->transform_inv(st->transform_cb, s, chunk);
    scr_bytes_release(chunk);
    st->w.wsync = false;
    return;
  }
  if (st->w.write_cb == NULL) {
    scr_bytes_release(chunk);
    ScrError *e = scr_stream_mkerr("ERR_METHOD_NOT_IMPLEMENTED", "The _write() method is not implemented");
    st->w.wsync = false;
    scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return;
  }
  st->w.write_inv(st->w.write_cb, s, chunk);
  scr_bytes_release(chunk);
  st->w.wsync = false;
}

/* afterWrite — Node's exact order: 'drain' first (when the queue is
 * empty), THEN the user's write(chunk, cb) callback, then finishMaybe.
 * The buffered queue was already restarted by write_done (Node's onwrite
 * calls clearBuffer before afterWrite). cb moves. */
static void scr_stream_after_write(ScrStream *s, ScrClosure *cb) {
  ScrStreamState *st = s->st;
  if (st->w.length == 0 && st->w.need_drain && !st->w.ending && !st->destroyed) {
    st->w.need_drain = false;
    scr_stream_emit0(s, "drain");
    if (scr_exc_pending()) {
      if (cb) scr_closure_release(cb);
      return;
    }
    /* pipe sources waiting on this drain resume now */
    while (st->drain_srcs.n > 0) {
      ScrStream *src = st->drain_srcs.src[--st->drain_srcs.n];
      if (src->st && src->st->await_drain > 0 && --src->st->await_drain == 0 && !src->st->destroyed) {
        src->st->r.flowing = 1;
        scr_stream_resume_kick(src);
      }
      scr_stream_release(src);
    }
  }
  if (cb) {
    ((void (*)(ScrClosure *))cb->fn)(cb);
    scr_closure_release(cb);
    if (scr_exc_pending()) return;
  }
  scr_stream_finish_maybe(s);
}

static void scr_stream_clear_buffer(ScrStream *s) {
  ScrStreamState *st = s->st;
  while (!st->w.writing && st->w.head < st->w.n && st->w.corked == 0 &&
         !st->destroyed && !scr_exc_pending()) {
    ScrWEntry e = st->w.q[st->w.head++];
    if (st->w.head == st->w.n) {
      st->w.head = 0;
      st->w.n = 0;
    }
    scr_stream_do_write(s, e.chunk, e.cb);
  }
}

/* prefinish + 'finish' scheduling once the writable side has fully
 * drained after end(). */
static void scr_stream_finish_maybe(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (!st->w.ending || st->w.writing || st->w.head < st->w.n || st->w.finished ||
      st->destroyed || st->w.finish_scheduled) {
    return;
  }
  if (!st->w.prefinished) {
    if ((st->is_transform || st->passthrough) && !st->flush_called) {
      st->flush_called = true;
      if (st->flush_cb) {
        st->flush_inv(st->flush_cb, s);
        /* flush_done resumes the finish path, except where the finish does not wait for it (node:zlib). */
        if (st->native == NULL || !st->native->detached_flush || scr_exc_pending()) return;
      } else {
        /* no flush: EOF the readable side now */
        scr_stream_push_null(s);
        if (scr_exc_pending()) return;
      }
    }
    if (st->w.final_cb && !st->w.final_called) {
      st->w.final_called = true;
      st->w.final_inv(st->w.final_cb, s);
      return; /* final_done resumes the finish path */
    }
    st->w.prefinished = true;
    scr_stream_emit0(s, "prefinish");
    if (scr_exc_pending()) return;
  }
  st->w.finish_scheduled = true;
  /* Node's onFinish (the _final callback; a Transform's flush is its _final) queues finish() unconditionally,
   * while end() without one rechecks destroyed in the tick. */
  st->w.finish_committed = st->w.final_called || st->is_transform || st->passthrough;
  scr_st_tick(s, SCR_ST_FINISH, NULL, NULL);
}

/* ── construction ─────────────────────────────────────────────────────── */

static ScrStreamState *scr_stream_state_new(bool has_r, bool has_w,
                                            double rhwm, double whwm, bool auto_destroy,
                                            bool emit_close, bool allow_half_open) {
  ScrStreamState *st = calloc(1, sizeof *st);
  if (!st) scr_stream_oom();
  st->has_r = has_r;
  st->has_w = has_w;
  st->auto_destroy = auto_destroy;
  st->emit_close = emit_close;
  st->allow_half_open = allow_half_open;
  st->r.hwm = rhwm >= 0 ? (size_t)rhwm : SCR_STREAM_DEFAULT_HWM;
  st->w.hwm = whwm >= 0 ? (size_t)whwm : SCR_STREAM_DEFAULT_HWM;
  st->r.flowing = -1;
  /* Node's ReadableState.sync starts TRUE: pushes before the first _read
   * attempt take the buffered path (never the direct 'data' emit). */
  st->r.in_read_sync = true;
  return st;
}

static ScrStream *scr_stream_alloc(const ScrVt *vt, const char *cls, bool has_r, bool has_w,
                                    double rhwm, double whwm, bool auto_destroy,
                                    bool emit_close, bool allow_half_open) {
  ScrStream *s = SCR_CYC_ALLOC(sizeof *s, &scr_stream_trace, &scr_stream_gcfree);
  s->rc = 1;
  s->vt = vt;
  s->reg = NULL;
  s->cls = cls;
  s->st = scr_stream_state_new(has_r, has_w, rhwm, whwm, auto_destroy, emit_close, allow_half_open);
  /* Node's stream constructors pre-create their known _events keys (a V8
   * shape optimization) — eventNames() lists these BEFORE user events
   * added earlier. Same names, same order: Readable close/error/data/end/
   * readable, Writable close/error/prefinish/finish/drain, Duplex the
   * union (writable trio first — Node's observed key order). */
  ScrEmitter *em = (ScrEmitter *)s;
  scr_emitter_reserve(em, "close");
  scr_emitter_reserve(em, "error");
  if (has_w) {
    scr_emitter_reserve(em, "prefinish");
    scr_emitter_reserve(em, "finish");
    scr_emitter_reserve(em, "drain");
  }
  if (has_r) {
    scr_emitter_reserve(em, "data");
    scr_emitter_reserve(em, "end");
    scr_emitter_reserve(em, "readable");
  }
  scr_obj_alloc_note();
  return s;
}

ScrStream *scr_stream_new_readable(double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  ScrStream *s = scr_stream_alloc(&scr_readable_vt, "Readable", true, false,
                                   hwm, -1, auto_destroy, emit_close, true);
  s->st->r.read_cb = read;
  s->st->r.read_inv = read_inv;
  s->st->destroy_cb = destroy;
  s->st->destroy_inv = destroy_inv;
  return s;
}

ScrStream *scr_stream_new_writable(double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  ScrStream *s = scr_stream_alloc(&scr_writable_vt, "Writable", false, true,
                                   -1, hwm, auto_destroy, emit_close, true);
  s->st->w.write_cb = write;
  s->st->w.write_inv = write_inv;
  s->st->w.final_cb = final_cb;
  s->st->w.final_inv = final_inv;
  s->st->destroy_cb = destroy;
  s->st->destroy_inv = destroy_inv;
  return s;
}

ScrStream *scr_stream_new_duplex(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  ScrStream *s = scr_stream_alloc(&scr_duplex_vt, "Duplex", readable_side, writable_side,
                                   rhwm, whwm, auto_destroy, emit_close, allow_half_open);
  if (!readable_side) {
    /* Node: a { readable: false } duplex reads as an already-ended half */
    s->st->r.ended = true;
    s->st->r.end_emitted = true;
  }
  if (!writable_side) {
    s->st->w.ending = true;
    s->st->w.finished = true;
  }
  s->st->r.read_cb = read;
  s->st->r.read_inv = read_inv;
  s->st->w.write_cb = write;
  s->st->w.write_inv = write_inv;
  s->st->w.final_cb = final_cb;
  s->st->w.final_inv = final_inv;
  s->st->destroy_cb = destroy;
  s->st->destroy_inv = destroy_inv;
  return s;
}

static ScrStream *scr_stream_new_transformish(const ScrVt *vt, const char *cls, bool passthrough,
    double rhwm, double whwm, bool auto_destroy, bool emit_close, bool allow_half_open,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  ScrStream *s = scr_stream_alloc(vt, cls, true, true, rhwm, whwm,
                                   auto_destroy, emit_close, allow_half_open);
  s->st->is_transform = !passthrough;
  s->st->passthrough = passthrough;
  /* Node's Transform constructor: the readable half starts with
   * sync=false and needReadable=true (transformed data direct-emits). */
  s->st->r.in_read_sync = false;
  s->st->r.need_readable = true;
  s->st->transform_cb = transform;
  s->st->transform_inv = transform_inv;
  s->st->flush_cb = flush;
  s->st->flush_inv = flush_inv;
  s->st->destroy_cb = destroy;
  s->st->destroy_inv = destroy_inv;
  return s;
}

ScrStream *scr_stream_new_transform(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  (void)readable_side;
  (void)writable_side;
  return scr_stream_new_transformish(&scr_transform_vt, "Transform", false,
      rhwm, whwm, auto_destroy, emit_close, allow_half_open,
      transform, transform_inv, flush, flush_inv, destroy, destroy_inv);
}

ScrStream *scr_stream_new_passthrough(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  (void)readable_side;
  (void)writable_side;
  ScrStream *s = scr_stream_new_transformish(&scr_passthrough_vt, "PassThrough",
      transform == NULL, rhwm, whwm, auto_destroy, emit_close, allow_half_open,
      transform, transform_inv, flush, flush_inv, destroy, destroy_inv);
  if (transform != NULL) s->st->is_transform = true;
  return s;
}

/* The GENERIC native backing: set once by the constructing unit, dropped
 * on both teardown paths. `drop` may be NULL for a payload that needs no
 * teardown; setting twice drops the previous one, which no caller does
 * today but keeps the slot from silently leaking if one ever did. */
void scr_stream_set_ext(ScrStream *s, void *ext, void (*drop)(void *)) {
  ScrStreamState *st = s->st;
  if (st->ext_drop != NULL && st->ext != ext) st->ext_drop(st->ext);
  st->ext = ext;
  st->ext_drop = drop;
}

void *scr_stream_ext(const ScrStream *s) { return s->st->ext; }
void scr_stream_set_native(ScrStream *s, const ScrStreamNativeOps *ops) { s->st->native = ops; }
const ScrStreamNativeOps *scr_stream_native(const ScrStream *s) { return s->st->native; }

static ScrDyn *scr_stream_hook_sym_bag(void *em, bool create) {
  if (!scr_stream_is((const ScrEmitter *)em)) return NULL;
  ScrStreamState *st = ((ScrStream *)em)->st;
  if (st->sym_bag == NULL && create) st->sym_bag = scr_dyn_new_obj();
  return st->sym_bag;
}

/* ── the dyn view of a stream's own members ──────────────────────────────
 * A stream that reached an untyped JavaScript parameter is a boxed instance: these are the members it has on
 * EventEmitter.prototype's side of the chain (on/emit/... have their own arm). */

static void scr_stream_dyncb_fn(ScrClosure *c) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(c->caps[0]); /* +1 */
  ScrDyn *r = scr_dyn_call(fn, NULL, 0, "callback");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(fn);
}

/* A dyn function as a completion callback (NULL for anything else). */
static ScrClosure *scr_stream_dyncb(const ScrDyn *fn) {
  if (fn == NULL || fn->kind != SCR_DYN_FUNC) return NULL;
  ScrClosure *c = scr_closure_new((void *)&scr_stream_dyncb_fn, 1);
  c->caps[0] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
  scr_box_set_ref(c->caps[0], scr_dyn_retain((ScrDyn *)fn));
  return c;
}

static bool scr_stream_dyn_nullish(const ScrDyn *d) {
  return d == NULL || d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL;
}

/* (chunk, encoding) into the writable side: a string decodes by its encoding (utf8 without one). False with a
 * TypeError pending for a chunk that is neither text nor bytes. */
static bool scr_stream_dyn_write(ScrStream *s, const ScrDyn *chunk, const ScrDyn *enc, ScrClosure *cb /*moves*/,
                                 bool *accepted) {
  if (chunk != NULL && chunk->kind == SCR_DYN_STR && enc != NULL && enc->kind == SCR_DYN_STR) {
    ScrBytes *bytes = scr_bytes_from_str(chunk->v.str, enc->v.str);
    if (scr_exc_pending()) {
      if (cb) scr_closure_release(cb);
      return false;
    }
    *accepted = scr_stream_write(s, bytes, cb);
    scr_bytes_release(bytes);
    return true;
  }
  if (chunk != NULL && (chunk->kind == SCR_DYN_STR || chunk->kind == SCR_DYN_BYTES || chunk->kind == SCR_DYN_NULL)) {
    *accepted = scr_stream_write_dyn(s, chunk, cb);
    return true;
  }
  if (cb) scr_closure_release(cb);
  static const char msg[] = "The \"chunk\" argument must be of type string or an instance of Buffer, TypedArray, or DataView";
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_TYPE");
  return false;
}

/* 'data' and 'error' registered by a run-time receiver: the stream itself emits them, so no typed emit site names their
 * argument; these adapters read it (the capture is the program's function, which stays the listener's identity). */
static void scr_stream_dyn_listen_call(ScrClosure *cb, ScrDyn *arg /*moves*/) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(cb->caps[0]); /* +1 */
  ScrDyn *argv[1] = {arg};
  ScrDyn *r = scr_dyn_call(fn, argv, 1, "listener");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(arg);
  scr_dyn_release(fn);
}

static void scr_stream_dyn_data_inv(ScrClosure *cb, va_list ap) {
  ScrBytes *bytes = va_arg(ap, ScrBytes *);
  ScrStr *str = va_arg(ap, ScrStr *);
  ScrDyn *arg = bytes != NULL ? scr_dyn_new_buffer_copy(bytes)
                : str != NULL ? scr_dyn_new_str(str)
                : scr_dyn_retain(scr_stream_data_dyn_cur() != NULL ? scr_stream_data_dyn_cur() : scr_dyn_undefined());
  scr_stream_dyn_listen_call(cb, arg);
}

static void scr_stream_dyn_error_inv(ScrClosure *cb, va_list ap) {
  ScrError *err = va_arg(ap, ScrError *);
  scr_stream_dyn_listen_call(cb, scr_dyn_from_error(err));
}

/* True when the call was a registration of one of those two (handled either way). */
static bool scr_stream_dyn_listen(ScrStream *s, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc) {
  const bool once = strcmp(method, "once") == 0 || strcmp(method, "prependOnceListener") == 0;
  const bool prepend = strncmp(method, "prepend", 7) == 0;
  if (!once && !prepend && strcmp(method, "on") != 0 && strcmp(method, "addListener") != 0) return false;
  if (argc < 2 || args[0]->kind != SCR_DYN_STR || args[1]->kind != SCR_DYN_FUNC) return false;
  ScrStr *name = args[0]->v.str;
  const bool data = name->len == 4 && memcmp(name->data, "data", 4) == 0;
  if (!data && !(name->len == 5 && memcmp(name->data, "error", 5) == 0)) return false;
  ScrClosure *adapter = scr_closure_new(NULL, 1);
  adapter->caps[0] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
  scr_box_set_ref(adapter->caps[0], scr_dyn_retain((ScrDyn *)args[1]));
  scr_emitter_bind_next_this(self);
  scr_emitter_release(scr_emitter_on_dyn((ScrEmitter *)s, name, args[1], adapter,
                                         data ? &scr_stream_dyn_data_inv : &scr_stream_dyn_error_inv, once, prepend));
  return true;
}

static ScrDyn *scr_stream_dyn_invoke(ScrStream *s, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                     bool *handled) {
  ScrStreamState *st = s->st;
  *handled = true;
  const ScrDyn *a0 = argc > 0 ? args[0] : NULL;
  const ScrDyn *a1 = argc > 1 ? args[1] : NULL;
  if (scr_stream_dyn_listen(s, self, method, args, argc)) {
    return scr_exc_pending() ? NULL : scr_dyn_retain(self);
  }
  if (st->has_w && (strcmp(method, "write") == 0 || strcmp(method, "end") == 0)) {
    const bool end = method[0] == 'e';
    /* The callback is the last argument that is a function: write(c, cb), write(c, enc, cb), end(cb). */
    size_t n = argc;
    const ScrDyn *fn = NULL;
    if (n > 0 && args[n - 1] != NULL && args[n - 1]->kind == SCR_DYN_FUNC) fn = args[--n];
    const ScrDyn *chunk = n > 0 ? args[0] : NULL;
    const ScrDyn *enc = n > 1 ? args[1] : NULL;
    ScrClosure *cb = scr_stream_dyncb(fn);
    bool accepted = false;
    if (!end) {
      if (!scr_stream_dyn_write(s, chunk != NULL ? chunk : scr_dyn_undefined(), enc, cb, &accepted)) return NULL;
      return scr_dyn_new_bool(accepted);
    }
    if (!scr_stream_dyn_nullish(chunk) && !scr_stream_dyn_write(s, chunk, enc, NULL, &accepted)) {
      if (cb) scr_closure_release(cb);
      return NULL;
    }
    scr_stream_release(scr_stream_end(s, NULL, NULL, cb));
    return scr_dyn_retain(self);
  }
  /* A push by name: an options function reaches its stream through a dynamic `this`. */
  if (st->has_r && strcmp(method, "push") == 0) {
    const bool more = scr_stream_push_dyn(s, a0 != NULL ? a0 : scr_dyn_undefined());
    return scr_exc_pending() ? NULL : scr_dyn_new_bool(more);
  }
  if (strcmp(method, "destroy") == 0) {
    ScrError *err = NULL;
    if (!scr_stream_dyn_nullish(a0)) err = scr_stream_dyn_err(args, argc);
    scr_stream_release(scr_stream_destroy(s, err));
    if (err) scr_error_release(err);
    return scr_dyn_retain(self);
  }
  if (st->has_r && strcmp(method, "pause") == 0) {
    scr_stream_release(scr_stream_pause(s));
    return scr_dyn_retain(self);
  }
  if (st->has_r && strcmp(method, "resume") == 0) {
    scr_stream_release(scr_stream_resume(s));
    return scr_dyn_retain(self);
  }
  if (st->has_r && strcmp(method, "isPaused") == 0) return scr_dyn_new_bool(scr_stream_is_paused(s));
  if (st->has_r && strcmp(method, "setEncoding") == 0) {
    ScrStr *enc = a0 != NULL && a0->kind == SCR_DYN_STR ? scr_str_retain(a0->v.str) : scr_str_new("utf8", 4);
    scr_stream_release(scr_stream_set_encoding(s, enc));
    scr_str_release(enc);
    return scr_dyn_retain(self);
  }
  if (st->has_r && strcmp(method, "read") == 0) {
    return scr_stream_read_dyn(s, a0 != NULL && a0->kind == SCR_DYN_NUM ? a0->v.num : -1);
  }
  if (st->has_w && strcmp(method, "cork") == 0) {
    scr_stream_cork(s);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (st->has_w && strcmp(method, "uncork") == 0) {
    scr_stream_uncork(s);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (st->has_r && (strcmp(method, "pipe") == 0 || strcmp(method, "unpipe") == 0)) {
    ScrEmitter *dst = a0 != NULL && a0->kind == SCR_DYN_OBJINST ? scr_dyn_objinst_emitter(a0) : NULL;
    if (dst != NULL && scr_stream_is(dst)) {
      if (method[0] == 'u') {
        scr_stream_release(scr_stream_unpipe(s, (ScrStream *)dst));
        return scr_dyn_retain(self);
      }
      const ScrDyn *opt = a1 != NULL && a1->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(a1, "end", 3) : NULL;
      scr_stream_release(scr_stream_pipe(s, (ScrStream *)dst, !(opt != NULL && opt->kind == SCR_DYN_BOOL && !opt->v.b)));
      return scr_dyn_retain((ScrDyn *)a0);
    }
  }
  (void)a1;
  *handled = false;
  return NULL;
}

static ScrDyn *scr_stream_hook_invoke(void *em, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                      bool *handled) {
  *handled = false;
  if (!scr_stream_is((const ScrEmitter *)em)) return NULL;
  ScrStream *s = (ScrStream *)em;
  if (s->st->native != NULL) {
    ScrDyn *r = s->st->native->invoke(s, self, method, args, argc, handled);
    if (*handled) return r;
  }
  return scr_stream_dyn_invoke(s, self, method, args, argc, handled);
}

/* The state members a JavaScript reader asks a stream for. */
static ScrDyn *scr_stream_dyn_get(ScrStream *s, const char *key, size_t len) {
  static const struct { const char *name; bool boolean; } members[] = {
      {"readable", true},        {"readableEnded", true},     {"readableLength", false},
      {"readableHighWaterMark", false},                       {"readableObjectMode", true},
      {"writable", true},        {"writableEnded", true},     {"writableFinished", true},
      {"writableNeedDrain", true},                            {"writableLength", false},
      {"writableHighWaterMark", false},                       {"writableCorked", false},
      {"destroyed", true},       {"closed", true},            {"allowHalfOpen", true}};
  for (size_t i = 0; i < sizeof members / sizeof *members; i++) {
    if (strlen(members[i].name) != len || memcmp(members[i].name, key, len) != 0) continue;
    /* A half the stream does not have reads undefined, as in Node. */
    if (strncmp(key, "readable", 8) == 0 && !s->st->has_r) return NULL;
    if (strncmp(key, "writable", 8) == 0 && !s->st->has_w) return NULL;
    double v = scr_stream_prop(s, members[i].name);
    return members[i].boolean ? scr_dyn_new_bool(v != 0) : scr_dyn_new_num(v);
  }
  return NULL;
}

/* _readableState / _writableState over a stream: the compat view's cells (scr_stream_prop); a name it does not
 * keep refuses in the view. */
static ScrDyn *scr_stream_state_read(void *h, bool writable, const char *key) {
  static const struct { const char *name; bool boolean; } readable[] = {
      {"ended", true}, {"endEmitted", true}, {"destroyed", true}, {"errorEmitted", true}, {"emittedReadable", true},
      {"needReadable", true}, {"reading", true}, {"readableListening", true}, {"resumeScheduled", true},
      {"objectMode", true}, {"constructed", true}, {"closed", true}, {"length", false}, {"highWaterMark", false}};
  static const struct { const char *name; bool boolean; } writing[] = {
      {"ended", true}, {"ending", true}, {"finished", true}, {"prefinished", true}, {"destroyed", true},
      {"errorEmitted", true}, {"needDrain", true}, {"objectMode", true}, {"constructed", true}, {"closed", true},
      {"length", false}, {"highWaterMark", false}, {"corked", false}, {"bufferedRequestCount", false}};
  const size_t n = writable ? sizeof writing / sizeof *writing : sizeof readable / sizeof *readable;
  for (size_t i = 0; i < n; i++) {
    const char *name = writable ? writing[i].name : readable[i].name;
    if (strcmp(key, name) != 0) continue;
    char cell[32];
    snprintf(cell, sizeof cell, "%s:%s", writable ? "ws" : "rs", name);
    const double v = scr_stream_prop((ScrStream *)h, cell);
    return (writable ? writing[i].boolean : readable[i].boolean) ? scr_dyn_new_bool(v != 0) : scr_dyn_new_num(v);
  }
  return NULL;
}
static void scr_stream_state_release(void *h) { scr_stream_release((ScrStream *)h); }

/* The methods a stream hands out as values: the ones the dispatch above runs, for the halves it has. */
static bool scr_stream_has_method(const ScrStream *s, const char *key) {
  const ScrStreamState *st = s->st;
  if (strcmp(key, "destroy") == 0) return true;
  if (st->has_w && (strcmp(key, "write") == 0 || strcmp(key, "end") == 0 || strcmp(key, "cork") == 0 || strcmp(key, "uncork") == 0))
    return true;
  if (st->has_r && (strcmp(key, "push") == 0 || strcmp(key, "pause") == 0 || strcmp(key, "resume") == 0 || strcmp(key, "isPaused") == 0 ||
                    strcmp(key, "setEncoding") == 0 || strcmp(key, "read") == 0 || strcmp(key, "pipe") == 0 ||
                    strcmp(key, "unpipe") == 0))
    return true;
  return st->native != NULL && (strcmp(key, "flush") == 0 || strcmp(key, "close") == 0 || strcmp(key, "reset") == 0 ||
                                strcmp(key, "params") == 0);
}

static ScrDyn *scr_stream_hook_get(void *em, const char *key, size_t len) {
  if (!scr_stream_is((const ScrEmitter *)em)) return NULL;
  ScrStream *s = (ScrStream *)em;
  if (s->st->sym_bag != NULL) { /* a property the program assigned */
    ScrDyn *own = scr_dyn_obj_get(s->st->sym_bag, key, len);
    if (own != NULL) return scr_dyn_retain(own);
  }
  ScrDyn *v = s->st->native != NULL ? s->st->native->get(s, key, len) : NULL;
  if (v != NULL) return v;
  v = scr_stream_dyn_get(s, key, len);
  if (v != NULL) return v;
  if (strcmp(key, "_readableState") == 0 ? s->st->has_r : strcmp(key, "_writableState") == 0 && s->st->has_w) {
    return scr_dyn_state_view(scr_stream_retain(s), &scr_stream_state_release, &scr_stream_state_read, key[1] == 'w');
  }
  if (scr_stream_has_method(s, key)) return scr_dyn_method_value(key);
  /* net.Socket's own members: a stream that is no socket reads them undefined, as in Node. */
  static const char *const socket_only[] = {"setNoDelay", "setKeepAlive", "setTimeout", "ref", "unref", "connect",
                                            "address", "resetAndDestroy", "destroySoon"};
  for (size_t i = 0; i < sizeof socket_only / sizeof *socket_only; i++) {
    if (strcmp(key, socket_only[i]) == 0) return scr_dyn_retain(scr_dyn_undefined());
  }
  return NULL;
}

static bool scr_stream_hook_has(void *em, const char *key, size_t len) {
  if (!scr_stream_is((const ScrEmitter *)em)) return false;
  ScrStream *s = (ScrStream *)em;
  if (s->st->sym_bag != NULL && scr_dyn_obj_get(s->st->sym_bag, key, len) != NULL) return true;
  if (scr_stream_has_method(s, key)) return true;
  if (strcmp(key, "_readableState") == 0) return s->st->has_r;
  if (strcmp(key, "_writableState") == 0) return s->st->has_w;
  ScrDyn *cell = scr_stream_dyn_get(s, key, len);
  if (cell != NULL) scr_dyn_release(cell);
  return cell != NULL;
}

/* A call by name runs the program's own property when it assigned one. */
static ScrDyn *scr_stream_hook_call(void *em, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                    bool *handled) {
  if (scr_stream_is((const ScrEmitter *)em) && ((ScrStream *)em)->st->sym_bag != NULL) {
    ScrDyn *own = scr_dyn_obj_get(((ScrStream *)em)->st->sym_bag, method, strlen(method));
    if (own != NULL) {
      ScrDyn *fn = scr_dyn_retain(own);
      scr_dyn_this_push_dyn(self);
      ScrDyn *r = scr_dyn_call(fn, args, argc, method);
      scr_dyn_this_pop();
      scr_dyn_release(fn);
      *handled = true;
      return r;
    }
  }
  return scr_stream_hook_invoke(em, self, method, args, argc, handled);
}

static bool scr_stream_hook_set(void *em, const char *key, size_t len, const ScrDyn *value) {
  if (!scr_stream_is((const ScrEmitter *)em)) return false;
  ScrStreamState *st = ((ScrStream *)em)->st;
  /* The state objects, and the members the runtime calls itself: an assigned one would never run, so the write stays
   * refused. */
  static const char *const internal[] = {"_readableState", "_writableState", "_read",  "_write",     "_writev",
                                         "_destroy",       "_final",         "_transform", "_flush", "_construct",
                                         "emit",           "push"};
  for (size_t i = 0; i < sizeof internal / sizeof *internal; i++) {
    if (strcmp(key, internal[i]) == 0) return false;
  }
  ScrDyn *cell = scr_stream_dyn_get((ScrStream *)em, key, len);
  if (cell != NULL) { /* the stream's own state: the runtime's field would not move */
    scr_dyn_release(cell);
    return false;
  }
  if (st->sym_bag == NULL) st->sym_bag = scr_dyn_new_obj();
  scr_dyn_obj_set(st->sym_bag, key, len, scr_dyn_retain((ScrDyn *)value));
  scr_dyn_stream_has_own = true;
  return true;
}

static bool scr_stream_hook_readable(void *em) {
  return scr_stream_is((const ScrEmitter *)em) && ((ScrStream *)em)->st->has_r;
}

static ScrPromise *scr_stream_hook_next_chunk(void *em) { return scr_stream_next_chunk_dyn((ScrStream *)em); }

static const ScrDynStreamHooks scr_stream_hooks = {.sym_bag = &scr_stream_hook_sym_bag, .invoke = &scr_stream_hook_call, .get = &scr_stream_hook_get,
                                                  .builtin = &scr_stream_hook_invoke, .set = &scr_stream_hook_set, .has = &scr_stream_hook_has,
                                                  .readable = &scr_stream_hook_readable, .next_chunk = &scr_stream_hook_next_chunk};

/* The display name inspect reads back, so a zlib stream prints as
 * Unzip/Gunzip/Inflate the way Node's does instead of the bare
 * "Transform" its constructor stamped. Borrowed: every caller passes a
 * string literal with static storage. */
void scr_stream_set_cls(ScrStream *s, const char *cls) { s->cls = cls; }

/* ── subclass initialization (the emitted super(options) call) ────────── */

/* A compiler-emitted `extends Readable` subclass allocates its own struct
 * (vt stamped with the SUBCLASS vtable, display name stamped, registry
 * and state NULL — the emitter-subclass story plus one slot); super(
 * options) lands here to build the stream state. The callback closures
 * move; overridden underscore methods arrive as compiler-synthesized
 * wrapper closures dispatching through the vt, so a further-derived
 * override wins even when an inherited constructor runs the init. */

void scr_stream_init_readable(ScrStream *s, double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  ScrStreamState *st = scr_stream_state_new(true, false, hwm, -1, auto_destroy, emit_close, true);
  s->st = st;
  st->r.read_cb = read;
  st->r.read_inv = read_inv;
  st->destroy_cb = destroy;
  st->destroy_inv = destroy_inv;
}

void scr_stream_init_writable(ScrStream *s, double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  ScrStreamState *st = scr_stream_state_new(false, true, -1, hwm, auto_destroy, emit_close, true);
  s->st = st;
  st->w.write_cb = write;
  st->w.write_inv = write_inv;
  st->w.final_cb = final_cb;
  st->w.final_inv = final_inv;
  st->destroy_cb = destroy;
  st->destroy_inv = destroy_inv;
}

void scr_stream_init_duplex(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  ScrStreamState *st = scr_stream_state_new(readable_side, writable_side, rhwm, whwm,
                                            auto_destroy, emit_close, allow_half_open);
  s->st = st;
  if (!readable_side) {
    st->r.ended = true;
    st->r.end_emitted = true;
  }
  if (!writable_side) {
    st->w.ending = true;
    st->w.finished = true;
  }
  st->r.read_cb = read;
  st->r.read_inv = read_inv;
  st->w.write_cb = write;
  st->w.write_inv = write_inv;
  st->w.final_cb = final_cb;
  st->w.final_inv = final_inv;
  st->destroy_cb = destroy;
  st->destroy_inv = destroy_inv;
}

static void scr_stream_init_transformish(ScrStream *s, bool passthrough,
    double rhwm, double whwm, bool auto_destroy, bool emit_close, bool allow_half_open,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  ScrStreamState *st = scr_stream_state_new(true, true, rhwm, whwm,
                                            auto_destroy, emit_close, allow_half_open);
  s->st = st;
  st->is_transform = !passthrough;
  st->passthrough = passthrough;
  /* the Transform constructor's readable-half stance (see new_transformish) */
  st->r.in_read_sync = false;
  st->r.need_readable = true;
  st->transform_cb = transform;
  st->transform_inv = transform_inv;
  st->flush_cb = flush;
  st->flush_inv = flush_inv;
  st->destroy_cb = destroy;
  st->destroy_inv = destroy_inv;
}

void scr_stream_init_transform(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  (void)readable_side;
  (void)writable_side;
  scr_stream_init_transformish(s, false, rhwm, whwm, auto_destroy, emit_close, allow_half_open,
      transform, transform_inv, flush, flush_inv, destroy, destroy_inv);
}

void scr_stream_init_passthrough(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv) {
  (void)readable_side;
  (void)writable_side;
  scr_stream_init_transformish(s, transform == NULL, rhwm, whwm, auto_destroy, emit_close,
      allow_half_open, transform, transform_inv, flush, flush_inv, destroy, destroy_inv);
}

/* ── the underscore-method assignment surface ─────────────────────────
 * `r._read = fn` / `w._write = fn` (and _final/_destroy/_transform/
 * _flush) AFTER construction: Node assigns an own property that shadows
 * the prototype method, and the machinery calls through it from then on.
 * Here the same slot the option callbacks fill swaps its closure — the
 * old callback releases, the new one (+1, moves) takes the slot with its
 * compiler-emitted invoke thunk. In-flight operations already dispatched
 * through the OLD callback complete against it (they hold no further
 * reference); the next _read/_write/... dispatch uses the new one, which
 * is Node's own timing. A NULL state block (assignment before a
 * subclass's super()) cannot be reached from lowered code — super()
 * lowers before any statement that could see `this`. */
void scr_stream_set_read(ScrStream *s, ScrClosure *cb /*moves*/, ScrStreamReadInv inv) {
  ScrStreamState *st = s->st;
  if (st->r.read_cb) scr_closure_release(st->r.read_cb);
  st->r.read_cb = cb;
  st->r.read_inv = inv;
}

void scr_stream_set_write(ScrStream *s, ScrClosure *cb /*moves*/, ScrStreamChunkInv inv) {
  ScrStreamState *st = s->st;
  if (st->w.write_cb) scr_closure_release(st->w.write_cb);
  st->w.write_cb = cb;
  st->w.write_inv = inv;
}

void scr_stream_set_final(ScrStream *s, ScrClosure *cb /*moves*/, ScrStreamPlainInv inv) {
  ScrStreamState *st = s->st;
  if (st->w.final_cb) scr_closure_release(st->w.final_cb);
  st->w.final_cb = cb;
  st->w.final_inv = inv;
}

void scr_stream_set_destroy(ScrStream *s, ScrClosure *cb /*moves*/, ScrStreamErrInv inv) {
  ScrStreamState *st = s->st;
  if (st->destroy_cb) scr_closure_release(st->destroy_cb);
  st->destroy_cb = cb;
  st->destroy_inv = inv;
}

void scr_stream_set_transform(ScrStream *s, ScrClosure *cb /*moves*/, ScrStreamChunkInv inv) {
  ScrStreamState *st = s->st;
  if (st->transform_cb) scr_closure_release(st->transform_cb);
  st->transform_cb = cb;
  st->transform_inv = inv;
}

void scr_stream_set_flush(ScrStream *s, ScrClosure *cb /*moves*/, ScrStreamPlainInv inv) {
  ScrStreamState *st = s->st;
  if (st->flush_cb) scr_closure_release(st->flush_cb);
  st->flush_cb = cb;
  st->flush_inv = inv;
}

/* ── dyn options (a checked-dynamic options record at construction) ─────
 *
 * The JS lane's `constructor(options) { super(options); }` forwarding and
 * `new Readable(dynVar)`: the record's SHAPE is runtime data, so the
 * option walk happens here — scalar options read with Node's own rules
 * (highWaterMark wins over the sided keys; autoDestroy/emitClose/
 * allowHalfOpen and the Duplex side toggles compare `!== false`; unknown
 * keys are ignored exactly like Node), and callback slots holding
 * callable values (Node's `typeof === 'function'` guard — anything else
 * leaves the slot to the prototype/fallback) bind as closures whose one
 * cap boxes the dyn callable; the invs below build the dyn arguments the
 * way the compiler-emitted dyn thunks do (chunk as Buffer-flavored bytes,
 * encoding 'buffer', the error via the boundary encoding, the completion
 * callback as a callable dyn over the *_done glue). Options that Node's
 * base WOULD consume but have no lowering here (objectMode truthy,
 * decodeStrings:false, non-utf8 defaultEncoding, signal, construct,
 * writev, and read/write/final on the transformish bases) throw the loud
 * unsupported Error — the compile-time fence's runtime twin. */

/* The boxed dyn callable (+1 — scr_box_get_ref retains; callers release
 * after the call). */
static ScrDyn *scr_stream_dynopt_target(ScrClosure *cb) {
  return scr_box_get_ref(cb->caps[0]);
}

static ScrDyn *scr_stream_dynopt_done(ScrStream *s, ScrDynThunk glue, uint32_t arity, const char *sig) {
  ScrClosure *c = scr_closure_new((void *)glue, 1);
  c->caps[0] = scr_box_new_obj(&scr_stream_retain_v, &scr_stream_release_v, &scr_stream_trace);
  scr_box_set_ref(c->caps[0], scr_stream_retain(s));
  return scr_dyn_new_func(c, glue, arity, sig, "callback");
}

/* The options function runs with the stream as `this`, as Node calls it. */
static ScrDyn *scr_stream_dynopt_call(ScrStream *s, ScrDyn *fn, ScrDyn *const *args, size_t argc, const char *what) {
  ScrDyn *self = s->st->dyn_self;
  if (self != NULL) scr_dyn_this_push_dyn(self);
  ScrDyn *r = scr_dyn_call(fn, args, argc, what);
  if (self != NULL) scr_dyn_this_pop();
  return r;
}

ScrStream *scr_stream_set_dyn_this(ScrStream *s, ScrDyn *self) {
  scr_dyn_release(s->st->dyn_self);
  s->st->dyn_self = scr_dyn_retain(self);
  return scr_stream_retain(s);
}

void scr_stream_hook_own(ScrStream *s, ScrStr *name, ScrDyn *fn) {
  if (s->st->sym_bag == NULL) s->st->sym_bag = scr_dyn_new_obj();
  scr_dyn_obj_set(s->st->sym_bag, name->data, name->len, scr_dyn_retain(fn));
  scr_dyn_stream_has_own = true;
}

static void scr_stream_dynopt_read_inv(ScrClosure *cb, ScrStream *s, double size) {
  ScrDyn *fn = scr_stream_dynopt_target(cb);
  ScrDyn *a = scr_dyn_new_num(size);
  ScrDyn *r = scr_stream_dynopt_call(s, fn, &a, 1, "read");
  scr_dyn_release(a);
  scr_dyn_release(fn);
  if (r != NULL) scr_dyn_release(r);
}

static void scr_stream_dynopt_chunk3(ScrClosure *cb, ScrStream *s, ScrBytes *chunk,
                                     ScrDynThunk glue, const char *what) {
  ScrDyn *args[3];
  args[0] = scr_dyn_new_buffer_copy(chunk);
  ScrStr *enc = scr_str_new("buffer", 6);
  args[1] = scr_dyn_new_str(enc);
  scr_str_release(enc);
  args[2] = scr_stream_dynopt_done(s, glue, 1, "(error)");
  ScrDyn *fn = scr_stream_dynopt_target(cb);
  ScrDyn *r = scr_stream_dynopt_call(s, fn, args, 3, what);
  for (int i = 0; i < 3; i++) scr_dyn_release(args[i]);
  scr_dyn_release(fn);
  if (r != NULL) scr_dyn_release(r);
}

static void scr_stream_dynopt_write_inv(ScrClosure *cb, ScrStream *s, ScrBytes *chunk) {
  scr_stream_dynopt_chunk3(cb, s, chunk, &scr_stream_done_dyn_w, "write");
}

static void scr_stream_dynopt_transform_inv(ScrClosure *cb, ScrStream *s, ScrBytes *chunk) {
  ScrDyn *args[3];
  args[0] = scr_dyn_new_buffer_copy(chunk);
  ScrStr *enc = scr_str_new("buffer", 6);
  args[1] = scr_dyn_new_str(enc);
  scr_str_release(enc);
  args[2] = scr_stream_dynopt_done(s, &scr_stream_done_dyn_t, 2, "(error,data)");
  ScrDyn *fn = scr_stream_dynopt_target(cb);
  ScrDyn *r = scr_stream_dynopt_call(s, fn, args, 3, "transform");
  for (int i = 0; i < 3; i++) scr_dyn_release(args[i]);
  scr_dyn_release(fn);
  if (r != NULL) scr_dyn_release(r);
}

static void scr_stream_dynopt_final_inv(ScrClosure *cb, ScrStream *s) {
  ScrDyn *fn = scr_stream_dynopt_target(cb);
  ScrDyn *a = scr_stream_dynopt_done(s, &scr_stream_done_dyn_f, 1, "(error)");
  ScrDyn *r = scr_stream_dynopt_call(s, fn, &a, 1, "final");
  scr_dyn_release(a);
  scr_dyn_release(fn);
  if (r != NULL) scr_dyn_release(r);
}

static void scr_stream_dynopt_flush_inv(ScrClosure *cb, ScrStream *s) {
  ScrDyn *fn = scr_stream_dynopt_target(cb);
  ScrDyn *a = scr_stream_dynopt_done(s, &scr_stream_done_dyn_l, 2, "(error,data)");
  ScrDyn *r = scr_stream_dynopt_call(s, fn, &a, 1, "flush");
  scr_dyn_release(a);
  scr_dyn_release(fn);
  if (r != NULL) scr_dyn_release(r);
}

static void scr_stream_dynopt_destroy_inv(ScrClosure *cb, ScrStream *s, ScrError *err) {
  ScrDyn *args[2];
  args[0] = err != NULL ? scr_dyn_from_error(err) : scr_dyn_new_null();
  args[1] = scr_stream_dynopt_done(s, &scr_stream_done_dyn_d, 1, "(error)");
  ScrDyn *fn = scr_stream_dynopt_target(cb);
  ScrDyn *r = scr_stream_dynopt_call(s, fn, args, 2, "destroy");
  scr_dyn_release(args[0]);
  scr_dyn_release(args[1]);
  scr_dyn_release(fn);
  if (r != NULL) scr_dyn_release(r);
}

static ScrClosure *scr_stream_dynopt_clo(ScrDyn *fn, void *inv) {
  ScrClosure *c = scr_closure_new(inv, 1);
  c->caps[0] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  scr_box_set_ref(c->caps[0], scr_dyn_retain(fn));
  return c;
}

typedef struct {
  double rhwm, whwm;
  bool auto_destroy, emit_close, allow_half_open;
  bool readable_side, writable_side;
  ScrStr *enc; /* owned canonical name, or NULL */
  bool objmode; /* readable-side objectMode (Readable only) */
  /* BORROWED callable fields (owned by the options record). */
  ScrDyn *read, *write, *final_fn, *destroy, *transform, *flush;
} ScrStreamDynOpts;

/* Node's `=== false` comparisons (autoDestroy/emitClose/allowHalfOpen and
 * the Duplex side toggles: `options.x !== false` — 0 does NOT disable). */
static bool scr_stream_dynopt_false(const ScrDyn *v) {
  return v != NULL && v->kind == SCR_DYN_BOOL && !v->v.b;
}

static double scr_stream_dynopt_hwm(const ScrDyn *o, const char *key, size_t klen) {
  ScrDyn *v = scr_dyn_obj_get((ScrDyn *)o, key, klen);
  if (v == NULL || v->kind != SCR_DYN_NUM || v->v.num < 0) return -1;
  return v->v.num;
}

static ScrDyn *scr_stream_dynopt_fn(const ScrDyn *o, const char *key, size_t klen) {
  ScrDyn *v = scr_dyn_obj_get((ScrDyn *)o, key, klen);
  return v != NULL && v->kind == SCR_DYN_FUNC ? v : NULL; /* Node's typeof guard */
}

static bool scr_stream_dynopt_truthy(const ScrDyn *o, const char *key, size_t klen) {
  ScrDyn *v = scr_dyn_obj_get((ScrDyn *)o, key, klen);
  return v != NULL && scr_dyn_truthy(v);
}

static bool scr_stream_dynopt_unsupported(const char *msg, size_t len) {
  scr_throw_error_msg(SCR_ERR_ERROR, msg, len);
  return false;
}

/* The runtime twin of the frontend's literal-encoding fold (BUF_ENCODINGS):
 * canonicalizes or throws Node's ERR_UNKNOWN_ENCODING TypeError. */
static ScrStr *scr_stream_dynopt_encoding(const ScrStr *raw) {
  static const struct { const char *from; const char *to; } map[] = {
    {"utf8", "utf8"}, {"utf-8", "utf8"}, {"hex", "hex"}, {"base64", "base64"},
    {"base64url", "base64url"}, {"latin1", "latin1"}, {"binary", "latin1"},
    {"ascii", "ascii"}, {"utf16le", "utf16le"}, {"utf-16le", "utf16le"},
    {"ucs2", "utf16le"}, {"ucs-2", "utf16le"},
  };
  for (size_t i = 0; i < sizeof map / sizeof map[0]; i++) {
    size_t n = strlen(map[i].from);
    if (raw->len == n && memcmp(raw->data, map[i].from, n) == 0) {
      return scr_str_new(map[i].to, strlen(map[i].to));
    }
  }
  char msg[128];
  int len = snprintf(msg, sizeof msg, "Unknown encoding: %.*s",
                     (int)(raw->len < 64 ? raw->len : 64), raw->data);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)(len < 0 ? 0 : len), "ERR_UNKNOWN_ENCODING");
  return NULL;
}

/* Parses a dyn options record for one base ('r','w','d','t','p'); false
 * with the exception pending when a consumed-but-unlowered option rides. */
static bool scr_stream_parse_dyn_opts(const ScrDyn *opts, char base, ScrStreamDynOpts *out) {
  out->rhwm = -1;
  out->whwm = -1;
  out->auto_destroy = true;
  out->emit_close = true;
  out->allow_half_open = true;
  out->readable_side = true;
  out->writable_side = true;
  out->enc = NULL;
  out->read = out->write = out->final_fn = out->destroy = out->transform = out->flush = NULL;
  if (opts == NULL || opts->kind != SCR_DYN_OBJ) return true; /* Node's `if (options)` */
  const bool duplexish = base == 'd' || base == 't' || base == 'p';
  const bool transformish = base == 't' || base == 'p';
  const bool r_sided = base != 'w';

  /* objectMode is lowered for the READABLE class only (dyn entries); the
   * duplex/transform/writable forms stay fenced until their write side is. */
  out->objmode = scr_stream_dynopt_truthy(opts, "objectMode", 10) ||
                 scr_stream_dynopt_truthy(opts, "readableObjectMode", 18);
  if ((out->objmode || scr_stream_dynopt_truthy(opts, "writableObjectMode", 18)) && base != 'r') {
    static const char m[] = "objectMode streams are not supported yet (chunks are Buffers or utf8 strings)";
    return scr_stream_dynopt_unsupported(m, sizeof m - 1);
  }
  if (scr_stream_dynopt_false(scr_dyn_obj_get((ScrDyn *)opts, "decodeStrings", 13))) {
    static const char m[] = "decodeStrings: false is not supported yet (chunks always decode to Buffers)";
    return scr_stream_dynopt_unsupported(m, sizeof m - 1);
  }
  {
    ScrDyn *v = scr_dyn_obj_get((ScrDyn *)opts, "signal", 6);
    if (v != NULL && v->kind != SCR_DYN_NULL && v->kind != SCR_DYN_UNDEF) {
      static const char m[] = "the stream option 'signal' is not supported yet (AbortSignal-driven destruction has no lowering)";
      return scr_stream_dynopt_unsupported(m, sizeof m - 1);
    }
  }
  if (scr_stream_dynopt_fn(opts, "construct", 9) != NULL) {
    static const char m[] = "the stream option 'construct' is not supported yet (deferred construction has no lowering)";
    return scr_stream_dynopt_unsupported(m, sizeof m - 1);
  }
  if (scr_stream_dynopt_fn(opts, "writev", 6) != NULL) {
    static const char m[] = "the stream option 'writev' is not supported yet (writes deliver one chunk at a time)";
    return scr_stream_dynopt_unsupported(m, sizeof m - 1);
  }
  {
    ScrDyn *v = scr_dyn_obj_get((ScrDyn *)opts, "defaultEncoding", 15);
    if (v != NULL && v->kind == SCR_DYN_STR &&
        !(v->v.str->len == 4 && memcmp(v->v.str->data, "utf8", 4) == 0) &&
        !(v->v.str->len == 5 && memcmp(v->v.str->data, "utf-8", 5) == 0)) {
      static const char m[] = "the stream option 'defaultEncoding' is not supported yet (utf8, the default, is the write-side string encoding)";
      return scr_stream_dynopt_unsupported(m, sizeof m - 1);
    }
  }
  if (transformish) {
    /* Node's Transform would install these UNDER the transform machinery
     * (Duplex consumes read/write/final before Transform overrides). */
    if (scr_stream_dynopt_fn(opts, "read", 4) != NULL ||
        scr_stream_dynopt_fn(opts, "write", 5) != NULL ||
        scr_stream_dynopt_fn(opts, "final", 5) != NULL) {
      static const char m[] = "a read/write/final option on a Transform is not supported yet (it would replace the transform composition)";
      return scr_stream_dynopt_unsupported(m, sizeof m - 1);
    }
  }

  /* highWaterMark wins over the sided keys (Node's getHighWaterMark). */
  {
    double hwm = scr_stream_dynopt_hwm(opts, "highWaterMark", 13);
    double rh = duplexish ? scr_stream_dynopt_hwm(opts, "readableHighWaterMark", 21) : -1;
    double wh = duplexish ? scr_stream_dynopt_hwm(opts, "writableHighWaterMark", 21) : -1;
    out->rhwm = hwm >= 0 ? hwm : rh;
    out->whwm = hwm >= 0 ? hwm : wh;
  }
  out->auto_destroy = !scr_stream_dynopt_false(scr_dyn_obj_get((ScrDyn *)opts, "autoDestroy", 11));
  out->emit_close = !scr_stream_dynopt_false(scr_dyn_obj_get((ScrDyn *)opts, "emitClose", 9));
  if (duplexish) {
    out->allow_half_open = !scr_stream_dynopt_false(scr_dyn_obj_get((ScrDyn *)opts, "allowHalfOpen", 13));
    out->readable_side = !scr_stream_dynopt_false(scr_dyn_obj_get((ScrDyn *)opts, "readable", 8));
    out->writable_side = !scr_stream_dynopt_false(scr_dyn_obj_get((ScrDyn *)opts, "writable", 8));
  }
  if (r_sided) {
    ScrDyn *v = scr_dyn_obj_get((ScrDyn *)opts, "encoding", 8);
    if (v != NULL && v->kind == SCR_DYN_STR) {
      out->enc = scr_stream_dynopt_encoding(v->v.str);
      if (out->enc == NULL) return false;
    }
  }
  out->destroy = scr_stream_dynopt_fn(opts, "destroy", 7);
  if (transformish) {
    out->transform = scr_stream_dynopt_fn(opts, "transform", 9);
    out->flush = scr_stream_dynopt_fn(opts, "flush", 5);
  } else {
    if (base != 'w') out->read = scr_stream_dynopt_fn(opts, "read", 4);
    if (base != 'r') {
      out->write = scr_stream_dynopt_fn(opts, "write", 5);
      out->final_fn = scr_stream_dynopt_fn(opts, "final", 5);
    }
  }
  return true;
}

/* One slot: an options callback SHADOWS the fallback (Node's instance-
 * property-over-prototype rule); the unused fallback releases. */
static ScrClosure *scr_stream_dynopt_pick(ScrDyn *opt, void *dyn_inv, ScrClosure *fb, void *fb_inv, void **inv_out) {
  if (opt != NULL) {
    if (fb != NULL) scr_closure_release(fb);
    *inv_out = dyn_inv;
    return scr_stream_dynopt_clo(opt, dyn_inv);
  }
  *inv_out = fb != NULL ? fb_inv : NULL;
  return fb;
}

static void scr_stream_dynopt_apply_enc(ScrStream *s, ScrStr *enc) {
  if (enc == NULL) return;
  ScrStream *chain = scr_stream_set_encoding(s, enc);
  scr_stream_release(chain);
  scr_str_release(enc);
}

ScrStream *scr_stream_new_readable_dyn(ScrDyn *opts) {
  ScrStreamDynOpts o;
  if (!scr_stream_parse_dyn_opts(opts, 'r', &o)) return NULL;
  void *rinv = NULL, *dinv = NULL;
  ScrClosure *read = scr_stream_dynopt_pick(o.read, (void *)&scr_stream_dynopt_read_inv, NULL, NULL, &rinv);
  ScrClosure *destroy = scr_stream_dynopt_pick(o.destroy, (void *)&scr_stream_dynopt_destroy_inv, NULL, NULL, &dinv);
  ScrStream *s = scr_stream_new_readable(o.rhwm, o.auto_destroy, o.emit_close,
      read, (ScrStreamReadInv)rinv, destroy, (ScrStreamErrInv)dinv);
  if (o.objmode) scr_stream_release(scr_stream_set_objmode(s, o.rhwm)); /* chain result is +1: dropped here */
  scr_stream_dynopt_apply_enc(s, o.enc);
  return s;
}

ScrStream *scr_stream_new_writable_dyn(ScrDyn *opts) {
  ScrStreamDynOpts o;
  if (!scr_stream_parse_dyn_opts(opts, 'w', &o)) return NULL;
  void *winv = NULL, *finv = NULL, *dinv = NULL;
  ScrClosure *write = scr_stream_dynopt_pick(o.write, (void *)&scr_stream_dynopt_write_inv, NULL, NULL, &winv);
  ScrClosure *final_cb = scr_stream_dynopt_pick(o.final_fn, (void *)&scr_stream_dynopt_final_inv, NULL, NULL, &finv);
  ScrClosure *destroy = scr_stream_dynopt_pick(o.destroy, (void *)&scr_stream_dynopt_destroy_inv, NULL, NULL, &dinv);
  return scr_stream_new_writable(o.whwm, o.auto_destroy, o.emit_close,
      write, (ScrStreamChunkInv)winv, final_cb, (ScrStreamPlainInv)finv, destroy, (ScrStreamErrInv)dinv);
}

ScrStream *scr_stream_new_duplex_dyn(ScrDyn *opts) {
  ScrStreamDynOpts o;
  if (!scr_stream_parse_dyn_opts(opts, 'd', &o)) return NULL;
  void *rinv = NULL, *winv = NULL, *finv = NULL, *dinv = NULL;
  ScrClosure *read = scr_stream_dynopt_pick(o.read, (void *)&scr_stream_dynopt_read_inv, NULL, NULL, &rinv);
  ScrClosure *write = scr_stream_dynopt_pick(o.write, (void *)&scr_stream_dynopt_write_inv, NULL, NULL, &winv);
  ScrClosure *final_cb = scr_stream_dynopt_pick(o.final_fn, (void *)&scr_stream_dynopt_final_inv, NULL, NULL, &finv);
  ScrClosure *destroy = scr_stream_dynopt_pick(o.destroy, (void *)&scr_stream_dynopt_destroy_inv, NULL, NULL, &dinv);
  ScrStream *s = scr_stream_new_duplex(o.rhwm, o.whwm, o.auto_destroy, o.emit_close,
      o.allow_half_open, o.readable_side, o.writable_side,
      read, (ScrStreamReadInv)rinv, write, (ScrStreamChunkInv)winv,
      final_cb, (ScrStreamPlainInv)finv, destroy, (ScrStreamErrInv)dinv);
  scr_stream_dynopt_apply_enc(s, o.enc);
  return s;
}

static ScrStream *scr_stream_new_transformish_dyn(ScrDyn *opts, char base) {
  ScrStreamDynOpts o;
  if (!scr_stream_parse_dyn_opts(opts, base, &o)) return NULL;
  void *tinv = NULL, *linv = NULL, *dinv = NULL;
  ScrClosure *transform = scr_stream_dynopt_pick(o.transform, (void *)&scr_stream_dynopt_transform_inv, NULL, NULL, &tinv);
  ScrClosure *flush = scr_stream_dynopt_pick(o.flush, (void *)&scr_stream_dynopt_flush_inv, NULL, NULL, &linv);
  ScrClosure *destroy = scr_stream_dynopt_pick(o.destroy, (void *)&scr_stream_dynopt_destroy_inv, NULL, NULL, &dinv);
  ScrStream *s = base == 't'
      ? scr_stream_new_transform(o.rhwm, o.whwm, o.auto_destroy, o.emit_close,
            o.allow_half_open, o.readable_side, o.writable_side,
            transform, (ScrStreamChunkInv)tinv, flush, (ScrStreamPlainInv)linv,
            destroy, (ScrStreamErrInv)dinv)
      : scr_stream_new_passthrough(o.rhwm, o.whwm, o.auto_destroy, o.emit_close,
            o.allow_half_open, o.readable_side, o.writable_side,
            transform, (ScrStreamChunkInv)tinv, flush, (ScrStreamPlainInv)linv,
            destroy, (ScrStreamErrInv)dinv);
  scr_stream_dynopt_apply_enc(s, o.enc);
  return s;
}

ScrStream *scr_stream_new_transform_dyn(ScrDyn *opts) {
  return scr_stream_new_transformish_dyn(opts, 't');
}

ScrStream *scr_stream_new_passthrough_dyn(ScrDyn *opts) {
  return scr_stream_new_transformish_dyn(opts, 'p');
}

void scr_stream_init_readable_dyn(ScrStream *s, ScrDyn *opts,
    ScrClosure *read_fb, ScrStreamReadInv read_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv) {
  ScrStreamDynOpts o;
  if (!scr_stream_parse_dyn_opts(opts, 'r', &o)) {
    if (read_fb != NULL) scr_closure_release(read_fb);
    if (destroy_fb != NULL) scr_closure_release(destroy_fb);
    return;
  }
  void *rinv = NULL, *dinv = NULL;
  ScrClosure *read = scr_stream_dynopt_pick(o.read, (void *)&scr_stream_dynopt_read_inv, read_fb, (void *)read_fb_inv, &rinv);
  ScrClosure *destroy = scr_stream_dynopt_pick(o.destroy, (void *)&scr_stream_dynopt_destroy_inv, destroy_fb, (void *)destroy_fb_inv, &dinv);
  scr_stream_init_readable(s, o.rhwm, o.auto_destroy, o.emit_close,
      read, (ScrStreamReadInv)rinv, destroy, (ScrStreamErrInv)dinv);
  if (o.objmode) scr_stream_release(scr_stream_set_objmode(s, o.rhwm)); /* chain result is +1: dropped here */
  scr_stream_dynopt_apply_enc(s, o.enc);
}

void scr_stream_init_writable_dyn(ScrStream *s, ScrDyn *opts,
    ScrClosure *write_fb, ScrStreamChunkInv write_fb_inv,
    ScrClosure *final_fb, ScrStreamPlainInv final_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv) {
  ScrStreamDynOpts o;
  if (!scr_stream_parse_dyn_opts(opts, 'w', &o)) {
    if (write_fb != NULL) scr_closure_release(write_fb);
    if (final_fb != NULL) scr_closure_release(final_fb);
    if (destroy_fb != NULL) scr_closure_release(destroy_fb);
    return;
  }
  void *winv = NULL, *finv = NULL, *dinv = NULL;
  ScrClosure *write = scr_stream_dynopt_pick(o.write, (void *)&scr_stream_dynopt_write_inv, write_fb, (void *)write_fb_inv, &winv);
  ScrClosure *final_cb = scr_stream_dynopt_pick(o.final_fn, (void *)&scr_stream_dynopt_final_inv, final_fb, (void *)final_fb_inv, &finv);
  ScrClosure *destroy = scr_stream_dynopt_pick(o.destroy, (void *)&scr_stream_dynopt_destroy_inv, destroy_fb, (void *)destroy_fb_inv, &dinv);
  scr_stream_init_writable(s, o.whwm, o.auto_destroy, o.emit_close,
      write, (ScrStreamChunkInv)winv, final_cb, (ScrStreamPlainInv)finv, destroy, (ScrStreamErrInv)dinv);
}

void scr_stream_init_duplex_dyn(ScrStream *s, ScrDyn *opts,
    ScrClosure *read_fb, ScrStreamReadInv read_fb_inv,
    ScrClosure *write_fb, ScrStreamChunkInv write_fb_inv,
    ScrClosure *final_fb, ScrStreamPlainInv final_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv) {
  ScrStreamDynOpts o;
  if (!scr_stream_parse_dyn_opts(opts, 'd', &o)) {
    if (read_fb != NULL) scr_closure_release(read_fb);
    if (write_fb != NULL) scr_closure_release(write_fb);
    if (final_fb != NULL) scr_closure_release(final_fb);
    if (destroy_fb != NULL) scr_closure_release(destroy_fb);
    return;
  }
  void *rinv = NULL, *winv = NULL, *finv = NULL, *dinv = NULL;
  ScrClosure *read = scr_stream_dynopt_pick(o.read, (void *)&scr_stream_dynopt_read_inv, read_fb, (void *)read_fb_inv, &rinv);
  ScrClosure *write = scr_stream_dynopt_pick(o.write, (void *)&scr_stream_dynopt_write_inv, write_fb, (void *)write_fb_inv, &winv);
  ScrClosure *final_cb = scr_stream_dynopt_pick(o.final_fn, (void *)&scr_stream_dynopt_final_inv, final_fb, (void *)final_fb_inv, &finv);
  ScrClosure *destroy = scr_stream_dynopt_pick(o.destroy, (void *)&scr_stream_dynopt_destroy_inv, destroy_fb, (void *)destroy_fb_inv, &dinv);
  scr_stream_init_duplex(s, o.rhwm, o.whwm, o.auto_destroy, o.emit_close,
      o.allow_half_open, o.readable_side, o.writable_side,
      read, (ScrStreamReadInv)rinv, write, (ScrStreamChunkInv)winv,
      final_cb, (ScrStreamPlainInv)finv, destroy, (ScrStreamErrInv)dinv);
  scr_stream_dynopt_apply_enc(s, o.enc);
}

static void scr_stream_init_transformish_dyn(ScrStream *s, ScrDyn *opts, char base,
    ScrClosure *transform_fb, ScrStreamChunkInv transform_fb_inv,
    ScrClosure *flush_fb, ScrStreamPlainInv flush_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv) {
  ScrStreamDynOpts o;
  if (!scr_stream_parse_dyn_opts(opts, base, &o)) {
    if (transform_fb != NULL) scr_closure_release(transform_fb);
    if (flush_fb != NULL) scr_closure_release(flush_fb);
    if (destroy_fb != NULL) scr_closure_release(destroy_fb);
    return;
  }
  void *tinv = NULL, *linv = NULL, *dinv = NULL;
  ScrClosure *transform = scr_stream_dynopt_pick(o.transform, (void *)&scr_stream_dynopt_transform_inv, transform_fb, (void *)transform_fb_inv, &tinv);
  ScrClosure *flush = scr_stream_dynopt_pick(o.flush, (void *)&scr_stream_dynopt_flush_inv, flush_fb, (void *)flush_fb_inv, &linv);
  ScrClosure *destroy = scr_stream_dynopt_pick(o.destroy, (void *)&scr_stream_dynopt_destroy_inv, destroy_fb, (void *)destroy_fb_inv, &dinv);
  if (base == 't') {
    scr_stream_init_transform(s, o.rhwm, o.whwm, o.auto_destroy, o.emit_close,
        o.allow_half_open, o.readable_side, o.writable_side,
        transform, (ScrStreamChunkInv)tinv, flush, (ScrStreamPlainInv)linv,
        destroy, (ScrStreamErrInv)dinv);
  } else {
    scr_stream_init_passthrough(s, o.rhwm, o.whwm, o.auto_destroy, o.emit_close,
        o.allow_half_open, o.readable_side, o.writable_side,
        transform, (ScrStreamChunkInv)tinv, flush, (ScrStreamPlainInv)linv,
        destroy, (ScrStreamErrInv)dinv);
  }
  scr_stream_dynopt_apply_enc(s, o.enc);
}

void scr_stream_init_transform_dyn(ScrStream *s, ScrDyn *opts,
    ScrClosure *transform_fb, ScrStreamChunkInv transform_fb_inv,
    ScrClosure *flush_fb, ScrStreamPlainInv flush_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv) {
  scr_stream_init_transformish_dyn(s, opts, 't', transform_fb, transform_fb_inv,
      flush_fb, flush_fb_inv, destroy_fb, destroy_fb_inv);
}

void scr_stream_init_passthrough_dyn(ScrStream *s, ScrDyn *opts,
    ScrClosure *transform_fb, ScrStreamChunkInv transform_fb_inv,
    ScrClosure *flush_fb, ScrStreamPlainInv flush_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv) {
  scr_stream_init_transformish_dyn(s, opts, 'p', transform_fb, transform_fb_inv,
      flush_fb, flush_fb_inv, destroy_fb, destroy_fb_inv);
}

/* ── finished() and pipeline() (lib/internal/streams/end-of-stream and
 *    pipeline — the callback forms) ─────────────────────────────────────
 *
 * PROBED ORDERINGS (Node v24.15.0):
 *   - finished(s, cb): cb fires right AFTER s's 'close' (willEmitClose —
 *     the default autoDestroy+emitClose lifecycle), with `this` bound to
 *     the stream, no arguments on success, the error on error, and
 *     ERR_STREAM_PREMATURE_CLOSE ("Premature close") when the stream
 *     closed before end/finish. finished returns a CLEANUP function that
 *     unhooks the callback.
 *   - pipeline(a, b, c, cb) on a mid-stream error: the erroring stream
 *     destroys itself and emits 'error'+'close'; the pipeline then
 *     destroys every OTHER stream with the SAME error (pipeline order),
 *     each emitting 'error' then 'close'; cb(err) runs after the last
 *     'close'. Success: cb(null) after the destination's 'close'.
 *   - both register 'error' handlers, so an otherwise-unhandled stream
 *     error no longer crashes (the SCR_ST_ERROR suppression above). */

static void scr_stream_fin_add(ScrStreamState *st, ScrClosure *cb /*moves*/, ScrStreamErrInv inv) {
  if (st->fin.n == st->fin.cap) {
    st->fin.cap = st->fin.cap ? st->fin.cap * 2 : 2;
    st->fin.cb = realloc(st->fin.cb, st->fin.cap * sizeof *st->fin.cb);
    st->fin.inv = realloc(st->fin.inv, st->fin.cap * sizeof *st->fin.inv);
    if (!st->fin.cb || !st->fin.inv) scr_stream_oom();
  }
  st->fin.cb[st->fin.n] = cb;
  st->fin.inv[st->fin.n] = inv;
  st->fin.n++;
}

/* The stream's finish status: +1 error (the recorded one, or premature
 * close), or NULL for a clean end+finish. */
static ScrError *scr_stream_finish_status(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->errored) return scr_error_retain(st->errored);
  if ((st->has_r && !st->r.end_emitted) || (st->has_w && !st->w.finished)) {
    return scr_stream_mkerr("ERR_STREAM_PREMATURE_CLOSE", "Premature close");
  }
  return NULL;
}

static void scr_stream_notify_finished(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->fin.n == 0) return;
  /* Take the list out first: a watcher may register another finished()
   * or run cleanup reentrantly. */
  ScrClosure **cbs = st->fin.cb;
  ScrStreamErrInv *invs = st->fin.inv;
  size_t n = st->fin.n;
  st->fin.cb = NULL;
  st->fin.inv = NULL;
  st->fin.n = 0;
  st->fin.cap = 0;
  ScrError *err = scr_stream_finish_status(s);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) invs[i](cbs[i], s, err);
    scr_closure_release(cbs[i]);
  }
  if (err) scr_error_release(err);
  free(cbs);
  free(invs);
}

static void scr_stream_finished_cleanup_fn(ScrClosure *self) {
  ScrStream *s = scr_box_get_ref(self->caps[0]);       /* +1 */
  ScrClosure *cb = scr_box_get_ref(self->caps[1]);      /* +1 */
  ScrStreamState *st = s->st;
  for (size_t i = 0; i < st->fin.n; i++) {
    if (st->fin.cb[i] == cb) {
      scr_closure_release(st->fin.cb[i]);
      memmove(&st->fin.cb[i], &st->fin.cb[i + 1], (st->fin.n - i - 1) * sizeof *st->fin.cb);
      memmove(&st->fin.inv[i], &st->fin.inv[i + 1], (st->fin.n - i - 1) * sizeof *st->fin.inv);
      st->fin.n--;
      break;
    }
  }
  scr_closure_release(cb);
  scr_stream_release(s);
}

ScrClosure *scr_stream_finished(ScrStream *s, ScrClosure *cb /*moves*/, ScrStreamErrInv inv) {
  ScrStreamState *st = s->st;
  scr_stream_fin_add(st, scr_closure_retain(cb), inv);
  if (st->close_emitted) {
    /* Already terminal: Node's eos still calls back asynchronously. */
    scr_st_tick(s, SCR_ST_FIN, NULL, NULL);
  }
  ScrClosure *cleanup = scr_closure_new((void *)&scr_stream_finished_cleanup_fn, 2);
  cleanup->caps[0] = scr_box_new_obj(&scr_stream_retain_v, &scr_stream_release_v, &scr_stream_trace);
  scr_box_set_ref(cleanup->caps[0], scr_stream_retain(s));
  cleanup->caps[1] = scr_box_new_obj(&scr_closure_retain_v, &scr_closure_release_v, &scr_closure_trace_v);
  scr_box_set_ref(cleanup->caps[1], cb); /* the move lands here */
  return cleanup;
}

/* The dyn-valued finished/pipeline callback (a mustCall wrapper): success
 * calls with NO arguments (Node's callback.call(stream)), an error boxes
 * through the boundary encoding. */
void scr_stream_finished_dyn_inv(ScrClosure *cb, ScrStream *s, ScrError *err) {
  (void)s;
  ScrDyn *fn = scr_stream_dynopt_target(cb);
  ScrDyn *r;
  if (err != NULL) {
    ScrDyn *a = scr_dyn_from_error(err);
    r = scr_dyn_call(fn, &a, 1, "callback");
    scr_dyn_release(a);
  } else {
    r = scr_dyn_call(fn, NULL, 0, "callback");
  }
  scr_dyn_release(fn);
  if (r != NULL) scr_dyn_release(r);
}

typedef struct {
  size_t rc;
  size_t n, closed;
  ScrStream **streams; /* owned */
  ScrClosure *cb;      /* owned; NULL once fired */
  ScrStreamErrInv inv;
  ScrError *err;       /* first error, owned */
} ScrStreamPipeCtx;

static void *scr_stream_pipectx_retain_v(void *p) {
  ((ScrStreamPipeCtx *)p)->rc++;
  return p;
}

static void scr_stream_pipectx_release_v(void *p) {
  ScrStreamPipeCtx *ctx = p;
  if (--ctx->rc > 0) return;
  for (size_t i = 0; i < ctx->n; i++) scr_stream_release(ctx->streams[i]);
  free(ctx->streams);
  if (ctx->cb) scr_closure_release(ctx->cb);
  if (ctx->err) scr_error_release(ctx->err);
  free(ctx);
}

static void scr_stream_pipeline_watch_inv(ScrClosure *cb, ScrStream *s, ScrError *err) {
  ScrStreamPipeCtx *ctx = scr_box_get_ref(cb->caps[0]); /* +1 */
  ctx->closed++;
  if (err != NULL && ctx->err == NULL) {
    ctx->err = scr_error_retain(err);
    /* Node's pipeline destroyer: every other stream goes down with the
     * SAME error, pipeline order (each emits 'error' then 'close'). */
    for (size_t i = 0; i < ctx->n; i++) {
      if (ctx->streams[i] != s) {
        ScrStream *chain = scr_stream_destroy(ctx->streams[i], ctx->err);
        scr_stream_release(chain);
      }
    }
  }
  if (ctx->closed == ctx->n && ctx->cb != NULL) {
    ScrClosure *ucb = ctx->cb;
    ctx->cb = NULL;
    ctx->inv(ucb, ctx->streams[ctx->n - 1], ctx->err);
    scr_closure_release(ucb);
  }
  scr_stream_pipectx_release_v(ctx);
}

/* The dyn-valued twins: the callback rides as a checked-dynamic value
 * (borrowed; the closure's cap box retains it). */
ScrClosure *scr_stream_finished_dyn(ScrStream *s, ScrDyn *cb) {
  ScrClosure *c = scr_stream_dynopt_clo(cb, (void *)&scr_stream_finished_dyn_inv);
  ScrClosure *cleanup = scr_stream_finished(s, c, &scr_stream_finished_dyn_inv);
  return cleanup;
}

ScrStream *scr_stream_pipeline_dyn(double n, ScrStream **streams, ScrDyn *cb) {
  ScrClosure *c = scr_stream_dynopt_clo(cb, (void *)&scr_stream_finished_dyn_inv);
  return scr_stream_pipeline(n, streams, c, &scr_stream_finished_dyn_inv);
}

ScrStream *scr_stream_pipeline(double n_d, ScrStream **streams /*borrowed*/,
    ScrClosure *cb /*moves*/, ScrStreamErrInv inv) {
  size_t n = (size_t)n_d;
  ScrStreamPipeCtx *ctx = calloc(1, sizeof *ctx);
  if (!ctx) scr_stream_oom();
  ctx->rc = 1;
  ctx->n = n;
  ctx->streams = calloc(n, sizeof *ctx->streams);
  if (!ctx->streams) scr_stream_oom();
  for (size_t i = 0; i < n; i++) ctx->streams[i] = scr_stream_retain(streams[i]);
  ctx->cb = cb;
  ctx->inv = inv;
  /* Chain the pipes first (end: true — Node's pipeline forwards EOF). */
  for (size_t i = 0; i + 1 < n; i++) {
    ScrStream *d = scr_stream_pipe(streams[i], streams[i + 1], true);
    scr_stream_release(d);
  }
  /* One watcher per stream: the terminal statuses drive error propagation
   * and the final callback (after the LAST 'close'). */
  for (size_t i = 0; i < n; i++) {
    ScrClosure *w = scr_closure_new((void *)&scr_stream_pipeline_watch_inv, 1);
    w->caps[0] = scr_box_new_obj(&scr_stream_pipectx_retain_v, &scr_stream_pipectx_release_v, NULL);
    scr_box_set_ref(w->caps[0], scr_stream_pipectx_retain_v(ctx));
    scr_stream_fin_add(streams[i]->st, w, &scr_stream_pipeline_watch_inv);
  }
  scr_stream_pipectx_release_v(ctx); /* the boxes own it now */
  return scr_stream_retain(streams[n - 1]);
}

/* ── node:stream/promises ─────────────────────────────────────────────
 * The promise forms ride the callback machinery above with a settling
 * watcher: caps[0] boxes the pending promise; the terminal status
 * fulfills (NULL) or rejects (the error moves through the exception
 * cell, the reject-pending pattern). */

static void scr_sp_settle_inv(ScrClosure *cb, ScrStream *s, ScrError *err) {
  (void)s;
  ScrPromise *p = scr_box_get_ref(cb->caps[0]); /* +1 */
  if (err != NULL) {
    scr_throw_obj(scr_error_retain(err), &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    scr_promise_reject_pending(p);
  } else {
    scr_promise_fulfill_void(p);
  }
  scr_promise_release(p);
}

static ScrClosure *scr_sp_watcher(ScrPromise *p /*borrowed*/) {
  ScrClosure *w = scr_closure_new((void *)&scr_sp_settle_inv, 1);
  w->caps[0] = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v, scr_promise_trace_v);
  scr_box_set_ref(w->caps[0], scr_promise_retain(p));
  return w;
}

ScrPromise *scr_sp_finished(ScrStream *s) {
  ScrPromise *p = scr_promise_new();
  /* The cleanup closure is the callback form's return value; the promise
   * form exposes no unhook, so it drops here (the watcher stays parked —
   * scr_stream_finished retained it into the stream's list). */
  ScrClosure *cleanup = scr_stream_finished(s, scr_sp_watcher(p), &scr_sp_settle_inv);
  scr_closure_release(cleanup);
  return p;
}

ScrPromise *scr_sp_pipeline(double n, ScrStream **streams) {
  ScrPromise *p = scr_promise_new();
  ScrStream *dst = scr_stream_pipeline(n, streams, scr_sp_watcher(p), &scr_sp_settle_inv);
  scr_stream_release(dst);
  return p;
}

/* ── node:stream/consumers ────────────────────────────────────────────
 * text/json/buffer over the readable machinery: a native 'data' listener
 * accumulates every chunk (Buffer chunks as-is; string chunks — an
 * encoded stream or Readable.from strings — as their utf8 bytes, the
 * Blob rule Node's consumers share for whole-stream accumulation), and
 * the finished watcher settles at the terminal point — the accumulated
 * result on a clean end (right after 'close', Node's own timing: the
 * consumer's async iterator completes through eos), the stream's error,
 * or ERR_STREAM_PREMATURE_CLOSE on an early close — and marks lifecycle
 * errors handled, exactly like the iterator's eos registration. Both
 * closures share the cap layout: caps[0] the pending promise, caps[1]
 * the chunk list (Buffer entries). */

enum { SCR_SC_TEXT = 0, SCR_SC_JSON = 1, SCR_SC_BUFFER = 2 };

static void scr_sc_settle_ok(ScrClosure *cb, int kind) {
  ScrPromise *p = scr_box_get_ref(cb->caps[0]);  /* +1 */
  ScrArr *chunks = scr_box_get_ref(cb->caps[1]); /* +1 */
  ScrBytes *all = scr_bytes_concat(chunks);
  scr_arr_release(chunks);
  if (kind == SCR_SC_BUFFER) {
    scr_promise_fulfill_ref(p, all, scr_bytes_retain_v, scr_bytes_release_v, NULL);
    scr_promise_release(p);
    return;
  }
  ScrStr *enc = scr_str_new("utf8", 4);
  ScrStr *text = scr_bytes_to_str(all, enc); /* U+FFFD per invalid subpart */
  scr_str_release(enc);
  scr_bytes_release(all);
  if (kind == SCR_SC_TEXT) {
    scr_promise_fulfill_str(p, text); /* moves */
  } else {
    ScrDyn *doc = scr_json_parse(text);
    scr_str_release(text);
    if (doc == NULL) {
      /* the parse's SyntaxError rides the cell — the rejection, like
       * Node's json() rejecting with JSON.parse's throw */
      scr_promise_reject_pending(p);
    } else {
      scr_promise_fulfill_ref(p, doc, scr_dyn_retain_v, scr_dyn_release_v, NULL);
    }
  }
  scr_promise_release(p);
}

/* The 'data' accumulation (the emit ABI's two payload slots — exactly
 * one non-NULL). */
static void scr_sc_data(ScrClosure *cb, void *b, void *str) {
  ScrArr *chunks = scr_box_get_ref(cb->caps[1]); /* +1 */
  if (b != NULL) {
    scr_arr_push_ref(chunks, scr_bytes_retain((ScrBytes *)b));
  } else if (str != NULL) {
    ScrStr *enc = scr_str_new("utf8", 4);
    scr_arr_push_ref(chunks, scr_bytes_stamp_buffer(scr_bytes_from_str((ScrStr *)str, enc)));
    scr_str_release(enc);
  }
  scr_arr_release(chunks);
}

static void scr_sc_fin(ScrClosure *cb, ScrError *err, int kind) {
  if (err != NULL) {
    ScrPromise *p = scr_box_get_ref(cb->caps[0]); /* +1 */
    scr_throw_obj(scr_error_retain(err), &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    scr_promise_reject_pending(p);
    scr_promise_release(p);
    return;
  }
  scr_sc_settle_ok(cb, kind);
}

static void scr_sc_fin_text(ScrClosure *cb, ScrStream *s, ScrError *err) {
  (void)s;
  scr_sc_fin(cb, err, SCR_SC_TEXT);
}
static void scr_sc_fin_json(ScrClosure *cb, ScrStream *s, ScrError *err) {
  (void)s;
  scr_sc_fin(cb, err, SCR_SC_JSON);
}
static void scr_sc_fin_buffer(ScrClosure *cb, ScrStream *s, ScrError *err) {
  (void)s;
  scr_sc_fin(cb, err, SCR_SC_BUFFER);
}

static ScrClosure *scr_sc_closure(void *fn, ScrPromise *p, ScrArr *chunks) {
  ScrClosure *c = scr_closure_new(fn, 2);
  c->caps[0] = scr_box_new_obj(scr_promise_retain_v, scr_promise_release_v, scr_promise_trace_v);
  scr_box_set_ref(c->caps[0], scr_promise_retain(p));
  c->caps[1] = scr_box_new_obj(scr_arr_retain_v, scr_arr_release_v, NULL);
  scr_box_set_ref(c->caps[1], scr_arr_retain(chunks));
  return c;
}

static ScrPromise *scr_sc_consume(ScrStream *s, int kind) {
  ScrPromise *p = scr_promise_new();
  if (s->st == NULL || !s->st->has_r) {
    /* Node's consumers for-await the argument; a stream with no readable
     * side has no async iterator — the TypeError rejects. */
    static const char msg[] = "stream is not async iterable";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    scr_promise_reject_pending(p);
    return p;
  }
  ScrArr *chunks = scr_arr_new_ref(scr_bytes_retain_v, scr_bytes_release_v, NULL, 4);
  ScrStreamErrInv fin_inv = kind == SCR_SC_TEXT    ? &scr_sc_fin_text
                            : kind == SCR_SC_JSON  ? &scr_sc_fin_json
                                                   : &scr_sc_fin_buffer;
  /* The terminal watcher first (it marks lifecycle errors handled); the
   * promise form exposes no unhook — the cleanup closure drops. */
  ScrClosure *cleanup = scr_stream_finished(s, scr_sc_closure((void *)fin_inv, p, chunks), fin_inv);
  scr_closure_release(cleanup);
  ScrStr *dn = scr_str_new("data", 4);
  scr_emitter_release(scr_emitter_on((ScrEmitter *)s, dn,
                                     scr_sc_closure((void *)&scr_sc_data, p, chunks),
                                     scr_ee_inv_fixed2, false, false));
  scr_str_release(dn);
  /* resume() rather than the 'data' hook alone: Node's consumer pulls
   * through the iterator, which drains a PAUSED stream too. */
  scr_stream_release(scr_stream_resume(s));
  scr_arr_release(chunks);
  return p;
}

ScrPromise *scr_sc_text(ScrStream *s) { return scr_sc_consume(s, SCR_SC_TEXT); }
ScrPromise *scr_sc_json(ScrStream *s) { return scr_sc_consume(s, SCR_SC_JSON); }
ScrPromise *scr_sc_buffer(ScrStream *s) { return scr_sc_consume(s, SCR_SC_BUFFER); }

/* ── the readable surface ─────────────────────────────────────────────── */

bool scr_stream_push(ScrStream *s, ScrBytes *chunk) {
  if (s->st->has_r && s->st->r.dyn_entries) {
    /* objectMode: the Buffer is one whole entry (a dyn bytes value) */
    ScrDyn *d = scr_dyn_new_buffer_copy(chunk);
    bool r = scr_stream_add_obj(s, d);
    scr_dyn_release(d);
    return r;
  }
  return scr_stream_add_chunk(s, chunk, false);
}

bool scr_stream_push_str(ScrStream *s, ScrStr *str) {
  if (s->st->has_r && s->st->r.dyn_entries) {
    /* objectMode: the string is one whole entry, never decoded */
    ScrDyn *d = scr_dyn_new_str(str);
    bool r = scr_stream_add_obj(s, d);
    scr_dyn_release(d);
    return r;
  }
  ScrStr *enc = s->st->has_r ? s->st->r.push_enc : NULL;
  ScrBytes *b;
  if (enc != NULL) {
    /* Node: Buffer.from(chunk, state.defaultEncoding). */
    b = scr_bytes_stamp_buffer(scr_bytes_from_str(str, enc));
  } else {
    b = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)str->len));
    memcpy(b->data, str->data, str->len);
  }
  bool ret = scr_stream_add_chunk(s, b, false);
  scr_bytes_release(b);
  return ret;
}

/* push(chunk, encoding) with an explicit non-utf8 literal: the per-call
 * encoding overrides the stream's default. Borrows both strings. */
bool scr_stream_push_str_enc(ScrStream *s, ScrStr *str, ScrStr *enc) {
  ScrBytes *b = scr_bytes_stamp_buffer(scr_bytes_from_str(str, enc));
  bool ret = scr_stream_add_chunk(s, b, false);
  scr_bytes_release(b);
  return ret;
}

/* The defaultEncoding option's push side (canonical literal, frontend-
 * folded; never "utf8" — that stays the NULL fast path). Answers the
 * receiver +1, the setEncoding chaining shape. */
ScrStream *scr_stream_set_push_encoding(ScrStream *s, ScrStr *enc) {
  ScrStreamState *st = s->st;
  if (st->has_r) {
    if (st->r.push_enc) scr_str_release(st->r.push_enc);
    st->r.push_enc = scr_str_retain(enc);
  }
  return scr_stream_retain(s);
}

bool scr_stream_push_null(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (!st->has_r || st->destroyed) return false;
  st->r.reading = false;
  if (!st->r.ended) {
    /* onEofChunk flushes the decoder's held partial first (utf8's
     * replacement chars et al — Node's decoder.end() push). */
    if (st->r.encoded) {
      ScrStr *tail = scr_strdec_end(st->r.enc, st->r.dec_pending);
      st->r.dec_pending = 0;
      if (scr_str_utf16_len(tail) > 0) {
        scr_stream_rbuf_push(st, tail, false);
        if (st->r.need_readable) scr_stream_emit_readable_nt(s);
      } else {
        scr_str_release(tail);
      }
    }
    st->r.ended = true;
    /* onEofChunk: inside a _read call (or before the first attempt) the
     * 'readable' pass defers to a tick; outside one it runs NOW — a
     * flowing stream delivers its buffered chunks synchronously here. */
    if (st->r.in_read_sync) {
      scr_stream_emit_readable_nt(s);
      if (st->r.length == 0) scr_stream_end_readable(s);
    } else {
      st->r.need_readable = false;
      st->r.emitted_readable = true;
      scr_stream_emit_readable_now(s);
    }
    if (!scr_exc_pending()) scr_stream_settle_next(s);
  }
  return false;
}

void scr_stream_unshift(ScrStream *s, ScrBytes *chunk) {
  ScrStreamState *st = s->st;
  if (st->r.head_off > 0) {
    /* materialize the part-read head so the front slot is whole */
    void *rest = scr_stream_rbuf_take(st, scr_stream_entry_len(st, st->r.buf[0]) - st->r.head_off);
    scr_stream_rbuf_push(st, rest, true);
  }
  scr_stream_add_chunk(s, chunk, true);
}

void scr_stream_unshift_str(ScrStream *s, ScrStr *str) {
  ScrBytes *b = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)str->len));
  memcpy(b->data, str->data, str->len);
  scr_stream_unshift(s, b);
  scr_bytes_release(b);
}

/* read() on the dyn lane (the typed surface answers `any`): an objectMode
 * stream answers the next whole value (or null), a byte/string stream
 * answers its chunk boxed by tag. Owned result. */
ScrDyn *scr_stream_read_dyn(ScrStream *s, double size) {
  if (!s->st->has_r) return scr_dyn_new_null();
  ScrStreamState *st = s->st;
  void *e = scr_stream_read_n(s, size);
  if (e == NULL) return scr_dyn_new_null();
  if (st->r.dyn_entries) return (ScrDyn *)e;
  if (st->r.encoded) {
    ScrDyn *d = scr_dyn_new_str((ScrStr *)e);
    scr_str_release((ScrStr *)e);
    return d;
  }
  ScrDyn *d = scr_dyn_new_buffer_copy((ScrBytes *)e);
  scr_bytes_release((ScrBytes *)e);
  return d;
}

/* objectMode(readable side), the literal-options form: the stream's
 * entries are whole values and its length counts entries (Node's
 * objectMode accounting). The default highWaterMark is 16 entries, unless
 * the options named one (explicit_hwm >= 0). Called before any push. */
ScrStream *scr_stream_set_objmode(ScrStream *s, double explicit_hwm) {
  ScrStreamState *st = s->st;
  if (st->has_r) {
    st->r.dyn_entries = true;
    st->r.object_entries = true;
    if (explicit_hwm < 0) st->r.hwm = 16;
  }
  return scr_stream_retain(s); /* the chaining shape: the receiver +1 (the argument is borrowed) */
}

/* destroy(value) with a checked-dynamic value (the JS lane's `err`):
 * Node's `if (err)` decides between the plain and the error path. An
 * error-encoded value answers its own ScrError (identity preserved by
 * scr_error_from_dyn's cache). Other truthy values need the 'error'
 * payload slot that the emitter contract does not carry yet: refused
 * LOUDLY here, not approximated. Answers the receiver +1. */

ScrBytes *scr_stream_read(ScrStream *s, double size) {
  /* a destroyed readable still DRAINS its buffer (Node: destroy leaves
   * buffered chunks readable; only _read refills are blocked) */
  if (!s->st->has_r) return NULL;
  if (s->st->r.encoded) {
    /* read() answers STRINGS once encoded — the static result type here
     * is `Buffer | null`, so the honest answer is a fence, not a
     * mistyped payload (SEMANTICS.md; 'data' listeners carry strings). */
    static const char msg[] =
        "read() on a stream with an encoding set is not supported yet "
        "(consume 'data' events, which deliver strings)";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
    return NULL;
  }
  return scr_stream_read_n(s, size);
}

/* setEncoding(enc): flips the readable buffer into string mode — Node
 * re-decodes the buffered content into ONE string entry and re-counts
 * length in string units. Borrows enc (canonical, frontend-folded);
 * answers the receiver +1. */
ScrStream *scr_stream_set_encoding(ScrStream *s, ScrStr *enc) {
  ScrStreamState *st = s->st;
  if (!st->has_r) return scr_stream_retain(s);
  if (st->r.encoded) {
    /* switching encodings mid-stream: fold the old decoder's pending
     * tail into the buffer first (rare; Node re-creates the decoder) */
    ScrStr *tail = scr_strdec_end(st->r.enc, st->r.dec_pending);
    if (scr_str_utf16_len(tail) > 0) scr_stream_rbuf_push(st, tail, false);
    else scr_str_release(tail);
    scr_str_release(st->r.enc);
    st->r.enc = scr_str_retain(enc);
    st->r.dec_pending = 0;
    return scr_stream_retain(s);
  }
  st->r.enc = scr_str_retain(enc);
  st->r.dec_pending = 0;
  /* decode the buffered bytes into one concatenated string entry */
  ScrStr *content = NULL;
  size_t skip = st->r.head_off; /* buf[0] may be part-read (byte offset) */
  for (size_t i = 0; i < st->r.n; i++) {
    ScrBytes *chunk = st->r.buf[i];
    ScrBytes *view = chunk;
    if (i == 0 && skip > 0) {
      view = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)(chunk->len - skip)));
      memcpy(view->data, chunk->data + skip, chunk->len - skip);
    }
    ScrStr *piece = scr_strdec_write(st->r.enc, st->r.dec_pending, view);
    st->r.dec_pending = scr_strdec_next(st->r.enc, st->r.dec_pending, view);
    if (view != chunk) scr_bytes_release(view);
    scr_bytes_release(chunk);
    if (content == NULL) {
      content = piece;
    } else {
      ScrStr *joined = scr_str_concat(content, piece);
      scr_str_release(content);
      scr_str_release(piece);
      content = joined;
    }
  }
  st->r.n = 0;
  st->r.head_off = 0;
  st->r.length = 0;
  st->r.encoded = true; /* AFTER the byte-entry walk above */
  if (content != NULL) {
    if (scr_str_utf16_len(content) > 0) scr_stream_rbuf_push(st, content, false);
    else scr_str_release(content);
  }
  return scr_stream_retain(s);
}

ScrStream *scr_stream_pause(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->has_r && st->r.flowing != 0) {
    st->r.flowing = 0;
    scr_stream_emit0(s, "pause"); /* Node emits 'pause' synchronously */
  }
  return scr_stream_retain(s);
}

ScrStream *scr_stream_resume(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->has_r && !st->destroyed && st->r.flowing != 1) {
    st->r.flowing = st->r.readable_listening ? 0 : 1;
    scr_stream_resume_kick(s);
  }
  return scr_stream_retain(s);
}

bool scr_stream_is_paused(ScrStream *s) { return s->st->r.flowing == 0; }

double scr_stream_flowing(ScrStream *s) {
  int f = s->st->r.flowing;
  return f < 0 ? -1 : f;
}

ScrStream *scr_stream_pipe(ScrStream *src, ScrStream *dst, bool end) {
  ScrStreamState *st = src->st;
  if (st->pipes.n == st->pipes.cap) {
    st->pipes.cap = st->pipes.cap ? st->pipes.cap * 2 : 2;
    st->pipes.dst = realloc(st->pipes.dst, st->pipes.cap * sizeof *st->pipes.dst);
    st->pipes.end = realloc(st->pipes.end, st->pipes.cap * sizeof *st->pipes.end);
    if (!st->pipes.dst || !st->pipes.end) scr_stream_oom();
  }
  st->pipes.dst[st->pipes.n] = scr_stream_retain(dst);
  st->pipes.end[st->pipes.n] = end;
  st->pipes.n++;
  scr_stream_emit_stream(dst, "pipe", src); /* Node emits 'pipe' synchronously */
  if (!scr_exc_pending() && st->r.flowing != 1 && st->await_drain == 0) {
    st->r.flowing = 1;
    scr_stream_resume_kick(src);
  }
  return scr_stream_retain(dst);
}

ScrStream *scr_stream_unpipe(ScrStream *src, ScrStream *dst) {
  ScrStreamState *st = src->st;
  for (size_t i = 0; i < st->pipes.n;) {
    if (dst == NULL || st->pipes.dst[i] == dst) {
      ScrStream *d = st->pipes.dst[i];
      memmove(st->pipes.dst + i, st->pipes.dst + i + 1, (st->pipes.n - i - 1) * sizeof *st->pipes.dst);
      memmove(st->pipes.end + i, st->pipes.end + i + 1, (st->pipes.n - i - 1) * sizeof *st->pipes.end);
      st->pipes.n--;
      st->r.flowing = 0; /* Node pauses the source on unpipe */
      scr_stream_emit_stream(d, "unpipe", src);
      scr_stream_release(d);
      if (scr_exc_pending()) break;
      if (dst != NULL) break;
    } else {
      i++;
    }
  }
  return scr_stream_retain(src);
}

/* ── the writable surface ─────────────────────────────────────────────── */

static bool scr_stream_write_chunk(ScrStream *s, ScrBytes *chunk /*borrowed*/, ScrClosure *cb /*moves*/) {
  ScrStreamState *st = s->st;
  if (!st->has_w || st->destroyed || st->w.ending) {
    ScrError *e = st->has_w && !st->destroyed
        ? scr_stream_mkerr("ERR_STREAM_WRITE_AFTER_END", "write after end")
        : scr_stream_mkerr("ERR_STREAM_DESTROYED", "Cannot call write after a stream was destroyed");
    if (cb) scr_st_tick(s, SCR_ST_WCB_ERR, NULL, cb);
    scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return false;
  }
  size_t len = chunk->len;
  st->w.length += len;
  if (st->w.writing || st->w.corked > 0) {
    scr_stream_wq_push(st, scr_bytes_retain(chunk), cb);
  } else {
    scr_stream_do_write(s, scr_bytes_retain(chunk), cb);
  }
  /* Node computes the answer AFTER the (possibly synchronous) write:
   * a sync completion has already drained its bytes from length. */
  bool ret = st->w.length < st->w.hwm && !st->destroyed && !st->errored;
  if (!ret) st->w.need_drain = true;
  return ret;
}

bool scr_stream_write(ScrStream *s, ScrBytes *chunk, ScrClosure *cb) {
  return scr_stream_write_chunk(s, chunk, cb);
}

/* write(null) reached at runtime (a nullable-union chunk's null arm):
 * Node throws the ERR_STREAM_NULL_VALUES TypeError synchronously. */
bool scr_stream_write_null(ScrStream *s) {
  (void)s;
  static const char msg[] = "May not write null values to stream";
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_STREAM_NULL_VALUES");
  return false;
}

bool scr_stream_write_str(ScrStream *s, ScrStr *str, ScrClosure *cb) {
  ScrBytes *b = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)str->len));
  memcpy(b->data, str->data, str->len);
  bool ret = scr_stream_write_chunk(s, b, cb);
  scr_bytes_release(b);
  return ret;
}

ScrStream *scr_stream_end(ScrStream *s, ScrBytes *chunk_b, ScrStr *chunk_s, ScrClosure *cb) {
  ScrStreamState *st = s->st;
  if (chunk_b) scr_stream_write(s, chunk_b, NULL);
  else if (chunk_s) scr_stream_write_str(s, chunk_s, NULL);
  if (!st->has_w || st->destroyed) {
    if (cb) scr_closure_release(cb);
    return scr_stream_retain(s);
  }
  if (cb) {
    if (st->w.finished) {
      scr_st_tick(s, SCR_ST_WCB_ERR, NULL, cb); /* already finished: plain call */
    } else {
      if (st->w.end_cbs_n == st->w.end_cbs_cap) {
        st->w.end_cbs_cap = st->w.end_cbs_cap ? st->w.end_cbs_cap * 2 : 2;
        st->w.end_cbs = realloc(st->w.end_cbs, st->w.end_cbs_cap * sizeof *st->w.end_cbs);
        if (!st->w.end_cbs) scr_stream_oom();
      }
      st->w.end_cbs[st->w.end_cbs_n++] = cb;
    }
  }
  if (!st->w.ending) {
    st->w.ending = true;
    if (st->w.corked > 0) {
      st->w.corked = 1;
      scr_stream_uncork(s);
    }
    scr_stream_finish_maybe(s);
  }
  return scr_stream_retain(s);
}

void scr_stream_cork(ScrStream *s) { s->st->w.corked++; }

void scr_stream_uncork(ScrStream *s) {
  ScrStreamState *st = s->st;
  if (st->w.corked > 0 && --st->w.corked == 0) {
    scr_stream_clear_buffer(s);
    scr_stream_finish_maybe(s);
  }
}

/* ── completion entries (called by the emitted done closures) ─────────── */

void scr_stream_write_done(ScrStream *s, ScrError *err /*moves*/) {
  ScrStreamState *st = s->st;
  if (!st->w.writing) {
    /* cb called twice (or spuriously): Node's ERR_MULTIPLE_CALLBACK */
    if (err) scr_error_release(err);
    ScrError *e = scr_stream_mkerr("ERR_MULTIPLE_CALLBACK", "Callback called multiple times");
    scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return;
  }
  st->w.writing = false;
  st->w.length -= st->w.inflight_len;
  st->w.inflight_len = 0;
  ScrClosure *ucb = st->w.inflight_cb;
  st->w.inflight_cb = NULL;
  if (err) {
    if (ucb) scr_st_tick(s, SCR_ST_WCB_ERR, NULL, ucb);
    scr_stream_error_or_destroy(s, err);
    scr_error_release(err);
    return;
  }
  /* Node's onwrite: the buffered queue restarts FIRST (clearBuffer),
   * then afterWrite — deferred to a tick for a synchronous completion. */
  bool was_sync = st->w.wsync;
  scr_stream_clear_buffer(s);
  if (scr_exc_pending()) {
    if (ucb) scr_closure_release(ucb);
    return;
  }
  if (was_sync) {
    scr_st_tick(s, SCR_ST_AFTER_WRITE, NULL, ucb);
  } else {
    scr_stream_after_write(s, ucb);
  }
}

void scr_stream_final_done(ScrStream *s, ScrError *err /*moves*/) {
  ScrStreamState *st = s->st;
  if (err) {
    scr_stream_error_or_destroy(s, err);
    scr_error_release(err);
    return;
  }
  st->w.prefinished = true;
  scr_stream_emit0(s, "prefinish");
  if (scr_exc_pending()) return;
  scr_stream_finish_maybe(s);
}

void scr_stream_destroy_done(ScrStream *s, ScrError *err /*moves*/) {
  ScrStreamState *st = s->st;
  /* Node's onDestroy: 'error' emits only with the error the USER'S
   * callback passed along — a `cb()` after destroy(err) SWALLOWS the
   * error (errored stays set, no emission; the default _destroy forwards,
   * which is the no-destroy-callback path in do_destroy). */
  if (err) {
    if (!st->errored) st->errored = scr_error_retain(err);
    if (!st->error_scheduled) {
      st->error_scheduled = true;
      scr_st_tick(s, SCR_ST_ERROR, err, NULL);
    } else {
      scr_error_release(err);
    }
  }
  if (!st->close_scheduled) {
    st->close_scheduled = true;
    scr_st_tick(s, SCR_ST_CLOSE, NULL, NULL);
  }
}

void scr_stream_transform_done(ScrStream *s, ScrError *err /*moves*/, ScrBytes *data /*moves*/,
                               ScrStr *data_str /*moves*/) {
  if (!err) {
    if (data) {
      scr_stream_add_chunk(s, data, false);
    } else if (data_str) {
      ScrBytes *b = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)data_str->len));
      memcpy(b->data, data_str->data, data_str->len);
      scr_stream_add_chunk(s, b, false);
      scr_bytes_release(b);
    }
  }
  if (data) scr_bytes_release(data);
  if (data_str) scr_str_release(data_str);
  if (scr_exc_pending()) {
    if (err) scr_error_release(err);
    return;
  }
  /* Node's Transform._write callback gate: the write completes at once
   * unless the stream is ending, nothing was pushed by this transform, or
   * the readable side is still below its highWaterMark. Otherwise the
   * completion parks until the readable side is read (see call_read). */
  if (!err && !s->st->w.ending && s->st->r.length != s->st->w.tlen_entry &&
      s->st->r.length >= s->st->r.hwm) {
    s->st->w.theld = true;
    return;
  }
  scr_stream_write_done(s, err);
}

void scr_stream_flush_done(ScrStream *s, ScrError *err /*moves*/, ScrBytes *data /*moves*/,
                           ScrStr *data_str /*moves*/) {
  ScrStreamState *st = s->st;
  if (err) {
    if (data) scr_bytes_release(data);
    if (data_str) scr_str_release(data_str);
    scr_stream_error_or_destroy(s, err);
    scr_error_release(err);
    return;
  }
  if (data) {
    scr_stream_add_chunk(s, data, false);
    scr_bytes_release(data);
  } else if (data_str) {
    ScrBytes *b = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)data_str->len));
    memcpy(b->data, data_str->data, data_str->len);
    scr_stream_add_chunk(s, b, false);
    scr_bytes_release(b);
    scr_str_release(data_str);
  }
  if (scr_exc_pending()) return;
  scr_stream_push_null(s); /* EOF the readable side after flush */
  if (scr_exc_pending()) return;
  scr_stream_finish_maybe(s);
}

/* ── destroy ──────────────────────────────────────────────────────────── */

static void scr_stream_do_destroy(ScrStream *s, ScrError *err /*borrowed*/) {
  ScrStreamState *st = s->st;
  if (st->destroyed || st->destroy_calling) return;
  st->destroyed = true;
  if (err && !st->errored) st->errored = scr_error_retain(err);
  /* Node's Writable.destroy: end(cb) callbacks still waiting for 'finish' run on a tick, ahead of 'error' -- unless a
   * write is still in flight (errorBuffer returns early), when they never run. */
  if (!st->w.writing) {
    for (size_t i = 0; i < st->w.end_cbs_n; i++) scr_st_tick(s, SCR_ST_WCB_ERR, NULL, st->w.end_cbs[i]);
    st->w.end_cbs_n = 0;
  }
  scr_stream_settle_next(s); /* a parked for-await takes its wake tick */
  if (st->r.agen != NULL && !scr_gen_done(st->r.agen)) {
    /* Node's from() gives the stream its own _destroy: 'error'/'close'
     * wait for the source generator to close, so a destroy() mid-stream
     * runs the generator's finally BEFORE the consumer sees 'close'. */
    if (st->r.agen_reading) {
      /* a pull is still in flight and there is no request queue: park the
       * close behind it (scr_stream_agen_sink issues it) */
      st->r.agen_closing = true;
      if (err && !st->r.agen_close_err) st->r.agen_close_err = scr_error_retain(err);
      return;
    }
    scr_stream_agen_close(s, err);
    return;
  }
  if (st->destroy_cb) {
    st->destroy_calling = true;
    st->destroy_inv(st->destroy_cb, s, err);
    st->destroy_calling = false;
    if (scr_exc_pending()) return;
    /* the user's destroy must call its callback (destroy_done schedules
     * 'error'/'close'); a user destroy that never calls back leaves the
     * stream half-closed, exactly Node */
    return;
  }
  if (err) {
    if (!st->error_scheduled) {
      st->error_scheduled = true;
      scr_st_tick(s, SCR_ST_ERROR, scr_error_retain(err), NULL);
    }
  }
  if (!st->close_scheduled) {
    st->close_scheduled = true;
    scr_st_tick(s, SCR_ST_CLOSE, NULL, NULL);
  }
}

ScrStream *scr_stream_destroy(ScrStream *s, ScrError *err) {
  scr_stream_do_destroy(s, err);
  return scr_stream_retain(s);
}


ScrError *scr_stream_errored(ScrStream *s) {
  return s->st->errored ? scr_error_retain(s->st->errored) : NULL;
}

/* ── properties ───────────────────────────────────────────────────────── */

double scr_stream_prop(ScrStream *s, const char *name) {
  ScrStreamState *st = s->st;
  if (strcmp(name, "readable") == 0) {
    return st->has_r && !st->destroyed && !st->r.end_emitted && !st->errored;
  }
  if (strcmp(name, "readableEnded") == 0) return st->r.end_emitted;
  if (strcmp(name, "readableLength") == 0) return (double)st->r.length;
  if (strcmp(name, "readableHighWaterMark") == 0) return (double)st->r.hwm;
  if (strcmp(name, "readableObjectMode") == 0) return st->r.object_entries;
  if (strcmp(name, "writable") == 0) {
    return st->has_w && !st->destroyed && !st->w.ending && !st->errored;
  }
  if (strcmp(name, "writableEnded") == 0) return st->w.ending;
  if (strcmp(name, "writableFinished") == 0) return st->w.finished;
  if (strcmp(name, "writableNeedDrain") == 0) return st->w.need_drain;
  if (strcmp(name, "writableLength") == 0) return (double)st->w.length;
  if (strcmp(name, "writableHighWaterMark") == 0) return (double)st->w.hwm;
  if (strcmp(name, "writableCorked") == 0) return (double)st->w.corked;
  if (strcmp(name, "destroyed") == 0) return st->destroyed;
  if (strcmp(name, "closed") == 0) return st->close_emitted;
  if (strcmp(name, "allowHalfOpen") == 0) return st->allow_half_open;
  /* The _readableState/_writableState compat VIEW (read-only): each name
   * answers from the field the runtime actually keeps. Node's ending/
   * ended distinction inside end() collapses onto w.ending here. */
  if (strncmp(name, "rs:", 3) == 0) {
    const char *p = name + 3;
    if (strcmp(p, "ended") == 0) return st->r.ended;
    if (strcmp(p, "endEmitted") == 0) return st->r.end_emitted;
    if (strcmp(p, "destroyed") == 0) return st->destroyed;
    if (strcmp(p, "errorEmitted") == 0) return st->error_emitted;
    if (strcmp(p, "emittedReadable") == 0) return st->r.emitted_readable;
    if (strcmp(p, "needReadable") == 0) return st->r.need_readable;
    if (strcmp(p, "reading") == 0) return st->r.reading;
    if (strcmp(p, "readableListening") == 0) return st->r.readable_listening;
    if (strcmp(p, "resumeScheduled") == 0) return st->r.resume_scheduled;
    if (strcmp(p, "objectMode") == 0) return st->r.object_entries;
    if (strcmp(p, "constructed") == 0) return 1;
    if (strcmp(p, "closed") == 0) return st->close_emitted;
    if (strcmp(p, "length") == 0) return (double)st->r.length;
    if (strcmp(p, "highWaterMark") == 0) return (double)st->r.hwm;
    return 0;
  }
  if (strncmp(name, "ws:", 3) == 0) {
    const char *p = name + 3;
    if (strcmp(p, "ended") == 0 || strcmp(p, "ending") == 0) return st->w.ending;
    if (strcmp(p, "finished") == 0) return st->w.finished;
    if (strcmp(p, "prefinished") == 0) return st->w.prefinished;
    if (strcmp(p, "destroyed") == 0) return st->destroyed;
    if (strcmp(p, "errorEmitted") == 0) return st->error_emitted;
    if (strcmp(p, "needDrain") == 0) return st->w.need_drain;
    if (strcmp(p, "objectMode") == 0) return 0;
    if (strcmp(p, "constructed") == 0) return 1;
    if (strcmp(p, "closed") == 0) return st->close_emitted;
    if (strcmp(p, "length") == 0) return (double)st->w.length;
    if (strcmp(p, "highWaterMark") == 0) return (double)st->w.hwm;
    if (strcmp(p, "corked") == 0) return (double)st->w.corked;
    if (strcmp(p, "bufferedRequestCount") == 0) return (double)(st->w.n - st->w.head);
    return 0;
  }
  return 0;
}

/* emitReadable_ — the shared body of the 'readable' tick AND the
 * synchronous onEofChunk call (Node runs it directly when the eof push
 * arrives outside a _read call). */
static void scr_stream_emit_readable_now(ScrStream *s) {
  ScrStreamState *st = s->st;
  /* Node's emitReadable_ clears emittedReadable AFTER the emit (a
   * 'readable' listener observes true) and only when it really fired. */
  if (!st->destroyed && !st->errored && (st->r.length > 0 || st->r.ended)) {
    scr_stream_emit0(s, "readable");
    if (scr_exc_pending()) return;
    st->r.emitted_readable = false;
  }
  st->r.need_readable = st->r.flowing != 1 && !st->r.ended &&
                        st->r.length <= st->r.hwm;
  scr_stream_flow(s);
  /* Node's emitReadable_ ENDS here (lib/internal/streams/readable.js):
   * endReadable is read()'s job, and flow() above is the read this tick
   * performs. An unconditional end here fired 'end' on a stream nobody
   * ever read — `push(null)` on a paused stream with an 'end' listener
   * and no consumer emits nothing at all in Node — and, for a parked
   * `for await`, it moved the loop's exit a whole phase earlier than the
   * read that discovers the stream empty. */
}

/* ── fs-backed streams (fs.createReadStream / fs.createWriteStream) ─────
 *
 * A file source and a file sink UNDER the machinery above — not beside
 * it. Both are ordinary Readable/Writable values built by the same
 * constructors a `new Readable({ read })` takes, with the option
 * callbacks supplied natively instead of by emitted code: the buffering,
 * the highWaterMark accounting, 'data'/'end'/'drain'/'finish'/'close'
 * ordering, pipe, pipeline, for-await and destroy are all the shared
 * implementation, unchanged.
 *
 * ASYNCHRONY. Node's fs streams run their open/read/write on the
 * threadpool and the completions arrive in the poll phase, so nothing
 * lands on the caller's stack. Here every syscall rides setImmediate's
 * CHECK-phase queue (scr_fs_stream_schedule) and runs on the loop, never
 * inside _read/_write. That is what makes the observable contracts hold:
 *   - an open(2) failure is delivered as an 'error' EVENT on a later
 *     turn, never a synchronous throw at the createReadStream call (so
 *     `pipeline(createReadStream(missing), dst)` REJECTS, Node's shape);
 *   - _write completes on a later turn, so the writable side actually
 *     accumulates and write() answers false past the highWaterMark —
 *     backpressure asserts instead of being silently free.
 * The open(2) is deferred the same way, so a file is neither created nor
 * truncated on the calling turn: `createWriteStream(p); existsSync(p)`
 * answers false in Node, and answers false here. A successful open then
 * queues the first read from INSIDE the check phase, which the phase's
 * end snapshot defers to the next turn — Node's second round trip.
 *
 * SHORT READS ARE NOT EOF. read(2) returning fewer bytes than asked
 * pushes exactly what arrived; only a 0-byte read is EOF (push(null)).
 * PARTIAL WRITES ARE NOT COMPLETION. _write loops until every byte of
 * the chunk has landed before answering write_done.
 *
 * THE fd NEVER LEAKS. autoClose (Node's default, and the only mode this
 * surface offers) closes in _destroy — which autoDestroy runs after
 * 'end'/'finish', after an error, and after an explicit destroy() — and
 * the state drop closes anything still open if the value is released
 * without ever being destroyed. */

typedef struct ScrFsBacking {
  int fd;
  int oflags;      /* the resolved open(2) flags (the `flags` option) */
  bool writable;   /* a sink (createWriteStream) rather than a source */
  bool open_queued;/* the open(2) immediate is still to run */
  bool opened;     /* fd is valid */
  bool failed;     /* the open(2) failed; the stream is already erroring */
  bool closed;     /* fd already returned to the OS */
  bool auto_close;
  bool want_read;  /* a _read arrived before the open landed */
  bool flags_bad;  /* the flags string is not one of Node's spellings */
  bool has_start;  /* the `start` option was given */
  bool bounded;    /* the `end` option was given (INCLUSIVE, Node's rule) */
  bool mode_given; /* the `mode` option was written (validated at OPEN) */
  double start;    /* first byte offset; the open lseek(2)s to it */
  double remaining;/* bytes the `end` bound still allows (bounded only) */
  ScrBytes *pend;  /* owned: the chunk the deferred write will emit */
  ScrStr *path;    /* owned (error messages) */
  ScrStr *flags;   /* owned: the flags spelling, for the ERR_INVALID_ARG_VALUE */
  double mode;     /* creation mode; 0666 unless the `mode` option gave one */
  double bytes;    /* bytesRead / bytesWritten */
} ScrFsBacking;

/* The fs error as a VALUE (+1) rather than a throw — scr_fs_throw's exact
 * message and `code`, built from the shared pieces in scr_lib.c. The
 * asynchronous surface needs it: a failure is an 'error' EVENT on a later
 * turn, never a throw at the createReadStream call, which is what makes
 * `pipeline(createReadStream(missing), dst)` REJECT. It lives HERE rather
 * than beside scr_fs_throw so a stream-free binary does not carry it. */
static ScrError *scr_fs_error(int e, const char *op, const ScrStr *path) {
#ifdef _WIN32
  /* The CRT lands ERROR_ACCESS_DENIED in errno as EACCES; libuv maps the
   * same Win32 error to EPERM, so that is the code Node reports —
   * scr_fs_throw's own translation, at the one other seam that needs it. */
  if (e == EACCES) e = EPERM;
#endif
  char namebuf[16];
  const char *name = scr_errno_name(e, namebuf, sizeof namebuf);
  const char *text = scr_errno_text(e);
  char pathbuf[PATH_MAX];
  const char *shown = scr_fs_err_path(path, pathbuf);
  char msg[PATH_MAX + 96];
  int len = snprintf(msg, sizeof msg, "%s: %s, %s '%s'", name, text, op, shown);
  if (len < 0) len = 0;
  if ((size_t)len >= sizeof msg) len = (int)sizeof msg - 1;
  ScrStr *m = scr_str_new(msg, (size_t)len);
  ScrError *err = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  scr_error_set_code(err, name);
  scr_error_set_ext(err, e, op, shown, NULL);
  return err;
}

/* Node's string-flag grammar for the `flags` option. This is the SIBLING
 * of scr_fs_open's ladder in scr_lib.c, and it is a second copy on
 * purpose: scr_lib.c is the ALWAYS-LINKED unit, and the last time a
 * shared out-of-line helper was carved out of that file it stopped
 * inlining into scr_fs_throw and grew EVERY binary in the world by 2 048
 * bytes (estado-fsstream.md §8.2). One copy here costs a stream-free
 * program nothing. Corpus 3391 drives every spelling through BOTH entry
 * points (openSync and createWriteStream) and compares the resulting file
 * bytes, so the two ladders cannot drift apart unnoticed. */
static bool scr_fs_stream_flags(const char *f, int *out) {
  int of;
  if (strcmp(f, "r") == 0) of = O_RDONLY;
  else if (strcmp(f, "rs") == 0 || strcmp(f, "sr") == 0) of = O_RDONLY | O_SYNC;
  else if (strcmp(f, "r+") == 0) of = O_RDWR;
  else if (strcmp(f, "rs+") == 0 || strcmp(f, "sr+") == 0) of = O_RDWR | O_SYNC;
  else if (strcmp(f, "w") == 0) of = O_TRUNC | O_CREAT | O_WRONLY;
  else if (strcmp(f, "wx") == 0 || strcmp(f, "xw") == 0) of = O_TRUNC | O_CREAT | O_WRONLY | O_EXCL;
  else if (strcmp(f, "w+") == 0) of = O_TRUNC | O_CREAT | O_RDWR;
  else if (strcmp(f, "wx+") == 0 || strcmp(f, "xw+") == 0) of = O_TRUNC | O_CREAT | O_RDWR | O_EXCL;
  else if (strcmp(f, "a") == 0) of = O_APPEND | O_CREAT | O_WRONLY;
  else if (strcmp(f, "ax") == 0 || strcmp(f, "xa") == 0) of = O_APPEND | O_CREAT | O_WRONLY | O_EXCL;
  else if (strcmp(f, "as") == 0 || strcmp(f, "sa") == 0) of = O_APPEND | O_CREAT | O_WRONLY | O_SYNC;
  else if (strcmp(f, "a+") == 0) of = O_APPEND | O_CREAT | O_RDWR;
  else if (strcmp(f, "ax+") == 0 || strcmp(f, "xa+") == 0) of = O_APPEND | O_CREAT | O_RDWR | O_EXCL;
  else if (strcmp(f, "as+") == 0 || strcmp(f, "sa+") == 0) of = O_APPEND | O_CREAT | O_RDWR | O_SYNC;
  else return false;
  *out = of;
  return true;
}

/* An unknown `flags` spelling is an ERR_INVALID_ARG_VALUE delivered as an
 * 'error' EVENT, not a throw at the createWriteStream call — measured
 * against Node v25.9.0, which only converts the string inside open(). */
static ScrError *scr_fs_flags_error(const ScrStr *flags) {
  char msg[192];
  int len = snprintf(msg, sizeof msg, "The argument 'flags' is invalid. Received '%s'", flags->data);
  if (len < 0) len = 0;
  if ((size_t)len >= sizeof msg) len = (int)sizeof msg - 1;
  ScrStr *m = scr_str_new(msg, (size_t)len);
  ScrError *err = scr_error_new(SCR_ERR_TYPE, m);
  scr_str_release(m);
  scr_error_set_code(err, "ERR_INVALID_ARG_VALUE");
  return err;
}

/* Node's addNumericSeparator: ERR_OUT_OF_RANGE and friends group an
 * INTEGER whose magnitude exceeds 2^32 into underscore-separated
 * thousands, and leave everything else alone — `-4294967296` prints
 * plain, `-4294967297` prints `-4_294_967_297`, and no non-integer is
 * ever grouped (all three measured against v25.9.0). Writes at most
 * SCR_FS_NUMBUF bytes including the NUL. */
#define SCR_FS_NUMBUF 48
static void scr_fs_num(double v, char *out) {
  char raw[40];
  raw[scr_f64_to_str(v, raw)] = 0;
  if (!(isfinite(v) && v == floor(v) && (v > 4294967296.0 || v < -4294967296.0))) {
    memcpy(out, raw, strlen(raw) + 1);
    return;
  }
  size_t i = 0, o = 0;
  if (raw[0] == '-') out[o++] = raw[i++];
  size_t digits = strlen(raw) - i;
  for (size_t k = 0; k < digits; k++) {
    if (k > 0 && (digits - k) % 3 == 0) out[o++] = '_';
    out[o++] = raw[i + k];
  }
  out[o] = 0;
}

/* Node validates `mode` inside fs.open — parseFileMode runs on the OPEN,
 * not in the stream constructor — so a bad mode is an ERR_OUT_OF_RANGE
 * 'error' EVENT, and it beats a bad `flags` when both are wrong
 * (measured against v25.9.0: `{ flags: "zz", mode: -1 }` reports the
 * mode). start/end/highWaterMark are the other way round: those DO throw
 * at the constructor. Two contracts, not one. */
static ScrError *scr_fs_mode_error(double v) {
  char numbuf[SCR_FS_NUMBUF];
  scr_fs_num(v, numbuf);
  char msg[192];
  int len = (isfinite(v) && v == floor(v))
                ? snprintf(msg, sizeof msg,
                           "The value of \"mode\" is out of range. It must be >= 0 && <= 4294967295. Received %s",
                           numbuf)
                : snprintf(msg, sizeof msg,
                           "The value of \"mode\" is out of range. It must be an integer. Received %s",
                           numbuf);
  if (len < 0) len = 0;
  if ((size_t)len >= sizeof msg) len = (int)sizeof msg - 1;
  ScrStr *m = scr_str_new(msg, (size_t)len);
  ScrError *err = scr_error_new(SCR_ERR_RANGE, m);
  scr_str_release(m);
  scr_error_set_code(err, "ERR_OUT_OF_RANGE");
  return err;
}

static void scr_fs_backing_drop(ScrFsBacking *fb) {
  if (fb == NULL) return;
  if (fb->opened && !fb->closed) close(fb->fd);
  if (fb->pend) scr_bytes_release(fb->pend);
  if (fb->path) scr_str_release(fb->path);
  if (fb->flags) scr_str_release(fb->flags);
  free(fb);
}

/* The deferred read(2): at most one highWaterMark's worth per tick, the
 * shared engine deciding when to ask again. */
static void scr_fs_stream_do_read(ScrStream *s) {
  ScrStreamState *st = s->st;
  ScrFsBacking *fb = st->fs;
  if (fb == NULL || !fb->opened || fb->closed || st->destroyed || st->r.ended) return;
  /* st->r.hwm is the RESOLVED mark: scr_stream_alloc turned the -1
   * "unset" sentinel into the platform default already, so an explicit
   * `highWaterMark: 0` survives as 0 here and must stay 0 — Node answers
   * such a stream with no 'data' at all (measured), which a >0 guard
   * would silently turn into "read the whole file". */
  size_t want = st->r.hwm;
  /* read(2)'s count is an unsigned int on the CRT. hwm is normally 64 KiB,
   * but read(n) GROWS it to the next power of two above n (Node's
   * howMuchToRead), so a read(5e9) could otherwise truncate the cast to
   * zero and report a spurious EOF. Cap the per-turn request instead —
   * a short read is not EOF, so the engine simply asks again. */
  if (want > ((size_t)1 << 26)) want = (size_t)1 << 26;
  /* `end` is INCLUSIVE and is a BYTE BOUND, not a hint: Node computes
   * min(end - pos + 1, n) per _read and pushes null the moment that is
   * <= 0, WITHOUT a further read(2). Getting this off by one is the
   * quiet wrong answer this option is worth fencing over, so the bound
   * is spent against bytes actually delivered, never against the request. */
  if (fb->bounded) {
    if (fb->remaining <= 0) {
      scr_stream_push_null(s);
      return;
    }
    if ((double)want > fb->remaining) want = (size_t)fb->remaining;
  }
  ScrBytes *buf = scr_bytes_new(SCR_BYTES_U8, (double)want);
  if (buf == NULL) return; /* the RangeError rides the cell */
  ptrdiff_t n;
  do {
    n = (ptrdiff_t)read(fb->fd, buf->data, (unsigned)want);
  } while (n < 0 && errno == EINTR);
  if (n < 0) {
    ScrError *e = scr_fs_error(errno, "read", fb->path);
    scr_bytes_release(buf);
    scr_stream_error_or_destroy(s, e);
    scr_error_release(e);
    return;
  }
  if (n == 0) {
    scr_bytes_release(buf);
    scr_stream_push_null(s); /* EOF — and ONLY a zero-byte read is EOF */
    return;
  }
  fb->bytes += (double)n;
  if (fb->bounded) fb->remaining -= (double)n;
  ScrBytes *chunk = (size_t)n == want ? buf : scr_bytes_slice(buf, 0, (double)n);
  scr_stream_push(s, scr_bytes_stamp_buffer(chunk)); /* borrows */
  if (chunk != buf) scr_bytes_release(chunk);
  scr_bytes_release(buf);
}

/* The deferred write(2): every byte of the chunk, or the error. */
static void scr_fs_stream_do_write(ScrStream *s) {
  ScrStreamState *st = s->st;
  ScrFsBacking *fb = st->fs;
  if (fb == NULL) return;
  ScrBytes *c = fb->pend;
  fb->pend = NULL;
  if (c == NULL) return;
  if (!fb->opened || fb->closed || st->destroyed) {
    scr_bytes_release(c);
    return; /* destroy already owns the outcome */
  }
  size_t off = 0;
  while (off < c->len) {
    size_t chunk = c->len - off;
    if (chunk > ((size_t)1 << 26)) chunk = (size_t)1 << 26; /* the count cast, as above */
    ptrdiff_t n = (ptrdiff_t)write(fb->fd, c->data + off, (unsigned)chunk);
    if (n < 0) {
      if (errno == EINTR) continue;
      ScrError *e = scr_fs_error(errno, "write", fb->path);
      scr_bytes_release(c);
      scr_stream_write_done(s, e); /* moves */
      return;
    }
    off += (size_t)n;
  }
  fb->bytes += (double)c->len;
  scr_bytes_release(c);
  scr_stream_write_done(s, NULL);
}

/* The three native option callbacks. Their ScrClosure is a bare marker
 * (no captures — the backing hangs off the state), present only because
 * the engine reads "a _read/_write/_destroy exists" from the slot. */
static void scr_fs_stream_noop_clo(ScrClosure *c) { (void)c; }

static ScrClosure *scr_fs_stream_marker(void) {
  return scr_closure_new((void *)&scr_fs_stream_noop_clo, 0);
}

/* Scheduling: the CHECK phase (setImmediate's queue), not the tick
 * queue. Node's fs streams run their syscalls on the threadpool and the
 * completion is delivered in the poll phase, so a read that a turn's
 * synchronous body started lands AFTER that turn's due timers and
 * immediates. An immediate reproduces exactly that placement -- measured
 * against Node v25.9.0 with a createReadStream, a process.nextTick, a
 * resolved promise, a setTimeout(0) and a setImmediate all queued in one
 * body: both give `sync micro tick timeout immediate data end close`.
 * The tick queue would have delivered `data` before either. It also
 * keeps the loop alive while a read is outstanding, which is what an
 * in-flight fs request does in Node. */
static void scr_fs_stream_imm_read(ScrClosure *c) {
  ScrStream *s = scr_box_get_ref(c->caps[0]); /* +1 */
  scr_fs_stream_do_read(s);
  scr_stream_release(s);
}

static void scr_fs_stream_imm_write(ScrClosure *c) {
  ScrStream *s = scr_box_get_ref(c->caps[0]); /* +1 */
  scr_fs_stream_do_write(s);
  scr_stream_release(s);
}

static void scr_fs_stream_schedule(ScrStream *s, void (*fn)(ScrClosure *)) {
  ScrClosure *c = scr_closure_new((void *)fn, 1);
  c->caps[0] = scr_box_new_obj(&scr_stream_retain_v, &scr_stream_release_v, &scr_stream_trace);
  scr_box_set_ref(c->caps[0], scr_stream_retain(s));
  scr_set_immediate(c); /* ownership moves */
}

/* The deferred open(2). Node opens on the threadpool too, so nothing
 * about a file's creation or its failure happens on the calling turn:
 * `createWriteStream(p); existsSync(p)` answers FALSE in Node, and it
 * answers false here. A successful open then QUEUES the first read from
 * inside the check phase, which the phase's end snapshot defers to the
 * next turn -- Node's second round trip, and what puts a same-body
 * setTimeout(0) ahead of the first 'data'. */
static void scr_fs_stream_imm_open(ScrClosure *c) {
  ScrStream *s = scr_box_get_ref(c->caps[0]); /* +1 */
  ScrStreamState *st = s->st;
  ScrFsBacking *fb = st->fs;
  if (fb == NULL || !fb->open_queued) {
    scr_stream_release(s);
    return;
  }
  fb->open_queued = false;
  if (st->destroyed) {
    scr_stream_release(s);
    return;
  }
  int fd = -1;
  /* Node's fs.open runs parseFileMode BEFORE stringToFlags, so a bad mode
   * beats a bad flag; both beat the ENOENT that would follow. */
  bool mode_bad = fb->mode_given &&
                  !(isfinite(fb->mode) && fb->mode == floor(fb->mode) &&
                    fb->mode >= 0 && fb->mode <= 4294967295.0);
  if (!mode_bad && !fb->flags_bad) {
    do {
      fd = scr_sys_open(fb->path->data, fb->oflags | O_BINARY, (int)fb->mode);
    } while (fd < 0 && errno == EINTR);
  }
  if (fd >= 0 && fb->has_start) {
    /* `start` is a SEEK, not a skip: the write side must land its first
     * byte at that offset (Node pwrite()s there, and with the default
     * 'w' flags the file is truncated first, so the gap reads as zeros),
     * and O_APPEND correctly overrides it on the append flags. */
    if (SCR_LSEEK(fd, fb->start) == SCR_LSEEK_BAD) {
      int se = errno;
      close(fd);
      fd = -1;
      errno = se;
    }
  }
  if (fd < 0) {
    fb->failed = true;
    ScrError *e = mode_bad      ? scr_fs_mode_error(fb->mode)
                : fb->flags_bad ? scr_fs_flags_error(fb->flags)
                                : scr_fs_error(errno, "open", fb->path);
    if (fb->pend != NULL) {
      scr_bytes_release(fb->pend);
      fb->pend = NULL;
    }
    if (st->w.writing) {
      scr_stream_write_done(s, e); /* moves; fails the in-flight write, then errors */
    } else {
      scr_stream_error_or_destroy(s, e);
      scr_error_release(e);
    }
    scr_stream_release(s);
    return;
  }
  fb->fd = fd;
  fb->opened = true;
  /* `highWaterMark: 0`: Node answers such a ReadStream with NO 'data' at
   * all and ends it (measured — howMuchToRead returns 0 forever). The
   * engine never asks for a _read in that state either, so the EOF has to
   * be pushed here or the stream would simply never finish. */
  if (!fb->writable && st->has_r && st->r.hwm == 0) {
    fb->want_read = false;
    scr_fs_stream_schedule(s, &scr_fs_stream_imm_read);
    scr_stream_release(s);
    return;
  }
  if (fb->want_read) {
    fb->want_read = false;
    scr_fs_stream_schedule(s, &scr_fs_stream_imm_read);
  }
  if (fb->pend != NULL) scr_fs_stream_schedule(s, &scr_fs_stream_imm_write);
  scr_stream_release(s);
}

static void scr_fs_stream_read_inv(ScrClosure *cb, ScrStream *s, double size) {
  (void)cb;
  (void)size;
  ScrFsBacking *fb = s->st->fs;
  if (fb == NULL || fb->closed || fb->failed) return; /* the error path owns it */
  if (!fb->opened) {
    fb->want_read = true; /* the open completion kicks the read */
    return;
  }
  scr_fs_stream_schedule(s, &scr_fs_stream_imm_read);
}

static void scr_fs_stream_write_inv(ScrClosure *cb, ScrStream *s, ScrBytes *chunk) {
  (void)cb;
  ScrFsBacking *fb = s->st->fs;
  if (fb == NULL) return;
  if (fb->pend) scr_bytes_release(fb->pend);
  fb->pend = scr_bytes_retain(chunk); /* the engine's chunk is borrowed here */
  if (!fb->opened) return; /* the open completion kicks the write */
  scr_fs_stream_schedule(s, &scr_fs_stream_imm_write);
}

static void scr_fs_stream_destroy_inv(ScrClosure *cb, ScrStream *s, ScrError *err /*borrowed*/) {
  (void)cb;
  ScrFsBacking *fb = s->st->fs;
  ScrError *out = err != NULL ? scr_error_retain(err) : NULL;
  if (fb != NULL) {
    if (fb->pend) {
      scr_bytes_release(fb->pend);
      fb->pend = NULL;
    }
    /* autoClose is Node's autoDestroy and NOTHING else: with
     * `autoClose: false` the stream does not destroy itself after
     * 'end'/'finish' (so no 'close' and the fd survives), but an
     * EXPLICIT destroy()/close() still returns the fd — measured against
     * Node v25.9.0, which closes it in both modes once _destroy runs. */
    if (fb->opened && !fb->closed) {
      fb->closed = true;
      if (close(fb->fd) != 0 && out == NULL) out = scr_fs_error(errno, "close", fb->path);
    }
  }
  scr_stream_destroy_done(s, out); /* moves */
}

/* The option surface. Absent is a SENTINEL per member so the emitted call
 * is one fixed shape: NaN for start/end, a negative hwm/mode, an empty
 * flags/encoding string. The compiler only ever fills these from an
 * options OBJECT LITERAL whose every key it recognised, so "absent" here
 * really means the program did not write the key. */
/* WHICH members the program actually wrote. A value sentinel cannot say
 * this: NaN is a legal thing to write for start/end/highWaterMark (Node
 * throws on it) and "" is a legal thing to write for flags (Node reports
 * `The argument 'flags' is invalid. Received ''`), so treating either as
 * "absent" answers a different program. The lowering only ever builds
 * this from an options OBJECT LITERAL, so it knows exactly. */
#define SCR_FSO_START 1
#define SCR_FSO_END   2
#define SCR_FSO_HWM   4
#define SCR_FSO_MODE  8
#define SCR_FSO_FLAGS 16

typedef struct ScrFsStreamOpts {
  ScrStr *flags;   /* borrowed */
  ScrStr *enc;     /* borrowed; empty = none (bufEncoding never folds to "") */
  double start;
  double end;      /* INCLUSIVE */
  double hwm;
  double mode;
  int present;
  bool auto_close;
  bool emit_close;
} ScrFsStreamOpts;

/* Node validates start/end/highWaterMark/mode SYNCHRONOUSLY in the
 * constructor and throws — unlike flags and the open itself, which are
 * events. These reproduce the exact texts (measured against v25.9.0). */
/* NaN reaches these: "absent" is the caller's PRESENCE BITMASK, not a
 * sentinel value, because `{ start: NaN }` is a program a user can write
 * and Node answers it with ERR_OUT_OF_RANGE ("must be an integer.
 * Received NaN"). Reading NaN as "no start" would have been a silent
 * wrong answer of exactly the kind this surface exists to avoid. */
static bool scr_fs_opt_int_chk(double v, const char *what) {
  char numbuf[SCR_FS_NUMBUF];
  char msg[160];
  int len;
  if (!isfinite(v) || v != floor(v)) {
    scr_fs_num(v, numbuf);
    len = snprintf(msg, sizeof msg,
                   "The value of \"%s\" is out of range. It must be an integer. Received %s",
                   what, numbuf);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)(len < 0 ? 0 : len), "ERR_OUT_OF_RANGE");
    return false;
  }
  if (v < 0 || v > 9007199254740991.0) {
    scr_fs_num(v, numbuf);
    len = snprintf(msg, sizeof msg,
                   "The value of \"%s\" is out of range. It must be >= 0 && <= 9007199254740991. Received %s",
                   what, numbuf);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)(len < 0 ? 0 : len), "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

static bool scr_fs_opt_prop_chk(double v, const char *what, double hi) {
  if (isfinite(v) && v == floor(v) && v >= 0 && v <= hi) return true;
  char numbuf[SCR_FS_NUMBUF];
  scr_fs_num(v, numbuf);
  char msg[160];
  int len = snprintf(msg, sizeof msg, "The property 'options.%s' is invalid. Received %s", what, numbuf);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)(len < 0 ? 0 : len), "ERR_INVALID_ARG_VALUE");
  return false;
}

static bool scr_fs_opts_validate(const ScrFsStreamOpts *o) {
  if ((o->present & SCR_FSO_START) && !scr_fs_opt_int_chk(o->start, "start")) return false;
  if ((o->present & SCR_FSO_END) && !scr_fs_opt_int_chk(o->end, "end")) return false;
  if ((o->present & SCR_FSO_START) && (o->present & SCR_FSO_END) && o->start > o->end) {
    char sb[SCR_FS_NUMBUF], eb[SCR_FS_NUMBUF];
    scr_fs_num(o->start, sb);
    scr_fs_num(o->end, eb);
    char msg[160];
    int len = snprintf(msg, sizeof msg,
                       "The value of \"start\" is out of range. It must be <= \"end\" (here: %s). Received %s",
                       eb, sb);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)(len < 0 ? 0 : len), "ERR_OUT_OF_RANGE");
    return false;
  }
  if ((o->present & SCR_FSO_HWM) && !scr_fs_opt_prop_chk(o->hwm, "highWaterMark", 2147483647.0)) return false;
  /* `mode` is NOT here: Node checks it inside fs.open, so it is an event. */
  return true;
}

/* The two constructors. `path` is BORROWED; the result is +1. An open(2)
 * failure answers a live, already-destroying stream whose 'error' rides
 * the tick queue — never a throw at this call. */
static ScrStream *scr_fs_stream_new_opts(ScrStr *path, bool writable, const ScrFsStreamOpts *o) {
  /* ReadStream's highWaterMark is 64 KiB on EVERY platform (Node's
   * lib/internal/fs/streams.js sets it explicitly), unlike the shared
   * stream default, which is 16 KiB on win32 — measured against Node
   * v25.9.0 here: getDefaultHighWaterMark(false) 16384, a ReadStream
   * 65536, a WriteStream 16384. The write side takes the shared default
   * (-1), which is exactly that platform value. */
  if (!scr_fs_opts_validate(o)) return NULL; /* the throw rides the cell */
  /* autoClose is Node's autoDestroy: false leaves the stream undestroyed
   * after 'end'/'finish' (no 'close', fd still open) until someone calls
   * destroy() or close(). */
  double rhwm = (o->present & SCR_FSO_HWM) ? o->hwm : 65536;
  double whwm = (o->present & SCR_FSO_HWM) ? o->hwm : -1;
  ScrStream *s = writable
                     ? scr_stream_new_writable(whwm, o->auto_close, o->emit_close, scr_fs_stream_marker(),
                                               &scr_fs_stream_write_inv, NULL, NULL,
                                               scr_fs_stream_marker(), &scr_fs_stream_destroy_inv)
                     : scr_stream_new_readable(rhwm, o->auto_close, o->emit_close, scr_fs_stream_marker(),
                                               &scr_fs_stream_read_inv, scr_fs_stream_marker(),
                                               &scr_fs_stream_destroy_inv);
  s->cls = writable ? "WriteStream" : "ReadStream";
  ScrFsBacking *fb = calloc(1, sizeof *fb);
  if (!fb) scr_stream_oom();
  fb->fd = -1;
  fb->writable = writable;
  fb->auto_close = o->auto_close;
  fb->open_queued = true;
  fb->path = scr_str_retain(path);
  fb->mode_given = (o->present & SCR_FSO_MODE) != 0;
  fb->mode = fb->mode_given ? o->mode : 0666;
  if ((o->present & SCR_FSO_FLAGS) && o->flags != NULL) {
    fb->flags = scr_str_retain(o->flags);
    /* An EMPTY spelling is a written one: Node reports it by name. */
    if (o->flags->len == 0 || !scr_fs_stream_flags(o->flags->data, &fb->oflags)) {
      fb->flags_bad = true;
    }
  } else {
    fb->oflags = writable ? (O_WRONLY | O_CREAT | O_TRUNC) : O_RDONLY;
  }
  if (o->present & SCR_FSO_START) {
    fb->has_start = true;
    fb->start = o->start;
  }
  if (o->present & SCR_FSO_END) {
    fb->bounded = true;
    /* `end` is INCLUSIVE and counts from `start` (0 when absent), so the
     * budget is end - start + 1 — the off-by-one that a census would
     * never see. Node clamps a negative budget to nothing rather than
     * reading backwards; start > end already threw above. */
    fb->remaining = o->end - (fb->has_start ? o->start : 0) + 1;
    /* start > end already threw; a NaN cannot reach here either. */
    if (fb->remaining < 0) fb->remaining = 0;
  }
  s->st->fs = fb;
  if (o->enc != NULL && o->enc->len > 0 && !writable) {
    /* Node's own ReadStream does exactly this: `if (options.encoding)
     * this.setEncoding(options.encoding)`. The helper answers the
     * receiver +1. */
    scr_stream_release(scr_stream_set_encoding(s, o->enc));
  }
  scr_fs_stream_schedule(s, &scr_fs_stream_imm_open);
  return s;
}

/* Every numeric member is NaN — the ONE spelling of "absent". It was -1
 * for the mode member in the first draft, which the new validator (correctly)
 * rejects as out of range, so the PATH-ONLY createReadStream(path) threw
 * ERR_INVALID_ARG_VALUE. Corpus 3391/3392/3393 caught it; no census would
 * have. One sentinel, not two. */
/* present = 0: the path-only pair writes no option at all. The numbers
 * are never read in that state, so they carry no sentinel meaning — the
 * first draft's `mode: -1` DID, and it made plain
 * createReadStream(path) throw ERR_INVALID_ARG_VALUE (§5.5). */
static const ScrFsStreamOpts scr_fs_stream_defaults = {
  NULL, NULL, 0, 0, 0, 0, 0, true, true,
};

ScrStream *scr_fs_read_stream(ScrStr *path) {
  return scr_fs_stream_new_opts(path, false, &scr_fs_stream_defaults);
}
ScrStream *scr_fs_write_stream(ScrStr *path) {
  return scr_fs_stream_new_opts(path, true, &scr_fs_stream_defaults);
}

/* The options forms. Every member arrives already folded by the lowering
 * (an options OBJECT LITERAL whose keys were all recognised); the
 * sentinels above spell "the program did not write this key". */
ScrStream *scr_fs_read_stream_opts(ScrStr *path, ScrStr *flags, ScrStr *enc,
                                   double start, double end, double hwm, double mode,
                                   double present, bool auto_close, bool emit_close) {
  ScrFsStreamOpts o = { flags, enc, start, end, hwm, mode, (int)present, auto_close, emit_close };
  return scr_fs_stream_new_opts(path, false, &o);
}

ScrStream *scr_fs_write_stream_opts(ScrStr *path, ScrStr *flags, ScrStr *enc,
                                    double start, double end, double hwm, double mode,
                                    double present, bool auto_close, bool emit_close) {
  ScrFsStreamOpts o = { flags, enc, start, end, hwm, mode, (int)present, auto_close, emit_close };
  return scr_fs_stream_new_opts(path, true, &o);
}

/* ── tick dispatch ────────────────────────────────────────────────────── */

static void scr_stream_run_tick(ScrStreamTick *t) {
  ScrStream *s = t->s;
  ScrStreamState *st = s->st;
  switch (t->op) {
    case SCR_ST_RESUME: {
      st->r.resume_scheduled = false;
      if (!st->r.reading && st->r.flowing == 1) {
        /* read(0) kick: pull the user _read without consuming */
        st->r.need_readable = st->r.length == 0;
        if (!st->r.ended && !st->destroyed) scr_stream_call_read(s);
        if (scr_exc_pending()) break;
      }
      scr_stream_emit0(s, "resume");
      if (scr_exc_pending()) break;
      scr_stream_flow(s);
      if (scr_exc_pending()) break;
      if (st->r.flowing == 1 && !st->r.reading && !st->r.ended && !st->destroyed) {
        scr_stream_call_read(s);
      }
      break;
    }
    case SCR_ST_READABLE:
      scr_stream_emit_readable_now(s);
      break;
    case SCR_ST_END: {
      st->r.end_scheduled = false;
      if (st->destroyed || st->errored || st->r.end_emitted || st->r.length != 0 || !st->r.ended) break;
      st->r.end_emitted = true;
      scr_stream_emit0(s, "end");
      if (scr_exc_pending()) break;
      /* pipe end propagation */
      for (size_t i = 0; i < st->pipes.n; i++) {
        if (st->pipes.end[i]) {
          scr_stream_release(scr_stream_end(st->pipes.dst[i], NULL, NULL, NULL));
          if (scr_exc_pending()) break;
        }
      }
      if (scr_exc_pending()) break;
      if (st->has_w && !st->allow_half_open && !st->w.ending) {
        scr_st_tick(s, SCR_ST_END_W, NULL, NULL);
        break;
      }
      if (st->auto_destroy && (!st->has_w || st->w.finished)) {
        scr_stream_do_destroy(s, NULL);
      }
      break;
    }
    case SCR_ST_MAYBE_MORE: {
      st->r.maybe_more_scheduled = false;
      if (st->destroyed) break;
      /* loop while synchronous pushes make progress below the hwm */
      while (!st->r.reading && !st->r.ended && st->r.length < st->r.hwm &&
             (st->r.flowing == 1 || st->r.need_readable) && !scr_exc_pending()) {
        size_t before = st->r.length;
        scr_stream_call_read(s);
        if (scr_exc_pending() || st->r.length == before) break;
      }
      break;
    }
    case SCR_ST_AFTER_WRITE: {
      st->w.after_scheduled = false;
      ScrClosure *cb = t->cb;
      t->cb = NULL;
      if (!st->destroyed) {
        scr_stream_after_write(s, cb);
      } else if (cb) {
        ((void (*)(ScrClosure *))cb->fn)(cb);
        scr_closure_release(cb);
      }
      break;
    }
    case SCR_ST_FINISH: {
      st->w.finish_scheduled = false;
      if ((st->destroyed && !st->w.finish_committed) || st->w.finished) break;
      st->w.finished = true;
      /* Node runs the end(cb) callbacks (kOnFinished) BEFORE 'finish'. */
      while (st->w.end_cbs_n > 0) {
        ScrClosure *cb = st->w.end_cbs[0];
        memmove(st->w.end_cbs, st->w.end_cbs + 1, (st->w.end_cbs_n - 1) * sizeof *st->w.end_cbs);
        st->w.end_cbs_n--;
        ((void (*)(ScrClosure *))cb->fn)(cb);
        scr_closure_release(cb);
        if (scr_exc_pending()) break;
      }
      if (scr_exc_pending()) break;
      scr_stream_emit0(s, "finish");
      if (scr_exc_pending()) break;
      if (st->auto_destroy && (!st->has_r || st->r.end_emitted || !st->r.readable_listening)) {
        /* Node: autoDestroy after finish once the readable half is done
         * (a half-open duplex with a live readable side stays up) */
        if (!st->has_r || st->r.end_emitted) scr_stream_do_destroy(s, NULL);
      }
      break;
    }
    case SCR_ST_ERROR: {
      st->error_scheduled = false;
      if (!st->error_emitted && t->err) {
        st->error_emitted = true;
        if (st->next_err_consumed && !scr_emitter_has((ScrEmitter *)s, "error")) {
          /* the for-await's rejection consumed it (Node's iterator
           * registers its own 'error' handler — no unhandled crash) */
          break;
        }
        if (st->fin.n > 0 && !scr_emitter_has((ScrEmitter *)s, "error")) {
          /* a finished()/pipeline watcher consumes it (Node's eos and
           * pipeline register their own 'error' handlers) — the watcher
           * reports it at the terminal point instead of crashing */
          break;
        }
        scr_stream_emit_error(s, t->err);
      }
      break;
    }
    case SCR_ST_CLOSE: {
      st->close_scheduled = false;
      if (!st->close_emitted) {
        st->close_emitted = true;
        if (st->emit_close) scr_stream_emit0(s, "close");
        /* eos ordering: the finished()/pipeline watchers fire right after
         * 'close' (Node's willEmitClose stance). */
        scr_stream_notify_finished(s);
        /* Fully closed: nothing calls the option callbacks again (Node's
         * contract), so drop them here — this breaks the reference cycle
         * a callback capturing its own stream forms, including the dyn-
         * options closures whose stream edge rides through a dyn function
         * value the cycle collector cannot traverse. */
              if (st->r.read_cb) { scr_closure_release(st->r.read_cb); st->r.read_cb = NULL; }
        if (st->w.write_cb) { scr_closure_release(st->w.write_cb); st->w.write_cb = NULL; }
        if (st->w.final_cb) { scr_closure_release(st->w.final_cb); st->w.final_cb = NULL; }
        if (st->transform_cb) { scr_closure_release(st->transform_cb); st->transform_cb = NULL; }
        if (st->flush_cb) { scr_closure_release(st->flush_cb); st->flush_cb = NULL; }
        if (st->destroy_cb) { scr_closure_release(st->destroy_cb); st->destroy_cb = NULL; }
      }
      break;
    }
    case SCR_ST_END_W: {
      scr_stream_release(scr_stream_end(s, NULL, NULL, NULL));
      break;
    }
    case SCR_ST_WCB_ERR: {
      ScrClosure *cb = t->cb;
      t->cb = NULL;
      if (cb) {
        ((void (*)(ScrClosure *))cb->fn)(cb);
        scr_closure_release(cb);
      }
      break;
    }
    case SCR_ST_FIN: {
      scr_stream_notify_finished(s);
      break;
    }
    case SCR_ST_NEXT_WAKE: {
      if (st->r.next_waiter) {
        ScrStream *outer_wake = scr_next_waking;
        scr_next_waking = s;
        scr_stream_settle_next(s);
        scr_next_waking = outer_wake;
      }
      /* The tick is spent either way. It has to be cleared even when the
       * waiter is STILL parked: what woke us can be gone by the time we
       * run — a 'readable' listener that calls read() drains the buffer
       * from the tick queued just before this one — and a wake left
       * marked as pending would stop every later push from queueing a
       * fresh one, hanging the loop for the rest of the program. */
      st->r.next_wake = false;
      break;
    }
    case SCR_ST_NEXT_EOF: {
      ScrStream *outer_wake = scr_next_waking;
      scr_next_waking = s;
      if (st->r.next_waiter && st->r.length == 0 && (st->r.ended || st->destroyed)) {
        ScrPromise *w = st->r.next_waiter;
        st->r.next_waiter = NULL;
        st->r.next_wake = false;
        scr_stream_next_fulfill(s, w, NULL, false, NULL);
      } else if (st->r.next_waiter) {
        scr_stream_settle_next(s); /* content raced in: deliver it */
      }
      scr_next_waking = outer_wake;
      st->r.next_wake = false;
      break;
    }
  }
}

static void scr_stream_dispatch(void);

/* One tick-marker's dispatch: the queue's FIFO head (markers and entries
 * are enqueued 1:1 in the same order). After an uncaught throw the
 * remaining entries drop through the station's exc branch below, keeping
 * the RC audit clean. */
static void scr_stream_dispatch_one(void) {
  ScrStreamTick *t = scr_st_head;
  if (t == NULL || scr_exc_pending()) return;
  scr_st_head = t->next;
  if (scr_st_head == NULL) scr_st_tail = NULL;
  scr_stream_run_tick(t);
  scr_stream_release(t->s);
  if (t->err) scr_error_release(t->err);
  if (t->cb) scr_closure_release(t->cb);
  free(t);
  if (scr_exc_pending()) scr_stream_dispatch(); /* its exc branch drops the rest */
}

static void scr_stream_dispatch(void) {
  while (scr_st_head != NULL && !scr_exc_pending() && !scr_loop_has_ready()) {
    ScrStreamTick *t = scr_st_head;
    scr_st_head = t->next;
    if (scr_st_head == NULL) scr_st_tail = NULL;
    scr_stream_run_tick(t);
    scr_stream_release(t->s);
    if (t->err) scr_error_release(t->err);
    if (t->cb) scr_closure_release(t->cb);
    free(t);
  }
  /* An uncaught throw ends the process (the loop returns to main): the
   * undelivered ticks are DROPPED — release their references here so the
   * RC audit stays clean (the children-teardown precedent). */
  if (scr_exc_pending()) {
    while (scr_st_head != NULL) {
      ScrStreamTick *t = scr_st_head;
      scr_st_head = t->next;
      scr_stream_release(t->s);
      if (t->err) scr_error_release(t->err);
      if (t->cb) scr_closure_release(t->cb);
      free(t);
    }
    scr_st_tail = NULL;
  }
}

void scr_stream_install(void) {
  scr_dyn_stream_hooks = &scr_stream_hooks;
  scr_emitter_on_hook = &scr_stream_on_listener;
  scr_loop_set_stream(&scr_stream_ticks_pending, &scr_stream_dispatch);
}

/* `u instanceof <class>` on an unknown value, for the runtime classes the stream and
 * events surfaces model. `which` is the class code the lowering passes (lower-exprs.ts
 * RT_CLASS_CODE): 0 Stream, 1 Readable, 2 Writable, 3 Duplex, 4 Transform, 5 EventEmitter,
 * 6 net.Socket, 7 net.Server. Node's answer is the prototype chain (Writable additionally
 * answers true for any Duplex-family object, through Writable[Symbol.hasInstance]).
 * Object-class answers come from the preorder intervals of the stream and emitter vtables;
 * an unstamped vtable keeps its EMPTY default {1,0} (scr_readable_vt, scr_emitter_vt), so no
 * object matches it. Handle answers are the Node table measured in lab/cls/tbl.mjs (http and
 * child stdio rows measured, Http2 rows inferred from the class hierarchy). Never throws. */
bool scr_stream_dyn_instanceof(const ScrDyn *d, double which) {
  enum { C_STREAM, C_READABLE, C_WRITABLE, C_DUPLEX, C_TRANSFORM, C_EMITTER, C_SOCKET, C_SERVER, C_PASSTHROUGH };
  int c = (int)which;
  if (d->kind == SCR_DYN_OBJINST) {
    bool rd = scr_dyn_objinst_is(d, scr_readable_vt.pre, scr_readable_vt.post);
    bool wr = scr_dyn_objinst_is(d, scr_writable_vt.pre, scr_writable_vt.post);
    bool du = scr_dyn_objinst_is(d, scr_duplex_vt.pre, scr_duplex_vt.post);
    bool tr = scr_dyn_objinst_is(d, scr_transform_vt.pre, scr_transform_vt.post);
    bool pt = scr_dyn_objinst_is(d, scr_passthrough_vt.pre, scr_passthrough_vt.post);
    bool em = scr_dyn_objinst_is(d, scr_emitter_vt.pre, scr_emitter_vt.post);
    switch (c) {
      case C_STREAM: return rd || wr;
      case C_READABLE: return rd;
      case C_WRITABLE: return wr || du;
      case C_DUPLEX: return du;
      case C_TRANSFORM: return tr;
      case C_PASSTHROUGH: return pt;
      case C_EMITTER: return em;
      default: return false; /* net.Socket / net.Server are handle kinds only */
    }
  }
  if (d->kind != SCR_DYN_HANDLE) return false;
  /* Rows: which class answers true for each handle kind (Node, measured or inferred). */
  switch (d->v.handle.tag) {
    case SCR_DYNH_NET_SOCKET:
    case SCR_DYNH_CHILD_STREAM: /* child stdio is a net.Socket (pipes) in Node */
      return c == C_STREAM || c == C_READABLE || c == C_WRITABLE || c == C_DUPLEX ||
             c == C_EMITTER || c == C_SOCKET;
    case SCR_DYNH_HTTP_REQ: /* IncomingMessage: Readable */
      return c == C_STREAM || c == C_READABLE || c == C_EMITTER;
    case SCR_DYNH_HTTP_RES: /* ServerResponse and ClientRequest: Stream only, not Writable */
    case SCR_DYNH_HTTP_CLIENT:
      return c == C_STREAM || c == C_EMITTER;
    case SCR_DYNH_H2_STREAM: /* Http2Stream extends Duplex (inferred) */
      return c == C_STREAM || c == C_READABLE || c == C_WRITABLE || c == C_DUPLEX || c == C_EMITTER;
    case SCR_DYNH_H2_SESSION: /* Http2Session extends EventEmitter (inferred) */
      return c == C_EMITTER;
    case SCR_DYNH_NET_SERVER: /* net.Server extends EventEmitter */
      return c == C_EMITTER || c == C_SERVER;
    case SCR_DYNH_PROC_STREAM: { /* process.stdout/stderr: the stdio kind decides (scr_lib.c) */
      const bool duplex = scr_process_stdio_is_duplex((double)(int)(uintptr_t)d->v.handle.ptr);
      return c == C_STREAM || c == C_WRITABLE || c == C_EMITTER || (duplex && (c == C_READABLE || c == C_DUPLEX || c == C_SOCKET));
    }
    default:
      return false;
  }
}
