/* Error objects: the runtime-provided root of the `extends Error` class
 * hierarchy (layout/vtable contract in scr_runtime.h). Everything here
 * mirrors what the compiler emits for its own hierarchy classes — retain
 * bumps rc (and marks live under the collector), the public release
 * dispatches through the vtable so a base-typed release tears down the
 * derived object, and the direct release in the builtin vtables does the
 * ScrError teardown. The traced/untraced split is a runtime MODE (set by
 * main() from the compiler's cycle fixpoint) because this one compilation
 * unit serves every program.
 */
#include "scr_runtime.h"

#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void scr_error_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

static bool scr_error_traced = false;

/* Error.stackTraceLimit — V8's default is 10. */
static double scr_error_stack_limit = 10;
double scr_error_stack_limit_get(void) { return scr_error_stack_limit; }
void scr_error_stack_limit_set(double v) { scr_error_stack_limit = v; }

static bool scr_error_headered;
void scr_error_set_traced(void) { scr_error_traced = true; scr_error_headered = true; }
/* Runtime-made errors carry a cycle header when the program's fixpoint marked them (scr_error_traced: every release is then a
 * candidate) or when the checked-dynamic tree is linked: an error and the dyn node built for it hold each other (scr_json.c), so
 * the collector must be able to walk the pair. In the second case alone only scr_error_ring_release makes a candidate. */
static void (*scr_error_ring_release)(struct ScrError *e) = NULL;
bool scr_error_has_header(void) { return scr_error_headered; }
void scr_error_install_ring(void (*fn)(struct ScrError *e)) {
  scr_error_headered = true;
  scr_error_ring_release = fn;
}

static const char *const scr_error_names[SCR_ERR_KINDS] = {
    "Error", "TypeError", "RangeError", "SyntaxError",
    /* DOMException's DEFAULT name is "Error" too (WebIDL: the name
     * parameter defaults to "Error"); the class identity lives in the
     * vtable, never the name. */
    "Error",
    /* ReferenceError, appended so DOMException keeps index 4. The name
     * lookup below must therefore SKIP index 4 rather than scan a range:
     * scanning through it would map the string "Error" onto the
     * DOMException kind. */
    "ReferenceError",
    "AggregateError"};

/* The kind's BUILTIN name — this table, published. The dyn boundary needs
 * it to tell an error whose `name` is still its constructor's (a prototype
 * property in Node, which `Object.keys` does NOT list) from one whose name
 * was ASSIGNED (`e.name = "Custom"` — an own ENUMERABLE property, which it
 * DOES). Reading the table is the only way to ask that question, and
 * copying its four literals into a second unit is how the two answers
 * drift apart. NULL for a kind out of range (a compiled `extends Error`
 * subclass carries its own vtable). */
const char *scr_error_kind_name(int kind) {
  return kind >= 0 && kind < SCR_ERR_KINDS ? scr_error_names[kind] : NULL;
}

/* Which of the builtin kinds is this error, by VTABLE identity? -1
 * for a compiled subclass, whose vtable is its own. */
int scr_error_kind_of(const ScrError *e) {
  for (int i = 0; i < SCR_ERR_KINDS; i++) {
    if (e->vt == &scr_error_vts[i]) return i;
  }
  return -1;
}

void scr_error_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  /* name/message are strings — never collector-headered. The expando bag is a counted dyn node. */
  const ScrError *e = (const ScrError *)obj;
  if (e->props != NULL) visit(e->props, ctx);
}

static size_t scr_err_ext_count;
static void scr_err_ext_drop(ScrError *e);
/* The expando bag's teardown hook: scr_json.c owns the dyn object and
 * installs this before any bag can exist (scr_error_prop_set is the only
 * producer), so a unit that never links the checked-dynamic tree never sees
 * a non-NULL `props`. */
static void (*scr_error_props_drop)(void *obj) = NULL;

void scr_error_install_props_drop(void (*fn)(void *obj)) { scr_error_props_drop = fn; }

static size_t (*scr_error_members_present)(const ScrError *e, size_t limit) = NULL;
void scr_error_install_members_present(size_t (*fn)(const ScrError *e, size_t limit)) { scr_error_members_present = fn; }

/* How many own enumerable keys the expando bag lists: scr_json.c owns the dyn object and installs this beside the drop. */
static size_t (*scr_error_props_count)(void *obj) = NULL;
void scr_error_install_props_count(size_t (*fn)(void *obj)) { scr_error_props_count = fn; }

static void (*scr_error_spill_set)(void *obj, int which, size_t pos) = NULL;
static size_t (*scr_error_spill_get)(const void *obj, int which) = NULL;
static void (*scr_error_props_sync)(void *obj, int which) = NULL;
void scr_error_install_props_spill(void (*set)(void *obj, int which, size_t pos), size_t (*get)(const void *obj, int which),
                                   void (*sync)(void *obj, int which)) {
  scr_error_spill_set = set;
  scr_error_spill_get = get;
  scr_error_props_sync = sync;
}

static uint16_t *scr_error_at_slot(ScrError *e, int which) {
  return which == 0 ? &e->name_at : which == 1 ? &e->code_at : &e->msg_at;
}

size_t scr_error_own_pos(const ScrError *e, int which) {
  const uint16_t v = *scr_error_at_slot((ScrError *)e, which);
  if (v == 0) return 0;
  if (v == SCR_ERR_AT_SPILL) return scr_error_spill_get != NULL ? scr_error_spill_get(e, which) : 0;
  return (size_t)v - 1;
}

static void scr_error_own_pos_put(ScrError *e, int which, size_t pos) {
  uint16_t *slot = scr_error_at_slot(e, which);
  if (pos + 1 < SCR_ERR_AT_SPILL) {
    *slot = (uint16_t)(pos + 1);
    return;
  }
  /* it does not fit the slot: the exact position goes in the property table (one that holds this many keys exists) */
  *slot = SCR_ERR_AT_SPILL;
  if (scr_error_spill_set != NULL) scr_error_spill_set(e, which, pos);
}

void scr_error_own_pos_shift(ScrError *e, size_t m) {
  for (int w = 0; w < 3; w++) {
    if (*scr_error_at_slot(e, w) == 0) continue;
    const size_t p = scr_error_own_pos(e, w);
    if (p > m) scr_error_own_pos_put(e, w, p - 1);
  }
}

