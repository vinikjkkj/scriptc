/* Response.body of the static fetch: a web ReadableStream<Uint8Array> and
 * its default reader, matched to Node 24's undici behaviour.
 *
 * The stream IS the Response (one pointer, one identity, no cycle); only the
 * reader is a second handle. This unit links only for programs that name the
 * surface and reaches scr_fetch_static.c's transfer through the hook table
 * in scr_fetch_internal.h.
 *
 * Flow control: once SCR_WEB_HWM bytes are queued with no read waiting, the
 * connection's reads go off (and stop holding the event loop); they come back
 * when the queue drains below it. A paused connection that nothing but its
 * own transfer can reach is destroyed, which is what Node's finalizer does to
 * an abandoned body, at a knowable time.
 *
 * Turn counts (measured on Node 24.15): a read that takes a chunk settles two
 * microtask turns late, the first read to see the end one turn, every later
 * one at once; cancel() of a readable stream one turn. */
#include "scr_fetch_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SCR_WEB_HWM ((size_t)65536)

struct FsBody {
  ScrBytes **q; /* queued chunks q[qhead..qlen), owned */
  size_t qhead, qlen, qcap, queued;
  ScrPromise **reads; /* pending read() promises [rhead..rlen), traced */
  size_t rhead, rlen, rcap;
  ScrPromise *closed_p; /* the current reader's `closed`, traced, lazy */
  ScrDyn *reason;       /* owned: the abort reason, when that is what errored it */
  void *signal;         /* +1 while listening */
  bool pass;            /* text()/json()/... took it: chunks go to the Response */
  bool closed, errored, paused, in_abort;
  int inflight, last_hops; /* delayed read results not yet delivered */
};

struct ScrWebReader {
  size_t rc;
  ScrResponse *resp;    /* +1, traced */
  ScrPromise *closed_p; /* after releaseLock: the rejected `closed`, traced */
  bool released;
};

static void wb_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

static void wb_push(void ***v, size_t *head, size_t *len, size_t *cap, void *item) {
  if (*len == *cap) {
    if (*head > 0) {
      memmove(*v, *v + *head, (*len - *head) * sizeof **v);
      *len -= *head;
      *head = 0;
    }
    if (*len == *cap) {
      size_t ncap = *cap ? *cap * 2 : 4;
      void **nv = realloc(*v, ncap * sizeof **v);
      if (nv == NULL) wb_oom();
      *v = nv;
      *cap = ncap;
    }
  }
  (*v)[(*len)++] = item;
}

static void *wb_shift(void **v, size_t *head, size_t *len) {
  if (*head == *len) return NULL;
  void *item = v[(*head)++];
  if (*head == *len) *head = *len = 0;
  return item;
}

#define WB_PUSH_CHUNK(w, b) wb_push((void ***)&(w)->q, &(w)->qhead, &(w)->qlen, &(w)->qcap, (b))
#define WB_SHIFT_CHUNK(w) ((ScrBytes *)wb_shift((void **)(w)->q, &(w)->qhead, &(w)->qlen))
#define WB_PUSH_READ(w, p) wb_push((void ***)&(w)->reads, &(w)->rhead, &(w)->rlen, &(w)->rcap, (p))
#define WB_SHIFT_READ(w) ((ScrPromise *)wb_shift((void **)(w)->reads, &(w)->rhead, &(w)->rlen))

/* ── promises ────────────────────────────────────────────────────── */

static void wb_fulfill_bytes(ScrPromise *p, ScrBytes *b /*moves*/) {
  scr_promise_fulfill_ref(p, b, &scr_bytes_retain_v, &scr_bytes_release_v, NULL);
}

/* The empty array is how read() says `done`: no chunk is ever empty. */
static ScrBytes *wb_done(void) { return scr_bytes_new(SCR_BYTES_U8, 0); }

static ScrError *wb_type_error(const char *msg, const char *code) {
  ScrStr *m = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_error_new(SCR_ERR_TYPE, m);
  scr_str_release(m);
  if (code != NULL) scr_error_set_code(e, code);
  return e;
}

static void wb_reject_error(ScrPromise *p, ScrError *e /*moves*/) {
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
  scr_promise_reject_pending(p);
}

static void wb_reject_state(ScrPromise *p, const char *msg) {
  wb_reject_error(p, wb_type_error(msg, "ERR_INVALID_STATE"));
}

/* The stream's stored error: the SAME value for every rejection. */
static void wb_reject_stored(ScrResponse *r, ScrPromise *p) {
  struct FsBody *w = r->web;
  if (w->reason != NULL) {
    scr_throw_dyn(scr_dyn_retain(w->reason));
    scr_promise_reject_pending(p);
    return;
  }
  wb_reject_error(p, scr_error_retain(r->err));
}

