/* Shared between scr_fetch_static.c (the transfer and the Response) and
 * scr_fetch_body.c (Response.body as a web ReadableStream). The second
 * unit links only for programs that name the stream surface, so the first
 * reaches it through a hook table that is NULL otherwise. */
#ifndef SCR_FETCH_INTERNAL_H
#define SCR_FETCH_INTERNAL_H

#include "scr_runtime.h"

struct FsTransfer;
struct FsBody; /* the stream state, private to scr_fetch_body.c */

struct ScrResponse {
  size_t rc;
  int status;
  ScrStr *status_text; /* owned */
  ScrStr *url;         /* owned — the FINAL url, no fragment */
  bool redirected;
  ScrFetchHeaders *headers; /* owned */
  /* the body, accumulated as it arrives */
  ScrArr *chunks; /* SCR_ELEM_REF of ScrBytes, owned */
  bool ended;
  bool used;      /* bodyUsed */
  ScrError *err;  /* owned, or NULL — a mid-body failure */
  /* the parked consumer, if .text()/.json()/... ran before the body ended */
  ScrPromise *waiter; /* owned, or NULL */
  int waiter_kind;
  bool null_body; /* HEAD, CONNECT, 101, 103, 204, 205, 304: `body` is null */
  bool locked;    /* a reader took the body, or text() and friends did */
  struct FsBody *web;        /* owned, NULL unless the stream unit is installed */
  struct FsTransfer *xfer;   /* borrowed, NULL once the transfer settled */
};

/* Filled by scr_fetch_body_install(). `data` answers true when it kept the
 * chunk (taking the reference). */
typedef struct FsBodyHooks {
  void (*head)(ScrResponse *r, void *signal /*borrowed, nullable*/);
  bool (*data)(ScrResponse *r, ScrBytes *chunk /*moves when true*/);
  void (*end)(ScrResponse *r);
  void (*error)(ScrResponse *r);
  void (*consume)(ScrResponse *r);
  bool (*reject_reason)(ScrResponse *r, ScrPromise *p);
  void (*unreferenced)(ScrResponse *r); /* only the transfer holds r */
  void (*trace)(struct FsBody *w, ScrTraceVisit visit, void *ctx);
  void (*free)(ScrResponse *r, bool collected);
} FsBodyHooks;

void scr_fetch_body_hooks(const FsBodyHooks *hooks);

/* Transfer primitives for the stream unit. */
void scr_fetch_xfer_flow(ScrResponse *r, bool on); /* socket reads on/off */
void scr_fetch_xfer_stop(ScrResponse *r);          /* destroy the connection */
void scr_fetch_wake_waiter(ScrResponse *r);
void *scr_fetch_signal_listen(void *signal, void (*fn)(void *), void *ctx); /* +1 signal or NULL */
void scr_fetch_signal_unlisten(void *signal /*moves*/, void (*fn)(void *), void *ctx);
ScrDyn *scr_fetch_signal_reason(void *signal); /* +1, NULL without the seam */
ScrError *scr_fetch_signal_failure(void *signal); /* +1 */

void scr_fetch_abort_reason_seam(ScrDyn *(*reason)(void *));

#endif