/* `name`, `code` or an assigned `message` just came into being as an own property of `e`. Node lists own keys in CREATION order,
 * so where it was created is recorded: the index into the merged list of the class's present member rows, the expando
 * keys and these cells at this moment (position PLUS ONE in the slot; 0 = unrecorded = first). Re-assigning a property
 * that exists keeps its place. The walks (dyn_cls_ops_walk_error) merge the cells back in by these positions.
 *
 * An error already boxed into the checked-dynamic tree (a plain runtime Error's dyn copy IS its property bag from then on)
 * is brought up to date here too: the copy is a separate object, so a typed write has to reach it (scr_error_props_sync). */
void scr_error_mark_own(ScrError *e, int which) {
  /* bit 2: the store sits in a class whose inferred (JS-assigned) fields are not recorded, so a constructor may assign it before them: it keeps the
   * position the runtime always gave it, first. */
  const bool first = (which & 4) != 0;
  /* bit 3: the store is a declared field's initializer, and only the fields declared before it exist in JS yet. */
  const size_t declared = (which & 8) != 0 ? (size_t)(which >> 4) : SIZE_MAX;
  which &= 3;
  if (e->props != NULL && scr_error_props_sync != NULL) scr_error_props_sync(e, which);
  size_t n = e->props != NULL && scr_error_props_count != NULL ? scr_error_props_count(e) : 0;
  if (scr_error_members_present != NULL && !first) n += scr_error_members_present(e, declared);
  size_t pos;
  if (which == 0) {
    if (e->own_name) return;
    pos = n + (e->code != NULL ? 1 : 0) + (e->msg_at != 0 ? 1 : 0);
    e->own_name = true;
  } else if (which == 1) {
    if (e->code_at != 0) return;
    pos = n + (e->own_name ? 1 : 0) + (e->msg_at != 0 ? 1 : 0);
  } else {
    /* a constructed message is a non-enumerable own property; only an assignment over an ABSENT one creates an enumerable one */
    const bool had = e->own_message;
    e->own_message = true;
    /* A declared `message` field REDEFINES the constructed one as enumerable, in the place it already has: first. */
    if (e->msg_at != 0 || (had && declared == SIZE_MAX)) return;
    pos = had ? 0 : n + (e->own_name ? 1 : 0) + (e->code != NULL ? 1 : 0);
    for (int w = 0; had && w < 2; w++) { /* what a base class recorded moves one along */
      if (*scr_error_at_slot(e, w) != 0) scr_error_own_pos_put(e, w, scr_error_own_pos(e, w) + 1);
    }
  }
  scr_error_own_pos_put(e, which, first ? 0 : pos);
}

static void scr_error_gcfree(void *obj) {
  ScrError *e = (ScrError *)obj;
  e->props = NULL; /* traced (scr_error_trace): the collector has already accounted for it */
  scr_str_release(e->name);
  scr_str_release(e->message);
  scr_str_release(e->code); /* NULL-safe: absent on most errors */
  scr_str_release(e->stack); /* NULL-safe: absent until `.stack` is read */
  if (scr_err_ext_count) scr_err_ext_drop(e);
  scr_obj_free_note();
  scr_cyc_free(e);
}

/* DOMException teardown: the ScrError fields plus the owned cause dyn
 * value. The cause is a ScrDyn — scr_json.c territory — and this file
 * must stay linkable WITHOUT the checked-dynamic tree (the runtime C-unit tests link
 * subsets), so the drop goes through a hook scr_json.c installs before
 * any cause can exist (scr_domex_new is the only producer). */
static void (*scr_domex_cause_drop)(void *obj) = NULL;

void scr_domex_install_cause_drop(void (*fn)(void *obj)) {
  scr_domex_cause_drop = fn;
}

static void scr_domex_gcfree(void *obj) {
  ScrDomException *d = (ScrDomException *)obj;
  if (d->cause != NULL && scr_domex_cause_drop != NULL) scr_domex_cause_drop(obj);
  scr_error_gcfree(obj);
}

/* The DIRECT release stored in the builtin vtables (the compiler emits the
 * analogous sc_reld_* for user subclasses). */
static void scr_error_reld(void *obj) {
  ScrError *e = (ScrError *)obj;
  if (--e->rc == 0) {
    if (scr_error_headered) scr_cyc_on_dead(e);
    if (e->props != NULL && scr_error_props_drop != NULL) scr_error_props_drop(obj);
    scr_str_release(e->name);
    scr_str_release(e->message);
    scr_str_release(e->code); /* NULL-safe: absent on most errors */
    scr_str_release(e->stack); /* NULL-safe: absent until `.stack` is read */
    if (scr_err_ext_count) scr_err_ext_drop(e);
    scr_obj_free_note();
    if (scr_error_headered) scr_cyc_free(e);
    else free(e);
  } else if (scr_error_traced) {
    scr_cyc_on_release(e); /* possible cycle root; may collect */
  } else if (e->props != NULL && scr_error_ring_release != NULL) {
    scr_error_ring_release(e);
  }
}

/* The DOMException vtable's direct release: the cause drops first, then
 * the shared ScrError teardown (through the hook — see scr_domex_gcfree). */
static void scr_domex_reld(void *obj) {
  ScrDomException *d = (ScrDomException *)obj;
  if (d->rc == 1 && d->cause != NULL && scr_domex_cause_drop != NULL) {
    scr_domex_cause_drop(obj);
  }
  scr_error_reld(obj);
}

/* Defaults cover only the instants before main() stamps the program's real
 * preorder intervals; release is permanent. */
ScrVt scr_error_vts[SCR_ERR_KINDS] = {
    {0, 6, &scr_error_reld}, /* Error */
    {1, 1, &scr_error_reld}, /* TypeError */
    {2, 2, &scr_error_reld}, /* RangeError */
    {3, 3, &scr_error_reld}, /* SyntaxError */
    {4, 4, &scr_domex_reld}, /* DOMException */
    {5, 5, &scr_error_reld}, /* ReferenceError */
    {6, 6, &scr_error_reld}, /* AggregateError */
};

ScrError *scr_error_retain(ScrError *e) {
  if (e && e->rc != SIZE_MAX) {
    e->rc++;
    if (scr_error_headered) scr_cyc_mark_live(e);
  }
  return e;
}