static ScrPromise *wb_resolved_void(void) {
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_void(p);
  return p;
}

/* A result `hops` microtask turns from now. */
typedef struct {
  ScrPromise *p;   /* +1 */
  ScrBytes *value; /* +1, NULL: a void promise */
  ScrResponse *r;  /* +1 */
  int left;
} WbLater;

static void wb_later_run(void *arg) {
  WbLater *l = (WbLater *)arg;
  if (--l->left > 0) {
    scr_queue_microtask_raw(&wb_later_run, l, NULL);
    return;
  }
  if (l->r->web != NULL) l->r->web->inflight--;
  if (l->value != NULL) wb_fulfill_bytes(l->p, l->value);
  else scr_promise_fulfill_void(l->p);
  scr_promise_release(l->p);
  scr_response_release(l->r);
  free(l);
}

static void wb_fulfill_after(ScrResponse *r, ScrPromise *p, ScrBytes *value /*moves, nullable*/, int hops) {
  struct FsBody *w = r->web;
  if (w->inflight > 0 && hops < w->last_hops) hops = w->last_hops; /* results keep call order */
  if (hops == 0) {
    if (value != NULL) wb_fulfill_bytes(p, value);
    else scr_promise_fulfill_void(p);
    return;
  }
  WbLater *l = malloc(sizeof *l);
  if (l == NULL) wb_oom();
  l->p = scr_promise_retain(p);
  l->value = value;
  l->r = scr_response_retain(r);
  l->left = hops;
  w->inflight++;
  w->last_hops = hops;
  scr_queue_microtask_raw(&wb_later_run, l, NULL);
}

/* ── state changes ───────────────────────────────────────────────── */

static void wb_abort_listener(void *ctx);

static void wb_unlisten(ScrResponse *r) {
  struct FsBody *w = r->web;
  if (w->signal == NULL || w->in_abort) return;
  void *sig = w->signal;
  w->signal = NULL;
  scr_fetch_signal_unlisten(sig, &wb_abort_listener, r);
}

static void wb_drop_queue(struct FsBody *w) {
  ScrBytes *b;
  while ((b = WB_SHIFT_CHUNK(w)) != NULL) scr_bytes_release(b);
  w->queued = 0;
}

static void wb_resume(ScrResponse *r) {
  struct FsBody *w = r->web;
  if (!w->paused) return;
  w->paused = false;
  scr_fetch_xfer_flow(r, true);
}

/* readable -> closed: `closed` resolves first, then the waiting reads. */
static void wb_close(ScrResponse *r) {
  struct FsBody *w = r->web;
  w->closed = true;
  wb_drop_queue(w);
  if (w->closed_p != NULL) scr_promise_fulfill_void(w->closed_p);
  ScrPromise *p;
  while ((p = WB_SHIFT_READ(w)) != NULL) {
    wb_fulfill_bytes(p, wb_done());
    scr_promise_release(p);
  }
  wb_unlisten(r);
}

/* readable -> errored: the queue is discarded, `closed` rejects first. */
static void wb_fail(ScrResponse *r) {
  struct FsBody *w = r->web;
  if (w->closed || w->errored) return;
  w->errored = true;
  wb_drop_queue(w);
  if (w->closed_p != NULL && scr_promise_is_pending(w->closed_p)) wb_reject_stored(r, w->closed_p);
  ScrPromise *p;
  while ((p = WB_SHIFT_READ(w)) != NULL) {
    wb_reject_stored(r, p);
    scr_promise_release(p);
  }
  wb_unlisten(r);
}

/* Node errors the body synchronously inside abort(), also after every byte
 * has arrived, as long as nothing has consumed it to the end. */
static void wb_abort_listener(void *ctx) {
  ScrResponse *r = (ScrResponse *)ctx;
  struct FsBody *w = r->web;
  if (w == NULL || w->closed || w->errored) return;
  if (w->pass && r->ended && r->waiter == NULL) return; /* consumed */
  scr_response_retain(r);
  w->in_abort = true;
  w->reason = scr_fetch_signal_reason(w->signal);
  if (r->err == NULL) r->err = scr_fetch_signal_failure(w->signal);
  wb_fail(r);
  scr_fetch_wake_waiter(r);
  scr_fetch_xfer_stop(r);
  w->in_abort = false;
  scr_response_release(r);
}

/* ── hooks ───────────────────────────────────────────────────────── */

