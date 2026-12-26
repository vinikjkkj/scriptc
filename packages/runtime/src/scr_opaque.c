/* scr_opaque.c -- the named standard-library handles.
 *
 * `PromiseConstructor` is a TYPE FIRST: mapping it is what lets a union or a record that mentions it have a representation. Its
 * one value is an immortal object, what the global `Promise` identifier lowers to (opaque.promiseCtor), so `impl === Promise` is
 * a pointer compare and the retain/release pair is balanced by the immortal rc (SIZE_MAX).
 *
 * `Blob` is named here only as a union ARM (mysql2's `ExecuteValues`): the arm holds the Blob's own ScrDyn pointer and uses
 * the dyn ownership entry points; scr_dyn_is_blob is the test a dyn value passes to take it.
 *
 * Behind a LINK GATE (moduleUsesOpaque on the IR): a program with no such value or type keeps its exact link line and bytes. */

#include <stdlib.h>

#include "scr_runtime.h"

struct ScrOpaque {
  size_t rc;
};

ScrOpaque *scr_opaque_retain(ScrOpaque *p) {
  if (p != NULL && p->rc != SIZE_MAX) p->rc++;
  return p;
}

void scr_opaque_release(ScrOpaque *p) {
  if (p == NULL || p->rc == SIZE_MAX) return;
  if (--p->rc == 0) free(p);
}

void *scr_opaque_retain_v(void *p) { return scr_opaque_retain((ScrOpaque *)p); }
void scr_opaque_release_v(void *p) { scr_opaque_release((ScrOpaque *)p); }

bool scr_dyn_is_blob(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJ) return false;
  const ScrDyn *b = scr_dyn_obj_own_data(d, SCR_BLOB_KEY_BYTES, 2);
  return b != NULL && b->kind == SCR_DYN_BYTES;
}

static ScrOpaque scr_opaque_promise_ctor_obj = { SIZE_MAX };

ScrOpaque *scr_opaque_promise_ctor(void) { return &scr_opaque_promise_ctor_obj; }