void scr_error_release(ScrError *e) {
  if (!e || e->rc == SIZE_MAX) return;
  e->vt->release(e); /* the DYNAMIC class's teardown */
}

void *scr_error_retain_v(void *e) { return scr_error_retain((ScrError *)e); }
void scr_error_release_v(void *e) { scr_error_release((ScrError *)e); }

/* The ABSENT message of an Error constructor call: ONE immortal empty string whose ADDRESS is the fact "no message argument"
 * (a literal "" is a different object, so `new Error("")` is told apart). It is a valid string everywhere a string flows --
 * retained, released, concatenated -- which a NULL would not be. scr_error_init stores it and records `own_message` false. */
ScrStrLit0 scr_error_absent_message = {SCR_STR_IMMORTAL, 0, 0, ""};

void scr_error_init(void *obj, int kind, ScrStr *message) {
  ScrError *e = (ScrError *)obj;
  const char *n = scr_error_names[kind];
  e->name = scr_str_new(n, strlen(n));
  e->message = message ? scr_str_retain(message) : SCR_ERROR_ABSENT_MESSAGE;
  e->own_message = message != NULL && message != SCR_ERROR_ABSENT_MESSAGE; /* the absent marker: Node installs no own `message` */
}

/* The Error hierarchy's trace entry point when the program's cycle fixpoint
 * marked it cycle-capable (NULL otherwise) — the same argument the emitter's
 * throw sites pass. For runtime-side code that stores an Error payload
 * outside a throw (the Promise reject closure in scr_async.c). */
ScrTraceFn scr_error_trace_arg(void) {
  return scr_error_traced ? &scr_error_trace : NULL;
}

/* Mode-aware allocation shared by every runtime-side error creation.
 * DOMException allocates its wider layout (and registers the teardown
 * that drops the cause); calloc/cyc_alloc zeroing covers the extra
 * slots' defaults (code 0, no cause). */
static ScrError *scr_error_alloc(int kind) {
  size_t size = kind == SCR_ERR_DOMEX ? sizeof(ScrDomException) : sizeof(ScrError);
  void (*gcfree)(void *) = kind == SCR_ERR_DOMEX ? &scr_domex_gcfree : &scr_error_gcfree;
  ScrError *e;
  if (scr_error_headered) {
    e = scr_cyc_alloc(size, &scr_error_trace, gcfree);
  } else {
    e = calloc(1, size);
    if (!e) scr_error_oom();
  }
  e->rc = 1;
  e->vt = &scr_error_vts[kind];
  scr_obj_alloc_note();
  return e;
}

ScrError *scr_error_new(int kind, ScrStr *message) {
  ScrError *e = scr_error_alloc(kind);
  scr_error_init(e, kind, message);
  return e;
}

/* Was this error MINTED BY THE RUNTIME, or is it an instance of a user
 * class that extends Error? Runtime-minted errors carry one of the builtin
 * vtables by address (scr_error_alloc: `e->vt = &scr_error_vts[kind]`);
 * an emitted subclass carries its own static vtable, whose pre/post nest
 * INSIDE Error's interval — which is what makes instanceof work and is
 * exactly why the interval test cannot answer this question. Pointer
 * identity can. */
static bool scr_error_runtime_minted(const ScrError *e) {
  for (int i = 0; i < SCR_ERR_KINDS; i++) {
    if (e->vt == &scr_error_vts[i]) return true;
  }
  return false;
}

/* The header an uncaught or unhandled-rejection REPORT prints for an Error: Node's util.inspect of the error, whose first line is the stack header
 * rewritten by improveStack. When the error's `name` is still an inherited "...Error" but its CONSTRUCTOR is another class, the header names the
 * constructor: `ValidationError: v` when the constructor name contains the name, `Quiet [Error]: q` when it does not. An assigned name
 * (`this.name = 'Named'`) and a "name [code]" header print as scr_error_to_string answers. The constructor name rides the vtable (stamped for
 * every module with an Error subclass; NULL for the runtime's own kinds, whose name IS the constructor). The same rule scr_inspect.c applies to
 * an inspected error (insp_err_name_into); this unit is the always-linked one, so the report does not link the inspector. +1. */
ScrStr *scr_error_report_header(ScrError *e) {
  ScrStr *s = scr_error_to_string(e);
  const ScrStr *name = e->name;
  const ScrStr *ctor = e->vt != NULL ? e->vt->name : NULL;
  if (name == NULL || ctor == NULL || ctor->len == 0 || name->len < 5 || memcmp(name->data + name->len - 5, "Error", 5) != 0) return s;
  if (ctor->len == name->len && memcmp(ctor->data, name->data, name->len) == 0) return s;
  if (s->len < name->len || memcmp(s->data, name->data, name->len) != 0) return s;
  if (s->len > name->len && s->data[name->len] != ':' && s->data[name->len] != '\n') return s;
  bool contains = false;
  if (ctor->len >= name->len) {
    for (size_t i = 0; i + name->len <= ctor->len && !contains; i++) contains = memcmp(ctor->data + i, name->data, name->len) == 0;
  }
  const size_t rest = s->len - name->len;
  const size_t extra = contains ? 0 : name->len + 3; /* " [" + name + "]" */
  char *buf = malloc(ctor->len + extra + rest + 1);
  if (buf == NULL) return s;
  size_t n = 0;
  memcpy(buf + n, ctor->data, ctor->len);
  n += ctor->len;
  if (!contains) {
    buf[n++] = ' ';
    buf[n++] = '[';
    memcpy(buf + n, name->data, name->len);
    n += name->len;
    buf[n++] = ']';
  }
  memcpy(buf + n, s->data + name->len, rest);
  n += rest;
  ScrStr *out = scr_str_new(buf, n);
  free(buf);
  scr_str_release(s);
  return out;
}

