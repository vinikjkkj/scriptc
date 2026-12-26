/* `for await` over a value known only at run time: GetIterator(async) with the sync fallback, the stream iterators
 * of a Readable and of an IncomingMessage, and IteratorClose. Linked only by programs that carry dyn.aiter* calls.
 *
 * The emitted loop is
 *   it = open(src); while (true) { w = await next(it); if (!step(it, w)) break; x = value(it); ... }
 * and a finally that awaits close(it) while live(it). */
#include "scr_runtime.h"

#include <stdlib.h>
#include <string.h>

typedef enum { AITER_PROTO, AITER_SYNC, AITER_STREAM, AITER_BODY } ScrAiterKind;

typedef struct ScrAiter {
  size_t rc;
  ScrAiterKind kind;
  bool done;     /* exhausted or closed: no return() is owed */
  bool pending;  /* next() was asked and has not answered: a rejection owes no return() */
  bool returned; /* close() called the iterator's return() */
  ScrDyn *it;    /* the iterator, the sync iteration state or the stream's box */
  ScrDyn *nx;    /* PROTO: the `next` read once */
  ScrDyn *val;
  ScrStream *s; /* BODY: the request's readable view */
  double idx;
} ScrAiter;

static void *aiter_retain(void *p) {
  ((ScrAiter *)p)->rc++;
  return p;
}

static void aiter_release(void *p) {
  ScrAiter *a = (ScrAiter *)p;
  if (--a->rc != 0) return;
  if (a->it != NULL) scr_dyn_release(a->it);
  if (a->nx != NULL) scr_dyn_release(a->nx);
  if (a->val != NULL) scr_dyn_release(a->val);
#ifdef SCR_AITER_HTTP
  if (a->s != NULL) scr_stream_release(a->s);
#endif
  free(a);
}

static const ScrDynHandleOps aiter_ops = {.cls = "AsyncIterator", .retain = &aiter_retain, .release = &aiter_release};

static ScrAiter *aiter_of(const ScrDyn *d) { return (ScrAiter *)d->v.handle.ptr; }

static ScrDyn *undefined_value(void) { return scr_dyn_retain(scr_dyn_undefined()); }

ScrDyn *scr_dyn_aiter_open(const ScrDyn *src, const ScrStr *msg) {
  ScrDyn *it = NULL;
  ScrDyn *nx = NULL;
  ScrStream *s = NULL;
  ScrAiterKind kind = AITER_SYNC;
  bool found = false;
  if (src->kind == SCR_DYN_OBJ || src->kind == SCR_DYN_OBJINST) {
    bool no_method = false;
    found = scr_dyn_itp_open_async((ScrDyn *)src, &it, &nx, &no_method);
    if (found) kind = AITER_PROTO;
    else if (!no_method) return NULL; /* the exception is pending */
  }
  if (!found && src->kind == SCR_DYN_OBJINST && scr_dyn_stream_hooks != NULL) {
    ScrEmitter *em = scr_dyn_objinst_emitter(src);
    if (em != NULL && scr_dyn_stream_hooks->readable(em)) {
      it = scr_dyn_retain((ScrDyn *)src);
      kind = AITER_STREAM;
      found = true;
    }
  }
#ifdef SCR_AITER_HTTP
  if (!found && src->kind == SCR_DYN_HANDLE && src->v.handle.tag == SCR_DYNH_HTTP_REQ) {
    s = scr_http_req_body_stream((ScrHttpReq *)src->v.handle.ptr);
    kind = AITER_BODY;
    found = true;
  }
#endif
  if (!found) {
    it = scr_dyn_iter_open(src, msg);
    if (it == NULL) return NULL;
  }
  ScrAiter *a = (ScrAiter *)calloc(1, sizeof *a);
  if (a == NULL) abort();
  a->rc = 1;
  a->kind = kind;
  a->it = it;
  a->nx = nx;
  a->s = s;
  scr_dyn_handle_install(SCR_DYNH_AITER, &aiter_ops);
  ScrDyn *d = scr_dyn_new_handle(a, SCR_DYNH_AITER); /* retains */
  aiter_release(a);
  return d;
}

static ScrDyn *promised(ScrPromise *p /*moves*/) {
  ScrDyn *d = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return d;
}

ScrDyn *scr_dyn_aiter_next(const ScrDyn *d) {
  ScrAiter *a = aiter_of(d);
  if (a->kind == AITER_SYNC) {
    if (scr_dyn_iter_step(a->it, a->idx)) return scr_dyn_iter_val(a->it, a->idx++);
    a->done = true;
    return scr_exc_pending() ? NULL : undefined_value();
  }
  a->pending = true;
  switch (a->kind) {
    case AITER_STREAM:
      return promised(scr_dyn_stream_hooks->next_chunk(scr_dyn_objinst_emitter(a->it)));
#ifdef SCR_AITER_HTTP
    case AITER_BODY:
      return promised(scr_stream_next_chunk_dyn(a->s));
#endif
    default:
      return scr_dyn_itp_next(a->it, a->nx);
  }
}

bool scr_dyn_aiter_step(const ScrDyn *d, const ScrDyn *w) {
  ScrAiter *a = aiter_of(d);
  a->pending = false;
  if (a->done) return false;
  ScrDyn *val = NULL;
  switch (a->kind) {
    case AITER_PROTO:
      if (!scr_dyn_itp_result((ScrDyn *)w, &val)) {
        a->done = true;
        return false;
      }
      break;
    case AITER_SYNC:
      val = scr_dyn_retain((ScrDyn *)w);
      break;
    default: /* a stream answers undefined at its end */
      if (w->kind == SCR_DYN_UNDEF) {
        a->done = true;
        return false;
      }
      val = scr_dyn_retain((ScrDyn *)w);
      break;
  }
  if (a->val != NULL) scr_dyn_release(a->val);
  a->val = val;
  return true;
}

ScrDyn *scr_dyn_aiter_value(const ScrDyn *d) {
  const ScrAiter *a = aiter_of(d);
  return a->val != NULL ? scr_dyn_retain(a->val) : undefined_value();
}

bool scr_dyn_aiter_live(const ScrDyn *d) {
  const ScrAiter *a = aiter_of(d);
  return !a->done && !a->pending;
}

/* IteratorClose for a loop left early; the result is awaited by the caller. */
ScrDyn *scr_dyn_aiter_close(const ScrDyn *d) {
  ScrAiter *a = aiter_of(d);
  a->done = true;
  switch (a->kind) {
    case AITER_PROTO: {
      bool called = false;
      ScrDyn *r = scr_dyn_itp_return(a->it, &called);
      a->returned = called;
      return r;
    }
    case AITER_SYNC:
      scr_dyn_iter_close(a->it);
      return scr_exc_pending() ? NULL : undefined_value();
    case AITER_STREAM: {
      bool handled = false;
      ScrDyn *r = scr_dyn_stream_hooks->invoke(scr_dyn_objinst_emitter(a->it), a->it, "destroy", NULL, 0, &handled);
      if (r != NULL) scr_dyn_release(r);
      return scr_exc_pending() ? NULL : undefined_value();
    }
    default:
#ifdef SCR_AITER_HTTP
      scr_stream_release(scr_stream_destroy(a->s, NULL));
#endif
      return scr_exc_pending() ? NULL : undefined_value();
  }
}

/* The awaited result of return(): an iterator result must be an object. */
bool scr_dyn_aiter_closed(const ScrDyn *d, const ScrDyn *r) {
  if (aiter_of(d)->returned) scr_dyn_itp_require_object((ScrDyn *)r);
  return true;
}