static void wb_hook_head(ScrResponse *r, void *signal) {
  struct FsBody *w = calloc(1, sizeof *w);
  if (w == NULL) wb_oom();
  r->web = w;
  w->signal = scr_fetch_signal_listen(signal, &wb_abort_listener, r);
}

static bool wb_hook_data(ScrResponse *r, ScrBytes *chunk) {
  struct FsBody *w = r->web;
  if (w->pass) return false;
  if (w->closed || w->errored) {
    scr_bytes_release(chunk);
    return true;
  }
  ScrPromise *p = WB_SHIFT_READ(w);
  if (p != NULL) {
    wb_fulfill_bytes(p, chunk);
    scr_promise_release(p);
    return true;
  }
  WB_PUSH_CHUNK(w, chunk);
  w->queued += chunk->len;
  if (w->queued >= SCR_WEB_HWM && !w->paused) {
    if (r->rc == 1) {
      scr_fetch_xfer_stop(r);
    } else {
      w->paused = true;
      scr_fetch_xfer_flow(r, false);
    }
  }
  return true;
}

static void wb_hook_end(ScrResponse *r) {
  struct FsBody *w = r->web;
  /* with nobody waiting the stream closes on the read that finds the end */
  if (!w->pass && !w->closed && !w->errored && w->rhead != w->rlen) wb_close(r);
}

static void wb_hook_error(ScrResponse *r) { wb_fail(r); }

static void wb_hook_consume(ScrResponse *r) {
  struct FsBody *w = r->web;
  w->pass = true;
  ScrBytes *b;
  while ((b = WB_SHIFT_CHUNK(w)) != NULL) scr_arr_push_ref(r->chunks, b);
  w->queued = 0;
  wb_resume(r);
}

static bool wb_hook_reject_reason(ScrResponse *r, ScrPromise *p) {
  if (r->web->reason == NULL) return false;
  wb_reject_stored(r, p);
  return true;
}

static void wb_hook_unreferenced(ScrResponse *r) {
  struct FsBody *w = r->web;
  if (w->paused && !w->pass && w->rhead == w->rlen) scr_fetch_xfer_stop(r);
}

static void wb_hook_trace(struct FsBody *w, ScrTraceVisit visit, void *ctx) {
  for (size_t i = w->rhead; i < w->rlen; i++) visit(w->reads[i], ctx);
  if (w->closed_p != NULL) visit(w->closed_p, ctx);
}

static void wb_hook_free(ScrResponse *r, bool collected) {
  struct FsBody *w = r->web;
  wb_unlisten(r);
  r->web = NULL;
  wb_drop_queue(w);
  if (!collected) {
    for (size_t i = w->rhead; i < w->rlen; i++) scr_promise_release(w->reads[i]);
    if (w->closed_p != NULL) scr_promise_release(w->closed_p);
  }
  if (w->reason != NULL) scr_dyn_release(w->reason);
  free(w->q);
  free(w->reads);
  free(w);
}

static const FsBodyHooks wb_hooks = {
    wb_hook_head,   wb_hook_data,          wb_hook_end,          wb_hook_error, wb_hook_consume,
    wb_hook_reject_reason, wb_hook_unreferenced, wb_hook_trace, wb_hook_free,
};

void scr_fetch_body_install(void) { scr_fetch_body_hooks(&wb_hooks); }

/* ── the stream (the Response itself) ────────────────────────────── */

ScrResponse *scr_response_body(ScrResponse *r) {
  return r->null_body || r->web == NULL ? NULL : scr_response_retain(r);
}

bool scr_web_stream_locked(ScrResponse *r) { return r->locked; }

static ScrPromise *wb_cancel(ScrResponse *r) {
  struct FsBody *w = r->web;
  r->used = true;
  if (w->errored) {
    ScrPromise *p = scr_promise_new();
    wb_reject_stored(r, p);
    return p;
  }
  if (w->closed) return wb_resolved_void();
  ScrPromise *p = scr_promise_new();
  wb_close(r);
  scr_fetch_xfer_stop(r);
  wb_fulfill_after(r, p, NULL, 1);
  return p;
}

ScrPromise *scr_web_stream_cancel(ScrResponse *r) {
  if (r->locked) {
    ScrPromise *p = scr_promise_new();
    wb_reject_state(p, "Invalid state: ReadableStream is locked");
    return p;
  }
  return wb_cancel(r);
}

/* ── the default reader ──────────────────────────────────────────── */

static void wb_reader_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  ScrWebReader *rd = (ScrWebReader *)obj;
  visit(rd->resp, ctx);
  if (rd->closed_p != NULL) visit(rd->closed_p, ctx);
}