ScrStr *scr_error_to_string(ScrError *e) {
  /* ECMA-262 Error.prototype.toString over the two fields (no prototype
   * chain exists: constructors always initialize both) — except Node's
   * OWN error classes: AssertionError's toString and the NodeError
   * family's construction-time name both render "name [code]: message".
   * Every ERR_*-coded error this runtime mints IS one of those classes
   * (fs/exec errno codes like ENOENT keep the plain form, like Node), so
   * the code-prefix test is exact for runtime-thrown errors.
   *
   * A USER subclass never brackets in Node — `class Coded extends Error`
   * with `this.code = "ERR_X"` stringifies as "Coded: boom", measured on
   * v25.9.0 — and now that a subclass's own `code` declaration ROUTES
   * into this very slot (one property, one slot, so the `Error` view can
   * answer it), user-assigned ERR_* codes reach here for the first time.
   * The provenance test above is what keeps that from bracketing: it was
   * a documented-unreachable divergence while nothing could write the
   * slot from user code, and closing the read is what made it reachable,
   * so the two land together. */
  ScrStr *name = e->name;
  ScrStr *message = e->message;
  bool assertion = name && e->code && e->code->len >= 4 &&
                   memcmp(e->code->data, "ERR_", 4) == 0 &&
                   scr_error_runtime_minted(e);
  if (!name || name->len == 0) {
    return message ? scr_str_retain(message) : scr_str_new("", 0);
  }
  if (!assertion && (!message || message->len == 0)) return scr_str_retain(name);
  size_t msglen = message ? message->len : 0;
  size_t codelen = assertion ? e->code->len + 3 : 0; /* " [" + code + "]" */
  size_t len = name->len + codelen + 2 + msglen;
  char *buf = malloc(len);
  if (!buf) scr_error_oom();
  size_t n = 0;
  memcpy(buf + n, name->data, name->len);
  n += name->len;
  if (assertion) {
    buf[n++] = ' ';
    buf[n++] = '[';
    memcpy(buf + n, e->code->data, e->code->len);
    n += e->code->len;
    buf[n++] = ']';
  }
  buf[n++] = ':';
  buf[n++] = ' ';
  if (message) memcpy(buf + n, message->data, message->len);
  n += msglen;
  ScrStr *out = scr_str_new(buf, n);
  free(buf);
  return out;
}

bool scr_error_is(const void *obj) {
  const ScrVt *vt = ((const ScrError *)obj)->vt;
  return scr_error_vts[SCR_ERR_ERROR].pre <= vt->pre &&
         vt->pre <= scr_error_vts[SCR_ERR_ERROR].post;
}

void scr_throw_error(int kind, ScrStr *message) {
  ScrError *e = scr_error_new(kind, message);
  scr_str_release(message); /* scr_error_new retained a copy */
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v,
                 scr_error_traced ? &scr_error_trace : NULL);
}

void scr_throw_error_msg(int kind, const char *message, size_t len) {
  scr_throw_error(kind, scr_str_new(message, len));
}

/* ── the errno/syscall/path/dest properties (NodeJS.ErrnoException) ──────
 * The layout prefix of ScrError is fixed by the compiler, so the four extra
 * own properties a fs/uv error carries live in a side table keyed by the
 * error's address (a short chained hash). Only errors a throw site stamped
 * have an entry; the count lets every other error skip the lookup on
 * teardown. */
typedef struct ScrErrExt {
  const ScrError *e;
  double errno_val; /* libuv's NEGATIVE errno */
  ScrStr *syscall;
  ScrStr *path;
  ScrStr *dest;
  ScrStr *hostname; /* the dns failure's hostname (NULL elsewhere) */
  ScrStr *address; /* net system errors: the peer address (NULL = absent) */
  double port;     /* ... and the peer port, valid when has_port */
  bool has_port;
  struct ScrErrExt *next;
} ScrErrExt;

static ScrErrExt *scr_err_ext_head = NULL;
static size_t scr_err_ext_count = 0;

static void scr_err_ext_drop(ScrError *e) {
  ScrErrExt **pp = &scr_err_ext_head;
  while (*pp != NULL) {
    if ((*pp)->e == e) {
      ScrErrExt *x = *pp;
      *pp = x->next;
      scr_str_release(x->syscall);
      scr_str_release(x->path);
      scr_str_release(x->dest);
      scr_str_release(x->hostname);
      scr_str_release(x->address);
      free(x);
      scr_err_ext_count--;
      return;
    }
    pp = &(*pp)->next;
  }
}

/* The number Node reports in `errno`: libuv's, which is the NEGATED C errno on
 * POSIX hosts and a table of its own on Windows (uv-errno.h's UV__E* values,
 * the same ones Node prints: ENOENT -4058, EBADF -4083, ...). The CRT errno
 * numbers the runtime holds on Windows are translated by name. */
static double scr_uv_errno(int err_no) {
#ifdef _WIN32
  switch (err_no) {
  case EPERM: return -4048;
  case ENOENT: return -4058;
  case EINTR: return -4072;
  case EIO: return -4070;
  case EBADF: return -4083;
  case EAGAIN: return -4088;
  case ENOMEM: return -4057;
  case EACCES: return -4092;
  case EFAULT: return -4074;
  case EBUSY: return -4082;
  case EEXIST: return -4075;
  case EXDEV: return -4037;
  case ENODEV: return -4059;
  case ENOTDIR: return -4052;
  case EISDIR: return -4068;
  case EINVAL: return -4071;
  case ENFILE: return -4061;
  case EMFILE: return -4066;
  case ENOSPC: return -4055;
  case ESPIPE: return -4041;
  case EROFS: return -4043;
  case EPIPE: return -4047;
  case ENAMETOOLONG: return -4064;
  case ENOTEMPTY: return -4051;
  /* libuv's win.h value for a refused connect (Node on win32: errno -4078).
   * Without this row the default would print -107, the MinGW POSIX value. */
  case ECONNREFUSED: return -4078;
  case ETIMEDOUT: return -4039; /* libuv's win.h value (Node on win32: ETIMEDOUT -4039) */
  default: break;
  }
#endif
  return -(double)err_no;
}

static void scr_error_set_ext_val(ScrError *e, double errno_val, const char *syscall, const char *path,
                                  const char *dest) {
  scr_err_ext_drop(e);
  ScrErrExt *x = (ScrErrExt *)calloc(1, sizeof *x);
  if (!x) scr_trap("scriptc: out of memory\n");
  x->e = e;
  x->errno_val = errno_val;
  if (syscall) x->syscall = scr_str_new(syscall, strlen(syscall));
  if (path) x->path = scr_str_new(path, strlen(path));
  if (dest) x->dest = scr_str_new(dest, strlen(dest));
  x->next = scr_err_ext_head;
  scr_err_ext_head = x;
  scr_err_ext_count++;
}

void scr_error_set_ext(ScrError *e, int err_no, const char *syscall, const char *path, const char *dest) {
  scr_error_set_ext_val(e, scr_uv_errno(err_no), syscall, path, dest);
}

void scr_error_set_errno(ScrError *e, double errno_value) {
  scr_error_set_ext_val(e, errno_value, NULL, NULL, NULL);
}

/* A dns.lookup failure's extension: errno is the libuv value itself
 * (already negative, e.g. UV_EAI_NONAME -3008), syscall "getaddrinfo", and
 * the hostname Node sets as an own property. */
void scr_error_set_ext_dns(ScrError *e, double errno_val, const char *syscall, const char *hostname) {
  scr_error_set_ext_val(e, errno_val, syscall, NULL, NULL);
  scr_err_ext_head->hostname = scr_str_new(hostname, strlen(hostname));
}

/* The hostname extension (borrowed), or NULL. */
const ScrStr *scr_error_ext_hostname(const ScrError *e) {
  if (scr_err_ext_count == 0) return NULL;
  for (ScrErrExt *x = scr_err_ext_head; x != NULL; x = x->next) {
    if (x->e == e) return x->hostname;
  }
  return NULL;
}

/* A net system error (libuv's uvException for a socket op): errno (already
 * libuv's negative value), syscall, and the peer's address and port. */
void scr_error_set_ext_net(ScrError *e, double errno_val, const char *syscall, const char *address, double port) {
  scr_error_set_ext_val(e, errno_val, syscall, NULL, NULL);
  ScrErrExt *x = scr_err_ext_head;
  x->address = scr_str_new(address, strlen(address));
  x->port = port;
  x->has_port = true;
}

/* A system error from a C errno (libuv's value, syscall, and the address; the
 * port too when with_port). Node's uvException shape for socket operations. */
void scr_error_set_ext_sys(ScrError *e, int err_no, const char *syscall, const char *address, bool with_port,
                           double port) {
  scr_error_set_ext_val(e, scr_uv_errno(err_no), syscall, NULL, NULL);
  ScrErrExt *x = scr_err_ext_head;
  if (address != NULL) x->address = scr_str_new(address, strlen(address));
  x->port = port;
  x->has_port = with_port;
}

/* errno/syscall/path/dest accessors are in scr_dyn_ext.c; these two answer
 * the net-only address and port, undefined (NULL) for every other error. */
ScrStr *scr_error_ext_address(const ScrError *e) {
  if (scr_err_ext_count == 0) return NULL;
  for (ScrErrExt *x = scr_err_ext_head; x != NULL; x = x->next) {
    if (x->e == e) return x->address;
  }
  return NULL;
}

bool scr_error_ext_port(const ScrError *e, double *port) {
  if (scr_err_ext_count == 0) return false;
  for (ScrErrExt *x = scr_err_ext_head; x != NULL; x = x->next) {
    if (x->e == e) {
      if (!x->has_port) return false;
      *port = x->port;
      return true;
    }
  }
  return false;
}

/* Borrowed views of the stamped properties; false when the error carries
 * none. */
bool scr_error_ext_get(const ScrError *e, double *err_no, const ScrStr **syscall, const ScrStr **path,
                       const ScrStr **dest) {
  if (scr_err_ext_count == 0) return false;
  for (ScrErrExt *x = scr_err_ext_head; x != NULL; x = x->next) {
    if (x->e == e) {
      *err_no = x->errno_val;
      *syscall = x->syscall;
      *path = x->path;
      *dest = x->dest;
      return true;
    }
  }
  return false;
}

/* The fs/uv throw: message, `code`, and the errno/syscall/path/dest set. */
/* The errno error as a VALUE (+1): the fs callback forms deliver it, the
 * throwing shape below wraps it. */
ScrError *scr_errno_error_build(int err_no, const char *code, const char *message, size_t len, const char *syscall,
                                const char *path, const char *dest) {
  ScrStr *msg = scr_str_new(message, len);
  ScrError *e = scr_error_new(SCR_ERR_ERROR, msg);
  scr_str_release(msg);
  scr_error_set_code(e, code);
  scr_error_set_ext(e, err_no, syscall, path, dest);
  return e;
}

/* Throws a built error value (takes its +1). */
void scr_throw_error_value(ScrError *e) {
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_traced ? &scr_error_trace : NULL);
}

/* The errno name embedded in an errnoException-style message ("connect ECONNREFUSED 127.0.0.1:80", "listen
 * EADDRINUSE: address already in use :::4000", "bind EADDRINUSE 0.0.0.0:4000"): the SECOND space-separated token when
 * it spells an errno name (E + capitals/digits, a colon or space terminating). Every message read here is this
 * runtime's own construction, and exactly the ones carrying a code embed it in this shape -- Node builds the same
 * messages FROM the code (errnoException), so parsing it back is exact over the closed message set. Fallback only (an
 * explicit context wins); returns a static buffer valid until the next call, or NULL for code-less messages ("socket
 * hang up" stays undefined -- divergence 54's documented bound). It lives here because the uncaught path below needs
 * it in every program, and the child unit is not in every program. */
const char *scr_err_msg_code(const ScrStr *msg) {
  static char buf[32];
  const char *sp = strchr((const char *)msg->data, ' ');
  if (sp == NULL || sp[1] != 'E') return NULL;
  const char *tok = sp + 1;
  size_t n = 1;
  while (tok[n] != '\0' && tok[n] != ' ' && tok[n] != ':') {
    char c = tok[n];
    if (!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))) return NULL;
    if (n + 1 >= sizeof buf) return NULL;
    n++;
  }
  if (n < 3) return NULL; /* "EIO" is the shortest real name */
  memcpy(buf, tok, n);
  buf[n] = '\0';
  return buf;
}

/* A native emitter's 'error' with no listener: Node throws the error from emit, so it is an uncaught exception
 * (process.on('uncaughtException') sees it, else the process reports it, fires 'exit' and exits 1). `obj` is the
 * error when the runtime holds one (borrowed); otherwise one is built from `msg`.
 * An armed listener runs HERE, at the emit: the caller's teardown then goes on and 'close' still follows, as Node's
 * handle close does. With none the throw stays pending and unwinds to the loop's report. */