static void wb_reader_gcfree(void *obj) { scr_cyc_free(obj); }

ScrWebReader *scr_web_stream_get_reader(ScrResponse *r) {
  if (r->locked) {
    scr_throw_error_msg_code(SCR_ERR_TYPE, "Invalid state: ReadableStream is locked", 39,
                             "ERR_INVALID_STATE");
    return NULL;
  }
  r->locked = true;
  ScrWebReader *rd = SCR_CYC_ALLOC(sizeof *rd, &wb_reader_trace, &wb_reader_gcfree);
  rd->rc = 1;
  rd->resp = scr_response_retain(r);
  rd->closed_p = NULL;
  rd->released = false;
  return rd;
}

ScrWebReader *scr_web_reader_retain(ScrWebReader *rd) {
  if (rd != NULL && rd->rc != SIZE_MAX) {
    rd->rc++;
    scr_cyc_mark_live(rd);
  }
  return rd;
}

void scr_web_reader_release(ScrWebReader *rd) {
  if (rd == NULL || rd->rc == SIZE_MAX) return;
  if (--rd->rc == 0) {
    scr_cyc_on_dead(rd);
    ScrResponse *r = rd->resp;
    if (rd->closed_p != NULL) scr_promise_release(rd->closed_p);
    scr_cyc_free(rd);
    scr_response_release(r);
  } else {
    scr_cyc_on_release(rd);
  }
}

void *scr_web_reader_retain_v(void *p) { return scr_web_reader_retain((ScrWebReader *)p); }
void scr_web_reader_release_v(void *p) { scr_web_reader_release((ScrWebReader *)p); }
void scr_web_reader_trace_v(void *p, ScrTraceVisit visit, void *ctx) { wb_reader_trace(p, visit, ctx); }

#define WB_DETACHED "Invalid state: The reader is not attached to a stream"

ScrPromise *scr_web_reader_read(ScrWebReader *rd) {
  ScrPromise *p = scr_promise_new();
  if (rd->released) {
    wb_reject_state(p, WB_DETACHED);
    return p;
  }
  ScrResponse *r = rd->resp;
  struct FsBody *w = r->web;
  r->used = true;
  if (w->errored) {
    wb_reject_stored(r, p);
    return p;
  }
  ScrBytes *b = WB_SHIFT_CHUNK(w);
  if (b != NULL) {
    w->queued -= b->len;
    if (w->queued < SCR_WEB_HWM) wb_resume(r);
    wb_fulfill_after(r, p, b, 2);
  } else if (w->closed) {
    wb_fulfill_after(r, p, wb_done(), 0);
  } else if (r->ended) {
    wb_close(r);
    wb_fulfill_after(r, p, wb_done(), 1);
  } else {
    WB_PUSH_READ(w, scr_promise_retain(p));
    wb_resume(r);
  }
  return p;
}

void scr_web_reader_release_lock(ScrWebReader *rd) {
  if (rd->released) return;
  rd->released = true;
  ScrResponse *r = rd->resp;
  struct FsBody *w = r->web;
  r->locked = false;
  ScrPromise *c = w->closed_p;
  w->closed_p = NULL;
  if (c != NULL) {
    if (scr_promise_is_pending(c)) {
      wb_reject_state(c, "Invalid state: Reader released");
      rd->closed_p = c;
    } else {
      scr_promise_release(c);
    }
  }
  ScrPromise *p;
  while ((p = WB_SHIFT_READ(w)) != NULL) {
    wb_reject_state(p, "Invalid state: Releasing reader");
    scr_promise_release(p);
  }
}

ScrPromise *scr_web_reader_cancel(ScrWebReader *rd) {
  if (rd->released) {
    ScrPromise *p = scr_promise_new();
    wb_reject_state(p, WB_DETACHED);
    return p;
  }
  return wb_cancel(rd->resp);
}

ScrPromise *scr_web_reader_closed(ScrWebReader *rd) {
  if (rd->released) {
    if (rd->closed_p == NULL) {
      rd->closed_p = scr_promise_new();
      scr_promise_mark_handled(rd->closed_p);
      wb_reject_state(rd->closed_p, "Invalid state: Reader released");
    }
    return scr_promise_retain(rd->closed_p);
  }
  ScrResponse *r = rd->resp;
  struct FsBody *w = r->web;
  if (w->closed_p == NULL) {
    w->closed_p = scr_promise_new();
    scr_promise_mark_handled(w->closed_p);
    if (w->errored) wb_reject_stored(r, w->closed_p);
    else if (w->closed) scr_promise_fulfill_void(w->closed_p);
  }
  return scr_promise_retain(w->closed_p);
}