void scr_throw_unhandled_event(ScrError *obj, ScrStr *msg, const char *code) {
  ScrError *e = obj != NULL ? scr_error_retain(obj) : scr_error_new(SCR_ERR_ERROR, msg);
  if (obj == NULL) {
    if (code == NULL) code = scr_err_msg_code(msg);
    if (code != NULL) scr_error_set_code(e, code);
  }
  scr_throw_error_value(e);
  scr_uncaught_dispatch();
}

void scr_throw_errno_error(int err_no, const char *code, const char *message, size_t len, const char *syscall,
                           const char *path, const char *dest) {
  scr_throw_error_value(scr_errno_error_build(err_no, code, message, len, syscall, path, dest));
}

/* An error whose `errno` is a value of its own library, not a C errno: zlib's
 * Z_DATA_ERROR is -3 and Z_BUF_ERROR -5 on every host (err.errno), with no
 * Windows translation and no syscall. */
void scr_throw_errno_error_raw(double errno_val, const char *code, const char *message, size_t len) {
  ScrStr *msg = scr_str_new(message, len);
  ScrError *e = scr_error_new(SCR_ERR_ERROR, msg);
  scr_str_release(msg);
  scr_error_set_code(e, code);
  scr_error_set_ext_val(e, errno_val, NULL, NULL, NULL);
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_traced ? &scr_error_trace : NULL);
}

/* ── the `code` slot (NodeJS.ErrnoException's .code) ─────────────────── */

void scr_error_set_code(ScrError *e, const char *code) {
  scr_str_release(e->code); /* NULL-safe; replace is Node's assignment */
  e->code = scr_str_new(code, strlen(code));
}

/* The property bag lives in the dyn object unit, which this unit must not reference (a program without dyn objects pays
 * nothing): the unit installs the lookup of an assigned `code` when it first creates a bag (scr_error_prop_set). */
static bool (*scr_error_props_code)(ScrError *e, ScrStr **out) = NULL;

void scr_error_install_props_code(bool (*fn)(ScrError *e, ScrStr **out)) { scr_error_props_code = fn; }

/* The absent message of an Error constructor call (the C emitter spells it inline; the LLVM one calls this). */
ScrStr *scr_error_no_message(void) { return SCR_ERROR_ABSENT_MESSAGE; }

ScrStr *scr_error_code(ScrError *e) {
  /* `err.code = "X"` assigned by the program lands in the property bag and wins over a stamped code (own data property). */
  ScrStr *assigned;
  if (e->props != NULL && scr_error_props_code != NULL && scr_error_props_code(e, &assigned)) return assigned;
  return e->code ? scr_str_retain(e->code) : NULL;
}

/* `e.stack`. This runtime captures no frames, so the value is the header
 * line alone -- exactly what V8 produces under Error.stackTraceLimit = 0,
 * the lane the lowering's comment names as its byte-for-byte reference.
 *
 * WHY THE MEMO, and it is the whole reason this is not just
 * scr_error_to_string: V8 formats ONCE, at the first access, and caches
 * the result inside the accessor. A later write to `name` or `message`
 * therefore cannot change a later read. MEASURED, both runtimes:
 *
 *   const e = new Error('boom');
 *   e.stack             // "Error: boom"
 *   e.name = 'Renamed';
 *   e.stack             // "Error: boom"   <- v22.18.0 AND v25.9.0
 *
 * and the same for a `message` write. Both of those slots ARE writable
 * from compiled code -- they are %Error's two declared fields -- so
 * recomputing per read answered "Renamed: boom" where node answers
 * "Error: boom". The memo closes that.
 *
 * What is still NOT V8: the frame lines, which do not exist here. That
 * divergence is the one surfaces.ts prices out loud.
 *
 * `toString` is deliberately NOT memoised: node recomputes IT on every
 * call ("Renamed: boom" after the rename, measured), so the two readers
 * stay separate functions over the same two slots. */
/* The one frame a builtin contributes while it calls back into the program (https.request reading its agent):
 * code that asks its stack whether https is the caller finds it, as in Node. NULL outside such a call. */
const char *scr_error_builtin_frame = NULL;

ScrStr *scr_error_stack(ScrError *e) {
  if (e->stack == NULL) {
    e->stack = scr_error_to_string(e);
    if (scr_error_builtin_frame != NULL) {
      ScrStr *frame = scr_str_new(scr_error_builtin_frame, strlen(scr_error_builtin_frame));
      ScrStr *both = scr_str_concat(e->stack, frame);
      scr_str_release(frame);
      scr_str_release(e->stack);
      e->stack = both;
    }
  }
  return scr_str_retain(e->stack);
}

/* Error.captureStackTrace(e): a new capture replaces the old one, and V8 formats the
 * header lazily at the FIRST READ of `stack` (MEASURED: a name assigned after the call
 * still heads the stack), so the call only forgets the memoised header — the next read
 * formats it from the then-current name and message, as scr_error_stack does. */
void scr_error_capture_stack(ScrError *e) {
  if (e->stack != NULL) {
    scr_str_release(e->stack);
    e->stack = NULL;
  }
}

#ifdef SCR_TRAP_TRACE
/* Which lowering traps a run actually EXECUTES. Built only when
 * SCRIPTC_TRAP_TRACE is set at build time (cc.ts turns that into
 * -DSCR_TRAP_TRACE, the SCRIPTC_RC_AUDIT contract exactly).
 *
 * A deferred compile fence -- the `runtimeFence` --best-effort emits for a
 * statement whose construct has no static lowering -- is the ONLY throw in
 * the tree whose `code` is SC-numeric: every runtime-parity throw spells
 * Node's ERR_*. So the filter below is exact rather than a heuristic.
 *
 * The line is printed BEFORE the throw unwinds, so a fence the program
 * catches and swallows is still observed; that is the whole point, since a
 * fence that dies uncaught was already visible in the exit code. The cap is
 * a flood guard only: a fence inside a retry loop must not fill the disk,
 * and by the twenty-thousandth fire the run has long since answered the
 * question.
 *
 * Compiled out entirely without the define, so the default binary is
 * byte-identical, not merely the default emitted C. */
static unsigned long scr_trap_trace_fires = 0;

static void scr_trap_trace_note(const char *message, size_t len,
                                const char *code) {
  if (!(code && code[0] == 'S' && code[1] == 'C' && code[2] >= '0' &&
        code[2] <= '9')) {
    return;
  }
  scr_trap_trace_fires++;
  if (scr_trap_trace_fires > 20000UL) {
    if (scr_trap_trace_fires == 20001UL) {
      fprintf(stderr, "SCTRAP TRUNCATED after 20000 fires\n");
      fflush(stderr);
    }
    return;
  }
  fprintf(stderr, "SCTRAP %s %.*s\n", code, (int)len, message);
  fflush(stderr);
}
#endif

/* scr_throw_error_msg with the code stamped on the payload — the fs and
 * exec throwers' one-call spelling. */
void scr_throw_error_msg_code(int kind, const char *message, size_t len,
                               const char *code) {
#ifdef SCR_TRAP_TRACE
  scr_trap_trace_note(message, len, code);
#endif
  ScrStr *msg = scr_str_new(message, len);
  ScrError *e = scr_error_new(kind, msg);
  scr_str_release(msg); /* scr_error_new retained its copy */
  scr_error_set_code(e, code);
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v,
                 scr_error_traced ? &scr_error_trace : NULL);
}

/* scr_trap_fmt's CATCHABLE twin (SC9003): the keyed-read-miss family
 * (emit-walkers.ts recordKeyGetHelper on the C lane, llvm/emitter.ts
 * keyedRecordReadDirectInto on the LLVM one) is SHARED per (shape, result
 * type) or, on the LLVM lane, module-wide -- exactly the plumbing
 * scr_trap_fmt's vararg message already carried (site and why arrive as
 * RUNTIME pointers, because the helper cannot bake one call site's text
 * into its own body). Converting the family's answer from array-OOB's
 * uncatchable abort to strandedUnitTrap/SC9004 and reqabsent/SC9005's
 * already-shipped catchable TypeError (SEMANTICS.md) means the FORMATTING
 * step has to survive the switch unchanged, so this is scr_trap_fmt's own
 * vsnprintf in place of its vfprintf, landing in scr_throw_error_msg_code
 * instead of abort(). A message that would overflow the buffer truncates
 * (vsnprintf's own contract) rather than corrupting anything -- the site
 * and the why are always far short of it. */
void scr_throw_error_fmt_code(int kind, const char *code, const char *fmt, ...) {
  char buf[512];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(buf, sizeof buf, fmt, ap);
  va_end(ap);
  size_t len = n < 0 ? 0 : ((size_t)n >= sizeof buf ? sizeof buf - 1 : (size_t)n);
  scr_throw_error_msg_code(kind, buf, len, code);
}

/* The required-absent read's throw (SC9005), for the field-run loop (ir/field-run-loops.ts): the message the unrolled read spells as one literal per
 * member, built here from the member's key and the shape id, byte for byte the same text. `key` is borrowed and so is `shape`. Always throws. */
void scr_throw_absent_key(const ScrStr *key, const char *shape) {
  static const char pre[] = "reading '";
  static const char mid[] = "': this value was completed from a narrower record and never carried that key (JavaScript answers undefined here, and ";
  static const char post[] = " has no undefined arm to hold it)";
  size_t sl = strlen(shape), kl = key->len;
  char buf[sizeof pre + sizeof mid + sizeof post + 2 * kl + sl + 2];
  char *w = buf;
  memcpy(w, pre, sizeof pre - 1), w += sizeof pre - 1;
  memcpy(w, key->data, kl), w += kl;
  memcpy(w, mid, sizeof mid - 1), w += sizeof mid - 1;
  memcpy(w, shape, sl), w += sl;
  *w++ = '.';
  memcpy(w, key->data, kl), w += kl;
  memcpy(w, post, sizeof post - 1), w += sizeof post - 1;
  scr_throw_error_msg_code(SCR_ERR_TYPE, buf, (size_t)(w - buf), "SC9005");
}

/* A compiler-resolved Node-parity throw (the always-throwing lowered
 * arms: ERR_INVALID_THIS receivers, ERR_MISSING_ARGS ladders, the
 * symbol-to-string TypeError): builds the builtin error of `kind` with
 * `code` stamped when non-empty. Borrows both strings; always throws
 * (catchably — call sites are compiler-emitted pending checks). */
void scr_throw_node_coded(double kind, const ScrStr *code, const ScrStr *msg) {
  ScrError *e = scr_error_new((int)kind, (ScrStr *)msg); /* borrowed in */
  if (code->len > 0) {
    scr_str_release(e->code); /* NULL-safe */
    e->code = scr_str_retain((ScrStr *)code);
  }
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v,
                 scr_error_traced ? &scr_error_trace : NULL);
}

/* A read of a `declare`d const nothing defines (the bundler-define
 * pattern — __VERSION__): Node running the source throws ReferenceError
 * "<name> is not defined" at the access. Borrows `name`; always throws
 * (catchably — callers are compiler-emitted pending checks). */
void scr_undef_global_read(ScrStr *name) {
  static const char suffix[] = " is not defined";
  size_t len = name->len + sizeof suffix - 1;
  char *msg = malloc(len + 1);
  if (!msg) {
    scr_trap("scriptc: out of memory\n");
  }
  memcpy(msg, name->data, name->len);
  memcpy(msg + name->len, suffix, sizeof suffix);
  ScrStr *m = scr_str_new(msg, len);
  free(msg);
  scr_throw_error_named(scr_str_new("ReferenceError", 14), m);
}

/* An ES module's `require` read. Node's UNCAUGHT report decorates the message
 * (" in ES module scope, you can use import instead" plus the package note);
 * a caught read does not. The decoration rides with the thrown object: it is
 * registered by pointer (the object is retained, so no other error can take
 * its address) and printed only when that very object escapes uncaught. */
static void *scr_report_obj = NULL;
static ScrStr *scr_report_suffix = NULL;

void scr_undef_global_read_esm(ScrStr *name, ScrStr *suffix) {
  scr_undef_global_read(name);
  void *e = scr_exc_pending_payload();
  if (e == NULL) return;
  if (scr_report_obj != NULL) scr_error_release_v(scr_report_obj);
  scr_report_obj = scr_error_retain_v(e);
  if (scr_report_suffix != NULL) scr_str_release(scr_report_suffix);
  scr_report_suffix = scr_str_new(suffix->data, suffix->len);
}

ScrStr *scr_error_report_suffix(const void *payload) {
  if (scr_report_obj == NULL || payload != scr_report_obj) return NULL;
  return scr_report_suffix->len == 0 ? NULL : scr_report_suffix;
}

/* The record above holds one +1 on the error and one on the suffix string.
 * Drop both when the payload they describe is dropped (caught, or reported
 * by the uncaught exit), so the record never outlives its exception. */
void scr_error_report_forget(const void *payload) {
  if (scr_report_obj == NULL || payload != scr_report_obj) return;
  scr_error_release_v(scr_report_obj);
  scr_report_obj = NULL;
  if (scr_report_suffix != NULL) scr_str_release(scr_report_suffix);
  scr_report_suffix = NULL;
}

/* ── DOMException ─────────────────────────────────────────────────────
 * The web-standard error shape (a Node global since v17): the ScrError
 * prefix plus the WebIDL slots (legacy numeric code, the options form's
 * cause). Construction resolves WebIDL's optionality over borrowed dyn
 * arguments — one place, shared by the compiled `new DOMException(...)`
 * and the runtime's own throw sites (atob/btoa). */

static const struct { const char *name; double code; } scr_domex_codes[] = {
    {"IndexSizeError", 1},             {"DOMStringSizeError", 2},
    {"HierarchyRequestError", 3},      {"WrongDocumentError", 4},
    {"InvalidCharacterError", 5},      {"NoDataAllowedError", 6},
    {"NoModificationAllowedError", 7}, {"NotFoundError", 8},
    {"NotSupportedError", 9},          {"InUseAttributeError", 10},
    {"InvalidStateError", 11},         {"SyntaxError", 12},
    {"InvalidModificationError", 13},  {"NamespaceError", 14},
    {"InvalidAccessError", 15},        {"ValidationError", 16},
    {"TypeMismatchError", 17},         {"SecurityError", 18},
    {"NetworkError", 19},              {"AbortError", 20},
    {"URLMismatchError", 21},          {"QuotaExceededError", 22},
    {"TimeoutError", 23},              {"InvalidNodeTypeError", 24},
    {"DataCloneError", 25},
};

double scr_domex_code_of(const ScrStr *name) {
  for (size_t i = 0; i < sizeof scr_domex_codes / sizeof scr_domex_codes[0]; i++) {
    const char *n = scr_domex_codes[i].name;
    size_t len = strlen(n);
    if (name->len == len && memcmp(name->data, n, len) == 0) {
      return scr_domex_codes[i].code;
    }
  }
  return 0;
}

/* The blank allocation scr_json.c's constructors fill (scr_error_alloc
 * stays private — the mode-aware sizing/teardown selection lives here). */
ScrError *scr_domex_alloc(void) { return scr_error_alloc(SCR_ERR_DOMEX); }

double scr_domex_code(ScrError *e) { return ((ScrDomException *)e)->dom_code; }

bool scr_domex_has_cause(ScrError *e) {
  return ((ScrDomException *)e)->has_cause;
}

void scr_throw_domex(const char *name, const char *message) {
  scr_throw_domex_str(name, scr_str_new(message, strlen(message)));
}

void scr_throw_domex_str(const char *name, ScrStr *message) {
  ScrDomException *d = (ScrDomException *)scr_error_alloc(SCR_ERR_DOMEX);
  d->name = scr_str_new(name, strlen(name));
  d->message = message; /* ownership moves in */
  d->dom_code = scr_domex_code_of(d->name);
  scr_throw_obj(d, &scr_error_retain_v, &scr_error_release_v,
                scr_error_traced ? &scr_error_trace : NULL);
}


void scr_throw_error_named(ScrStr *name, ScrStr *message) {
  /* The name decides the CLASS, which is what makes
   * `<cjs global> is not defined` a real ReferenceError instance rather
   * than an Error wearing the string: `error instanceof ReferenceError`
   * is a vtable-interval test, and it can only answer true if the throw
   * that minted this object picked the ReferenceError kind here.
   *
   * SCR_ERR_DOMEX is skipped, not ranged past: its entry in the name
   * table is "Error" (WebIDL's default), so scanning it would map the
   * plain name onto the DOMException class. */
  int kind = SCR_ERR_ERROR;
  for (int i = 1; i < SCR_ERR_KINDS; i++) {
    if (i == SCR_ERR_DOMEX) continue;
    const char *n = scr_error_names[i];
    if (name->len == strlen(n) && memcmp(name->data, n, name->len) == 0) {
      kind = i;
      break;
    }
  }
  ScrError *e = scr_error_alloc(kind);
  e->name = name;       /* ownership moves in (engine names may be custom) */
  e->message = message; /* ownership moves in */
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v,
                 scr_error_traced ? &scr_error_trace : NULL);
}

/* The stack-depth guard's cold arm (SCR_STACK_CHECK, scr_runtime.h). The
 * emitted prologue branches here when the frame has come within
 * SCR_STACK_MARGIN of the running stack's reservation floor.
 *
 * Node's message verbatim, thrown as a catchable RangeError down the ordinary
 * scr_throw_error_msg path every one of this runtime's other throws uses -- so
 * a typed catch sees it, `e.name` reads "RangeError" out of the kind table
 * above at no cost, and the exception cell is already per-fiber, which is why
 * there is no unwinding machinery here to build.
 *
 * Marked noinline so the caller keeps a load, a compare and a never-taken
 * forward branch, with the throw entirely out of line. */
#if defined(__GNUC__) || defined(__clang__)
__attribute__((noinline))
#endif
void scr_stack_exhausted(void) {
  scr_throw_error_msg(SCR_ERR_RANGE, "Maximum call stack size exceeded",
                      sizeof("Maximum call stack size exceeded") - 1);
}

/* The link-time margin agreement's definition USED TO LIVE HERE; it moved
 * to scr_stack_margin.c. Defining it in this unit made scr_error.c -- and
 * the eight mutually required units behind it -- a link dependency of every
 * TU that includes scr_runtime.h, which four hand-written C unit tests
 * could not pay. The file it moved to carries the rest of the reasoning. */
