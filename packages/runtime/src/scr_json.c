/* JSON + dynamic values (see scr_runtime.h for the API contract).
 *
 * - The ScrDyn dyn is the runtime shape of `unknown`: refcounted, owning
 *   its children; releasing the root frees the tree recursively.
 * - scr_json_parse is a full RFC 8259 recursive-descent parser: null/
 *   true/false, numbers (strtod after a strict grammar check — doubles
 *   only, like JS), strings with every escape including \uXXXX (encoded to
 *   UTF-8; surrogate pairs combine, lone surrogates become U+FFFD per house
 *   policy), arrays, objects (later duplicate keys win, like JS), and the
 *   four JSON whitespace characters. Syntax errors THROW catchable
 *   SyntaxError instances (the depth cap a RangeError, like V8's) whose
 *   messages are shaped like Node's V8 texts ("Unexpected end of JSON
 *   input", "Unexpected token 'x', \"...\" is not valid JSON") —
 *   APPROXIMATE message fidelity by design (SEMANTICS.md; e.name is exact,
 *   e.message is ours), pinned by the runtime C tests.
 * - scr_dyn_check_fail is the shared failure path of the compiler-emitted
 *   dynCheck builders: a TypeError instance carrying "expected <want> at
 *   <path>, got <kind>", thrown through the exception cell.
 *   scriptc-specific — JS `as` never checks anything (the headline
 *   divergence in SEMANTICS.md).
 * - ScrJsonBuf backs the compiler-emitted type-directed stringify
 *   serializers (and the error messages here).
 */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Live dyn-node count for the RC audit lane (-DSCR_RC_AUDIT); same contract
 * as scr_str_live_count in scr_string.c. */
#ifdef SCR_RC_AUDIT
static long scr_live_dyns = 0;
long scr_dyn_live_count(void) { return scr_live_dyns; }
/* The by-KIND split of that same total (scr_closure.c owns the array and
 * prints it): one number for 36997 live dyn values says nothing about
 * what the leaked tree is made of. */
extern long scr_dyn_live_by_kind[];
#endif

static void scr_json_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* -- dyn-object KEY storage ------------------------------------------
 * Every own key of a parsed JSON object is a small malloc'd
 * NUL-terminated buffer hanging off ScrDynEntry.key. That is ONE RAW
 * malloc AND ONE RAW free PER PROPERTY, and on the messaging workload it
 * is the single most FREQUENT allocation the process makes: the alloc
 * lane measured 3,906,000 calls at this site, 50.7% of every
 * malloc/calloc/realloc in the binary, at a mean of 8.85 bytes each. It
 * only became the leader because the size-class pool took two thirds off
 * scr_string.c - this site never went through the pool at all.
 *
 * It fits the pool exactly. Every key is far under SCR_POOL_MAX, and its
 * length is ALREADY STORED beside the pointer (ScrDynEntry.key_len), so
 * give() can name the same class take() was handed without a strlen.
 * Routing it through scr_string.c's scr_str_blocks would be wrong - a
 * pool is only self-consistent if every block in it was sized by one
 * rule - so this is its own pool, exactly like scr_string.c's and
 * scr_cycle.c's.
 *
 * EVERY key allocation in this file MUST go through key_alloc and every
 * key free through key_free. A key malloc'd with the UNROUNDED size and
 * then handed to give() would be smaller than the class it lands in, and
 * the next take() of that class would hand out a short block. The three
 * allocation sites and the four free sites below are the complete set
 * (grep for ScrDynEntry .key); scr_exp_tab's key is a different struct
 * and is left on plain malloc/free.
 *
 * SCR_JSON_KEY_POOL=0 restores the raw malloc/free byte for byte, which
 * is what the ablation control is built with. */
#ifndef SCR_JSON_KEY_POOL
#define SCR_JSON_KEY_POOL 1
#endif

#if SCR_JSON_KEY_POOL
static ScrPool scr_json_key_blocks;

#ifdef SCR_POOLSTAT_ON
__attribute__((constructor)) static void scr_poolstat_reg_jsonkey(void) {
  scr_poolstat_name(&scr_json_key_blocks, "jsonkey");
}
#endif
#endif

static char *scr_json_key_alloc(size_t key_len) {
#if SCR_JSON_KEY_POOL
  size_t want = key_len + 1;
  char *k = (char *)scr_pool_take(&scr_json_key_blocks, want);
  /* scr_pool_bytes, not want: a recycled block is a whole class wide and
     the class is what give() will put it back into. */
  if (!k) k = (char *)malloc(scr_pool_bytes(want));
#else
  char *k = (char *)malloc(key_len + 1);
#endif
  if (!k) scr_json_oom();
  return k;
}

static void scr_json_key_free(char *key, size_t key_len) {
#if SCR_JSON_KEY_POOL
  if (!key) return;
  if (scr_pool_give(&scr_json_key_blocks, key, key_len + 1)) return;
#else
  (void)key_len;
#endif
  free(key);
}

/* ── the OBJ arm's rare members ────────────────────────────────────────
 * proto, cname, hidden and slots are non-NULL on 8.73% of the live OBJ
 * dyn values in zapo (tests/perf/dyncensus, at the cycle heap's peak:
 * proto 2.33%, cname 6.62%, hidden 6.07%, slots 0.00%). Inline they were
 * 32 bytes of the payload union, which is as wide as its widest arm and
 * is therefore paid by EVERY ScrDyn in the program whatever kind it is.
 *
 * The block rides the same size-class pool the keys do, and for the same
 * reason: it is 32 bytes, far under SCR_POOL_MAX, and an object that
 * gains and loses a prototype should not be two malloc calls. Its own
 * pool, not the key pool: a pool is only self-consistent if every block
 * in it was sized by one rule.
 */
const ScrDynObjExt scr_dyn_obj_ext_none = {NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, false};

#if SCR_JSON_KEY_POOL
static ScrPool scr_dyn_ext_blocks;

#ifdef SCR_POOLSTAT_ON
__attribute__((constructor)) static void scr_poolstat_reg_dynext(void) {
  scr_poolstat_name(&scr_dyn_ext_blocks, "dynext");
}
#endif
#endif

ScrDynObjExt *scr_dyn_ext_w(ScrDyn *d) {
  if (d->v.obj.ext != NULL) return d->v.obj.ext;
  ScrDynObjExt *e = NULL;
#if SCR_JSON_KEY_POOL
  e = (ScrDynObjExt *)scr_pool_take(&scr_dyn_ext_blocks, sizeof *e);
#endif
  if (e == NULL) e = (ScrDynObjExt *)malloc(sizeof *e);
  if (e == NULL) scr_json_oom();
  e->proto = NULL;
  e->cname = NULL;
  e->hidden = NULL;
  e->slots = NULL;
  e->err = NULL;
  e->extras = NULL;
  e->syms = NULL;
  e->idx = NULL;
  e->src = NULL;
  e->src_traced = false;
  d->v.obj.ext = e;
  return e;
}

/* The symbol table's teardown. The keys are plain refcounts in BOTH paths; the values are released only by the
 * refcount path (the collector's trace already accounted for them). The release hook was installed by the first
 * store, so a table existing implies it is set. */
#ifdef SCR_SYMTAB
void (*scr_dyn_sym_key_release)(ScrSym *k) = NULL;
ScrStr *(*scr_dyn_sym_key_str)(ScrSym *k) = NULL;
void (*scr_dyn_sym_copy_enum)(ScrDyn *target, const ScrDyn *src) = NULL;
ScrDyn *(*scr_dyn_inst_sym_view)(const ScrDyn *d) = NULL;
bool (*scr_dyn_has_key_full_hook)(const ScrDyn *v, const ScrStr *key) = NULL;
ScrDyn *(*scr_dyn_define_prop_hook)(ScrDyn *target, ScrStr *key, ScrDyn *desc) = NULL;
ScrDyn *(*scr_dyn_sym_row_value)(const ScrDyn *self, const ScrDynSymEnt *row) = NULL;
bool (*scr_dyn_sym_proto_test)(int op, ScrDyn *recv, ScrSym *k) = NULL;
void (*scr_dyn_sym_free_table)(ScrDynSymTab *t, bool release) = NULL;
void (*scr_dyn_sym_trace_table)(const ScrDynSymTab *t, ScrTraceVisit visit, void *ctx) = NULL;
#endif

/* The slow half of scr_dyn_ext_drop, kept out of line so the common "no ext" return stays a leaf with no frame. */
static __attribute__((noinline)) void scr_dyn_ext_drop_block(ScrDynObjExt *e, bool release) {
  /* The COLLECTOR's teardown passes false: markGray has already
   * decremented every traced child, and releasing here would be a double
   * free — the trace/teardown complement scr_runtime.h states for every
   * cycle-headered type. The refcount path passes true. `cname` is a
   * static literal and is owned by nobody in either case. */
  if (release) {
    scr_dyn_release(e->proto);
    scr_dyn_release(e->hidden);
    scr_dyn_release(e->slots);
    if (e->err != NULL) scr_error_release(e->err);
    scr_dyn_release(e->extras);
  }
  /* A traced source was accounted for by the collector's trace; an untraced one is a plain counted reference on both paths. */
  if (e->src != NULL && (release || !e->src_traced)) scr_arr_release(e->src);
#ifdef SCR_SYMTAB
  if (e->syms != NULL) scr_dyn_sym_free_table(e->syms, release);
#endif
  free(e->idx); /* the member index owns no reference: just its block (free(NULL) is the common case) */
#if SCR_JSON_KEY_POOL
  if (scr_pool_give(&scr_dyn_ext_blocks, e, sizeof *e)) return;
#endif
  free(e);
}

void scr_dyn_ext_drop(ScrDyn *d, bool release) {
  ScrDynObjExt *e = d->v.obj.ext;
  if (e == NULL) return;
  d->v.obj.ext = NULL;
  scr_dyn_ext_drop_block(e, release);
}

/* ── named properties on a dyn ARRAY ───────────────────────────────────
 * `exec`'s result is an array carrying `index`, `input` and `groups`, and
 * `a.k = v` on any array creates an own property: both land in the
 * array's ext->extras object (an OBJ dyn, created on first use). Indices
 * and `length` never go there — they live in the item vector. The ext is
 * the same block the OBJ arm keeps, at the same offset. */
ScrDyn *scr_dyn_arr_extras(const ScrDyn *a) {
  return a->kind == SCR_DYN_ARR ? scr_dyn_ext(a)->extras : NULL;
}

void scr_dyn_arr_note_source(ScrDyn *d, ScrArr *v) {
  if (d->kind != SCR_DYN_ARR || v->len == 0) return;
  ScrDynObjExt *e = scr_dyn_ext_w(d);
  if (e->src != NULL) return;
  e->src = scr_arr_retain(v);
  e->src_traced = v->elem_trace != NULL;
}

ScrArr *scr_dyn_arr_source_take(const ScrDyn *d, void *(*elem_retain)(void *), size_t view_off) {
  ScrArr *a = scr_dyn_ext(d)->src;
  if (a == NULL || a->len != d->v.arr.len || a->elem_retain != elem_retain || a->flags != 0 || scr_dyn_arr_is_frozen(d)) return NULL;
  for (size_t i = 0; i < a->len; i++) {
    const char *e = (const char *)(uintptr_t)a->data[i];
    if (e == NULL || *(ScrDyn *const *)(const void *)(e + view_off) != d->v.arr.items[i]) return NULL;
  }
  return scr_arr_retain(a);
}

/* +1 on a hit; NULL when the array has no such named property. */
ScrDyn *scr_dyn_arr_key_get(const ScrDyn *d, const ScrStr *k) {
  ScrDyn *x = scr_dyn_arr_extras(d);
  if (x == NULL) return NULL;
  ScrDyn *v = scr_dyn_obj_get(x, k->data, k->len);
  return v != NULL ? scr_dyn_retain(v) : NULL;
}

/* `"k" in arr` for a literal name that is neither `length` nor an index. */
bool scr_dyn_arr_has_extra(const ScrDyn *a, const char *key, size_t key_len) {
  const ScrDyn *x = scr_dyn_arr_extras(a);
  return x != NULL && scr_dyn_obj_get(x, key, key_len) != NULL;
}

/* Creates or overwrites an own enumerable named property (value MOVED). */
void scr_dyn_arr_extra_set(ScrDyn *a, const char *key, size_t key_len, ScrDyn *value) {
  ScrDynObjExt *e = scr_dyn_ext_w(a);
  if (e->extras == NULL) e->extras = scr_dyn_new_obj();
  scr_dyn_obj_set(e->extras, key, key_len, value);
}

/* ── output buffer ─────────────────────────────────────────────────────
 * The buffer IS a growing ScrStr allocation (data points at its data[]),
 * so scr_jb_finish hands the bytes over without a copy. A size hint
 * remembers the last finished capacity: a stringify loop allocates once
 * per document instead of doubling its way up every round.
 */

/* The ScrStr block behind a non-empty buffer. */
#define SCR_JB_STR(b) ((ScrStr *)((char *)(b)->data - offsetof(ScrStr, data)))

static size_t scr_jb_hint = 64;

void scr_jb_init(ScrJsonBuf *b) {
  b->data = NULL;
  b->len = 0;
  b->cap = 0;
  b->seen = NULL;
  b->seen_len = 0;
  b->seen_cap = 0;
}

static void scr_jb_grow(ScrJsonBuf *b, size_t need) {
  if (b->len + need <= b->cap) return;
  if (!b->data) { /* first allocation: len == 0 */
    size_t cap = scr_jb_hint >= need ? scr_jb_hint : need;
    ScrStr *s = scr_str_alloc_raw(0, cap);
    b->data = s->data;
    b->cap = s->cap; /* a reused spare block may be larger */
    return;
  }
  size_t cap = b->cap;
  /* The doubling had no ceiling. With a 32-bit ScrStr::cap it needs one, and
   * the fence belongs HERE rather than in scr_str_regrow: the builder's own
   * len/cap are size_t, so it would otherwise walk past the representable
   * range and hand regrow a number that had already wrapped. */
  while (cap < b->len + need) {
    if (cap > SCR_STR_MAX_LEN / 2) { cap = SCR_STR_MAX_LEN; break; }
    cap *= 2;
  }
  scr_str_size_check(b->len + need);
  ScrStr *s = scr_str_regrow(SCR_JB_STR(b), cap);
  b->data = s->data;
  b->cap = cap;
}

/* Abandon a buffer (parser error paths). */
static void scr_jb_dispose(ScrJsonBuf *b) {
  if (b->data) scr_str_release(SCR_JB_STR(b));
  free(b->seen);
  scr_jb_init(b);
}

void scr_jb_putc(ScrJsonBuf *b, char c) {
  scr_jb_grow(b, 1);
  b->data[b->len++] = c;
}

void scr_jb_write(ScrJsonBuf *b, const char *s, size_t n) {
  scr_jb_grow(b, n);
  memcpy(b->data + b->len, s, n);
  b->len += n;
}

void scr_jb_puts(ScrJsonBuf *b, const char *s) { scr_jb_write(b, s, strlen(s)); }

void scr_jb_put_f64(ScrJsonBuf *b, double v) {
  /* JSON.stringify number rules: non-finite → null, -0 → "0" (String(-0)
   * is "0" too, so scr_f64_to_str would agree — the zero test just makes
   * the rule explicit), else shortest-roundtrip digits. */
  if (!isfinite(v)) {
    scr_jb_puts(b, "null");
    return;
  }
  if (v == 0) {
    scr_jb_putc(b, '0');
    return;
  }
  char buf[32];
  size_t n = scr_f64_to_str(v, buf);
  scr_jb_write(b, buf, n);
}

void scr_jb_put_json_str(ScrJsonBuf *b, const ScrStr *s) {
  /* An absent array slot (undefined) serializes as null. */
  if (scr_str_is_absent(s)) { scr_jb_puts(b, "null"); return; }
#ifdef SCR_ARRCEN_ON
  scr_arrcen_note(SCR_ARRCEN_JSONSTR, (long long)s->len);
#endif
  scr_jb_putc(b, '"');
  /* Bulk-copy runs of unescaped bytes (UTF-8 passes through verbatim,
   * like JS); escapes interrupt the run. */
  size_t i = 0, run = 0;
  while (i + run < s->len) {
    unsigned char c = (unsigned char)s->data[i + run];
    if (c != '"' && c != '\\' && c >= 0x20) {
      run++;
      continue;
    }
    scr_jb_write(b, s->data + i, run);
    switch (c) {
    case '"': scr_jb_puts(b, "\\\""); break;
    case '\\': scr_jb_puts(b, "\\\\"); break;
    case '\n': scr_jb_puts(b, "\\n"); break;
    case '\r': scr_jb_puts(b, "\\r"); break;
    case '\t': scr_jb_puts(b, "\\t"); break;
    case '\b': scr_jb_puts(b, "\\b"); break;
    case '\f': scr_jb_puts(b, "\\f"); break;
    default: {
      char esc[8];
      snprintf(esc, sizeof esc, "\\u%04x", c);
      scr_jb_puts(b, esc);
    }
    }
    i += run + 1;
    run = 0;
  }
  scr_jb_write(b, s->data + i, run);
  scr_jb_putc(b, '"');
}

ScrStr *scr_jb_finish(ScrJsonBuf *b) {
  free(b->seen);
  b->seen = NULL;
  b->seen_len = 0;
  b->seen_cap = 0;
  if (!b->data) return scr_str_new("", 0);
  ScrStr *s = SCR_JB_STR(b);
  s->len = (uint32_t)b->len;
  s->data[b->len] = '\0';
  /* Remember the size class for the next buffer (bounded so one giant
   * document cannot pin big allocations forever). */
  if (s->cap > scr_jb_hint) scr_jb_hint = s->cap < (1 << 16) ? s->cap : (1 << 16);
  scr_jb_init(b);
  /* The block was sized by the hint (up to 64 KiB) or by doubling, not by the text: a short result would keep the whole block for as long as
   * it lives. Hand back an exact string when more than half the capacity is slack; the big block goes to the spare slot, where the next
   * builder takes it, so a stream of short documents still reuses one block. */
  if (s->cap >= 128 && (size_t)s->cap > (size_t)s->len * 2) {
    ScrStr *t = scr_str_new(s->data, s->len);
    scr_str_release(s);
    return t;
  }
  return s;
}

/* ── circular-structure detection ──────────────────────────────────────
 * RECURSIVE record types permit runtime reference cycles; JSON.stringify
 * of a cyclic value throws V8's exact TypeError. The compiler-emitted
 * walkers over cycle-CAPABLE containers (records whose shape carries a
 * collector header, arrays of them, tuple shapes alike) bracket their
 * bodies with enter/leave and stamp the current member edge before each
 * cycle-capable member write; everything acyclic pays nothing. Detection
 * is STACK membership (a DAG serializes the shared subtree twice, exactly
 * like Node — only a path back to an ancestor is circular).
 *
 * The message mirrors V8's ConstructCircularStructureErrorMessage byte
 * for byte: the starting object (where the repeat lands), one line per
 * hop from it to the top of the stack ("property 'x' -> object with
 * constructor 'Y'" / "index N -> ..."), the middle elided as "..." when
 * there are more than three hops (first two + last one shown), and the
 * closing edge. Constructor names are 'Object'/'Array' for the JSON-safe
 * containers, and the instance's own `constructor.name` for a boxed class
 * instance (scr_jb_enter_named). */
typedef struct ScrJsonSeenEnt {
  const void *ptr;
  bool is_array;
  const char *cname;      /* a class instance's constructor name (NULL: Object/Array by is_array) */
  const char *prop;       /* static property edge (emitted C literal) */
  const ScrStr *prop_str; /* overflow-key edge (borrowed for the write) */
  size_t index;           /* array/tuple index edge */
} ScrJsonSeenEnt;

static void scr_jb_put_edge(ScrJsonBuf *m, const ScrJsonSeenEnt *e) {
  if (e->prop || e->prop_str) {
    scr_jb_puts(m, "property '");
    if (e->prop) scr_jb_puts(m, e->prop);
    else scr_jb_write(m, e->prop_str->data, e->prop_str->len);
    scr_jb_putc(m, '\'');
    return;
  }
  scr_jb_puts(m, "index ");
  scr_jb_put_f64(m, (double)e->index);
}

static void scr_jb_put_ctor(ScrJsonBuf *m, bool is_array, const char *cname) {
  if (cname != NULL) {
    scr_jb_puts(m, "object with constructor '");
    scr_jb_puts(m, cname);
    scr_jb_puts(m, "'");
    return;
  }
  scr_jb_puts(m, is_array ? "object with constructor 'Array'" : "object with constructor 'Object'");
}

static bool scr_jb_enter_impl(ScrJsonBuf *b, const void *v, bool is_array, const char *cname);
bool scr_jb_enter(ScrJsonBuf *b, const void *v, bool is_array) { return scr_jb_enter_impl(b, v, is_array, NULL); }
bool scr_jb_enter_named(ScrJsonBuf *b, const void *v, const char *cname) { return scr_jb_enter_impl(b, v, false, cname); }

static bool scr_jb_enter_impl(ScrJsonBuf *b, const void *v, bool is_array, const char *cname) {
  for (size_t i = 0; i < b->seen_len; i++) {
    if (b->seen[i].ptr != v) continue;
    ScrJsonBuf m;
    scr_jb_init(&m);
    scr_jb_puts(&m, "Converting circular structure to JSON\n    --> starting at ");
    scr_jb_put_ctor(&m, b->seen[i].is_array, b->seen[i].cname);
    const size_t n = b->seen_len;
    const size_t hops = n - 1 - i; /* intermediate lines (j = i+1 .. n-1) */
    for (size_t j = i + 1; j < n; j++) {
      if (hops > 3 && j - (i + 1) == 2) {
        scr_jb_puts(&m, "\n    |     ...");
        j = n - 2; /* the loop increment lands on the LAST hop */
        continue;
      }
      scr_jb_puts(&m, "\n    |     ");
      scr_jb_put_edge(&m, &b->seen[j - 1]);
      scr_jb_puts(&m, " -> ");
      scr_jb_put_ctor(&m, b->seen[j].is_array, b->seen[j].cname);
    }
    scr_jb_puts(&m, "\n    --- ");
    scr_jb_put_edge(&m, &b->seen[n - 1]);
    scr_jb_puts(&m, " closes the circle");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&m));
    return false;
  }
  if (b->seen_len == b->seen_cap) {
    size_t cap = b->seen_cap ? b->seen_cap * 2 : 8;
    ScrJsonSeenEnt *grown = realloc(b->seen, cap * sizeof *grown);
    if (!grown) scr_json_oom();
    b->seen = grown;
    b->seen_cap = cap;
  }
  ScrJsonSeenEnt *e = &b->seen[b->seen_len++];
  e->ptr = v;
  e->is_array = is_array;
  e->cname = cname;
  e->prop = NULL;
  e->prop_str = NULL;
  e->index = 0;
  return true;
}

void scr_jb_leave(ScrJsonBuf *b) {
  if (b->seen_len > 0) b->seen_len--;
}

void scr_jb_edge_prop(ScrJsonBuf *b, const char *name) {
  ScrJsonSeenEnt *e = &b->seen[b->seen_len - 1];
  e->prop = name;
  e->prop_str = NULL;
}

void scr_jb_edge_key(ScrJsonBuf *b, const ScrStr *key) {
  ScrJsonSeenEnt *e = &b->seen[b->seen_len - 1];
  e->prop = NULL;
  e->prop_str = key;
}

void scr_jb_edge_idx(ScrJsonBuf *b, size_t i) {
  ScrJsonSeenEnt *e = &b->seen[b->seen_len - 1];
  e->prop = NULL;
  e->prop_str = NULL;
  e->index = i;
}

/* ── circular guard for the typed→dyn converters (sc_td_*) ────────────
 * A recursive-typed value crossing into a checked-dynamic slot DEEP-
 * COPIES into the checked-dynamic tree; a cyclic value has no finite copy. Node never
 * copies (an unknown-typed binding shares the reference), so there is no
 * Node-exact error to throw — the conversion TRAPS loudly instead
 * (SEMANTICS.md documents the divergence). The emitted converters over
 * cycle-capable containers bracket their walks with enter/leave; the
 * stack is global (conversions never interleave). */
static const void **g_td_seen;
static size_t g_td_nseen;
static size_t g_td_cap;

void scr_dyn_from_enter(const void *v) {
  for (size_t i = 0; i < g_td_nseen; i++) {
    if (g_td_seen[i] == v) {
      scr_trap("scriptc: cannot convert a circular structure into a checked-dynamic value "
               "(unknown-typed slots deep-copy; break the cycle first)\n");
    }
  }
  if (g_td_nseen == g_td_cap) {
    g_td_cap = g_td_cap ? g_td_cap * 2 : 8;
    const void **grown = realloc(g_td_seen, g_td_cap * sizeof *grown);
    if (!grown) scr_json_oom();
    g_td_seen = grown;
  }
  g_td_seen[g_td_nseen++] = v;
}

void scr_dyn_from_leave(void) {
  if (g_td_nseen > 0) g_td_nseen--;
}

/* ── dyn lifecycle ─────────────────────────────────────────────────────
 * Parse/release churn (a JSON round-trip loop allocates and frees every
 * node each iteration) runs on freelists instead of calloc/free: one list
 * per shape so arr/obj nodes keep their items/entries buffer across
 * reuse — a loop re-parsing the same document shape stops calling malloc
 * altogether. The freelist link overlays v.arr.len (first union word), so
 * a recycled arr/obj node's buffer and capacity survive intact. Disabled
 * in the audit lane so ASan sees real frees and the live count stays a
 * strict alloc/free balance.
 */
/* A node is allocated at the size its KIND needs, not at sizeof(ScrDyn): the header (rc, kind, flags) is 16 bytes and the payload union is as
 * wide as its widest arm (the array, object, map and proxy arms, 24), but a number, string, bool or bytes box uses 8 of those, a handle or class instance 16, and an
 * array, object, map or proxy 24. The size is therefore a function of the kind, fixed at alloc, and a node never changes kind, so the free
 * lists are split by size class and a recycled node is always the size its new kind wants. Nothing may read a payload arm wider than the
 * node's kind owns: every reader of v.* tests `kind` first, and the audit lane (malloc per node, ASan) is what proves it. */
#define SCR_DYN_ARMS(X) \
  X(SCR_DYN_NULL, 1) X(SCR_DYN_BOOL, 1) X(SCR_DYN_NUM, 8) X(SCR_DYN_STR, 8) X(SCR_DYN_ARR, 24) X(SCR_DYN_OBJ, 24) X(SCR_DYN_UNDEF, 1) \
  X(SCR_DYN_BYTES, 8) X(SCR_DYN_FUNC, 16) X(SCR_DYN_HANDLE, 16) X(SCR_DYN_PROMISE, 8) X(SCR_DYN_JSVAL, 8) X(SCR_DYN_OBJINST, 16) \
  X(SCR_DYN_ARRBUF, 8) X(SCR_DYN_BIG, 8) X(SCR_DYN_MAP, 24) X(SCR_DYN_PROXY, 24)
#define SCR_DYN_ARM_ROW(k, n) [k] = n,
static const uint8_t scr_dyn_arm_bytes[SCR_DYN_KIND_COUNT] = {SCR_DYN_ARMS(SCR_DYN_ARM_ROW)};
_Static_assert(sizeof(((ScrDyn *)0)->v) == 24, "the widest arm is the array/object/map/proxy arm, 24 bytes");
_Static_assert(sizeof(((ScrDyn *)0)->v.fn) == 16, "the function box is a closure and a descriptor pointer");
_Static_assert(sizeof(((ScrDyn *)0)->v.arr) == 24 && sizeof(((ScrDyn *)0)->v.obj) == 24, "arr and obj arms are 24 bytes");
_Static_assert(sizeof(((ScrDyn *)0)->v.map) <= 24 && sizeof(((ScrDyn *)0)->v.proxy) <= 24, "map and proxy arms fit 24 bytes");
_Static_assert(sizeof(((ScrDyn *)0)->v.handle) <= 16 && sizeof(((ScrDyn *)0)->v.inst) <= 16, "handle and instance arms fit 16 bytes");
_Static_assert(sizeof(((ScrDyn *)0)->v.num) == 8 && sizeof(((ScrDyn *)0)->v.str) == 8 && sizeof(((ScrDyn *)0)->v.bytes) == 8 &&
                   sizeof(((ScrDyn *)0)->v.promise) == 8 && sizeof(((ScrDyn *)0)->v.big) == 8,
               "the scalar arms are one word");
/* The arm's size in 8-byte words (1 to 4) and the free list a kind recycles on (0..3 by arm words, 4 arr, 5 obj), both fixed by the kind. */
#define SCR_DYN_WORDS_ROW(k, n) [k] = ((n) + 7) / 8,
static const uint8_t scr_dyn_arm_words[SCR_DYN_KIND_COUNT] = {SCR_DYN_ARMS(SCR_DYN_WORDS_ROW)};
static inline size_t scr_dyn_node_bytes(ScrDynKind k) { return offsetof(ScrDyn, v) + (size_t)scr_dyn_arm_words[k] * 8u; }

#ifndef SCR_RC_AUDIT
/* arr and obj keep their own lists (they preserve the items/entries buffer); every other kind recycles by ARM size: 8, 16 (function box, handle, instance), 24 (map, proxy). */
static ScrDyn *scr_dyn_free_lists[6];
#define SCR_DYN_FL_ROW(k, n) [k] = ((n) + 7) / 8 - 1,
static const uint8_t scr_dyn_fl_idx[SCR_DYN_KIND_COUNT] = {SCR_DYN_ARMS(SCR_DYN_FL_ROW) [SCR_DYN_ARR] = 4, [SCR_DYN_OBJ] = 5};
static inline ScrDyn **scr_dyn_free_list(ScrDynKind k) { return &scr_dyn_free_lists[scr_dyn_fl_idx[k]]; }
static size_t scr_dyn_free_count;
#define SCR_DYN_FREE_MAX 8192
/* THE POST-COLLECTION TRIM. Park and reuse (and the allocation hit path) are unchanged: a parked ARR/OBJ node keeps its buffer, and a churn loop recycles it for free.
 * But the node is recycled by whatever container comes next, so after a burst (1,000 queued queries each holding a 751-slot params vector, 1,000 per-command 92-slot option
 * tables) settles, the parked nodes come back under three-element arrays and two-member objects still holding the big buffer (mysql bench census: 6.77 MB and 8.3 MB).
 * scr_collect_cycles calls this once its sweep has finished (never while it is walking): every parked array buffer past SCR_DYN_TRIM_ARR slots and every table past
 * SCR_DYN_TRIM_OBJ entries is freed and the node stays parked EMPTY. A collection is already paced and already walks the live graph, so seams that do not collect pay nothing;
 * the walk is bounded by the free-list length (at most SCR_DYN_FREE_MAX nodes). */
#ifndef SCR_DYN_TRIM_ARR
#define SCR_DYN_TRIM_ARR 64
#endif
/* A BIG buffer is not parked with its node (user-approved tradeoff, 2026-11-15): an array buffer past SCR_DYN_PARKFREE_ARR slots or an object table past SCR_DYN_PARKFREE_OBJ
 * entries is freed at park time and the node parks EMPTY. A parked big buffer is otherwise inherited by whatever small container is allocated next (the mysql bench's 751-slot params
 * vectors and 92-slot option tables), and whether the post-collection trim frees it before that reuse decides a 10 MB peak RSS gap run to run. Smaller buffers keep the reuse. */
#ifndef SCR_DYN_PARKFREE_ARR
#define SCR_DYN_PARKFREE_ARR 64
#endif
#ifndef SCR_DYN_PARKFREE_OBJ
#define SCR_DYN_PARKFREE_OBJ 16
#endif
#ifndef SCR_DYN_TRIM_OBJ
#define SCR_DYN_TRIM_OBJ 32
#endif
static size_t scr_dyn_trim_seen = (size_t)-1;
static void scr_dyn_idle_trim(void) {
  /* An unchanged parked count since the last walk means no burst has settled: skip. (A pop and a park that cancel can hide a big buffer for a collection or two; the
   * count moves again on the next settle.) The walk itself costs about 5 Ir per parked node. */
  if (scr_dyn_free_count == scr_dyn_trim_seen) return;
  scr_dyn_trim_seen = scr_dyn_free_count;
  for (ScrDyn *d = scr_dyn_free_lists[4]; d != NULL; d = (ScrDyn *)(size_t)d->rc)
    if (d->v.arr.cap > SCR_DYN_TRIM_ARR) { free(d->v.arr.items); d->v.arr.items = NULL; d->v.arr.cap = 0; }
  for (ScrDyn *d = scr_dyn_free_lists[5]; d != NULL; d = (ScrDyn *)(size_t)d->rc)
    if (d->v.obj.cap > SCR_DYN_TRIM_OBJ) { free(d->v.obj.entries); d->v.obj.entries = NULL; d->v.obj.cap = 0; }
}
__attribute__((constructor)) static void scr_dyn_idle_trim_reg(void) { scr_cyc_idle_trim_hook = scr_dyn_idle_trim; }

/* THE IDLE DRAIN. The free lists above and the two pools keep what a burst freed, and a few live neighbours of each block then hold its page: a server that
 * has gone quiet after traffic keeps megabytes of dead nodes resident (zapo: 15 MB of the 40 it held). The loop calls this once it has run nothing for the
 * trim window, just before the trim that returns the pages. Everything past SCR_DRAIN_KEEP blocks per list and size class is freed: parked nodes with their
 * buffers, object side records, member keys. Nothing changes while the program is busy, and the next burst allocates again what was freed.
 * A timer that wakes an idle program opens another quiet period with next to nothing new parked, so it works once per amount parked, not once per wake: only
 * when what the lists hold (the pools' bytes plus 128 per parked node) has grown SCR_DRAIN_MIN over what the last drain left.
 * The lists are unsynchronised and belong to the loop's thread, which is the one that runs this; pool workers never create or release a value.
 * glibc only: it is the one place the idle trim runs by default, and elsewhere this would be dead code in every program. */
#if defined(__GLIBC__)
#ifndef SCR_DRAIN_KEEP
#define SCR_DRAIN_KEEP 64
#endif
#ifndef SCR_DRAIN_MIN
#define SCR_DRAIN_MIN 262144u
#endif
#if SCR_JSON_KEY_POOL
static void scr_pool_drain(ScrPool *p) {
  for (int c = 0; c < SCR_POOL_CLASSES; c++) {
    void *b = p->head[c], *last = NULL;
    for (int k = 0; b != NULL && k < SCR_DRAIN_KEEP; k++) { last = b; __builtin_memcpy(&b, b, sizeof b); }
    if (b == NULL) continue;
    __builtin_memset(last, 0, sizeof(void *));
    while (b != NULL) {
      void *next;
      __builtin_memcpy(&next, b, sizeof next);
      free(b);
#if SCR_POOL_BUDGET
      p->bytes -= (size_t)(c + 1) * SCR_POOL_GRAIN;
#else
      p->n[c]--;
#endif
      b = next;
    }
  }
}
#endif

static size_t scr_dyn_idle_held(void) {
  size_t held = scr_dyn_free_count * 128;
#if SCR_JSON_KEY_POOL && SCR_POOL_BUDGET
  held += scr_dyn_ext_blocks.bytes + scr_json_key_blocks.bytes;
#endif
  return held;
}

static bool scr_dyn_idle_drain(void) {
  static size_t left;
  if (scr_dyn_idle_held() < left + SCR_DRAIN_MIN) return false;
  for (size_t i = 0; i < sizeof scr_dyn_free_lists / sizeof scr_dyn_free_lists[0]; i++) {
    ScrDyn *d = scr_dyn_free_lists[i], *last = NULL;
    for (int k = 0; d != NULL && k < SCR_DRAIN_KEEP; k++) { last = d; d = (ScrDyn *)(size_t)d->rc; }
    if (d == NULL) continue;
    last->rc = 0;
    while (d != NULL) {
      ScrDyn *next = (ScrDyn *)(size_t)d->rc;
      if (d->kind == SCR_DYN_ARR) free(d->v.arr.items);
      else if (d->kind == SCR_DYN_OBJ) free(d->v.obj.entries);
      scr_cyc_free(d);
      scr_dyn_free_count--;
      d = next;
    }
  }
#if SCR_JSON_KEY_POOL
  scr_pool_drain(&scr_dyn_ext_blocks);
  scr_pool_drain(&scr_json_key_blocks);
#endif
  left = scr_dyn_idle_held();
  return true;
}
__attribute__((constructor)) static void scr_dyn_idle_drain_reg(void) { scr_idle_drain_hook = scr_dyn_idle_drain; }
#endif
#endif

/* ── ScrDyn is a cycle-collector node ─────────────────────────────────
 * Every reference edge OUT of a dyn value used to be invisible to the
 * collector, because the node had no cycle header: `scr_runtime.h`'s
 * SCR_DYN_FUNC arm called that a "documented divergence — a cycle THROUGH
 * a dyn-boxed function is merely never collected". It is not merely
 * never collected. A dyn tree is how every JS-shaped object graph in a
 * compiled program is represented — prototype chains, accessor
 * descriptor tables, and any `unknown`-typed field — so one back-link
 * through a dyn object pins the whole graph reachable from it, and
 * protobufjs's reflection tree (whose entries all carry a `parent`
 * back-link) pinned 8020 closures and 36990 dyn values in zapo.
 *
 * The header costs sizeof(ScrCycHdr) per dyn value and buys the edges
 * below. What is TRACED is exactly the set of children that are
 * themselves guaranteed to carry a header: other ScrDyns (array
 * elements, object member values, the [[Prototype]] link, the
 * non-enumerable/accessor table) and the ScrClosure a FUNC dyn boxes.
 * Immortal children (the interned `undefined`, interned closure
 * literals) have no header at all and the collector's own child filter
 * skips them on `rc == SIZE_MAX` before it touches one.
 *
 * What is deliberately NOT traced, and why each is released by the
 * teardown below instead:
 *   inst.o    a boxed CLASS INSTANCE. Whether a shape carries a header is
 *             the emitter's per-shape grading (traceAdapterC): 1377 of
 *             zapo's 2120 shapes are graded acyclic and are plain
 *             calloc'd, so visiting one would make the collector read and
 *             write 32 bytes BEFORE the allocation. There is no runtime
 *             test that distinguishes the two.
 *   promise   headered, but its release runs through an INSTALLED ops
 *             pointer so this always-linked core never references the
 *             gated fiber unit; tracing the edge without owning its
 *             release would split one edge's accounting across two units.
 *   str/bytes/handle/jsval/big   no header by construction.
 * An incomplete trace is the SAFE direction: a ring through an untraced
 * edge is uncollectable (what the whole tree was before this change),
 * whereas a traced edge the teardown also releases is a double free. */
static void scr_dyn_trace(void *o, ScrTraceVisit visit, void *ctx);
static size_t dyn_origin_ntraced;
static void dyn_origin_trace(ScrDyn *d, ScrTraceVisit visit, void *ctx);
static void dyn_origin_forget_x(ScrDyn *d, bool from_collector);
static void scr_dyn_gcfree(void *o);
/* The ghost weight (scr_runtime.h SCR_PROPS_GHOST) of a property table that is being torn down: one out-of-line copy for the release and the
 * collector's teardown, so neither carries the loop. */
static __attribute__((noinline, cold)) void scr_props_ghost_drop(const ScrDyn *d) {
  size_t ghosts = 0;
  for (size_t i = 0; i < d->v.obj.len; i++) ghosts += d->v.obj.entries[i].plain_prop;
  SCR_PROPS_GHOST_SUB(ghosts);
}

#ifdef SCR_DYNCEN_ON
/* tests/perf/dyncensus. The -include'd half cannot see ScrDyn (it is read
 * before scr_runtime.h); this is the half that can, and it is where the
 * two hooks below are defined. Absent the -include the symbol is undefined
 * and this file compiles byte-identically. */
#include "scr_dyn_census_walk.h"
#endif

/* The dyn half of the throw unwrap (scr_runtime.h's ScrThrowDynHook).
 *
 * A caught error that crosses into `unknown` and is thrown again -- the
 * everyday `function rethrow(e: unknown): never { throw e }`, and the shape
 * a non-inline `.catch(h)` handler takes -- used to land in the exception
 * cell's REF arm carrying a dyn.  Every question the next catch body asked
 * then answered from the erased arm: `e instanceof Error` was FALSE and
 * `String(e)` was "[object Object]", where Node answers true and "Error: x".
 * Silent, and reachable on any revision: writing the rethrow inline as
 * `.catch((e) => rethrow(e))` emits the identical bytes.
 *
 * Unwrapping at the THROW rather than at the catch-side questions is what
 * makes it safe.  The narrowed EXTRACTION reads `payload` as an ScrError, so
 * a cell that answers `instanceof Error` while still carrying a dyn is a
 * type confusion -- measured, a segfault, not a wrong answer.  One arm
 * decides for every question.  Identity survives: reading the OBJ arm back
 * as a dyn goes through scr_dyn_from_error, whose cache returns the SAME
 * node this dyn is.
 *
 * Only the runtime's own encodings unwrap.  A user object built over
 * Error.prototype has no ScrError behind it, and a composite dyn has no
 * scalar arm, so both keep the REF arm exactly as before. */
/* String(e) for a caught REF payload that is a dyn null/undefined; NULL for everything else (the caller's historical text). */
static ScrStr *scr_caught_dyn_ref_string(const ScrCaught *c) {
  if (c->retain_fn != scr_dyn_retain_v) return NULL;
  const ScrDyn *d = (const ScrDyn *)c->payload;
  if (d->kind == SCR_DYN_NULL) return scr_str_new("null", 4);
  if (d->kind == SCR_DYN_UNDEF) return scr_str_new("undefined", 9);
  return NULL;
}

void scr_throw_dyn(ScrDyn *v) {
  ScrError *behind = scr_errdyn_err_of(v); /* +1 or NULL */
  if (behind != NULL) {
    scr_dyn_release(v); /* the reference this call took ownership of */
    /* scr_throw_obj takes the +1 the lookup returned. */
    scr_throw_obj(behind, scr_error_retain_v, scr_error_release_v, NULL);
    return;
  }
  /* The SCALAR arms of the same round trip: the caught->dyn adapter maps
   * SCR_EXC_{F64,BOOL,STR} into the matching dyn kinds, and this maps them
   * back, so the cell holds the arm it started in.  Without it a rethrown
   * STRING stringified as "[object Object]". */
  const ScrDyn *d = v;
  if (d->kind == SCR_DYN_STR) {
    ScrStr *s = scr_str_retain(d->v.str);
    scr_dyn_release(v);
    scr_throw_str(s); /* the retained +1 moves in */
    return;
  }
  if (d->kind == SCR_DYN_NUM) {
    const double n = d->v.num;
    scr_dyn_release(v);
    scr_throw_f64(n);
    return;
  }
  if (d->kind == SCR_DYN_BOOL) {
    const bool b = d->v.b;
    scr_dyn_release(v);
    scr_throw_bool(b);
    return;
  }
  /* A class instance of a HIERARCHY class (an Error subclass, a user class
   * with a base) keeps its identity in the OBJ arm, so catch-side instanceof
   * answers exactly as for a statically thrown instance. */
  if (d->kind == SCR_DYN_OBJINST && d->v.inst.cls->vt) {
    const ScrDynClass *cls = d->v.inst.cls;
    void *o = cls->retain(d->v.inst.o); /* +1 for the throw */
    scr_dyn_release(v);
    scr_throw_obj(o, cls->retain, cls->release, NULL);
    return;
  }
  /* Every other dyn kind keeps the historical REF arm, byte for byte. */
  scr_caught_ref_str_hook = scr_caught_dyn_ref_string;
  scr_throw_ref(v, scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
}

/* The fresh-node arm of scr_dyn_alloc, out of line on purpose. Its per-site kind cache (SCR_CYC_ALLOC's function-local static and the one-time scr_cyc_kind_of call)
 * made scr_dyn_alloc big enough that clang stopped inlining it into its callers (measured: +1.67G instructions on the mysql bench, 48M calls at about 34 each,
 * where the inlined copies had folded `kind` to a constant); the recycling arm above stays small and inlinable. */
static __attribute__((noinline)) ScrDyn *scr_dyn_alloc_fresh(ScrDynKind kind) {
  /* The dyn node's kind index is a reserved one (SCR_CYC_KIND_DYN), so the collector can call scr_dyn_trace directly. */
  static uint16_t dyn_ck;
  if (__builtin_expect(dyn_ck == 0, 0)) dyn_ck = scr_cyc_kind_fixed(SCR_CYC_KIND_DYN, &scr_dyn_trace, &scr_dyn_gcfree);
  ScrDyn *fresh = scr_cyc_alloc_k(scr_dyn_node_bytes(kind), dyn_ck);
  fresh->rc = 1;
  fresh->kind = kind;
#ifdef SCR_DYNCEN_ON
  scr_dyncen_note_alloc(fresh);
#endif
#ifdef SCR_RC_AUDIT
  scr_live_dyns++;
  scr_dyn_live_by_kind[kind]++;
#endif
  return fresh;
}
static ScrDyn *scr_dyn_alloc(ScrDynKind kind) {
#ifndef SCR_RC_AUDIT
  ScrDyn **list = scr_dyn_free_list(kind);
  ScrDyn *d = *list;
  if (d) {
#ifdef SCR_CYCEN_ON
    /* tests/perf/cycensus/scr_cyc_census.h. The link lives in `rc` now,
     * so nothing in the payload union is consumed and this read is
     * order-independent. */
    scr_cycen_note_unpark(scr_cyc_hdr(d),
                          kind == SCR_DYN_ARR
                              ? (long long)(d->v.arr.cap * sizeof(ScrDyn *))
                          : kind == SCR_DYN_OBJ
                              ? (long long)(d->v.obj.cap * sizeof(ScrDynEntry))
                              : 0);
#endif
    *list = (ScrDyn *)(size_t)d->rc; /* freelist link, see the release end */
    scr_dyn_free_count--;
    /* A recycled node re-enters the graph BLACK. Its `buffered` flag was
     * already cleared by scr_cyc_on_dead on the way out, but its color is
     * whatever the last life left (PURPLE for anything that was ever a
     * candidate), and markRoots keys on exactly that. */
    scr_cyc_mark_live(d);
    d->rc = 1;
    d->kind = kind;
    d->buffer = false;
    d->null_proto = false;
    /* A recycled node must not inherit the previous life's boundary mark,
     * or an unrelated fresh value would refuse its own writes. */
    d->static_copy = false;
    d->module_ns = false;
    if (kind == SCR_DYN_ARR) {
      d->v.arr.len = 0; /* cap/items preserved from the node's last life */
      d->v.arr.ext = NULL; /* release already dropped it; belt and braces */
    } else if (kind == SCR_DYN_OBJ) {
      d->v.obj.len = 0; /* cap/entries preserved */
      d->v.obj.ext = NULL; /* release already dropped it; belt and braces */
    } else {
      /* Zero the arm this kind owns, word by word (a variable-length memset is a call). */
      uint64_t *w = (uint64_t *)(void *)&d->v;
      switch (scr_dyn_arm_words[kind]) {
        case 4: w[3] = 0; /* fall through */
        case 3: w[2] = 0; /* fall through */
        case 2: w[1] = 0; /* fall through */
        default: w[0] = 0;
      }
    }
#ifdef SCR_DYNCEN_ON
    scr_dyncen_note_alloc(d); /* the RECYCLED path: a node re-entering the
                               * live population is an allocation to any
                               * lane that counts what the program holds */
#endif
    return d;
  }
#endif
  return scr_dyn_alloc_fresh(kind);
}

#ifdef SCR_SMALLINT_LAB
/* LAB ONLY (never defined in a shipped build): 0 no sharing, 1 shared at the stores, 2 shared at every creation; chosen by SCR_SMALLINT_MODE. */
static int scr_smallint_mode_v = -1;
static __attribute__((noinline)) int scr_smallint_mode_init(void) {
  const char *e = getenv("SCR_SMALLINT_MODE");
  return scr_smallint_mode_v = e != NULL ? atoi(e) : 1;
}
static inline int scr_smallint_lab_mode(void) { return scr_smallint_mode_v >= 0 ? scr_smallint_mode_v : scr_smallint_mode_init(); }
#endif
ScrDyn *scr_dyn_keep_v(ScrDyn *d) { return scr_dyn_keep(d); }

static void scr_dyn_handle_release(void *h, ScrDynHandleTag tag);
/* The Proxy operations live in the gated prototype-dispatch unit
 * (scr_dyn_invoke.c) and install their table when the first proxy is made, so
 * a program with no Proxy never links them; a PROXY-kind node only exists after
 * that, which is why the arms below may call through the table unchecked. */
const ScrDynProxyOps *scr_dyn_proxy_ops_ptr = NULL;
#define SCR_PX (scr_dyn_proxy_ops_ptr)

ScrDyn *scr_dyn_alloc_proxy(void) { return scr_dyn_alloc(SCR_DYN_PROXY); }

/* The traced children: every one is a ScrDyn or a ScrClosure, so every one
 * carries a header (or is immortal, which the visit filter skips). */
/* A handle that is itself a collector node (a request handed to a program's
 * own agent, a socket: what the program stores on it may hold it back). */
static bool scr_dyn_handle_is_cyc(const ScrDyn *d) { return d->v.handle.cyc; }

static void scr_dyn_trace(void *o, ScrTraceVisit visit, void *ctx) {
  ScrDyn *d = (ScrDyn *)o;
  switch (d->kind) {
  case SCR_DYN_HANDLE:
    if (scr_dyn_handle_is_cyc(d)) visit(d->v.handle.ptr, ctx);
    break;
  case SCR_DYN_ARR:
    for (size_t i = 0; i < d->v.arr.len; i++) visit(d->v.arr.items[i], ctx);
    /* the named-property table of an exec result / expando'd array */
    visit(scr_dyn_ext(d)->extras, ctx);
    if (scr_dyn_ext(d)->src_traced) visit(scr_dyn_ext(d)->src, ctx);
    if (d->static_copy && dyn_origin_ntraced != 0) dyn_origin_trace(d, visit, ctx);
#ifdef SCR_SYMTAB
    if (scr_dyn_ext(d)->syms != NULL) scr_dyn_sym_trace_table(scr_dyn_ext(d)->syms, visit, ctx);
#endif
    break;
  case SCR_DYN_OBJ:
    for (size_t i = 0; i < d->v.obj.len; i++)
      if (!d->v.obj.entries[i].value_borrowed) visit(d->v.obj.entries[i].value, ctx);
    /* The [[Prototype]] link and the non-enumerable/ACCESSOR table. The
     * table is where a getter/setter pair lives (an OBJ dyn of ARR dyn
     * entries holding two FUNC dyns), which is the edge that makes an
     * accessor descriptor collectible at all. Both are NULL-tolerant. */
    visit(scr_dyn_ext(d)->proto, ctx);
    visit(scr_dyn_ext(d)->hidden, ctx);
    /* scriptc's internal-slot table: an ordinary OBJ dyn holding ordinary
     * dyn values, so a cycle through one collects like any other. */
    visit(scr_dyn_ext(d)->slots, ctx);
    if (__builtin_expect(scr_dyn_ext(d)->err != NULL, 0)) visit(scr_dyn_ext(d)->err, ctx);
    if (d->static_copy && dyn_origin_ntraced != 0) dyn_origin_trace(d, visit, ctx);
#ifdef SCR_SYMTAB
    if (scr_dyn_ext(d)->syms != NULL) scr_dyn_sym_trace_table(scr_dyn_ext(d)->syms, visit, ctx);
#endif
    break;
  case SCR_DYN_FUNC:
    visit(scr_dyn_fn_clo(d), ctx);
    break;
  case SCR_DYN_PROXY:
    visit(d->v.proxy.target, ctx);
    visit(d->v.proxy.handler, ctx);
    break;
  case SCR_DYN_OBJINST:
    /* A COLLECTOR-OWNED instance (its class is scr_cyc_alloc'd, cls->cyc) is a
     * cycle node: without this edge a cycle through it (instance -> field or
     * property -> dyn -> instance) is invisible and leaks under the RC audit.
     * A calloc'd instance has no cycle header, so it is never visited. */
    if (d->v.inst.cls->cyc) visit(d->v.inst.o, ctx);
    break;
  default:
    break; /* scalars, strings, bytes, handles, promises, jsvals, bigints:
            * nothing traced (see scr_dyn_alloc) */
  }
}

void scr_dyn_trace_v(void *o, ScrTraceVisit visit, void *ctx) {
  scr_dyn_trace(o, visit, ctx);
}

/* Teardown for the collector: releases exactly the complement of the trace
 * — never an array element, an object member value, a proto link, the
 * hidden table, the INTERNAL-SLOT table or a FUNC's closure, all of which
 * the collector has already accounted for. Buffers and malloc'd keys are this function's, because
 * they are not references at all. */
static void scr_dyn_gcfree(void *o) {
  ScrDyn *d = (ScrDyn *)o;
#ifdef SCR_DYNCEN_ON
  scr_dyncen_note_dead(d); /* the collector's exit from the live set; the
                            * fields are still intact at this point */
#endif
  /* A boundary copy the COLLECTOR reclaimed drops its origin HERE, because
   * this is a second teardown reaching the same two kinds by a different
   * road: scr_dyn_release's switch never runs for a node trial deletion
   * takes. Without this the origin's reference is leaked outright (the RC
   * audit reports it) and the table keeps an entry keyed on an address the
   * allocator is about to hand out again. Releasing a refcounted object
   * from inside gcfree is what the OBJINST arm below already does.
   *
   * The ARR arm is spelled in the condition rather than as a `case`: the
   * switch has none, because an array's items are TRACED and there is
   * otherwise nothing for it to do. */
  if (d->static_copy && (d->kind == SCR_DYN_ARR || d->kind == SCR_DYN_OBJ))
    dyn_origin_forget_x(d, true);
  /* An array's named-property table: the collector has accounted for the
   * extras object (the trace visits it), so the block frees without
   * releasing it — the OBJ arm's own rule, below. */
  if (d->kind == SCR_DYN_ARR) scr_dyn_ext_drop(d, false);
  switch (d->kind) {
  case SCR_DYN_STR:
    scr_str_release(d->v.str);
    break;
  case SCR_DYN_BYTES:
  case SCR_DYN_ARRBUF:
    scr_bytes_release(d->v.bytes);
    break;
  case SCR_DYN_OBJ:
    /* keys only — the values are traced. A STATIC key is a literal in
     * this image and was never allocated, so there is nothing to hand
     * back — and handing one to the pool would put a .rdata address on a
     * freelist that the next take() returns as writable memory. */
    if (__builtin_expect(SCR_DYN_IS_PROPS_TABLE(d), 0)) scr_props_ghost_drop(d);
    for (size_t i = 0; i < d->v.obj.len; i++)
      if (!d->v.obj.entries[i].key_static)
        scr_json_key_free(d->v.obj.entries[i].key, d->v.obj.entries[i].key_len);
    /* …and the ext BLOCK, whose three dyn children the trace has already
     * accounted for. Releasing them here would be a double free; leaving
     * the block would leak 32 bytes per object that had one. */
    scr_dyn_ext_drop(d, false);
    break;
  case SCR_DYN_HANDLE:
    if (!scr_dyn_handle_is_cyc(d)) scr_dyn_handle_release(d->v.handle.ptr, d->v.handle.tag);
    break;
  case SCR_DYN_PROMISE:
    scr_dyn_promise_release_fn(d->v.promise);
    break;
  case SCR_DYN_JSVAL:
    scr_dyn_jsval_ops()->release(d->v.jsval.cell);
    break;
  case SCR_DYN_BIG:
    scr_dyn_big_ops()->release(d->v.big);
    break;
  case SCR_DYN_OBJINST:
    /* A traced (collector-owned) instance is accounted for by the trace, so
     * the collector frees it itself; releasing it here would double-free it.
     * A calloc'd instance is not traced and is released as before. */
    if (!d->v.inst.cls->cyc) d->v.inst.cls->release(d->v.inst.o);
    break;
  case SCR_DYN_MAP:
    /* Owned, and NOT traced — the dyn→map edge is invisible to the
     * collector (the OBJINST stance and its reason), so the map must be
     * released here rather than left to the trace. `tkey` is a static
     * literal and owns nothing. */
    scr_map_release(d->v.map.m);
    break;
  default:
    break; /* ARR items and FUNC clo are traced; scalars own nothing */
  }
#ifdef SCR_RC_AUDIT
  scr_live_dyns--;
  scr_dyn_live_by_kind[d->kind]--;
#endif
  if (d->kind == SCR_DYN_ARR) free(d->v.arr.items);
  else if (d->kind == SCR_DYN_OBJ) free(d->v.obj.entries);
  scr_cyc_free(d);
}

/* The whole teardown of a dead dyn, any kind; scr_dyn_release_final below is its scalar fast path. */
static __attribute__((noinline)) void scr_dyn_release_final_full(ScrDyn *d) {
  if (SCR_CYC_BUFFERED(scr_cyc_hdr(d))) scr_cyc_on_dead(d); /* drop any candidate-buffer entry before teardown (the test is inline: most dyn nodes were never buffered) */
  /* THE WEAK-KEY DEATH HOOK, AND THE ROUTE scr_cyc_free CANNOT SEE.
   *
   * A dyn ARR or OBJ built in dyn-land has no second representation, so a
   * WeakMap over `object` keys it on the BOX (scr_dyn_strict_eq's default
   * arm: the box IS the JS value for these two kinds). Every other admitted
   * weak key reaches a free, and scr_cyc_free's hook covers every
   * cycle-headered one — but a ScrDyn usually does not reach scr_cyc_free
   * at all. It is PARKED on the freelist below with its buffer intact, and
   * scr_dyn_alloc hands the SAME ADDRESS straight back out, up to
   * SCR_DYN_FREE_MAX deep. Left to scr_cyc_free the entry would survive the
   * park and the next node at that address would read the dead key's value:
   * the wrong answer the head of scr_weak.c exists to prevent, not a leak.
   *
   * So the hook goes HERE, above both of this function's exits (the park
   * and the scr_cyc_free tail), and the collector's route keeps the one it
   * already had — scr_dyn_gcfree ends at scr_cyc_free.
   *
   * THE STAMP IS CLEARED, and that half is required rather than tidy.
   * scr_cyc_stamp rewrites `blk` wholesale at every scr_cyc_alloc, which is
   * what makes a recycled cycle block arrive clean; the ScrDyn freelist
   * BYPASSES that call, so a parked node would carry its mark into its next
   * life and make an unrelated value walk the registry on its own free.
   * Never a wrong answer (the walk finds nothing), but nothing here may
   * rely on a mark outliving its object, and clearing it is one AND.
   *
   * The cost to a program with no WeakMap is one test of a byte
   * scr_cyc_on_dead has just loaded: `blk`'s top bit, which only
   * scr_cyc_weak_mark ever sets and which no key can carry before
   * scr_weak_new has installed the hook. */
  {
    ScrCycHdr *wh = scr_cyc_hdr(d);
    if ((wh->blk & SCR_CYC_WEAKKEY) != 0) {
      wh->blk = (uint8_t)(wh->blk & (uint8_t)~SCR_CYC_WEAKKEY);
      if (scr_weak_died_hook != NULL) scr_weak_died_hook(d);
    }
  }
#ifdef SCR_DYNCEN_ON
  scr_dyncen_note_dead(d); /* the refcount's exit from the live set. It runs
                            * whether the node is then PARKED on a freelist
                            * or handed to scr_cyc_free: a parked node is
                            * resident but the program no longer holds it,
                            * and that distinction is the whole point of a
                            * lane above scr_json.c rather than below it. */
#endif
  switch (d->kind) {
  case SCR_DYN_STR:
    scr_str_release(d->v.str);
    break;
  case SCR_DYN_BYTES:
  case SCR_DYN_ARRBUF: /* one representation, so one release */
    scr_bytes_release(d->v.bytes);
    break;
  case SCR_DYN_ARR:
    /* A boundary copy drops the object it was made from. Behind
     * `static_copy` because that bit is already loaded here and is false
     * for every dyn value a program that never crosses one produces —
     * the table is not even allocated then. */
    if (d->static_copy) scr_dyn_origin_forget(d);
    for (size_t i = 0; i < d->v.arr.len; i++) scr_dyn_release(d->v.arr.items[i]);
    /* the named-property table, if any (an exec result's index/input/groups) */
    scr_dyn_ext_drop(d, true);
    break;
  case SCR_DYN_OBJ:
    if (d->static_copy) scr_dyn_origin_forget(d);
    if (__builtin_expect(SCR_DYN_IS_PROPS_TABLE(d), 0)) scr_props_ghost_drop(d); /* a property table: its plain entries stop counting the rows they never had */
    for (size_t i = 0; i < d->v.obj.len; i++) {
      if (!d->v.obj.entries[i].key_static)
        scr_json_key_free(d->v.obj.entries[i].key, d->v.obj.entries[i].key_len);
      if (!d->v.obj.entries[i].value_borrowed) scr_dyn_release(d->v.obj.entries[i].value);
    }
    /* The [[Prototype]] link, the NON-ENUMERABLE table and the slot
     * table are owned; the constructor NAME is a static literal. The
     * whole ext goes because the node may be recycled below with its
     * entries buffer intact — a recycled node must not inherit the chain
     * (or the getters) of its previous life. */
    scr_dyn_ext_drop(d, true);
    break;
  case SCR_DYN_FUNC:
    if (((ScrClosure *)d)->isdyn) { /* an embedded closure: the one object, the one teardown (its own header is dropped again there, harmlessly) */
      scr_closure_free_dead((ScrClosure *)d);
      return;
    }
    scr_closure_release(scr_dyn_fn_clo(d)); /* sig/name are static literals */
    break;
  case SCR_DYN_HANDLE:
    scr_dyn_handle_release(d->v.handle.ptr, d->v.handle.tag);
    break;
  case SCR_DYN_PROMISE:
    /* Installed by scr_dyn_alloc_promise (the gated boxes are the only
     * constructors) — a promise-free link (the runtime unit tests bind
     * scr_json.c without the fiber machinery) never references it. */
    scr_dyn_promise_release_fn(d->v.promise);
    break;
  case SCR_DYN_JSVAL:
    /* Installed by scr_dyn_alloc_jsval (the gated constructor is the
     * only producer) — same story as the promise arm. */
    scr_dyn_jsval_ops()->release(d->v.jsval.cell);
    break;
  case SCR_DYN_BIG:
    /* Installed by scr_dyn_from_big (the gated constructor is the only
     * producer) — the jsval arm's story, and the reason this core can
     * hold digits it cannot link against. */
    scr_dyn_big_ops()->release(d->v.big);
    break;
  case SCR_DYN_OBJINST:
    /* The strong reference the box took at construction, given back
     * through the class's own `_v` release — which for a hierarchy class
     * dispatches on the instance's vtable, so a base-typed box still
     * tears down the derived object. */
    d->v.inst.cls->release(d->v.inst.o);
    break;
  case SCR_DYN_MAP:
    /* The strong reference the box took at construction. scr_map.c is in
     * the same always-linked core as this file, so unlike the three arms
     * above there is no installed-ops indirection to go through. */
    scr_map_release(d->v.map.m);
    break;
  case SCR_DYN_PROXY:
    scr_dyn_release(d->v.proxy.target);
    scr_dyn_release(d->v.proxy.handler);
    break;
  default:
    break; /* null/bool/num have no children */
  }
#ifdef SCR_RC_AUDIT
  scr_live_dyns--;
  scr_dyn_live_by_kind[d->kind]--;
#endif
#ifndef SCR_RC_AUDIT
  if (scr_dyn_free_count < SCR_DYN_FREE_MAX) {
    ScrDyn **list = scr_dyn_free_list(d->kind);
#ifdef SCR_CYCEN_ON
    /* The node is NOT freed at any level from here: it and its
     * items/entries buffer stay resident until the freelist is full. */
    scr_cycen_note_park(scr_cyc_hdr(d),
                        d->kind == SCR_DYN_ARR
                            ? (long long)(d->v.arr.cap * sizeof(ScrDyn *))
                        : d->kind == SCR_DYN_OBJ
                            ? (long long)(d->v.obj.cap * sizeof(ScrDynEntry))
                            : 0);
#endif
    /* THE LINK LIVES IN `rc`, NOT IN THE PAYLOAD UNION. It used to
     * overlay v.arr.len, which was the union's whole first word while len
     * was a size_t; len and cap are uint32 now, so the same store would
     * eat `cap` and a recycled node would come back holding a live
     * buffer and a capacity read out of the top half of a pointer. `rc`
     * is eight bytes, means nothing for a node nobody references, and is
     * set back to 1 by scr_dyn_alloc on the way out. Nothing walks a
     * parked node: scr_cyc_on_dead has already dropped its candidate
     * buffer entry and every edge it owned has been released. */
    if (d->kind == SCR_DYN_ARR && d->v.arr.cap > SCR_DYN_PARKFREE_ARR) { free(d->v.arr.items); d->v.arr.items = NULL; d->v.arr.cap = 0; }
    else if (d->kind == SCR_DYN_OBJ && d->v.obj.cap > SCR_DYN_PARKFREE_OBJ) { free(d->v.obj.entries); d->v.obj.entries = NULL; d->v.obj.cap = 0; }
    d->rc = (size_t)(void *)*list; /* a small buffer and its capacity survive intact */
    *list = d;
    scr_dyn_free_count++;
    return;
  }
#endif
  if (d->kind == SCR_DYN_ARR) free(d->v.arr.items);
  else if (d->kind == SCR_DYN_OBJ) free(d->v.obj.entries);
  scr_cyc_free(d);
}
/* The teardown of a dyn whose count just reached zero. Out of line and cold so scr_dyn_release below is a leaf the compiler need not give
 * a register-saving prologue: a decrement that does not free (about 4 releases in 5 on the mysql arm) is a handful of instructions.
 *
 * The dead node that is a number, bool, null or undefined (about 9 in 10 on the mysql arm) owns nothing, is never a candidate root and is never a WeakMap key, so its teardown is the park on the freelist and nothing
 * else. That case is its own function with no call on its path, hence no register-saving prologue; any other node, a full freelist, and the
 * instrumented builds (which must see every death) take scr_dyn_release_final_full, which is the whole teardown in one piece. */
static __attribute__((noinline)) void scr_dyn_release_final(ScrDyn *d) {
#if !defined(SCR_RC_AUDIT) && !defined(SCR_DYNCEN_ON) && !defined(SCR_CYCEN_ON)
  if (__builtin_expect(!SCR_CYC_BUFFERED(scr_cyc_hdr(d)) && (scr_cyc_hdr(d)->blk & SCR_CYC_WEAKKEY) == 0 &&
                           ((((1u << SCR_DYN_NULL) | (1u << SCR_DYN_BOOL) | (1u << SCR_DYN_NUM) | (1u << SCR_DYN_UNDEF)) >> (unsigned)d->kind) & 1u) != 0 &&
                           scr_dyn_free_count < SCR_DYN_FREE_MAX, 1)) {
    ScrDyn **list = scr_dyn_free_list(d->kind);
    d->rc = (size_t)(void *)*list; /* the link lives in `rc`, as in the park below */
    *list = d;
    scr_dyn_free_count++;
    return;
  }
#endif
  scr_dyn_release_final_full(d);
}

/* noinline: the body is small enough that the compiler would copy it into every release site of this unit; one shared leaf keeps the
 * runtime (and every Windows size anchor) where it was. */
ScrBox *scr_cap_from_dyn(ScrDyn *d) {
  scr_cap_dyn_release = &scr_dyn_release_v;
  return (ScrBox *)((uintptr_t)(d != NULL ? scr_dyn_retain(d) : NULL) | SCR_CAP_TAG_DYN);
}

__attribute__((noinline)) void scr_dyn_release(ScrDyn *d) {
  if (!d || d->rc == SIZE_MAX) return; /* NULL: an uninitialized `let` local */
  if (--d->rc != 0) {
    /* Candidate-root buffering is restricted to the three kinds that OWN a
     * traced child. A scalar, string, bytes, handle, promise, jsval,
     * bigint or boxed-instance dyn points at nothing the collector walks,
     * so it can never be a MEMBER of a cycle - only reachable from one,
     * which the visit filter handles without it ever being a root.
     * Buffering them would cost a full graph walk per 256 releases of the
     * hottest allocation in the runtime and could never find anything. */
    _Static_assert(SCR_DYN_PROXY < 32, "the release path tests the kind against a 32-bit mask");
    if ((((1u << SCR_DYN_ARR) | (1u << SCR_DYN_OBJ) | (1u << SCR_DYN_FUNC)) >> (unsigned)d->kind) & 1u) { /* one bit test for the three kinds below, so the scalar kinds leave in two instructions */
      if (d->kind != SCR_DYN_FUNC || !((ScrClosure *)d)->isdyn || scr_closure_may_cycle_x((ScrClosure *)d)) {
        /* An embedded closure is buffered under the SAME predicate its own release and teardown use (scr_closure_may_cycle): the teardown
         * only unbuffers an object that predicate admitted, so a closure buffered here regardless would be freed while still listed. */
        scr_cyc_on_release(d); /* may collect - d is done being touched */
      }
    }
    return;
  }
  scr_dyn_release_final(d);
}


/* scr_dyn_bytes_eq (the fast key compare) is defined in scr_runtime.h beside the per-instance property table lookup that shares it. */
#define SCR_DYN_KEY_EQ(ent, kp, len) ((ent)->key_len == (len) && scr_dyn_bytes_eq((ent)->key, (kp), (len)))

/* ── the member index ──────────────────────────────────────────────────
 *
 * A dyn object's members are an insertion-ordered array that every keyed read walks linearly. That is the right shape for the thousands of
 * small objects a program holds and the wrong one for a dictionary: a 500-member table keyed by jid costs ~250 compares (and, past 16 bytes,
 * a memcmp call each) per lookup, per `in`, and per duplicate check of every store into it (messaging-redis: ~64 M memcmp calls from one
 * walk, ~7% of the run's instructions).
 *
 * From SCR_OBJ_IDX_MIN (32) members up an object carries an open-addressing HASH of positions in its ext (`idx`). The entries array stays the one
 * source of truth for order, ownership and enumeration -- the index is only "which position holds this key" and owns nothing, so no
 * enumeration, release, trace or copy path knows it exists. It is exact by construction:
 *   - a lookup answers the entry the scan would have answered (keys are unique in a table, a hit is verified by the same key compare);
 *   - the one appender (scr_dyn_obj_put_k) inserts the new position, the one remover (scr_dyn_obj_unset) drops the index, and a lookup that
 *     finds `used != len` rebuilds it, so a table edited any other way degrades to a rebuild, never to a wrong answer;
 *   - positions are stored +1 (0 = empty), as 16-bit slots below 65,535 members and 32-bit above.
 * -DSCR_OBJ_NOIDX restores the pure scan (the A/B control); -DSCR_OBJ_PLANT_BUG=3 makes a hit answer the NEXT entry (the planted defect). */
#ifndef SCR_OBJ_IDX_MIN
#define SCR_OBJ_IDX_MIN 32
#endif
typedef struct ScrDynObjIdx {
  uint32_t cap;  /* slots, a power of two >= 1.5 * used */
  uint32_t used; /* positions inserted == the table's len when in step */
  uint32_t wide; /* slots are uint32 (else uint16) */
  uint32_t pad;
  /* slots follow */
} ScrDynObjIdx;

static inline uint32_t scr_dyn_key_hash(const char *k, size_t n) {
  uint64_t h = (uint64_t)n * 0x9E3779B97F4A7C15ull;
  while (n > 8) {
    uint64_t w;
    memcpy(&w, k, 8);
    h = (h ^ w) * 0xff51afd7ed558ccdull;
    h ^= h >> 32;
    k += 8;
    n -= 8;
  }
  uint64_t w = 0;
  if (n >= 4) {
    uint32_t a, b;
    memcpy(&a, k, 4);
    memcpy(&b, k + n - 4, 4);
    w = ((uint64_t)a << 32) | b;
  } else if (n != 0) {
    w = (uint64_t)(uint8_t)k[0] | ((uint64_t)(uint8_t)k[n >> 1] << 8) | ((uint64_t)(uint8_t)k[n - 1] << 16);
  }
  h = (h ^ w) * 0xc4ceb9fe1a85ec53ull;
  return (uint32_t)(h >> 32);
}

static inline uint32_t scr_idx_get(const ScrDynObjIdx *ix, uint32_t i) {
  return ix->wide ? ((const uint32_t *)(ix + 1))[i] : ((const uint16_t *)(ix + 1))[i];
}
static inline void scr_idx_put(ScrDynObjIdx *ix, uint32_t i, uint32_t v) {
  if (ix->wide) ((uint32_t *)(ix + 1))[i] = v;
  else ((uint16_t *)(ix + 1))[i] = (uint16_t)v;
}

/* Insert at the first free slot for `key` (the table has room: used <= 2/3 of cap). */
static inline void scr_idx_insert_at(ScrDynObjIdx *ix, const char *key, size_t key_len, uint32_t pos) {
  const uint32_t mask = ix->cap - 1;
  uint32_t i = scr_dyn_key_hash(key, key_len) & mask;
  while (scr_idx_get(ix, i) != 0) i = (i + 1) & mask;
  scr_idx_put(ix, i, pos + 1);
  ix->used++;
}

/* (Re)build over entries [0, len). Replaces any previous index. */
static __attribute__((noinline)) ScrDynObjIdx *scr_dyn_obj_idx_build(ScrDyn *obj) {
  const uint32_t len = obj->v.obj.len;
  uint32_t cap = 64;
  while (cap < len + len / 2u + 2u) cap <<= 1; /* load <= 2/3: a probe still ends in about two slots, and the block stays near a quarter of the entries */
  const uint32_t wide = len + 1u >= 65535u;
  ScrDynObjIdx *ix = (ScrDynObjIdx *)calloc(1, sizeof *ix + (size_t)cap * (wide ? 4 : 2));
  if (ix == NULL) scr_json_oom();
  ix->cap = cap;
  ix->wide = wide;
  const ScrDynEntry *ents = obj->v.obj.entries;
  for (uint32_t i = 0; i < len; i++) scr_idx_insert_at(ix, ents[i].key, ents[i].key_len, i);
  ScrDynObjExt *x = scr_dyn_ext_w(obj);
  free(x->idx);
  x->idx = ix;
  return ix;
}

/* The index of a table that has one worth having, in step with the entries (built or rebuilt here when it is not). */
static inline ScrDynObjIdx *scr_dyn_obj_idx_of(const ScrDyn *obj) {
  ScrDynObjIdx *ix = obj->v.obj.ext != NULL ? obj->v.obj.ext->idx : NULL;
  if (__builtin_expect(ix == NULL || ix->used != obj->v.obj.len, 0)) ix = scr_dyn_obj_idx_build((ScrDyn *)obj);
  return ix;
}

/* The entry holding `key`, or NULL. Only for a table of >= SCR_OBJ_IDX_MIN members. */
static __attribute__((noinline)) const ScrDynEntry *scr_dyn_obj_idx_find(const ScrDyn *obj, const char *key, size_t key_len) {
  const ScrDynObjIdx *ix = scr_dyn_obj_idx_of(obj);
  const ScrDynEntry *ents = obj->v.obj.entries;
  const uint32_t mask = ix->cap - 1;
  uint32_t i = scr_dyn_key_hash(key, key_len) & mask;
  for (;;) {
    const uint32_t s = scr_idx_get(ix, i);
    if (s == 0) return NULL;
    const ScrDynEntry *e = &ents[s - 1];
    if (SCR_DYN_KEY_EQ(e, key, key_len)) {
#ifdef SCR_OBJ_PLANT_BUG
      if (SCR_OBJ_PLANT_BUG == 3 && s < obj->v.obj.len) return &ents[s];
#endif
      return e;
    }
    i = (i + 1) & mask;
  }
}

/* POSITION HINT for the indexed read. A program reads the same few hundred keys over and over (a method name on a prototype table, a field on a
 * large record), and the objects it reads them from share one layout, so the position where a key sat last time is, measured on the messaging
 * benches, the position it sits at on the next table 99.6% of the time on mysql (84.3M of 88.1M reads of a >= 32-member table; redis 1.0M of 2.4M).
 * The hint is a STARTING POINT only: the entry it names answers only if its key compares equal to the one asked for (and the position is in range), and
 * then it is the entry the index would have found, because a table's keys are unique. Any other case, a stale or colliding or never-set hint, takes the
 * hash index exactly as before and re-points the hint. The table is indexed by the key's ADDRESS (an emitted literal is one immortal address), so a
 * computed key from a fresh buffer just misses. It is read and written on the main thread only (the worker pool never touches a dyn object). */
#define SCR_OBJ_HINT_BITS 12
static uint32_t scr_obj_hint[1u << SCR_OBJ_HINT_BITS];

static __attribute__((noinline)) ScrDyn *scr_dyn_obj_get_big(const ScrDyn *d, const char *key, size_t key_len) {
  const ScrDynEntry *ents = d->v.obj.entries;
  uint32_t *hs = &scr_obj_hint[(size_t)(((uint64_t)(uintptr_t)key * 0x9E3779B97F4A7C15ull) >> (64 - SCR_OBJ_HINT_BITS))];
  const uint32_t p = *hs;
  const ScrDynEntry *e;
#ifdef SCR_OBJ_PLANT_BUG
  if (SCR_OBJ_PLANT_BUG == 9 && p < d->v.obj.len) e = &ents[p]; /* the planted defect: the hint answers without a key compare */
  else
#endif
  if (p < d->v.obj.len && SCR_DYN_KEY_EQ(&ents[p], key, key_len)) {
    e = &ents[p];
  } else {
    e = scr_dyn_obj_idx_find(d, key, key_len);
    if (e == NULL) return NULL;
    *hs = (uint32_t)(e - ents);
  }
  ScrDyn *v = e->value;
  return __builtin_expect(v == scr_dyn_acc_slot(), 0) ? NULL : v;
}

/* The appender's half: the entry at `pos` was just stored. Keeps an existing index in step (growing it when half full); a table that
 * reaches the threshold is indexed by its first lookup, not here, so a bulk fill never pays to hash keys nobody reads. */
static inline void scr_dyn_obj_idx_note_append(ScrDyn *obj, uint32_t pos) {
  ScrDynObjIdx *ix = obj->v.obj.ext != NULL ? obj->v.obj.ext->idx : NULL;
  if (__builtin_expect(ix == NULL, 1)) return;
  if (ix->used != pos || 3u * (ix->used + 1u) > 2u * ix->cap || (!ix->wide && pos + 2u >= 65535u)) {
    ix->used = ~0u; /* out of step or full: the next lookup rebuilds over the new length */
    return;
  }
  const ScrDynEntry *e = &obj->v.obj.entries[pos];
  scr_idx_insert_at(ix, e->key, e->key_len, pos);
}

/* The remover's half: positions shift, so the index goes (the next lookup of a large table rebuilds it). */
static inline void scr_dyn_obj_idx_drop(ScrDyn *obj) {
  ScrDynObjExt *x = obj->v.obj.ext;
  if (x != NULL && x->idx != NULL) {
    free(x->idx);
    x->idx = NULL;
  }
}

static inline __attribute__((always_inline)) ScrDyn *scr_dyn_obj_get_own(const ScrDyn *d, const char *key, size_t key_len) {
  /* A COUNT-DOWN WALK THAT KEEPS ITS COUNTER. With 24-byte entries clang rewrites a counted loop into "advance until the end pointer", whose setup
   * is len * 24 (an lea and a shift) on every call where the 32-byte entry was one shift; this is the hottest loop over dyn objects, so that one
   * instruction per call showed up as +0.75% on a lookup-dominated micro. The empty asm makes the counter a live value the loop must keep, so the
   * test stays dec/jnz and no end pointer is formed. It emits no instruction of its own. */
  const ScrDynEntry *e = d->v.obj.entries;
#ifndef SCR_OBJ_NOIDX
  if (__builtin_expect(d->v.obj.len >= SCR_OBJ_IDX_MIN, 0)) return scr_dyn_obj_get_big(d, key, key_len); /* a tail call: the small walk is untouched */
#endif
  for (size_t n = d->v.obj.len; n != 0; n--, e++) {
    __asm__("" : "+r"(n));
    if (SCR_DYN_KEY_EQ(e, key, key_len)) {
      /* An accessor SLOT is not a member. It sits in this table to hold
       * the property's CREATION POSITION and carries no value at all, so
       * the one honest answer here is the same NULL a missing key gets —
       * which is what makes scr_dyn_obj_resolve fall through to the
       * descriptor in `hidden`, and with it [[Get]], [[Set]], [[Delete]]
       * and `in`, unchanged. Every builtin that reads an option out of a
       * bag through this function then behaves exactly as it did when an
       * accessor could only be non-enumerable: it sees no option. */
      ScrDyn *v = e->value; /* a branch, not a select: the select kept the result in a callee-saved register and cost a move on every hit */
      if (__builtin_expect(v == scr_dyn_acc_slot(), 0)) return NULL;
      return v;
    }
  }
  return NULL;
}

ScrDyn *scr_dyn_obj_get(const ScrDyn *d, const char *key, size_t key_len) { return scr_dyn_obj_get_own(d, key, key_len); }

int scr_dyn_member_strict_eq(const ScrDyn *x, const ScrDyn *o, const char *key, size_t key_len, uint32_t *at) {
  /* The receivers scr_dyn_obj_key_get answers from the plain walk, and no other (an intrinsic prototype, a wrapper, a decoder). */
  if (o == NULL || o->kind != SCR_DYN_OBJ || o->rc == SIZE_MAX) return -1;
  const ScrDynObjExt *ext = o->v.obj.ext;
  if (ext != NULL && (ext->slots != NULL || ext->cname != NULL)) return -1;
  const ScrDynEntry *e = o->v.obj.entries;
  const size_t n = o->v.obj.len;
  size_t i = *at;
  if (__builtin_expect(i >= n || !SCR_DYN_KEY_EQ(&e[i], key, key_len), 0)) {
    for (i = 0; i != n && !SCR_DYN_KEY_EQ(&e[i], key, key_len); i++) {}
    if (i == n) return -1;
    *at = (uint32_t)i;
  }
  const ScrDyn *v = e[i].value;
  if (v == scr_dyn_acc_slot()) return -1;
  if (v->kind == SCR_DYN_NUM) return x->kind == SCR_DYN_NUM && x->v.num == v->v.num;
  if (v->kind == SCR_DYN_STR || v->kind == SCR_DYN_BOOL) return scr_dyn_strict_eq(x, v);
  return -1;
}

/* The rest of JS's [[Get]]: the caller has already missed on `d`'s OWN
 * members, so continue up the [[Prototype]] links. BORROWED, or NULL when
 * the chain runs out.
 *
 * The step limit is not a policy, it is a liveness guarantee: nothing in
 * the compiled surface can build a cyclic chain today (only `new` sets a
 * link, and it links to a prototype object that cannot be an instance of
 * itself), but a lookup is not the place to discover that assumption
 * broke — a bounded walk answers "absent" where an unbounded one hangs. */
#define SCR_PROTO_MAX_DEPTH 1000
/* The hidden-entry readers, defined with the table they belong to (the
 * NON-ENUMERABLE OWN PROPERTIES section below). */
static bool scr_hid_is_data(const ScrDyn *q);
static ScrDyn *scr_hid_value(const ScrDyn *q);

/* An OWN property whose value can be handed back BORROWED — the member
 * table, then the hidden table's DATA entries. This is what the
 * coercion protocols (toString / valueOf / Symbol.toPrimitive) can ask
 * for: they cannot run a getter, because they hold no exception path
 * for one. The full [[Get]] is scr_dyn_obj_key_get. */
ScrDyn *scr_dyn_obj_own_data(const ScrDyn *d, const char *key, size_t key_len) {
  if (d->kind != SCR_DYN_OBJ) return NULL;
  ScrDyn *m = scr_dyn_obj_get(d, key, key_len);
  if (m != NULL) return m;
  if (scr_dyn_ext(d)->hidden == NULL) return NULL;
  ScrDyn *ent = scr_dyn_obj_get(scr_dyn_ext(d)->hidden, key, key_len);
  return (ent != NULL && scr_hid_is_data(ent)) ? scr_hid_value(ent) : NULL;
}

ScrDyn *scr_dyn_proto_get(const ScrDyn *d, const char *key, size_t key_len) {
  if (d->kind != SCR_DYN_OBJ) return NULL;
  const ScrDyn *p = scr_dyn_ext(d)->proto;
  for (size_t steps = 0; p != NULL && steps < SCR_PROTO_MAX_DEPTH; steps++) {
    if (p->kind != SCR_DYN_OBJ) return NULL;
    ScrDyn *m = scr_dyn_obj_get(p, key, key_len);
    if (m != NULL) return m;
    /* A NON-ENUMERABLE data property is a property: `toString` installed
     * by `Object.create(proto, { toString: { value: fn } })` has to be
     * findable by the coercion protocols that ask this, or String(x)
     * would answer "[object Object]" for an object that has a toString.
     * An ACCESSOR is deliberately not answered here — running a getter
     * needs the +1-and-may-throw entry point (scr_dyn_obj_key_get), and
     * this one is borrow-only by contract. Unchanged limitation: an
     * accessor-provided toString/valueOf was invisible to the coercion
     * protocol before this table held data too. */
    if (scr_dyn_ext(p)->hidden != NULL) {
      ScrDyn *ent = scr_dyn_obj_get(scr_dyn_ext(p)->hidden, key, key_len);
      if (ent != NULL && scr_hid_is_data(ent)) return scr_hid_value(ent);
    }
    p = scr_dyn_ext(p)->proto;
  }
  return NULL;
}

/* JS's [[Get]] minus accessors, in one symbol: own DATA, else the
 * prototype chain. The record walkers (dynMatch's predicate and
 * dynCheck's builder, both backends) read a member through exactly this,
 * so an inherited method — `L.prototype.toNumber = ...`, every JS class,
 * protobufjs's Long — is as visible to a checked cast as JS makes it,
 * while `scr_dyn_obj_get` itself is untouched.
 *
 * The header's list of own-only consumers above is a list of GUARANTEES,
 * not of callers, and the difference was worth measuring before widening
 * anything: of the eight it names, only hasOwn/hasOwnProperty
 * (scr_dyn_obj_has_own_prop) and deepStrictEqual (scr_assert.c) actually
 * read through scr_dyn_obj_get. Object.keys/values/entries, the JSON
 * writer, structuredClone and Object.assign iterate `v.obj.entries`
 * directly and are own-only by ITERATION. `delete` (scr_dyn_key_delete)
 * belongs on the list and is not on it. None of the three is reachable
 * from an emitted record walker.
 *
 * Everything this answers, JS's [[Get]] answers too, so it cannot match
 * where JS would not; the one thing it does NOT answer is an
 * ACCESSOR-provided member, exactly as the two halves it composes do not
 * (a matcher returns bool and a builder runs before the record exists —
 * neither holds an exception path for a throwing getter, and running one
 * twice per cast is not what JS does either). */
ScrDyn *scr_dyn_obj_data_get(const ScrDyn *d, const char *key, size_t key_len) {
  ScrDyn *m = scr_dyn_obj_own_data(d, key, key_len);
  if (m != NULL) return m;
  return scr_dyn_proto_get(d, key, key_len);
}

bool scr_dyn_in_mask(const ScrDyn *m, uint32_t mask) {
  if (mask & SCR_PLAIN_ANY) return true;
  uint32_t kind = m->kind == SCR_DYN_UNDEF  ? SCR_PLAIN_UNDEF
                  : m->kind == SCR_DYN_NULL ? SCR_PLAIN_NULL
                  : m->kind == SCR_DYN_BOOL ? SCR_PLAIN_BOOL
                  : m->kind == SCR_DYN_NUM  ? SCR_PLAIN_NUM
                  : m->kind == SCR_DYN_STR  ? SCR_PLAIN_STR
                  : m->kind == SCR_DYN_FUNC ? SCR_PLAIN_FUNC
                                            : 0;
  return (mask & kind) != 0;
}

/* The closure behind a function value is the one the caller's IR names (scr_dyn_fn_clo, scr_json.c below). */
static inline const ScrClosure *scr_sink_clo(const ScrDyn *d) { return ((const ScrClosure *)d)->isdyn ? (const ScrClosure *)d : d->v.fn.clo; }
bool scr_dyn_is_closure_of(const ScrDyn *d, const void *fn) { return d->kind == SCR_DYN_FUNC && scr_sink_clo(d)->fn == fn; }
ScrClosure *scr_dyn_closure_of(const ScrDyn *d) { return (ScrClosure *)(uintptr_t)scr_sink_clo(d); }

/* What a second body returns when it needs the whole literal: immortal, and no other value is this pointer. */
static ScrDyn scr_sink_bail_value = {.rc = SIZE_MAX, .kind = SCR_DYN_UNDEF};
ScrDyn *scr_dyn_sink_bail(void) { return &scr_sink_bail_value; }
bool scr_dyn_is_sink_bail(const ScrDyn *d) { return d == &scr_sink_bail_value; }

bool scr_dyn_plain_shape(const ScrDyn *d, const ScrPlainMember *members, size_t n) {
  if (d->kind != SCR_DYN_OBJ || d->static_copy || d->v.obj.ext != NULL) return false;
  for (size_t i = 0; i < n; i++) {
    const ScrDyn *m = scr_dyn_obj_own_data(d, members[i].name, members[i].len);
    uint32_t mask = members[i].mask;
    if (m == NULL) {
      if (mask & SCR_PLAIN_ABSENT) continue;
      return false;
    }
    if (mask & SCR_PLAIN_ANY) continue;
    uint32_t kind = m->kind == SCR_DYN_UNDEF  ? SCR_PLAIN_UNDEF
                    : m->kind == SCR_DYN_NULL ? SCR_PLAIN_NULL
                    : m->kind == SCR_DYN_BOOL ? SCR_PLAIN_BOOL
                    : m->kind == SCR_DYN_NUM  ? SCR_PLAIN_NUM
                    : m->kind == SCR_DYN_STR  ? SCR_PLAIN_STR
                    : m->kind == SCR_DYN_FUNC ? SCR_PLAIN_FUNC
                                              : 0;
    if (!(mask & kind)) return false;
  }
  return true;
}

bool scr_dyn_view_lazy(const ScrDyn *d) {
  return d->kind == SCR_DYN_OBJ && !d->static_copy && !d->module_ns && d->v.obj.ext == NULL;
}

/* An object spread into a record whose overflow holds runtime keys: the order marker of one declared name (an interned
 * `__@ord@<name>`), and the whole overflow of one source. */
void scr_dyn_ovf_mark(ScrMap *dst, ScrStr *marker) { scr_map_set_str_ref(dst, marker, scr_dyn_retain(scr_dyn_undefined())); }

void scr_dyn_ovf_spread(ScrMap *dst, const ScrMap *src, const char *skip) {
  scr_map_spread_str(dst, src, skip, scr_dyn_undefined());
}

void scr_dyn_view_fill(ScrMap *m, const ScrDyn *d, const char *const *declared, const uint32_t *lens, size_t n) {
  scr_map_mark_filled(m);
  for (size_t i = 0; i < d->v.obj.len; i++) {
    const ScrDynEntry *e = &d->v.obj.entries[i];
    size_t f = 0;
    while (f < n && !(e->key_len == lens[f] && memcmp(e->key, declared[f], lens[f]) == 0)) f++;
    if (f < n) continue;
    bool skip = false;
    ScrDyn *v = scr_dyn_obj_entry_read((ScrDyn *)d, e, &skip); /* +1; a plain object runs no getter */
    if (skip || v == NULL) continue;
    ScrStr *k = scr_str_new(e->key, e->key_len);
    scr_map_set_str_ref(m, k, v);
    scr_str_release(k);
  }
}

/* caps[0] the function, caps[1] the receiver it was read from. */
static ScrDyn *scr_bound_method_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *fn = scr_box_get_ref(clo->caps[0]);   /* +1 */
  ScrDyn *recv = scr_box_get_ref(clo->caps[1]); /* +1 */
  scr_dyn_this_push_dyn(recv);
  ScrDyn *r = scr_dyn_call(fn, args, argc, "method");
  scr_dyn_this_pop();
  scr_dyn_release(fn);
  scr_dyn_release(recv);
  return r;
}

/* The record BUILDER's read for a member that can hold a function: the
 * same [[Get]]-minus-accessors walk, +1, and an INHERITED callable comes
 * back BOUND to `d`.
 *
 * Binding is what makes reading the prototype worth anything. JS has no
 * materialization step — `x as LongLike` is the identity, so `x.toNumber()`
 * is a method call on the object the method was found through. The record
 * builder DOES materialize: it copies the member into a struct field, and
 * the field is then called with no receiver at all, so `this.high` reads
 * undefined. The link JS keeps implicitly has to be made explicit exactly
 * once, here, at the only point that still knows both halves.
 *
 * OWN function members are deliberately NOT bound: they come back as the
 * very pointer that went in, which is the identity `unbox(box(x)) === x`
 * the func builder's fast path exists to preserve, and an own function
 * property is not a method-dispatch site in the way a prototype entry is
 * (there is no other way to have obtained a prototype method). */
ScrDyn *scr_dyn_obj_member_get(const ScrDyn *d, const char *key, size_t key_len) {
  ScrDyn *own = scr_dyn_obj_own_data(d, key, key_len);
  if (own != NULL) return scr_dyn_retain(own);
  ScrDyn *m = scr_dyn_proto_get(d, key, key_len);
  if (m == NULL) return NULL;
  if (m->kind != SCR_DYN_FUNC) return scr_dyn_retain(m);
  return scr_dyn_bound_method_to(m, d);
}

/* `m` (a function box) bound to `d` as its receiver: the function a method read
 * through [[Get]] hands back. +1. */
ScrDyn *scr_dyn_bound_method_to(const ScrDyn *m, const ScrDyn *d) {
  ScrClosure *clo = scr_closure_new((void *)scr_bound_method_thunk, 2);
  clo->caps[0] = scr_box_new_dyn();
  scr_box_set_ref(clo->caps[0], scr_dyn_retain(m));
  clo->caps[1] = scr_box_new_dyn();
  scr_box_set_ref(clo->caps[1], scr_dyn_retain((ScrDyn *)d));
  /* The signature is deliberately NOT the wrapped function's: a static
   * signature string is a promise about the C CALLING CONVENTION of
   * `clo`, and this closure's is the thunk's. "()" is the same answer
   * every runtime-minted function gives, and it routes every consumer
   * through the adapter path rather than the direct-closure one.
   * SCR_FN_SRC_BOUND with a NULL name is Node's own answer for a bound
   * function's toString. */
  return scr_dyn_new_func_src(clo, scr_bound_method_thunk, scr_dyn_fn_arity_word(m), "()", NULL,
                              SCR_FN_SRC_BOUND);
}

/* True when the chain above `d` reaches a prototype object that a
 * FUNCTION value minted (scr_dyn_fn_prototype) — the one place where
 * Node has a `constructor` member and this runtime deliberately does
 * not carry one as a STORED property. Used to turn that read into a loud
 * fence instead of undefined when the registry below cannot name the
 * function either. */
bool scr_dyn_proto_chain_is_fn_pub(const ScrDyn *d) {
  /* From `d` ITSELF, not from its [[Prototype]]: an escaped prototype
   * object whose function is gone is exactly the receiver this fence
   * exists for, and starting one link up answered it a silent
   * `undefined`. A `cname` is carried by a minted prototype, by an
   * INSTANCE of one, and (since scr_dyn_obj_set_ctor_name) by a
   * CONVERTED BUILTIN RECORD such as fs.Dirent's rows. The third is new,
   * and what it does to this fence was MEASURED rather than reasoned
   * about: no TypeScript spelling found reaches the fence with one.
   * A keyed read on an `unknown` receiver has to name a type first, and
   * both `u as Record<string, unknown>` and `u as { [k: string]: unknown }`
   * dynCheck the value INTO a fresh record, after which no cname is left
   * to see -- `typeof o["constructor"]` answers `undefined` and
   * `"constructor" in o` answers `false` on this side exactly as before
   * (four spellings, v25.9.0 answers `function` and `true` to both).
   *
   * So the sentence this replaces -- "only a minted prototype and an
   * INSTANCE of one carry a `cname`, so no plain literal reaches the
   * fence through this" -- stopped being true of the FIRST clause while
   * staying true of the conclusion. A plain object literal still carries
   * no cname either way. */
  const ScrDyn *p = d;
  for (size_t steps = 0; p != NULL && steps <= SCR_PROTO_MAX_DEPTH; steps++) {
    if (p->kind != SCR_DYN_OBJ) return false;
    if (scr_dyn_ext(p)->cname != NULL) return true;
    p = scr_dyn_ext(p)->proto;
  }
  return false;
}

/* ── the `constructor` back-link, without the cycle ────────────────────
 *
 * Node's `F.prototype.constructor` is F. Storing that as a PROPERTY here
 * is what cannot be done: the prototype object would hold a FUNC box
 * holding the closure holding the property table holding the prototype
 * object — a cycle refcounting could not break and, when this was
 * written, the collector could not see either (ScrDyn carried no trace
 * header then, so the dyn→closure edge was an external root by
 * construction). Two agents refused it on exactly that ground and both
 * were right AT THE TIME. Neither half of that parenthesis is true any
 * more: ScrDyn is a cycle node and scr_dyn_trace visits a FUNC node's
 * closure, so the ring IS collectable today — which is what makes a
 * program that writes the back-link EXPLICITLY (the shadowing own member
 * two paragraphs down) stop leaking. The table stays regardless:
 * computing the answer beats storing a ring even when the ring can be
 * collected, and it is what lets `constructor` read back on a prototype
 * nobody assigned one to.
 *
 * What the read actually needs is smaller than a stored property: the
 * IDENTITY of the closure, plus the five STATIC literals a FUNC box is
 * otherwise made of (thunk, sig, name, src, arity). None of those five
 * is owned by anything, so the only edge in question is the closure
 * pointer — and that one is BORROWED here and made safe by construction
 * rather than by counting:
 *
 *   - the closure OWNS its minted prototype object (ScrClosure's
 *     `implicit_proto`, +1 at mint), so the key of this table cannot be
 *     freed and its address cannot be recycled while the entry lives;
 *   - closure teardown — both the refcount path and the collector's —
 *     erases the entry BEFORE anything else (scr_closure_ctor_unlink),
 *     so the borrowed pointer cannot outlive its closure.
 *
 * The direction that would cycle (prototype → function) is therefore the
 * one direction this table does NOT store. Reading `constructor` MINTS a
 * fresh FUNC box over the closure with an ordinary +1, exactly like every
 * other boundary crossing of a function value — and because a FUNC box's
 * own-property table hangs off the CLOSURE, the box a read answers shares
 * `F.alloc` and every other static with the box the program already had.
 * That is the whole of what `this.constructor.alloc(this.len)` needs.
 *
 * An explicitly assigned `constructor` still shadows all of this: it is
 * an ordinary own member found by the walk long before the read gets
 * here.
 *
 * Open addressing with linear probing over power-of-two buckets. Live
 * entries are one per closure that ever had its `prototype` DEMANDED, so
 * the table is small (protobufjs's bundle: tens); erasure is tombstone-
 * free because it re-inserts the probe run behind the hole. */
typedef struct {
  ScrClosure *clo;    /* BORROWED — see above */
  ScrDynThunk thunk;  /* the remaining five are static literals */
  const char *sig;
  const char *name;
  const char *src;
  uint32_t arity;
  /* `delete F.prototype.constructor` ran. The implicit property is
   * CONFIGURABLE in Node, so the delete succeeds and the object stops
   * having an own `constructor` — Object.hasOwn goes false, the
   * own-names list loses the name, and a later assignment creates an
   * ORDINARY enumerable member (all three flags true) instead of
   * re-filling a non-enumerable slot. The registry ENTRY has to survive
   * it either way: it owns the teardown contract with the closure
   * (scr_dyn_ctor_unlink), and `constructor` stays reachable through the
   * chain in Node too — %Object.prototype% carries one — so `in` keeps
   * answering true. Presence and OWNERSHIP stopped being the same
   * question here, and this flag is the difference. */
  bool ctor_gone;
} ScrCtorDesc;

typedef struct {
  const ScrDyn *proto; /* NULL = empty bucket; owned by scr_closure_proto(clo) */
  ScrCtorDesc d;
} ScrCtorSlot;

static ScrCtorSlot *scr_ctor_tab = NULL;
static size_t scr_ctor_cap = 0;  /* power of two, 0 = unallocated */
static size_t scr_ctor_len = 0;

static size_t scr_ctor_hash(const ScrDyn *p) {
  /* Fibonacci hashing of the pointer: the low bits of a heap address are
   * alignment zeros, so the raw value is a poor bucket index. */
  uint64_t h = (uint64_t)(uintptr_t)p;
  h *= 0x9e3779b97f4a7c15ULL;
  return (size_t)(h >> 32);
}

static void scr_ctor_insert(ScrCtorSlot *tab, size_t cap, const ScrDyn *p, ScrCtorDesc d) {
  size_t i = scr_ctor_hash(p) & (cap - 1);
  while (tab[i].proto != NULL) i = (i + 1) & (cap - 1);
  tab[i].proto = p;
  tab[i].d = d;
}

/* The BUCKET ARRAY itself, at exit. It holds no counted references — the
 * entries are a borrowed closure pointer and five static literals — so
 * this is purely so a sanitized lane sees no stray malloc, and so the
 * library lane (scr_atexit is a session reset there) starts each session
 * with an empty table rather than one indexed by freed addresses. */
static void scr_ctor_teardown(void) {
  free(scr_ctor_tab);
  scr_ctor_tab = NULL;
  scr_ctor_cap = 0;
  scr_ctor_len = 0;
}

static void scr_ctor_grow(void) {
  if (scr_ctor_cap == 0) scr_atexit(scr_ctor_teardown);
  size_t cap = scr_ctor_cap ? scr_ctor_cap * 2 : 16;
  ScrCtorSlot *tab = calloc(cap, sizeof *tab);
  if (!tab) scr_json_oom();
  for (size_t i = 0; i < scr_ctor_cap; i++) {
    if (scr_ctor_tab[i].proto != NULL) {
      scr_ctor_insert(tab, cap, scr_ctor_tab[i].proto, scr_ctor_tab[i].d);
    }
  }
  free(scr_ctor_tab);
  scr_ctor_tab = tab;
  scr_ctor_cap = cap;
}

/* The descriptor registered for this exact prototype OBJECT, or NULL.
 * Identity, never shape — two functions with identical bodies are
 * different constructors, the stance scr_dyn_instance_of already takes. */
static const ScrCtorDesc *scr_ctor_find(const ScrDyn *p) {
  if (scr_ctor_cap == 0) return NULL;
  size_t i = scr_ctor_hash(p) & (scr_ctor_cap - 1);
  for (size_t steps = 0; steps < scr_ctor_cap; steps++) {
    if (scr_ctor_tab[i].proto == NULL) return NULL;
    if (scr_ctor_tab[i].proto == p) return &scr_ctor_tab[i].d;
    i = (i + 1) & (scr_ctor_cap - 1);
  }
  return NULL;
}

/* An object a constructor function built: its [[Prototype]] is the object one of the program's functions minted as `F.prototype`. A literal, a
 * JSON.parse result and a null-prototype object have no such prototype. The record builders take such an object as they take a class instance. */
bool scr_dyn_is_ctor_instance(const ScrDyn *d) {
  if (d->kind != SCR_DYN_OBJ) return false;
  const ScrDyn *p = scr_dyn_ext(d)->proto;
  return p != NULL && scr_ctor_find(p) != NULL;
}

/* The implicit `constructor` was deleted off this prototype. The ENTRY
 * stays — it carries the closure teardown contract — and only the
 * ownership bit moves; scr_dyn_minted_proto_has_ctor is what reads it.
 * A miss is impossible in practice (every caller tested
 * scr_dyn_is_minted_proto first) and is a silent no-op if it happens. */
static void scr_ctor_mark_gone(const ScrDyn *p) {
  if (scr_ctor_cap == 0) return;
  size_t i = scr_ctor_hash(p) & (scr_ctor_cap - 1);
  for (size_t steps = 0; steps < scr_ctor_cap; steps++) {
    if (scr_ctor_tab[i].proto == NULL) return;
    if (scr_ctor_tab[i].proto == p) {
      scr_ctor_tab[i].d.ctor_gone = true;
      return;
    }
    i = (i + 1) & (scr_ctor_cap - 1);
  }
}

static void scr_ctor_erase(const ScrDyn *p) {
  if (scr_ctor_cap == 0) return;
  size_t i = scr_ctor_hash(p) & (scr_ctor_cap - 1);
  for (size_t steps = 0; steps < scr_ctor_cap; steps++) {
    if (scr_ctor_tab[i].proto == NULL) return;
    if (scr_ctor_tab[i].proto == p) break;
    i = (i + 1) & (scr_ctor_cap - 1);
    if (steps + 1 == scr_ctor_cap) return;
  }
  /* Backward-shift deletion: clear the slot, then re-insert the rest of
   * the probe run so no lookup stops short at the hole. */
  scr_ctor_tab[i].proto = NULL;
  scr_ctor_len--;
  size_t j = (i + 1) & (scr_ctor_cap - 1);
  while (scr_ctor_tab[j].proto != NULL) {
    ScrCtorSlot moved = scr_ctor_tab[j];
    scr_ctor_tab[j].proto = NULL;
    scr_ctor_insert(scr_ctor_tab, scr_ctor_cap, moved.proto, moved.d);
    j = (j + 1) & (scr_ctor_cap - 1);
  }
}

/* Closure teardown's half of the contract (scr_runtime.h): erase the
 * entry, then drop the prototype object the closure owned. Installed as
 * scr_closure_ctor_unlink the first time a prototype is minted, and
 * reached only for a closure that has one. */
static void scr_dyn_ctor_unlink(ScrClosure *c, bool release) {
  ScrDyn *proto = (ScrDyn *)scr_closure_proto(c);
  scr_closure_set_proto(c, NULL);
  /* By ADDRESS only — never dereferenced — which is what makes this
   * correct on the collector's path, where `proto` may already have been
   * freed earlier in the same white-set teardown loop. */
  scr_ctor_erase(proto);
  /* The trace/teardown complement: false from the collector's free_fn,
   * which must not release a traced child. */
  if (release) scr_dyn_release(proto);
}

/* The FUNCTION value `d`'s chain names as its `constructor`, or NULL when
 * no prototype on it was minted by one. +1 — a fresh box over the same
 * closure, so `===` against the program's own box answers true
 * (scr_dyn_strict_eq compares FUNC nodes by closure) and the shared
 * own-property table answers its statics.
 *
 * The walk does not stop at the first object carrying a `cname`: an
 * INSTANCE copies that name for util.inspect, so a chain built by
 * `Object.create(new F())` passes through one on the way to the
 * prototype that was actually minted. */
static ScrDyn *scr_dyn_proto_chain_ctor(const ScrDyn *d) {
  if (d->kind != SCR_DYN_OBJ) return NULL;
  /* The receiver ITSELF first. `F.prototype.constructor` names the
   * prototype object directly — the OWN property in Node — and a walk
   * that started one link up answered a silent `undefined` there while
   * answering the same question exactly for every instance below it. */
  const ScrDyn *p = d;
  for (size_t steps = 0; p != NULL && steps <= SCR_PROTO_MAX_DEPTH; steps++) {
    if (p->kind != SCR_DYN_OBJ) return NULL;
    const ScrCtorDesc *c = scr_ctor_find(p);
    if (c != NULL) {
      return scr_dyn_new_func_src(scr_closure_retain(c->clo), c->thunk, c->arity,
                                  c->sig, c->name, c->src);
    }
    p = scr_dyn_ext(p)->proto;
  }
  return NULL;
}

/* Is this object a minted implicit prototype? `constructor` is an OWN
 * property of one in Node, so `in` and Object.hasOwn must say so even
 * though the value is computed rather than stored.
 *
 * PUBLIC (scr_runtime.h) because three surfaces outside this file's
 * property walks need the same answer, and each of them is a place Node
 * treats a minted prototype UNLIKE every other object: the keyed WRITE
 * (its `constructor` is a pre-existing NON-ENUMERABLE own property, so
 * [[Set]] keeps the attribute), the own-names walk (that property is
 * OWN, and it is the first one the object was born with), and
 * util.inspect (whose constructor-name walk requires
 * `value instanceof descriptor.value`, which a prototype object fails
 * against its OWN constructor). */
bool scr_dyn_is_minted_proto(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_OBJ && scr_ctor_find(d) != NULL;
}

/* …and the narrower question: does it still HAVE that own `constructor`?
 * The two split at `delete F.prototype.constructor`, which SUCCEEDS in
 * Node (the property is configurable) and leaves the object with no own
 * `constructor` at all — while `constructor` stays READABLE through the
 * chain, so `in` still answers true, and the registry entry still has a
 * teardown contract with the closure to honour. Ownership is what
 * Object.hasOwn, the own-names list and the attribute-preserving [[Set]]
 * actually ask about; mintedness is what the chain walk and inspect ask
 * about. Using one for the other is how a deleted property came back in
 * a list. */
bool scr_dyn_minted_proto_has_ctor(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJ) return false;
  const ScrCtorDesc *c = scr_ctor_find(d);
  return c != NULL && !c->ctor_gone;
}

/* The `constructor` fence (see scr_dyn_fn_prototype's header): loud,
 * never a silent undefined. Reached only when the registry above could
 * NOT name the function — which today means the minting closure is
 * already gone, so the prototype object outlived the only value that
 * could answer. Throws; callers return NULL after. */
void scr_dyn_proto_ctor_fence(void) {
  static const char msg[] =
      "reading 'constructor' through a function's implicit prototype object is not supported yet"
      " when the function itself is already unreachable (the prototype object carries no OWNED"
      " back-link — that would retain the function, which retains the prototype, a cycle"
      " reference counting cannot break — and the borrowed one was dropped when the last"
      " reference to the function went away; assign it explicitly,"
      " `F.prototype.constructor = F`, and the read answers exactly)";
  scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
}

#ifdef SCR_DYN_PROTO
/* Does the [[Prototype]] chain of `d`, BEFORE the intrinsic sentinels (the immortal String / Number / Boolean prototypes, whose
 * builtin members are the primitive's), carry `name`? (The object's own members are not asked.) */
bool scr_dyn_wrapper_proto_member(const ScrDyn *d, const char *name, size_t n) {
  if (d->kind != SCR_DYN_OBJ) return false;
  const ScrDyn *p = scr_dyn_ext(d)->proto;
  for (int steps = 0; p != NULL && p->kind == SCR_DYN_OBJ && p->rc != SIZE_MAX && steps < 1024; steps++) {
    if (scr_dyn_obj_own_data(p, name, n) != NULL) return true;
    p = scr_dyn_ext(p)->proto;
  }
  return false;
}

/* toString (bit 0) / valueOf (bit 1) defined by the object or its pre-sentinel chain. A plain wrapper with no members at all answers
 * 0 after two loads; one instance is cached against scr_wrap_epoch, which every link install and every toString / valueOf key
 * appearance or removal bumps, so a hot loop over one subclass instance pays one compare per call. */
static unsigned scr_wrap_ts_flags(const ScrDyn *d) {
  const ScrDynObjExt *x = scr_dyn_ext(d);
  if (x->proto == NULL && d->v.obj.len == 0 && x->hidden == NULL) return 0;
#ifdef SCR_WRAP_WATCH
  static const ScrDyn *c_inst;
  static uint32_t c_epoch;
  static unsigned c_flags;
#endif
#ifdef SCR_WRAP_WATCH
  if (d == c_inst && scr_wrap_epoch == c_epoch) return c_flags;
#endif
  unsigned f = 0;
  if (scr_dyn_obj_own_data(d, "toString", 8) != NULL || scr_dyn_wrapper_proto_member(d, "toString", 8)) f |= 1;
  if (scr_dyn_obj_own_data(d, "valueOf", 7) != NULL || scr_dyn_wrapper_proto_member(d, "valueOf", 7)) f |= 2;
#ifdef SCR_WRAP_WATCH
  c_inst = d;
  c_epoch = scr_wrap_epoch;
  c_flags = f;
#endif
  return f;
}

/* Does a wrapper object carry `name` as its own member or on a prototype before the sentinels? */
bool scr_dyn_wrapper_user_member(const ScrDyn *d, const char *name, size_t n) {
  if (d->kind != SCR_DYN_OBJ) return false;
  if (n == 8 && memcmp(name, "toString", 8) == 0) return (scr_wrap_ts_flags(d) & 1) != 0;
  if (n == 7 && memcmp(name, "valueOf", 7) == 0) return (scr_wrap_ts_flags(d) & 2) != 0;
  if (scr_dyn_obj_own_data(d, name, n) != NULL) return true;
  return scr_dyn_wrapper_proto_member(d, name, n);
}
#endif

void scr_dyn_obj_set_proto(ScrDyn *obj, ScrDyn *proto) {
  if (obj->kind != SCR_DYN_OBJ) return;
#ifdef SCR_WRAP_WATCH
  scr_wrap_epoch++;
#endif
  ScrDyn *prev = scr_dyn_ext(obj)->proto;
  /* A NULL proto on an object that has no ext is the common case and must
   * not allocate one to store NULL into. */
  if (proto != NULL) scr_dyn_ext_w(obj)->proto = scr_dyn_retain(proto);
  else if (obj->v.obj.ext != NULL) obj->v.obj.ext->proto = NULL;
  /* An object with a LINK does not have a null [[Prototype]], and the two
   * fields are read by different surfaces: util.inspect prints the prefix
   * off null_proto while [[Get]] walks the link, and deepStrictEqual
   * compares BOTH. Leaving the flag set behind a live chain would answer
   * about neither, so installing a chain retracts it here rather than at
   * every call site. Clearing on a NULL proto would be wrong the other
   * way: Object.setPrototypeOf(o, null) is exactly the null case. */
  obj->null_proto = proto ? false : obj->null_proto;
  scr_dyn_release(prev);
}

/* Public: the compiler-emitted static→dyn converters push through this
 * too. Ownership of the item moves in. */
void scr_dyn_arr_reserve(ScrDyn *arr, size_t n) {
  /* Only an array has an items buffer, and a node is allocated at its kind's size: reading v.arr of any other kind would run past it. */
  if (arr->kind != SCR_DYN_ARR || n <= (size_t)arr->v.arr.cap || n > SCR_DYN_LEN_MAX) return;
  ScrDyn **items = realloc(arr->v.arr.items, n * sizeof *items);
  if (!items) scr_json_oom();
#ifdef SCR_DYNCEN_ON
  scr_dyncen_note_grow(0, (long long)arr->v.arr.cap, (long long)n, (long long)sizeof *items);
#endif
  arr->v.arr.items = items;
  arr->v.arr.cap = (uint32_t)n;
}

void scr_dyn_arr_push_slot(ScrDyn *arr, ScrDyn *item) {
  if (arr->v.arr.len == arr->v.arr.cap) {
    /* `cap` is a uint32 now (the payload union is 32 bytes instead of 56
     * because of it), so the ceiling is ENFORCED here rather than assumed
     * from the measured maximum of 1,024. It rides the allocation guard
     * that is already on this line instead of adding a second abort call
     * site: 2^31 elements is a 17 GB items buffer, so "out of memory" is
     * both the truthful answer and the one that already exists. */
    /* EXACT first allocation, then double -- scr_dyn_obj_put's reason,
     * measured on this table too: 3,722 of the 6,695 live arrays at
     * zapo's peak sat in the cap-4 class holding 4,523 elements, so
     * 69.6% of that class was capacity nothing filled, and the element
     * histogram says why -- 2,920 arrays hold exactly ONE element and
     * 800 hold two. `new Array(n)` still reserves exactly n in one
     * shot (scr_dyn_new_arr_len); this is the doubling push path. */
    size_t cap = arr->v.arr.cap ? (size_t)arr->v.arr.cap * 2
                                : (size_t)SCR_DYN_ARR_FIRST_CAP;
    ScrDyn **items =
        cap > SCR_DYN_LEN_MAX ? NULL : realloc(arr->v.arr.items, cap * sizeof *items);
    if (!items) scr_json_oom();
#ifdef SCR_DYNCEN_ON
    scr_dyncen_note_grow(0, (long long)arr->v.arr.cap, (long long)cap,
                         (long long)sizeof *items);
#endif
    arr->v.arr.items = items;
    arr->v.arr.cap = (uint32_t)cap;
  }
  arr->v.arr.items[arr->v.arr.len++] = item; /* ownership moves in */
}

/* A VALUE push: a hole read out of another slot carries the absent node, and
 * as a value it is undefined. Slot-for-slot copies that must PRESERVE holes
 * use scr_dyn_arr_push_slot. */
void scr_dyn_arr_push(ScrDyn *arr, ScrDyn *item) {
  scr_dyn_arr_push_slot(arr, scr_dyn_is_hole(item) ? scr_dyn_undefined() : item);
}

/* The value-describing prefix of the "... is not iterable" TypeError —
 * "undefined", "object null", "boolean true", "number 5", "bigint 5n",
 * "function", else "object". Node splices the SOURCE TEXT of the
 * expression here, which a compiled tier does not have, so this word is
 * a documented approximation (SEMANTICS.md). It is ONE function because
 * it was two: the spread path and the iterated destructuring path each
 * spelled the table inline, and the two had already drifted (the second
 * ordered its arms differently and rendered the number through a
 * different formatter). Two copies of a kind table is the shape of bug
 * this tier keeps finding — a kind added to one copy and not the other
 * answers two ways for one value. */
static void scr_dyn_iter_kind_word(ScrJsonBuf *b, const ScrDyn *src) {
  switch (src->kind) {
  case SCR_DYN_UNDEF: scr_jb_puts(b, "undefined"); break;
  case SCR_DYN_NULL: scr_jb_puts(b, "object null"); break;
  case SCR_DYN_BOOL: scr_jb_puts(b, src->v.b ? "boolean true" : "boolean false"); break;
  case SCR_DYN_NUM: {
    char buf[32];
    scr_jb_puts(b, "number ");
    size_t n = scr_f64_to_str(src->v.num, buf);
    scr_jb_write(b, buf, n);
    break;
  }
  case SCR_DYN_BIG: {
    /* The inspect form, suffix included — Node describes a primitive by
     * its literal, and 5n is how a bigint spells itself. */
    ScrStr *s = scr_dyn_big_ops()->to_str(src->v.big, 10);
    scr_jb_puts(b, "bigint ");
    scr_jb_write(b, s->data, s->len);
    scr_jb_putc(b, 'n');
    scr_str_release(s);
    break;
  }
  case SCR_DYN_FUNC: scr_jb_puts(b, "function"); break;
  default: scr_jb_puts(b, "object"); break; /* OBJ/HANDLE/PROMISE/... */
  }
}

/* A DataView rides the SAME SCR_DYN_BYTES kind as a Uint8Array (types.ts
 * maps it to bytes<u8> so the view can alias its owner's storage), and
 * the flavor the payload carries is the only discriminator -- the same
 * one scr_dyn_is_u8array reads. It matters to every walk below because a
 * DataView is NOT ITERABLE in JS: `[...new DataView(b)]` throws where
 * `[...new Uint8Array(b)]` yields the bytes. Walking it would answer the
 * bytes at exit 0 where Node throws. */
static bool dyn_bytes_is_dataview(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_BYTES && d->v.bytes != NULL &&
         d->v.bytes->flavor == SCR_BF_DATAVIEW;
}

#define SCR_ITER_KEY "__@iterator@"
#define SCR_ITER_KEY_LEN 12

/* The kinds the iterator PROTOCOL is consulted for: a plain object and a boxed class instance. Everything else with no eager arm
 * keeps its not-iterable answer. */
static bool dyn_handle_iterable(const ScrDyn *d);

static bool dyn_iter_proto_kind(const ScrDyn *d) {
  return d->kind == SCR_DYN_OBJ || d->kind == SCR_DYN_OBJINST || (d->kind == SCR_DYN_HANDLE && dyn_handle_iterable(d));
}

static bool dyn_iter_is_object(const ScrDyn *d) {
  switch (d->kind) {
    case SCR_DYN_NULL: case SCR_DYN_BOOL: case SCR_DYN_NUM: case SCR_DYN_STR: case SCR_DYN_UNDEF: case SCR_DYN_BIG: return false;
    default: return true;
  }
}

/* The own member name the checker gave a Symbol.iterator method of an object (a malloc'd copy), searching the prototype chain, or NULL. */
static char *dyn_iter_obj_key(const ScrDyn *d, const char *prefix, size_t prefix_len, size_t *out_len) {
  for (const ScrDyn *o = d; o != NULL && o->kind == SCR_DYN_OBJ;) {
    for (int pass = 0; pass < 2; pass++) {
      const ScrDyn *tab = o;
      if (pass == 1) {
        tab = scr_dyn_ext(o)->hidden;
        if (tab == NULL || tab->kind != SCR_DYN_OBJ) break;
      }
      for (uint32_t i = 0; i < tab->v.obj.len; i++) {
        const ScrDynEntry *e = &tab->v.obj.entries[i];
        if (e->key_len >= prefix_len && memcmp(e->key, prefix, prefix_len) == 0) {
          char *out = (char *)malloc(e->key_len + 1);
          if (out == NULL) return NULL;
          memcpy(out, e->key, e->key_len);
          out[e->key_len] = '\0';
          *out_len = e->key_len;
          return out;
        }
      }
    }
    o = scr_dyn_ext(o)->proto;
  }
  return NULL;
}

static const ScrDynClassMember *dyn_iter_inst_member(const ScrDyn *d, const char *name) {
  const ScrDynClassMember *m = scr_dyn_objinst_member(d, name, strlen(name));
  return m != NULL && m->call != NULL ? m : NULL;
}

/* d[name] for the two protocol kinds: +1 (undefined when absent), NULL with an exception pending. */
static ScrDyn *dyn_iter_prop(ScrDyn *d, const char *name) {
  const size_t n = strlen(name);
  if (d->kind == SCR_DYN_OBJ) return scr_dyn_obj_key_get(d, name, n);
  if (d->kind == SCR_DYN_OBJINST) {
    const ScrDynClassMember *m = scr_dyn_objinst_member(d, name, n);
    if (m != NULL && m->get != NULL) return m->get(d->v.inst.o);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* iter.<name>() with `this` the iterator. fn: the member's function value when the caller read it already (a plain object's next). *found
 * false when there is nothing callable by that name. +1 result, or NULL (exception pending, or !found). */
static ScrDyn *dyn_iter_call(ScrDyn *iter, ScrDyn *fn, const char *name, bool *found) {
  *found = true;
  if (iter->kind == SCR_DYN_HANDLE && strcmp(name, "next") == 0) {
    const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(iter);
    return ops->invoke(iter->v.handle.ptr, iter, name, NULL, 0, name);
  }
  if (iter->kind == SCR_DYN_OBJINST) {
    const ScrDynClassMember *m = dyn_iter_inst_member(iter, name);
    if (m != NULL) return m->call(iter->v.inst.o, NULL, 0, name);
  }
  if (fn != NULL && fn->kind == SCR_DYN_FUNC) {
    scr_dyn_this_push_dyn(iter);
    ScrDyn *r = scr_dyn_call(fn, NULL, 0, name);
    scr_dyn_this_pop();
    return r;
  }
  *found = false;
  return NULL;
}

static void dyn_iter_throw_fmt(const char *fmt, const ScrDyn *d) {
  ScrStr *s = d != NULL ? scr_dyn_to_string(d, NULL) : NULL;
  char msg[256];
  int n = snprintf(msg, sizeof msg, fmt, s != NULL ? (const char *)s->data : "undefined");
  scr_str_release(s);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)(n < 0 ? 0 : n >= (int)sizeof msg ? (int)sizeof msg - 1 : n));
}

static void dyn_iter_state_set(ScrDyn *st, const char *key, ScrDyn *v) { scr_dyn_obj_set(st, key, strlen(key), v); }

static bool dyn_iter_state_done(const ScrDyn *st) {
  const ScrDyn *d = scr_dyn_obj_get(st, "dn", 2);
  return d == NULL || d->kind != SCR_DYN_BOOL || d->v.b;
}

/* GetIterator: +1 state, or NULL with *no_method set (no [Symbol.iterator] function) or an exception pending. */
static ScrDyn *dyn_iter_proto_open(ScrDyn *src, bool *no_method) {
  ScrDyn *iter = NULL;
  if (src->kind == SCR_DYN_HANDLE) {
    iter = scr_dyn_handle_ops_of(src)->iterate(src->v.handle.ptr, src);
  } else if (src->kind == SCR_DYN_OBJINST) {
    const ScrDynClassMember *m = dyn_iter_inst_member(src, "sym:iterator");
    if (m == NULL) {
      *no_method = true;
      return NULL;
    }
    iter = m->call(src->v.inst.o, NULL, 0, "[Symbol.iterator]");
  } else {
    size_t kl = 0;
    char *key = dyn_iter_obj_key(src, SCR_ITER_KEY, SCR_ITER_KEY_LEN, &kl);
    if (key == NULL) {
      *no_method = true;
      return NULL;
    }
    ScrDyn *m = scr_dyn_obj_key_get(src, key, kl);
    free(key);
    if (m == NULL) return NULL;
    if (m->kind != SCR_DYN_FUNC) {
      scr_dyn_release(m);
      *no_method = true;
      return NULL;
    }
    scr_dyn_this_push_dyn(src);
    iter = scr_dyn_call(m, NULL, 0, "[Symbol.iterator]");
    scr_dyn_this_pop();
    scr_dyn_release(m);
  }
  if (iter == NULL) return NULL;
  if (!dyn_iter_is_object(iter)) {
    scr_dyn_release(iter);
    static const char msg[] = "Result of the Symbol.iterator method is not an object";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }
  ScrDyn *nx = dyn_iter_prop(iter, "next");
  if (nx == NULL) {
    scr_dyn_release(iter);
    return NULL;
  }
  ScrDyn *st = scr_dyn_new_obj();
  dyn_iter_state_set(st, "it", iter);
  dyn_iter_state_set(st, "nx", nx);
  dyn_iter_state_set(st, "dn", scr_dyn_new_bool(false));
  dyn_iter_state_set(st, "vl", scr_dyn_retain(scr_dyn_undefined()));
  return st;
}

/* next(), done, value: true with the element stored, false when finished or a step threw (the state is then done). */
static bool dyn_iter_proto_step(ScrDyn *st) {
  if (dyn_iter_state_done(st)) return false;
  ScrDyn *iter = (ScrDyn *)scr_dyn_obj_get(st, "it", 2);
  ScrDyn *nx = (ScrDyn *)scr_dyn_obj_get(st, "nx", 2);
  bool found = false;
  ScrDyn *res = dyn_iter_call(iter, nx, "next", &found);
  if (res == NULL && !found && !scr_exc_pending()) dyn_iter_throw_fmt("%s is not a function", nx);
  if (res != NULL && !dyn_iter_is_object(res)) {
    dyn_iter_throw_fmt("Iterator result %s is not an object", res);
    scr_dyn_release(res);
    res = NULL;
  }
  ScrDyn *done = res != NULL ? dyn_iter_prop(res, "done") : NULL;
  const bool finished = done == NULL || scr_dyn_truthy(done);
  if (done != NULL) scr_dyn_release(done);
  if (finished) {
    if (res != NULL) scr_dyn_release(res);
    dyn_iter_state_set(st, "dn", scr_dyn_new_bool(true));
    return false;
  }
  ScrDyn *val = dyn_iter_prop(res, "value");
  scr_dyn_release(res);
  if (val == NULL) {
    dyn_iter_state_set(st, "dn", scr_dyn_new_bool(true));
    return false;
  }
  dyn_iter_state_set(st, "vl", val);
  return true;
}

static ScrDyn *dyn_iter_proto_value(ScrDyn *st) {
  const ScrDyn *v = scr_dyn_obj_get(st, "vl", 2);
  return v != NULL ? scr_dyn_retain((ScrDyn *)v) : scr_dyn_retain(scr_dyn_undefined());
}

/* IteratorClose: return() unless the state finished. While the loop body's exception is pending, return()'s own outcome is dropped. */
static void dyn_iter_proto_close(ScrDyn *st) {
  if (dyn_iter_state_done(st)) return;
  dyn_iter_state_set(st, "dn", scr_dyn_new_bool(true));
  ScrDyn *iter = (ScrDyn *)scr_dyn_obj_get(st, "it", 2);
  ScrCaught *saved = scr_exc_pending() ? scr_exc_take() : NULL;
  ScrDyn *fn = dyn_iter_prop(iter, "return");
  ScrDyn *res = NULL;
  /* a class instance's methods are table rows, not values: the row's presence is the function */
  const bool inst_return = iter->kind == SCR_DYN_OBJINST && dyn_iter_inst_member(iter, "return") != NULL;
  if (inst_return || (fn != NULL && fn->kind != SCR_DYN_UNDEF && fn->kind != SCR_DYN_NULL)) {
    bool found = false;
    res = dyn_iter_call(iter, fn, "return", &found);
    if (res == NULL && !found && !scr_exc_pending()) {
      static const char msg[] = "return is not a function";
      scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    }
  }
  if (fn != NULL) scr_dyn_release(fn);
  if (saved != NULL) {
    if (res != NULL) scr_dyn_release(res);
    if (scr_exc_pending()) scr_exc_clear();
    scr_rethrow(saved);
    scr_caught_release(saved);
    return;
  }
  if (res != NULL) {
    if (!dyn_iter_is_object(res)) dyn_iter_throw_fmt("Iterator result %s is not an object", res);
    scr_dyn_release(res);
  }
}

#define SCR_ASYNC_ITER_KEY "__@asyncIterator@"

bool scr_dyn_itp_open_async(ScrDyn *src, ScrDyn **iter_out, ScrDyn **next_out, bool *no_method) {
  ScrDyn *iter = NULL;
  if (src->kind == SCR_DYN_OBJINST) {
    const ScrDynClassMember *m = dyn_iter_inst_member(src, "sym:asyncIterator");
    if (m == NULL) {
      *no_method = true;
      return false;
    }
    iter = m->call(src->v.inst.o, NULL, 0, "[Symbol.asyncIterator]");
  } else {
    size_t kl = 0;
    char *key = dyn_iter_obj_key(src, SCR_ASYNC_ITER_KEY, sizeof SCR_ASYNC_ITER_KEY - 1, &kl);
    if (key == NULL) {
      *no_method = true;
      return false;
    }
    ScrDyn *m = scr_dyn_obj_key_get(src, key, kl);
    free(key);
    if (m == NULL) return false;
    if (m->kind != SCR_DYN_FUNC) {
      static const char msg[] = "Symbol.asyncIterator is not a function";
      *no_method = m->kind == SCR_DYN_UNDEF || m->kind == SCR_DYN_NULL;
      scr_dyn_release(m);
      if (!*no_method) scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
      return false;
    }
    scr_dyn_this_push_dyn(src);
    iter = scr_dyn_call(m, NULL, 0, "[Symbol.asyncIterator]");
    scr_dyn_this_pop();
    scr_dyn_release(m);
  }
  if (iter == NULL) return false;
  if (!dyn_iter_is_object(iter)) {
    static const char msg[] = "Result of the Symbol.asyncIterator method is not an object";
    scr_dyn_release(iter);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return false;
  }
  ScrDyn *nx = dyn_iter_prop(iter, "next");
  if (nx == NULL) {
    scr_dyn_release(iter);
    return false;
  }
  *iter_out = iter;
  *next_out = nx;
  return true;
}

ScrDyn *scr_dyn_itp_next(ScrDyn *iter, ScrDyn *next) {
  bool found = false;
  ScrDyn *res = dyn_iter_call(iter, next, "next", &found);
  if (res == NULL && !found && !scr_exc_pending()) dyn_iter_throw_fmt("%s is not a function", next);
  return res;
}

void scr_dyn_itp_require_object(ScrDyn *res) {
  if (!dyn_iter_is_object(res)) dyn_iter_throw_fmt("Iterator result %s is not an object", res);
}

/* false when the result ends the iteration (or reading it threw); else +1 value in *val. */
bool scr_dyn_itp_result(ScrDyn *res, ScrDyn **val) {
  if (!dyn_iter_is_object(res)) {
    dyn_iter_throw_fmt("Iterator result %s is not an object", res);
    return false;
  }
  ScrDyn *done = dyn_iter_prop(res, "done");
  const bool finished = done == NULL || scr_dyn_truthy(done);
  if (done != NULL) scr_dyn_release(done);
  if (finished) return false;
  *val = dyn_iter_prop(res, "value");
  return *val != NULL;
}

/* return() when the iterator has one: its result (+1), undefined without one, NULL with the exception pending. */
ScrDyn *scr_dyn_itp_return(ScrDyn *iter, bool *called) {
  *called = false;
  const bool inst_return = iter->kind == SCR_DYN_OBJINST && dyn_iter_inst_member(iter, "return") != NULL;
  ScrDyn *fn = dyn_iter_prop(iter, "return");
  if (fn == NULL) return NULL;
  ScrDyn *res = NULL;
  if (inst_return || (fn->kind != SCR_DYN_UNDEF && fn->kind != SCR_DYN_NULL)) {
    bool found = false;
    res = dyn_iter_call(iter, fn, "return", &found);
    if (res == NULL && !found && !scr_exc_pending()) {
      static const char msg[] = "return is not a function";
      scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    }
    *called = res != NULL;
  } else {
    res = scr_dyn_retain(scr_dyn_undefined());
  }
  scr_dyn_release(fn);
  return res;
}

/* Drains `src` through [Symbol.iterator] into `arr`: 0 = no protocol (nothing happened), 1 = drained, -1 = an exception is pending. */
static int dyn_iter_drain_proto(ScrDyn *arr, const ScrDyn *src) {
  if (!dyn_iter_proto_kind(src)) return 0;
  bool no_method = false;
  ScrDyn *st = dyn_iter_proto_open((ScrDyn *)src, &no_method);
  if (st == NULL) return no_method ? 0 : -1;
  while (dyn_iter_proto_step(st)) scr_dyn_arr_push(arr, dyn_iter_proto_value(st));
  scr_dyn_release(st);
  return scr_exc_pending() ? -1 : 1;
}

/* Spread completion for a runtime-arity argument list (`f(...xs)` in the
 * checked-dynamic tier): JS's spread over the checked-dynamic tree's iterable kinds —
 * arrays element-by-element (retained), strings by code POINT (the string
 * iterator; astral chars arrive unsplit), bytes by byte; every other kind
 * throws V8's exact SPREAD-CALL TypeError (catchable, pending — callers
 * check): nullish sources spell the spread expression (`what`) — "v is
 * not iterable (cannot read property undefined)" — and everything else is
 * the generic "Spread syntax requires ...iterable[Symbol.iterator] to be
 * a function". Borrows src. */
void scr_dyn_arr_push_spread(ScrDyn *arr, const ScrDyn *src, const char *what) {
#ifdef SCR_DYN_PROTO
  {
    /* A String wrapper object spreads its primitive's code points. */
    const ScrDyn *wp = scr_dyn_wrapper_prim(src);
    if (wp != NULL && wp->kind == SCR_DYN_STR) {
      scr_dyn_arr_push_spread(arr, wp, what);
      return;
    }
  }
#endif
  if (src->kind == SCR_DYN_ARR) {
    SCR_VIEW_FRESH(src);
    for (size_t i = 0; i < src->v.arr.len; i++) {
      scr_dyn_arr_push(arr, scr_dyn_retain(src->v.arr.items[i]));
    }
    return;
  }
  if (scr_dyn_is_iterable_dynmap(src)) {
    ScrDyn *snap = scr_dyn_map_snapshot(src, 0);
    for (size_t i = 0; i < snap->v.arr.len; i++) {
      scr_dyn_arr_push(arr, scr_dyn_retain(snap->v.arr.items[i]));
    }
    scr_dyn_release(snap);
    return;
  }
  if (src->kind == SCR_DYN_BYTES && !dyn_bytes_is_dataview(src)) {
    for (size_t i = 0; i < src->v.bytes->len; i++) {
      scr_dyn_arr_push(arr, scr_dyn_new_num((double)src->v.bytes->data[i]));
    }
    return;
  }
  /* A DATAVIEW falls through to the non-iterable text below, which is
   * what Node throws for it. */
  if (src->kind == SCR_DYN_STR) {
    double len = scr_str_utf16_len(src->v.str);
    for (double at = 0; at < len;) {
      ScrStr *cp = scr_str_cp_at(src->v.str, at);
      at += scr_str_utf16_len(cp);
      scr_dyn_arr_push(arr, scr_dyn_new_str(cp));
      scr_str_release(cp);
    }
    return;
  }
  if (src->kind == SCR_DYN_UNDEF || src->kind == SCR_DYN_NULL) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, what);
    scr_jb_puts(&b, " is not iterable (cannot read property ");
    scr_jb_puts(&b, src->kind == SCR_DYN_UNDEF ? "undefined" : "null");
    scr_jb_puts(&b, ")");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return;
  }
  if (src->kind == SCR_DYN_JSVAL) {
    /* A wrapped engine value spreads through the ENGINE's own iterator
     * protocol (the routed iter_drain — Symbol.iterator implementations,
     * generators, Maps step exactly as Node runs them); a non-iterable
     * throws V8's spread-call text from the guard, an iterating throw
     * bridges with the engine's message. */
    ScrDyn *pack = scr_dyn_jsval_ops()->iter_drain(src->v.jsval.cell, true, NULL);
    if (!pack) return; /* pending */
    for (size_t i = 0; i < pack->v.arr.len; i++) {
      scr_dyn_arr_push(arr, scr_dyn_retain(pack->v.arr.items[i]));
    }
    scr_dyn_release(pack);
    return;
  }
  if (dyn_iter_drain_proto(arr, src) != 0) return; /* drained, or the iteration threw (pending) */
  static const char msg[] = "Spread syntax requires ...iterable[Symbol.iterator] to be a function";
  scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
}

/* Destructuring pack over a dyn source (`const [a, b] = d`, a destructured
 * dyn callback param): the spread walk's iterable kinds collect into a
 * FRESH array — arrays element-by-element (retained), strings by code
 * point, bytes by byte — and every other kind throws V8's DESTRUCTURING
 * TypeError: `msg` verbatim when non-empty (the compile-time spelling —
 * "v is not iterable" for identifier sources, "f is not a function or its
 * return value is not iterable" for identifier-callee calls), else the
 * runtime kind wording ("number 5 is not iterable (cannot read property
 * Symbol(Symbol.iterator))"; objects and functions carry no value text,
 * undefined no kind prefix, null V8's "object null"). Borrows both; +1 or
 * NULL with the TypeError pending. */
static ScrDyn *dyn_iter_pack_ex(const ScrDyn *src, const ScrStr *msg, bool allow_proto) {
#ifdef SCR_DYN_PROTO
  const ScrDyn *iter_wp = scr_dyn_wrapper_prim(src);
  if (iter_wp != NULL && iter_wp->kind == SCR_DYN_STR) src = iter_wp;
#endif
  if ((src->kind == SCR_DYN_ARR || src->kind == SCR_DYN_BYTES || src->kind == SCR_DYN_STR ||
       scr_dyn_is_iterable_dynmap(src)) &&
      !dyn_bytes_is_dataview(src)) {
    ScrDyn *out = scr_dyn_new_arr();
    scr_dyn_arr_push_spread(out, src, ""); /* iterable kinds never consult `what` */
    return out;
  }
  /* A wrapped engine value packs through the ENGINE's own iterator
   * protocol (the routed iter_drain): elements wrap back scalar-
   * normalized; a non-iterable throws the destructuring kind wording
   * from the engine-side guard, an iterating throw bridges with the
   * engine's message. The compile-time spelling is not threaded through
   * (the engine's wording names the value's own kind). */
  if (src->kind == SCR_DYN_JSVAL) {
    return scr_dyn_jsval_ops()->iter_drain(src->v.jsval.cell, false, msg);
  }
  if (allow_proto && dyn_iter_proto_kind(src)) {
    ScrDyn *out = scr_dyn_new_arr();
    int r = dyn_iter_drain_proto(out, src);
    if (r == 1) return out;
    scr_dyn_release(out);
    if (r < 0) return NULL;
  }
  if (msg != NULL && msg->len > 0) {
    scr_throw_error(SCR_ERR_TYPE, scr_str_new(msg->data, msg->len));
    return NULL;
  }
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_dyn_iter_kind_word(&b, src);
  scr_jb_puts(&b, " is not iterable (cannot read property Symbol(Symbol.iterator))");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
  return NULL;
}

ScrDyn *scr_dyn_iter_pack(const ScrDyn *src, const ScrStr *msg) { return dyn_iter_pack_ex(src, msg, true); }

/* The for-of-over-dyn pack accessors: the emitted index loop drives them
 * over a scr_dyn_iter_pack result (ARR by construction — the defensive
 * arms cover nothing reachable from that lowering). Never throw. */
double scr_dyn_arr_len(const ScrDyn *d) {
  return d->kind == SCR_DYN_ARR ? (double)d->v.arr.len : 0;
}
ScrDyn *scr_dyn_arr_at(const ScrDyn *d, double i) {
  if (d->kind != SCR_DYN_ARR || i < 0 || i >= (double)d->v.arr.len) {
    return scr_dyn_retain(scr_dyn_undefined());
  }
  return scr_dyn_retain(scr_dyn_elem_val(d->v.arr.items[(size_t)i]));
}

ScrDyn *scr_dyn_iter_open(const ScrDyn *src, const ScrStr *msg) {
  if (dyn_iter_proto_kind(src)) {
    bool no_method = false;
    ScrDyn *st = dyn_iter_proto_open((ScrDyn *)src, &no_method);
    if (st != NULL) return st;
    if (!no_method) return NULL; /* the exception is pending */
  }
  return dyn_iter_pack_ex(src, msg, false);
}

bool scr_dyn_iter_step(const ScrDyn *it, double i) {
  if (it->kind == SCR_DYN_ARR) return i < (double)it->v.arr.len; /* i is the loop's own counter, never negative */
  return dyn_iter_proto_step((ScrDyn *)it);
}

ScrDyn *scr_dyn_iter_val(const ScrDyn *it, double i) {
  if (it->kind == SCR_DYN_ARR) {
    if (i >= (double)it->v.arr.len) return scr_dyn_retain(scr_dyn_undefined());
    return scr_dyn_retain(scr_dyn_elem_val(it->v.arr.items[(size_t)i]));
  }
  return dyn_iter_proto_value((ScrDyn *)it);
}

void scr_dyn_iter_close(const ScrDyn *it) {
  if (it->kind != SCR_DYN_ARR) dyn_iter_proto_close((ScrDyn *)it);
}

bool scr_dyn_iter_close_b(const ScrDyn *it) {
  scr_dyn_iter_close(it);
  return true;
}

/* Takes ownership of key (malloc'd) and value. Duplicate keys: the LATER
 * value wins (like JS JSON.parse) — the old value is released and the new
 * key buffer freed (the surviving entry keeps its original, equal key). */
/* Bumped whenever a prototype link is installed or a member named toString / valueOf appears or goes (the wrapper-subclass cache's clock). */
uint32_t scr_wrap_epoch = 1;

/* A member the caller knows is not in the table yet: room made if needed, the entry filled, the index and the wrapper epoch told. */
static inline __attribute__((always_inline)) void scr_dyn_obj_append(ScrDyn *obj, char *key, size_t key_len, ScrDyn *value, uint32_t key_static) {
  if (obj->v.obj.len == obj->v.obj.cap) {
    /* FIRST allocation is EXACT, then double. The four-slot floor was
     * the single largest term in this table's spare capacity: at zapo's
     * peak, 7,168 of the 10,104 live objects sat in the cap-4 class
     * holding 14,805 members between them, so 13,867 of their 28,672
     * slots -- 48.4% of that class, and 82.3% of ALL the spare capacity
     * in this table -- were slots nothing had ever written. The member
     * histogram is why: 3,238 objects hold exactly ONE member and 417
     * hold two, and every one of them paid for four.
     *
     * Nothing shrinks a dyn buffer, ever (measured, not read off the
     * source: tests/perf/dyncensus counts a capacity that ever went DOWN
     * and the count is zero), so a slot this policy over-allocates is
     * resident for the life of the object rather than transient.
     *
     * The cost is reallocs on the way up -- an object that reaches three
     * members now grows 1, 2, 4 instead of straight to 4. It is bounded
     * by the same doubling as before: capacity is still under 2x the
     * members it holds, with the constant floor removed.
     *
     * The members' half of the same uint32 ceiling; 2^31 entries is a
     * 51 GB table. */
    size_t cap = obj->v.obj.cap ? (size_t)obj->v.obj.cap * 2
                                : (size_t)SCR_DYN_OBJ_FIRST_CAP;
    ScrDynEntry *entries =
        cap > SCR_DYN_LEN_MAX ? NULL : realloc(obj->v.obj.entries, cap * sizeof *entries);
    if (!entries) scr_json_oom();
#ifdef SCR_DYNCEN_ON
    scr_dyncen_note_grow(1, (long long)obj->v.obj.cap, (long long)cap,
                         (long long)sizeof *entries);
#endif
    obj->v.obj.entries = entries;
    obj->v.obj.cap = (uint32_t)cap;
  }
  ScrDynEntry *e = &obj->v.obj.entries[obj->v.obj.len++];
  e->key = key;
  e->key_len = (uint32_t)key_len;
  e->key_static = key_static;
  e->value_borrowed = 0;
  e->value = value;
  scr_dyn_obj_idx_note_append(obj, obj->v.obj.len - 1);
#ifdef SCR_WRAP_WATCH
  /* A NEW member named toString / valueOf can change what a primitive-wrapper subclass answers (scr_dyn_wrapper_user_member's cache).
   * Compiled in only for a program that holds such a subclass or relinks a prototype (moduleUsesWrapWatch). */
  if ((size_t)(key_len - 7) <= 1 && (key[0] == 't' || key[0] == 'v') &&
      ((key_len == 8 && memcmp(key, "toString", 8) == 0) || (key_len == 7 && memcmp(key, "valueOf", 7) == 0))) scr_wrap_epoch++;
#endif
}

static void scr_dyn_obj_put_k(ScrDyn *obj, char *key, size_t key_len, ScrDyn *value,
                              uint32_t key_static) {
#ifdef SCR_DYNCEN_ON
  /* tests/perf/dyncensus: EVERY key store, before the duplicate scan, so
   * an overwrite -- which allocated a key buffer and is about to free it
   * again -- is counted like any other allocation of that name. */
  scr_dyncen_key_note(&scr_dyncen_keyrun, key, (long long)key_len);
#endif
  ScrDynEntry *se = obj->v.obj.entries;
  size_t scan_n = obj->v.obj.len;
#ifndef SCR_OBJ_NOIDX
  if (__builtin_expect(scan_n >= SCR_OBJ_IDX_MIN, 0)) {
    /* A large table: the duplicate check is one index probe, and a hit is handled by the SAME branch below (a one-entry walk from the hit). */
    se = (ScrDynEntry *)scr_dyn_obj_idx_find(obj, key, key_len);
    scan_n = se != NULL ? 1 : 0;
  }
#endif
  for (size_t n = scan_n; n != 0; n--, se++) {
    __asm__("" : "+r"(n)); /* keep the counter: see scr_dyn_obj_get */
    if (SCR_DYN_KEY_EQ(se, key, key_len)) {
      /* UNLINK BEFORE RELEASE (scr_cycle.c's second global invariant): the
       * slot must already hold the new value when the old one's release
       * runs, because that release can trigger a collection and the walk
       * must not see an edge whose count was just given up. Harmless while
       * dyn values were invisible to the collector; a double decrement now
       * that they are nodes. */
      ScrDyn *old = se->value;
      bool old_owned = !se->value_borrowed;
      se->value = value;
      se->value_borrowed = 0;
      /* the surviving entry keeps its own, equal key; the loser's bytes
       * go back only if this call owned them */
      if (!key_static) scr_json_key_free(key, key_len);
      if (old_owned) scr_dyn_release(old);
      return;
    }
  }
  scr_dyn_obj_append(obj, key, key_len, value, key_static);
}

/* The copying put, unchanged for every caller that had one. */
void scr_dyn_obj_reserve(ScrDyn *obj, size_t n) {
  /* Only an object has a member table, and a node is allocated at its kind's size: reading v.obj of any other kind would run past it. */
  if (obj->kind != SCR_DYN_OBJ || n <= (size_t)obj->v.obj.cap || n > SCR_DYN_LEN_MAX) return;
  ScrDynEntry *entries = realloc(obj->v.obj.entries, n * sizeof *entries);
  if (!entries) scr_json_oom();
#ifdef SCR_DYNCEN_ON
  scr_dyncen_note_grow(1, (long long)obj->v.obj.cap, (long long)n, (long long)sizeof *entries);
#endif
  obj->v.obj.entries = entries;
  obj->v.obj.cap = (uint32_t)n;
}

static void scr_dyn_obj_put(ScrDyn *obj, char *key, size_t key_len, ScrDyn *value) {
  scr_dyn_obj_put_k(obj, key, key_len, value, 0);
}

/* ── dyn construction (compiler-emitted converters & overflow reads) ───── */

/* THE undefined value: one immortal node (rc == SIZE_MAX skips every
 * retain/release and the freelists never see it). */
/* The function-text lookup of scr_fntext.c, installed when that unit is linked (NULL otherwise). */
const char *(*scr_fn_text_row_hook)(const ScrClosure *c) = NULL;

ScrDyn *scr_dyn_undefined(void) {
  static ScrDyn undef = { SIZE_MAX, SCR_DYN_UNDEF, { false } };
  return &undef;
}

/* THE absent marker: another immortal UNDEF-kind node, distinct from
 * `undefined` by POINTER alone. A class instance has a fixed layout, so a
 * DELETED field is a dyn slot holding this node: every read sees the
 * undefined kind (typeof, ===, ToString all test the kind), and only the
 * own-key surfaces (Object.keys, `in`, hasOwn, spread, JSON) ask the
 * pointer -- which is what lets `delete x.v` followed by Object.keys(x)
 * answer Node's list, where a plain undefined write would still list `v`. */
bool scr_dyn_is_absent(const ScrDyn *d) { return d == scr_dyn_absent(); }

ScrDyn scr_dyn_absent_node = { SIZE_MAX, SCR_DYN_UNDEF, { false } };

ScrDyn *scr_dyn_absent(void) { return &scr_dyn_absent_node; }

/* THE accessor SLOT: a second immortal node, distinct from `undefined`
 * by POINTER and by nothing else.
 *
 * An ENUMERABLE accessor has to be two things at once and the two tables
 * each hold one of them. `hidden` holds the descriptor — the getter, the
 * setter, `configurable` — and cannot be enumerated, because it records
 * no creation order (scr_dyn_own_names_fence says so in its own message,
 * and that sentence is what this node answers). `entries` IS the
 * creation order, and holds no attributes and no getter.
 *
 * So the property lives in BOTH: the descriptor in `hidden`, and a SLOT
 * in `entries` that carries the key and nothing else. The slot is what
 * makes `Object.keys` list the name in the position JS puts it in, with
 * scr_dyn_obj_key_order — the one own-key projection — untouched.
 *
 * Two rules keep the split from becoming a wrong answer:
 *   - scr_dyn_obj_get answers NULL for a slot, so every [[Get]], [[Set]],
 *     [[Delete]] and `in` falls through to the descriptor exactly as it
 *     did when the accessor was in `hidden` alone;
 *   - a slot SURVIVES the property going non-enumerable, as a position
 *     tombstone, because ES does not move a property that is redefined.
 *     `hidden`'s `enumerable` element is the live answer; the slot only
 *     says WHERE.
 *
 * Every enumeration surface therefore has to ask two questions per entry
 * — is this a slot, and is it enumerable — and scr_dyn_obj_entry_read
 * answers both in one call. A surface that does NOT ask refuses, loudly,
 * through scr_dyn_obj_acc_fence: a key silently missing from Object.keys
 * is the shape of a bug that surfaces somewhere else. */
ScrDyn *scr_dyn_acc_slot(void) {
  static ScrDyn slot = { SIZE_MAX, SCR_DYN_UNDEF, { false } };
  return &slot;
}

/* The three FUNC literals as callable symbols: the LLVM backend emits
 * calls, not C, so it cannot reach a static inline -- and it used to read
 * `sig` as a plain pointer load at +32, a hardcoded copy of a layout it
 * does not own. That is what made the 16-byte cycle header three bugs
 * instead of one. */
const char *scr_dyn_fn_sig_of(const ScrDyn *d) { return scr_dyn_fn_sig(d); }
const char *scr_dyn_fn_name_of(const ScrDyn *d) { return scr_dyn_fn_name(d); }

/* The name slot of a bound FUNC box (see scr_runtime.h). The spelling lives in
 * capture 2 as a dyn string the box owns; it is read off the box, which keeps
 * it alive for as long as the function is. */
const char scr_dyn_bound_name_mark[] = "\x01bound-fn-name";
/* The bound box's name reader lives in the GATED dispatch unit (scr_dyn_invoke.c),
 * which installs it the first time a bound box is minted; a program that never
 * binds never links it. */
const char *(*scr_dyn_bound_name_fn)(const ScrDyn *d) = NULL;
const char scr_dyn_accessor_name_mark[] = "\001accessor-fn-name";
const char *(*scr_dyn_accessor_name_fn)(const ScrDyn *d) = NULL;
/* The name of a WRAPPER closure (an adapter, a bound function; SCR_FNK_WRAP_MASK rows) is derived from the closure it wraps by scr_fn_wrapper_name below,
 * reached through this hook: main() installs it (scr_fn_wrap_names_enable) only for a program whose name table has such a row, so a program without
 * one links none of that code. The code lives HERE and not in scr_closure.c, which stays free of references to the dyn core (the runtime unit tests link
 * it on its own). */
const char *(*scr_dyn_wrapper_name_fn)(const ScrClosure *c) = NULL;
/* The interned spelling of "bound " x depth + base: a bound function's name is computed per value, and the answer is a borrowed `const char *`
 * like every other name, so the few distinct spellings (one per bound target name and depth) live for the whole run. */
typedef struct ScrBoundName {
  const char *base;
  unsigned depth;
  char *text;
} ScrBoundName;
static ScrBoundName *scr_bound_names = NULL;
static size_t scr_bound_names_len = 0, scr_bound_names_cap = 0;
static const char *scr_fn_bound_name(const char *base, unsigned depth) {
  const char *b = base != NULL ? base : "";
  for (size_t i = 0; i < scr_bound_names_len; i++)
    if (scr_bound_names[i].depth == depth && strcmp(scr_bound_names[i].base, b) == 0) return scr_bound_names[i].text;
  const size_t blen = strlen(b);
  char *text = (char *)malloc(depth * 6 + blen + 1);
  if (text == NULL) return NULL;
  for (unsigned k = 0; k < depth; k++) memcpy(text + (size_t)k * 6, "bound ", 6);
  memcpy(text + (size_t)depth * 6, b, blen + 1);
  if (scr_bound_names_len == scr_bound_names_cap) {
    size_t nc = scr_bound_names_cap == 0 ? 8 : scr_bound_names_cap * 2;
    ScrBoundName *nt = (ScrBoundName *)realloc(scr_bound_names, nc * sizeof *nt);
    if (nt == NULL) return text;
    scr_bound_names = nt;
    scr_bound_names_cap = nc;
  }
  /* the key must outlive the lookup: it is the interned text of the BASE, copied after the prefix */
  scr_bound_names[scr_bound_names_len].base = text + (size_t)depth * 6;
  scr_bound_names[scr_bound_names_len].depth = depth;
  scr_bound_names[scr_bound_names_len].text = text;
  scr_bound_names_len++;
  return text;
}

/* The name of the closure a WRAPPER row (SCR_FNK_WRAP_MASK) stands for: an adapter answers the function it wraps, a bound function answers "bound " +
 * its target's, followed through chains (bounded: a chain is finite). NULL when the underlying closure has no name. The wrapped closure is held by the
 * wrapper for as long as the wrapper lives, so the pointer outlives the transient +1 taken here. */
static const char *scr_fn_wrapper_name(const ScrClosure *c) {
  const char *out = NULL;
  unsigned depth = 0;
  ScrClosure *held = NULL;
  for (int hop = 0; hop < 64 && c != NULL; hop++) {
    const unsigned wrap = scr_fn_code_of(c->fn) & SCR_FNK_WRAP_MASK;
    if (wrap == 0) {
      /* The program's own table first (a compiled closure, boxed or not); a closure that is itself a described dyn FUNC value (a bound box, a
       * runtime-made one) answers its descriptor's name. */
      out = scr_fn_name_of(c->fn);
      if (out == NULL && c->isdyn && scr_closure_desc(c) != NULL) out = scr_dyn_fn_name((const ScrDyn *)c);
      break;
    }
    if (wrap != SCR_FNK_ADAPTER) depth++;
    const size_t idx = wrap == SCR_FNK_WRAP_MASK ? 1u : 0u;
    if (scr_closure_ncaps(c) <= idx || c->caps[idx] == NULL) break;
    ScrBox *cap = c->caps[idx];
    ScrClosure *next;
    if (scr_cap_tag(cap) == SCR_CAP_TAG_CLO) {
      next = (ScrClosure *)scr_cap_raw_ptr(cap);
      if (next == NULL) break;
      next = scr_closure_retain(next);
    } else {
      next = (ScrClosure *)scr_box_get_ref(cap);
    }
    if (held != NULL) scr_closure_release(held);
    held = next;
    c = next;
  }
  if (depth > 0) out = scr_fn_bound_name(out, depth);
  if (held != NULL) scr_closure_release(held);
  return out;
}

/* Called by main() of a program whose name table carries a wrapper row (adapter / bound function): from then on scr_dyn_fn_name derives such a closure's
 * name from the one it wraps. Referenced by nothing else, so the linker drops the code above from every other program. */
void scr_fn_wrap_names_enable(void) { scr_dyn_wrapper_name_fn = scr_fn_wrapper_name; }
__attribute__((noinline)) const char *scr_dyn_fn_name(const ScrDyn *d) {
  const ScrFnDesc *desc = scr_dyn_fn_desc(d);
  const char *n = scr_rva_str(desc->name);
  if (n == NULL && (desc->arity & (SCR_FNK_WRAP_MASK << SCR_FNK_SHIFT)) != 0) {
    return scr_dyn_wrapper_name_fn != NULL ? scr_dyn_wrapper_name_fn(scr_dyn_fn_clo(d)) : NULL;
  }
  if (n == scr_dyn_accessor_name_mark) return scr_dyn_accessor_name_fn(d);
  return n == scr_dyn_bound_name_mark ? scr_dyn_bound_name_fn(d) : n;
}
const char *scr_dyn_fn_src_of(const ScrDyn *d) { return scr_dyn_fn_src(d); }
/* The closure a FUNC value calls and the thunk of its descriptor, as callable symbols for the LLVM lane (which cannot reach the static inlines): a
 * closure is itself the FUNC value when it carries the isdyn tag, so the node's pointer fields are not always there to load. */
ScrClosure *scr_dyn_fn_clo_of(const ScrDyn *d) { return scr_dyn_fn_clo(d); }
ScrDynThunk scr_dyn_fn_thunk_of(const ScrDyn *d) { return scr_dyn_fn_thunk(d); }

/* The compiler's PROVEN kind code for a FUNC box whose closure the table
 * cannot name (a static bind: one shared wrapper per signature, whose code
 * is the target's). Replaces the code bits and keeps the JS length. */
static const ScrFnDesc *scr_fd_intern(const ScrFnDesc *want);
ScrDyn *scr_dyn_fn_code_set(ScrDyn *d, unsigned code) {
  /* The record is shared by every box of the same function, so a changed code is a different record (interned: the same one every time). */
  ScrFnDesc want = *scr_dyn_fn_desc(d);
  want.arity = (want.arity & 0xffffffu) | ((uint32_t)(code & SCR_FNK_CODE_MASK) << SCR_FNK_SHIFT);
  const ScrFnDesc *nd = scr_fd_intern(&want);
  if (((const ScrClosure *)d)->isdyn) {
    /* An embedded closure carries ONE descriptor for every box of it, and this answer is about THIS box (a static bind shares one wrapper
     * closure between binds): the changed record rides a stand-alone node over the same closure, which the caller gets in the embedded
     * value's place (this function already returns the box it was given, so the caller is written for a different answer). */
    ScrDyn *n = scr_dyn_alloc(SCR_DYN_FUNC);
    n->v.fn.clo = (ScrClosure *)(uintptr_t)d; /* the caller's reference moves in */
    n->v.fn.desc = nd;
    return n;
  }
  d->v.fn.desc = nd;
  return d;
}

/* null, true and false are IMMORTAL singletons, like `undefined` above: rc == SIZE_MAX skips every retain/release and the free lists
 * never see them, so a boolean or a null crossing into the dyn tree costs no allocation and no live box. Nothing writes a bool's or
 * a null's payload after construction (the JSON parser below returns these same nodes), and their identity is never observable. */
static ScrDyn scr_dyn_null_singleton = { SIZE_MAX, SCR_DYN_NULL, .v = { .b = false } };
static ScrDyn scr_dyn_bool_singletons[2] = { { SIZE_MAX, SCR_DYN_BOOL, .v = { .b = false } }, { SIZE_MAX, SCR_DYN_BOOL, .v = { .b = true } } }; /* indexed by the bool */

/* PACING ESTIMATE. The cycle collector paces its passes by scr_cyc_live/8 (scr_cycle.c, scr_cyc_on_release). The shared immortal
 * boxes are slots with no live node behind them, so a container full of them shrank that count while a pass still walks every one of
 * those slots: a bool-heavy parsed tree collected ~3x as often over the same edges (measured +32% Ir, all of it in
 * scr_collect_cycles). So the denominator is live + phantom, estimated here: every 256th handout of a shared box, a bounded
 * strided sample of the collector's buffered candidates counts shared slots against real nodes, and the running ratio scales the
 * real live count, folded INTO scr_cyc_live (an offset the alloc and free paths only add and subtract 1 around). This lives HERE,
 * not in scr_cycle.c, so that a program that never hands out a shared box links none of it: the always-linked collector grew by
 * 416 bytes of .text when it carried this, which tipped the Windows static hello-world over a 4096-byte size class (island.test.ts)
 * and the regex program past its 256-byte text tolerance (regex.test.ts), so the code below is also kept as small as it can be. */
extern size_t scr_cyc_live;
extern void **scr_roots;
extern size_t scr_nroots;
static size_t scr_ph_total = 0, scr_nd_total = 0, scr_ph_applied = 0;
static uint8_t scr_ph_tick = 0; /* wraps every 256 handouts: that is the sampling period */

/* The sample: each strided buffered candidate (at most 128) that is a dyn array or object contributes itself and its first 8 slots (a
 * slot holding a shared box is phantom, any other a real node; a borrowed object member points at a live value like an owned one).
 * The cap keeps a 20000-slot array from swamping the ratio. The counters are never halved: they grow by a few hundred per sample,
 * so the product below cannot overflow in any run. */
__attribute__((noinline, cold)) void scr_dyn_phantom_update(void) {
  size_t n = scr_nroots;
  if (n > 128) n = 128;
  for (size_t r = 0; r < n; r++) {
    const ScrDyn *d = (const ScrDyn *)scr_roots[r];
    if (scr_cyc_hdr(d)->kind_lo != SCR_CYC_KIND_DYN) continue;
    const char *at;
    size_t len, step;
    if (d->kind == SCR_DYN_ARR) {
      at = (const char *)d->v.arr.items, len = d->v.arr.len, step = sizeof(ScrDyn *);
    } else if (d->kind == SCR_DYN_OBJ) {
      at = (const char *)&d->v.obj.entries->value, len = d->v.obj.len, step = sizeof *d->v.obj.entries;
    } else {
      continue;
    }
    for (size_t i = 0; i < len && i < 8; i++, at += step) {
      const ScrDyn *c = *(const ScrDyn *const *)at;
      if (c == NULL) continue;
      if (c->rc != SIZE_MAX) {
        /* a string box held more than once is a SHARED box (scr_dyn_new_str_conv): one live node behind several slots, which a pass still walks slot by slot, so it is a phantom like the immortal ones */
        if (c->kind == SCR_DYN_STR && c->rc > 1) scr_ph_total++;
        else scr_nd_total += 2;
      } else if (c->kind == SCR_DYN_BOOL || c->kind == SCR_DYN_NULL || c->kind == SCR_DYN_NUM || c->kind == SCR_DYN_STR) scr_ph_total++;
    }
  }
  if (scr_ph_total == 0 || scr_nd_total == 0) return; /* nothing real in the sample (all slots shared boxes) would divide by zero */
  size_t real = scr_cyc_live - scr_ph_applied;
  size_t ph = real * scr_ph_total / scr_nd_total;
  ph += ph / 3; /* the flat sample sees a container child once, as a slot, and again if buffered: it reads a ratio about a quarter low */
  scr_cyc_live = real + ph;
  scr_ph_applied = ph;
}

/* The estimator is reached through this pointer, installed by the first dyn container a program makes (an array, an object, a parsed
 * tree): only a program that has containers can have slots holding shared boxes, and a program that merely hands out a bool (the
 * regex program's test() results) then links none of the estimator. EXTERNAL on purpose: a static pointer with one store is
 * devirtualized by the compiler into a direct call, which would keep the estimator linked wherever the handout paths are. */
void (*scr_ph_hook)(void) = NULL;
static __attribute__((noinline, cold)) void scr_dyn_phantom_install(void) { scr_ph_hook = scr_dyn_phantom_update; }
static inline void scr_ph_arm(void) {
  if (scr_ph_hook == NULL) scr_dyn_phantom_install();
}
static inline void scr_dyn_phantom_note(void) {
  if (scr_ph_hook != NULL && ++scr_ph_tick == 0) scr_ph_hook();
}

ScrDyn *scr_dyn_new_null(void) {
  scr_dyn_phantom_note();
  return &scr_dyn_null_singleton;
}

ScrDyn *scr_dyn_new_bool(bool b) {
  scr_dyn_phantom_note();
  return &scr_dyn_bool_singletons[b];
}

/* SHARED SMALL-INTEGER BOXES. A dyn number node is immutable once built (nothing writes a NUM payload after the node is handed out;
 * scr_dyn_obj_unset's position fix-up below replaces the node instead of decrementing it), so every integer in
 * [SCR_SMALLINT_LO, SCR_SMALLINT_HI] is ONE immortal node (rc == SIZE_MAX: retain and release skip it, the collector skips it, nothing
 * frees it), like the bool and null singletons. The census of the live dyn population (REST app, redis bench) found the large majority
 * of live NUM boxes to be small integers: field lengths, offsets, char codes, flags, counters.
 *
 * What stays OUT, each by construction of the test below: NaN and +-Infinity (the range compare is false for NaN and the conversion
 * is never reached for the infinities), every non-integer (the round trip through int32 differs), and negative zero (equal to the
 * integer 0 by ==, a different value by Object.is and by 1/x, so it is told apart by its sign bit and allocates).
 * */
#define SCR_SMALLINT_LO (-128)
#define SCR_SMALLINT_HI 1023
/* The table is BSS, not initialized data: 1,152 nodes of 48 bytes would be 55 KB of the executable's file for every program that links this unit,
 * and a program that never boxes a small integer would carry it for nothing. A node is filled on its FIRST use (rc == 0 marks an unfilled one: a live
 * node's rc is never 0, immortal ones are SIZE_MAX), so a program touches only the pages of the values it actually boxes, and start-up does nothing. */
static ScrDyn scr_dyn_smallint[SCR_SMALLINT_HI - SCR_SMALLINT_LO + 1];
static inline ScrDyn *scr_smallint_node(int32_t i) {
  ScrDyn *d = &scr_dyn_smallint[i - SCR_SMALLINT_LO];
  if (d->rc == 0) {
    d->rc = SIZE_MAX;
    d->kind = SCR_DYN_NUM;
    d->v.num = (double)i;
#ifdef SCR_SMALLINT_PLANT
    if (i == 7) d->v.num = 8; /* the planted write the exit audit must report */
#endif
  }
  return d;
}

#ifdef SCR_RC_AUDIT
/* One box serves every holder of its value, so a writer of a number payload changes that constant for the whole program. */
void scr_smallint_audit(void) {
  for (int32_t i = SCR_SMALLINT_LO; i <= SCR_SMALLINT_HI; i++) {
    const ScrDyn *d = &scr_dyn_smallint[i - SCR_SMALLINT_LO];
    if (d->rc == 0) continue; /* never handed out */
    if (d->rc == SIZE_MAX && d->kind == SCR_DYN_NUM && d->v.num == (double)i && !(i == 0 && 1 / d->v.num < 0)) continue;
    fflush(stdout);
    fprintf(stderr, "scriptc RC AUDIT FAILED: the shared number box %d was written (it holds %g)\n", (int)i, d->v.num);
    _Exit(99);
  }
}
#endif

/* The table is consulted where a number is MADE (scr_dyn_new_num) and, for a node that already exists, where it is retained (scr_dyn_keep).
 * At creation a shared handout skips the node's allocation, its final release and every count in between: on the mysql and redis benches most
 * dyn nodes are numbers that die in the function that made them (byte values, lengths, cursors, digit sums). A number outside the range pays
 * two compares. */
static inline ScrDyn *scr_smallint_of(double n) {
  if (n >= (double)SCR_SMALLINT_LO && n <= (double)SCR_SMALLINT_HI) { /* false for NaN, and the infinities are out of range */
    int32_t i = (int32_t)n;
    if ((double)i == n) {
      if (i != 0) return scr_smallint_node(i);
      uint64_t bits;
      memcpy(&bits, &n, sizeof bits);
      if (bits == 0u) return scr_smallint_node(0); /* +0 only: -0 has the sign bit set and allocates */
    }
  }
  return NULL;
}

/* The slow half of scr_dyn_keep: `d` is a counted number node the caller is about to store an owned reference to. If its value has a shared box,
 * the caller's reference is given up and the shared box is returned (immortal: no count to take). Correct whatever the count was: a node of
 * rc > 1 is only ever the caller's reference being exchanged for another one. */
__attribute__((noinline)) ScrDyn *scr_dyn_keep_num(ScrDyn *d) {
#ifdef SCR_SMALLINT_LAB
  if (scr_smallint_lab_mode() == 0) return d;
#endif
  ScrDyn *sh = scr_smallint_of(d->v.num);
  if (sh == NULL) return d;
  scr_dyn_release(d);
  return sh;
}

/* A parsed JSON number is always stored. */
static ScrDyn *scr_dyn_new_num_kept(double n) { return scr_dyn_new_num(n); }

/* The number-slot marker (scr_runtime.h): immortal, undefined-kind, never handed to a reader. */
ScrDyn scr_numslot_node = { SIZE_MAX, SCR_DYN_UNDEF, { false } };
ScrDyn *scr_nw_get_v(const uint32_t *lanes, const uint8_t *mask, ScrDyn *ext, unsigned idx) { return scr_nw_get(lanes, mask, ext, idx); }
ScrDyn *scr_nc_get_v(ScrDyn *ext, unsigned idx, int absent) { return scr_nc_get(ext, idx, absent != 0); }
void scr_nc_put_v(ScrDyn **ext, unsigned idx, unsigned n, ScrDyn *v) { scr_nc_put(ext, idx, n, v); }
void scr_nw_put_v(uint32_t *lanes, uint8_t *mask, ScrDyn **ext, unsigned idx, unsigned n, ScrDyn *v) { scr_nw_put(lanes, mask, ext, idx, n, v); }
void scr_nw_ghosts_v(const uint8_t *mask) { SCR_PROPS_GHOST_SUB(SCR_NW_GHOSTS(mask)); }
/* The overflow array is created on the first value that does not fit a lane, `n` entries of the (immortal) undefined value; entry `idx` takes `v` (moved in)
 * and the old entry is released after the new one is in place. */
void scr_nw_ext_store(ScrDyn **ext, unsigned idx, unsigned n, ScrDyn *v) {
  ScrDyn *a = *ext;
  if (a == NULL || a->kind != SCR_DYN_ARR) {
    ScrDyn *old = a;
    a = scr_dyn_new_arr();
    /* `n` (the compiler's narrowExtArg): the entry count in its low byte, the index of the first COLD field in the next, and in the high half one bit per cold field that
     * starts as the absent marker. A class with no cold field passes its plain field count, so no bit is set and every entry starts undefined. The count is final, so the
     * items are reserved exactly: growing by pushes left up to half of the buffer empty for the life of the instance. */
    const unsigned len = n & 0xffu, cold = (n >> 8) & 0xffu, absent = n >> 16;
    scr_dyn_arr_reserve(a, len);
    for (unsigned i = 0; i < len; i++) scr_dyn_arr_push_slot(a, (i >= cold && ((absent >> (i - cold)) & 1u)) ? scr_dyn_absent() : scr_dyn_undefined()); /* _slot: scr_dyn_arr_push turns the absent marker into undefined */
    *ext = a;
    scr_dyn_release(old); /* the undefined the field was initialised with: immortal, a no-op */
  }
  ScrDyn *old = a->v.arr.items[idx];
  a->v.arr.items[idx] = v;
  scr_dyn_release(old);
}
void scr_nw_ext_clear(ScrDyn *ext, unsigned idx) {
  if (ext != NULL && ext->kind == SCR_DYN_ARR) {
    ScrDyn *old = ext->v.arr.items[idx];
    ext->v.arr.items[idx] = scr_dyn_undefined();
    scr_dyn_release(old);
  }
}
ScrDyn *scr_numslot_get_v(ScrDyn *p, double n) { return scr_numslot_get(p, n); }
void scr_numslot_put_v(ScrDyn **p, double *n, ScrDyn *v) { scr_numslot_put(p, n, v); }
/* A dying instance's slot: a marker stops counting the node it never had (scr_runtime.h NUMBER SLOTS, pacing). The LLVM lane's per-field call. */
void scr_numslot_ghost_one(ScrDyn *p) { SCR_PROPS_GHOST_SUB(SCR_NUMSLOT_GHOSTS(p)); }
void scr_cbit_note_v(void *o, const ScrDyn *v) { scr_cbit_note(o, v); }

ScrDyn *scr_dyn_new_num(double n) {
#ifdef SCR_SMALLINT_LAB
  if (scr_smallint_lab_mode() == 2)
#endif
  {
    ScrDyn *sh = scr_smallint_of(n);
    if (sh != NULL) {
      scr_dyn_phantom_note(); /* a slot holding a shared box counts in the collector's pacing estimate like an immortal one */
      return sh;
    }
  }
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_NUM);
  d->v.num = n;
  return d;
}

/* The box function for the two codec strings, set by scr_text_encoder_value /
 * scr_text_decoder_value (the TextCodec section below) — the only producers of
 * such a string. NOT static: a file-local pointer with stores only in another
 * function is turned into a flag and a direct call by the optimizer, which
 * would link the whole section into every binary that boxes a string. */
ScrDyn *(*scr_textcodec_box_fn)(ScrStr *s) = NULL;

/* The class name the string/inspect/JSON arms print: read off the codec
 * string's header (the `cap` marker), so naming a class links nothing. */
const char *scr_textcodec_name(const ScrDyn *d) {
  return ((const ScrStr *)d->v.handle.ptr)->cap == 0xFFFFFFF1u ? "TextEncoder" : "TextDecoder";
}

ScrDyn *scr_dyn_new_str(ScrStr *s) {
  /* The ABSENT string (a regex capture that did not participate, an undefined string slot)
   * IS Node's undefined: it crosses to the dyn tree as the undefined value. */
  if (scr_str_is_absent(s)) return scr_dyn_retain(scr_dyn_undefined());
  /* The two immortal strings new TextEncoder() / new TextDecoder() evaluate
   * to cross as a native handle, not as the plain "utf-8" they spell (see
   * the TextCodec section below). Two header loads on a path that already
   * allocates; an immortal literal's cap is its length, so only a codec string
   * has a cap this large. */
  if (s->cap >= 0xFFFD0000u) return scr_textcodec_box_fn(s); /* immortal or heap codec (cap marker) */
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_STR);
  d->v.str = scr_str_retain(s);
  return d;
}

/* SHARED DYN BOXES, for the typed-to-dyn conversion of a UNION value only (the union walkers call these; nothing else does, so a program
 * that boxes numbers some other way pays no check). A dyn number or string node is immutable once built, so -1, 0, 1 and the empty
 * string are one immortal node each, like the bool and null singletons: a padded parameter list converts to hundreds of thousands of
 * identical boxes otherwise. Exact bit pattern, so -0.0 and NaN allocate. The pacing estimator counts NUM as shared already; it
 * learns the empty STR in the same place. */
/* The union walkers box the padded entries of a parameter list through here (a store pads a 750-slot IN-list with {"", "", -1}): the
 * numbers must be the shared immortal boxes (a fresh node per padded -1 and 0 was 246,296 live at the mysql bench peak, ~9.9 MB). */
ScrDyn *scr_dyn_new_num_sh(double n) { return scr_dyn_new_num_kept(n); }

ScrDyn *scr_dyn_new_str_sh(ScrStr *s) {
  static ScrDyn empty;
  if (s->len == 0 && s->cap < 0xFFFD0000u && !scr_str_is_absent(s)) { /* the plain empty string; the absent marker and the codec strings keep their own handling */
    if (empty.rc != SIZE_MAX) {
      empty.rc = SIZE_MAX;
      empty.kind = SCR_DYN_STR;
      empty.v.str = scr_str_empty_obj(); /* immortal: never a counted string of the caller's */
    }
    return &empty;
  }
  return s->rc >= 2u ? scr_dyn_new_str_conv(s) : scr_dyn_new_str(s); /* a string held once cannot have another box */
}

/* SHARED BOXES OF A SHARED STRING, for the typed-to-dyn string leaf (the sc_td_ converters and the union walkers; no other boxing consults it).
 * A conversion boxes the string it is handed, and a string that many converted trees contain gets one 40-byte box per conversion: zapo's sqlite
 * send_group holds ~1,000 participant JIDs in ~509 converted participant lists at once, 509,920 boxes (20.4 MB) for ~1,000 distinct string blocks,
 * the string block's own count reading 509. A STR node is immutable, so a second box of the same block is the same value (=== on strings is by
 * value; Object.is, Map keys and inspect read the string, never the node), and the converter can hand out the box it already made.
 *
 * ZERO COST WHERE NOTHING IS SHARED: the cache is consulted only when the string block's own count is at least 2 (the emitted leaf and scr_dyn_new_str_sh test it), i.e. something
 * besides the caller's reference holds it. A string held once (a row value, a fresh substring) cannot have another box, and pays one load and one
 * compare. Only short strings (<= SCR_BXC_MAXLEN) take part.
 *
 * The cache is a direct-mapped table keyed by the string block's address. An entry OWNS one reference to its box (and so the box owns the string, which
 * therefore cannot be freed and reused under the entry's key). It is weak in effect, not in mechanism: every SCR_BXC_SWEEP_EVERY insertions a sweep drops
 * the entries whose box nothing else holds (rc == 1), so a box lives at most that many insertions past its last user, and a collision evicts. No
 * work is added to the death of any node. An audit build releases the entries at exit so the leak audit sees the cache as it sees any other owner. */
#ifndef SCR_BXC_BITS
#define SCR_BXC_BITS 12
#endif
#ifndef SCR_BXC_MAXLEN
#define SCR_BXC_MAXLEN 256u
#endif
#ifndef SCR_BXC_SWEEP_EVERY
#define SCR_BXC_SWEEP_EVERY 4096u
#endif
typedef struct { ScrStr *s; ScrDyn *box; } ScrBxcEnt;
static ScrBxcEnt scr_bxc[1u << SCR_BXC_BITS];
static unsigned scr_bxc_inserts;
static void scr_bxc_sweep(void) {
  for (unsigned i = 0; i < (1u << SCR_BXC_BITS); i++) {
    ScrBxcEnt *e = &scr_bxc[i];
    if (e->box != NULL && e->box->rc == 1) {
      ScrDyn *b = e->box;
      e->box = NULL;
      e->s = NULL;
      scr_dyn_release(b);
    }
  }
}
#ifdef SCR_RC_AUDIT
static void scr_bxc_teardown(void) {
  for (unsigned i = 0; i < (1u << SCR_BXC_BITS); i++) {
    ScrBxcEnt *e = &scr_bxc[i];
    if (e->box != NULL) {
      ScrDyn *b = e->box;
      e->box = NULL;
      e->s = NULL;
      scr_dyn_release(b);
    }
  }
}
#endif
/* The miss path, out of line so the hit path below is a leaf with nothing to save: only a short plain string takes part, and the absent marker and the codec strings
 * (whose boxes mean something else) never do. */
static __attribute__((noinline)) ScrDyn *scr_bxc_miss(ScrStr *s, ScrBxcEnt *e) {
  if (s->len > SCR_BXC_MAXLEN || s->cap >= 0xFFFD0000u || scr_str_is_absent(s)) return scr_dyn_new_str(s);
  ScrDyn *d = scr_dyn_new_str(s);
  ScrDyn *old = e->box;
  e->s = s;
  e->box = scr_dyn_retain(d);
  if (old != NULL) scr_dyn_release(old);
#ifdef SCR_RC_AUDIT
  {
    static int reg;
    if (!reg) { reg = 1; atexit(scr_bxc_teardown); }
  }
#endif
  if (++scr_bxc_inserts % SCR_BXC_SWEEP_EVERY == 0) scr_bxc_sweep();
  return d;
}
/* The caller (the emitted string leaf, scr_dyn_new_str_sh) has already seen the string's count is >= 2. An entry exists only for an eligible string, so the
 * hit needs no eligibility test: the key is the block's address, and the entry's box keeps that block alive, so the key cannot belong to another string. */
ScrDyn *scr_dyn_new_str_conv(ScrStr *s) {
  ScrBxcEnt *e = &scr_bxc[(unsigned)(((size_t)s >> 4) * 2654435761u) >> (32 - SCR_BXC_BITS)];
  if (e->s == s) {
    scr_dyn_phantom_note(); /* a shared handout is a slot with no new node behind it: it counts in the collector's pacing estimate like an immortal one */
    return scr_dyn_retain(e->box);
  }
  return scr_bxc_miss(s, e);
}

ScrDyn *scr_dyn_new_arr(void) {
  scr_ph_arm();
  return scr_dyn_alloc(SCR_DYN_ARR);
}

/* `new Array(n)` in the checked-dynamic tier — the spec's ArrayCreate. `n`
 * must be a valid array LENGTH (a non-negative integer below 2^32); NaN, a
 * fraction, a negative and 2^32 itself all throw V8's exact
 * `RangeError: Invalid array length`, which is catchable and pending on
 * return (callers check for NULL).
 *
 * The n slots read undefined. JS makes them HOLES and this tree makes them
 * the undefined value: the same stance scr_dyn_key_set's index growth
 * already took ("holes padding with undefined exactly like JS length
 * growth"), so length / index reads / join / JSON.stringify all answer
 * exactly and only the hole-vs-undefined observers (`i in a`,
 * Object.keys, forEach/map's skip) can tell. Returns +1. */
ScrDyn *scr_dyn_new_arr_len(double n) {
  if (!(n >= 0) || n > 4294967295.0 || n != (double)(uint32_t)n) {
    static const char msg[] = "Invalid array length";
    scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
    return NULL;
  }
  scr_ph_arm();
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_ARR);
  size_t len = (size_t)n;
  /* One reservation instead of len doubling pushes: the length is known. */
  if (len > d->v.arr.cap) {
    /* `new Array(n)` reaches here with n already range-checked against
     * JS's own 2^32-1; the uint32 cap's ceiling is lower and is enforced
     * on the same allocation guard. */
    ScrDyn **items =
        len > SCR_DYN_LEN_MAX ? NULL : realloc(d->v.arr.items, len * sizeof *items);
    if (!items) scr_json_oom();
#ifdef SCR_DYNCEN_ON
    scr_dyncen_note_grow(0, (long long)d->v.arr.cap, (long long)len,
                         (long long)sizeof *items);
#endif
    d->v.arr.items = items;
    d->v.arr.cap = (uint32_t)len;
  }
  for (size_t i = 0; i < len; i++) d->v.arr.items[i] = scr_dyn_retain(scr_dyn_absent()); /* holes */
  d->v.arr.len = len;
  return d;
}

/* The ONE-argument `new Array(v)` dispatch. JS reads a single argument as a
 * LENGTH when it is a number and as the array's one ELEMENT otherwise
 * (`new Array('3')` is `['3']`, not three holes) — a fact about the runtime
 * VALUE, so a static type that does not decide it (an implicit-any binding)
 * has to ask here rather than guess. Borrows v (NULL is the absent
 * argument, i.e. undefined — the element form). +1, NULL with the
 * RangeError pending. */
ScrDyn *scr_dyn_new_arr_ctor1(ScrDyn *v) {
  if (v != NULL && v->kind == SCR_DYN_NUM) return scr_dyn_new_arr_len(v->v.num);
  scr_ph_arm();
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_ARR);
  scr_dyn_arr_push(d, scr_dyn_retain(v != NULL ? v : scr_dyn_undefined()));
  return d;
}

ScrDyn *scr_dyn_new_obj(void) {
  scr_ph_arm();
  return scr_dyn_alloc(SCR_DYN_OBJ);
}

/* The prototype / wrapper / builtin-function machinery is the gated unit scr_dyn_proto.c; its constructor fills this in. NULL means
 * the program has no wrapper object and no prototype sentinel, so every forwarder answers "none". */
const ScrDynProtoOps *scr_dyn_proto_ops;
/* Object.prototype once a program has named it (scr_dyn_proto.c mints it), else NULL: nothing can have been put on it before that. */
ScrDyn *scr_dyn_object_proto_named;
const ScrDynFrozenOps *scr_dyn_frozen_ops;
ScrDyn *(*scr_function_ctor_hook)(ScrDyn *const *args, size_t argc) = NULL;
/* An immortal dyn (rc SIZE_MAX): never freed, so the RC audit does not count it live. */
void scr_dyn_make_immortal(ScrDyn *d) {
  d->rc = SIZE_MAX;
#ifdef SCR_RC_AUDIT
  scr_live_dyns--;
  scr_dyn_live_by_kind[d->kind]--;
#endif
}
const ScrDyn *scr_dyn_wrapper_prim(const ScrDyn *d) { return scr_dyn_proto_ops != NULL ? scr_dyn_proto_ops->wrapper_prim(d) : NULL; }
ScrDyn *scr_dyn_intrinsic_member(const ScrDyn *recv, const char *key, size_t key_len) {
  return scr_dyn_proto_ops != NULL ? scr_dyn_proto_ops->intrinsic_member(recv, key, key_len) : NULL;
}
static bool scr_dyn_is_intrinsic_proto(const ScrDyn *d) { return scr_dyn_proto_ops != NULL && scr_dyn_proto_ops->is_intrinsic(d); }

ScrDyn *scr_dyn_new_obj_null_proto(void) {
  scr_ph_arm();
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_OBJ);
  d->null_proto = true;
  return d;
}

/* The two above, chosen at RUN TIME. A record shape is STRUCTURAL, so
 * whether one of its instances has a null [[Prototype]] is a fact about
 * the INSTANCE and not about the shape: os.userInfo() builds one with
 * Object.create(null) and a value materialised out of a dynamic one
 * carries whatever its source carried. The record->dyn walker asks the
 * instance (the own-key mask's byte 0) and calls this; a shape no
 * crossing arms folds the flag to a constant at compile time and this
 * costs nothing. */
ScrDyn *scr_dyn_new_obj_flavor(int null_proto) {
  return null_proto ? scr_dyn_new_obj_null_proto() : scr_dyn_new_obj();
}

/* Is this value a null-prototype OBJECT? The dyn->record builder's probe:
 * the fact is per-INSTANCE, so it has to be read off the source value and
 * carried, and both backends ask it through this rather than off a byte
 * offset into ScrDyn (the LLVM lane's dyn plumbing is offset-literal, and
 * a flag's offset is not one of the three it already pins). */
int scr_dyn_is_null_proto(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_OBJ && d->null_proto ? 1 : 0;
}

/* The source object's [[Prototype]], retained (+1), or NULL — the
 * dyn->record builder's probe for IrRecordShape.srcproto. A record is a
 * monomorphic struct with nowhere to hold a chain, which is exactly why a
 * member the source only INHERITED could not be told from an own one on
 * the far side of a crossing; this is the one pointer that fixes it, and
 * it is the SAME object the source carried, so `new A(1)` and `new A(2)`
 * crossed into one shape still share one prototype and deepStrictEqual
 * still answers about their constructors. */
ScrDyn *scr_dyn_obj_proto_ref(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJ || scr_dyn_ext(d)->proto == NULL) return NULL;
  return scr_dyn_retain(scr_dyn_ext(d)->proto);
}

/* The record builder's INSTANCE lane: the declared members of a boxed class
 * instance, projected into a plain object the ordinary OBJ body then validates.
 *
 * `x as R` is erased in JS, so Node answers every member R declares from the
 * instance itself: a data field, a getter, a method, a member the class
 * inherited. Each is read through `kg` (the emitted sc_dyn_key_get, so a
 * run-time defineProperty table and the member table answer exactly as a plain
 * `x[k]` would), and a getter that throws propagates (NULL, exception pending).
 * An UNDEFINED answer is JS's absent read, so the key is not written and the OBJ
 * body's own absent handling decides it.
 *
 * What the instance OWNS and what it merely INHERITS stay apart, because
 * Object.keys / JSON.stringify / hasOwn of the built record read the mask the
 * OBJ body takes from `own` and `[[Prototype]]`: an own enumerable data member
 * (a declared field) is written as an own key; a getter or a method rides a
 * prototype object attached to the projection, which is exactly where the
 * class keeps it. `all_own` (a shape with an index signature) also carries
 * every other own enumerable key, which is the overflow Node would show.
 * +1, or NULL with the exception pending. */
/* The record builder's ENGINE lane: the declared members of an engine-held object (a row the embedded engine built), read
 * through the engine's own [[Get]] and projected into a plain object the ordinary OBJ body then validates. An absent
 * member is not written; `all_own` (an index signature) also carries every own enumerable key. +1, or NULL with the
 * exception pending. */
/* A method that reads `arguments` takes ONE dyn parameter holding every argument it was called with: the dyn array a
 * member-table call hands it. +1. */
ScrDyn *scr_dyn_pack_args(ScrDyn *const *args, size_t argc) {
  ScrDyn *a = scr_dyn_new_arr();
  for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(a, scr_dyn_retain((ScrDyn *)args[i]));
  return a;
}

/* An engine object's METHOD, read off it as a function value of the checked-dynamic tree: a SCR_DYN_FUNC box whose call is the
 * engine's `recv[name](...)` - receiver bound, arguments crossing in through the from-dyn rules and the result back out through the
 * dyn rules. The typed side then adapts it to the slot's declared signature like any boxed function. Reading `field.buffer` and
 * calling it is the program's `field.buffer()`: the member is looked up at the call, as Node does. */
static ScrDyn *scr_isl_bound_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *recv = (ScrDyn *)scr_box_get_ref(clo->caps[0]); /* +1 */
  ScrDyn *nm = (ScrDyn *)scr_box_get_ref(clo->caps[1]);   /* +1 */
  ScrDyn *r = scr_dyn_jsval_ops()->invoke(recv->v.jsval.cell, nm->v.str->data, args, argc, nm->v.str->data);
  scr_dyn_release(nm);
  scr_dyn_release(recv);
  return r; /* +1, or NULL with the engine's exception pending */
}

ScrDyn *scr_dyn_isl_bound_method(const ScrDyn *recv, const char *key, size_t len) {
  ScrClosure *clo = scr_closure_new((void *)scr_isl_bound_thunk, 2);
  clo->caps[0] = scr_box_new_dyn();
  scr_box_set_ref(clo->caps[0], scr_dyn_retain((ScrDyn *)recv));
  clo->caps[1] = scr_box_new_dyn();
  ScrStr *ns = scr_str_new(key, len);
  scr_box_set_ref(clo->caps[1], scr_dyn_new_str(ns));
  scr_str_release(ns);
  return scr_dyn_new_func(clo, scr_isl_bound_thunk, 0, "()", "bound");
}

/* An engine FUNCTION value as a function value of the checked-dynamic tree: a SCR_DYN_FUNC box whose call is the engine's `f(...)`, the
 * arguments crossing in through the from-dyn rules and the result back out through the dyn rules. What a typed function slot is
 * filled from when the engine hands it a callback (`next` in a typeCast). The box keeps the engine value alive; +1. */
static ScrDyn *scr_isl_call_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *f = (ScrDyn *)scr_box_get_ref(clo->caps[0]); /* +1 */
  ScrDyn *r = scr_dyn_jsval_ops()->call(f->v.jsval.cell, args, argc);
  scr_dyn_release(f);
  return r; /* +1, or NULL with the engine's exception pending */
}

/* ── identity of an engine function across crossings ───────────────────────────────────────────────────────────────────
 * Node hands the SAME function object each time `field.buffer` is read, and a function stored and cast again is the same function. The
 * typed side is filled by an adapter closure per cast, so the adapters the two engine boxes above produce are REMEMBERED, keyed by the
 * engine object (the receiver and member name for a bound method, the function itself for a plain one) and by the adapter's code (its
 * target signature), and found again by the same engine object.
 *
 * Bounded by liveness, not by count. The table does NOT own its adapters: an adapter carries a sentinel capture whose release unlinks
 * the entry, so an entry exists exactly while its adapter does. The engine object an entry names is kept alive by the adapter itself
 * (through its boxed function), never by the table, so there is no cycle and nothing outlives the typed value that holds it. */
typedef struct ScrFnAdEnt {
  struct ScrFnAdEnt *next;
  uintptr_t ident; /* the engine object's identity word */
  uint32_t hash;
  ScrStr *name; /* the member name (bound method), NULL for a plain function; owned */
  const void *code;
  ScrClosure *clo; /* the adapter: NOT owned (the entry dies with it) */
} ScrFnAdEnt;
static ScrFnAdEnt **scr_fnad_tab = NULL;
static size_t scr_fnad_cap = 0;
static size_t scr_fnad_count = 0;

static uint32_t scr_fnad_hash(uintptr_t ident, const ScrStr *name, const void *code) {
  uint64_t h = (uint64_t)ident * 0x9E3779B97F4A7C15ull ^ (uint64_t)(uintptr_t)code * 0xC2B2AE3D27D4EB4Full;
  if (name != NULL) {
    for (size_t i = 0; i < name->len; i++) h = (h ^ (uint8_t)name->data[i]) * 0x100000001B3ull;
  }
  return (uint32_t)(h ^ (h >> 32));
}

/* The engine identity a boxed function stands for, or false when it is not one of the two engine boxes. */
static bool scr_fnad_key(const ScrDyn *d, uintptr_t *ident, ScrStr **name) {
  if (d->kind != SCR_DYN_FUNC) return false;
  bool bound = scr_dyn_fn_thunk(d) == scr_isl_bound_thunk;
  if (!bound && scr_dyn_fn_thunk(d) != scr_isl_call_thunk) return false;
  ScrDyn *obj = (ScrDyn *)scr_box_get_ref(scr_dyn_fn_clo(d)->caps[0]); /* +1 */
  *ident = scr_dyn_jsval_ops()->ident(obj->v.jsval.cell);
  scr_dyn_release(obj);
  *name = NULL;
  if (bound) {
    ScrDyn *nm = (ScrDyn *)scr_box_get_ref(scr_dyn_fn_clo(d)->caps[1]);
    *name = scr_str_retain(nm->v.str);
    scr_dyn_release(nm);
  }
  return *ident != 0;
}

ScrClosure *scr_dyn_fn_adapter_find(const ScrDyn *d, const void *code) {
  uintptr_t ident;
  ScrStr *name;
  if (scr_fnad_count == 0 || !scr_fnad_key(d, &ident, &name)) return NULL;
  uint32_t h = scr_fnad_hash(ident, name, code);
  ScrClosure *hit = NULL;
  for (ScrFnAdEnt *e = scr_fnad_tab[h & (scr_fnad_cap - 1)]; e != NULL; e = e->next) {
    if (e->hash == h && e->ident == ident && e->code == code && (e->name == NULL) == (name == NULL) &&
        (name == NULL || (e->name->len == name->len && memcmp(e->name->data, name->data, name->len) == 0))) {
      hit = scr_closure_retain(e->clo);
      break;
    }
  }
  scr_str_release(name);
  return hit;
}

/* The sentinel capture of a remembered adapter: its release is the adapter's death. */
static void *scr_fnad_sentinel_retain(void *p) { return p; }
static void scr_fnad_sentinel_release(void *p) {
  ScrFnAdEnt *e = (ScrFnAdEnt *)p;
  ScrFnAdEnt **pp = &scr_fnad_tab[e->hash & (scr_fnad_cap - 1)];
  while (*pp != NULL && *pp != e) pp = &(*pp)->next;
  if (*pp == e) *pp = e->next;
  scr_fnad_count--;
  scr_str_release(e->name);
  free(e);
}

static void scr_fnad_grow(void) {
  size_t ncap = scr_fnad_cap == 0 ? 64 : scr_fnad_cap * 2;
  ScrFnAdEnt **nt = calloc(ncap, sizeof *nt);
  if (nt == NULL) {
    fprintf(stderr, "scriptc: out of memory\n");
    abort();
  }
  for (size_t i = 0; i < scr_fnad_cap; i++) {
    ScrFnAdEnt *e = scr_fnad_tab[i];
    while (e != NULL) {
      ScrFnAdEnt *nx = e->next;
      e->next = nt[e->hash & (ncap - 1)];
      nt[e->hash & (ncap - 1)] = e;
      e = nx;
    }
  }
  free(scr_fnad_tab);
  scr_fnad_tab = nt;
  scr_fnad_cap = ncap;
}

/* `adapter` was built with room for one more capture (caps[2]): the sentinel goes there. */
void scr_dyn_fn_adapter_remember(const ScrDyn *d, const void *code, ScrClosure *adapter) {
  uintptr_t ident;
  ScrStr *name;
  if (!scr_fnad_key(d, &ident, &name)) return;
  if (scr_fnad_count >= scr_fnad_cap * 2) scr_fnad_grow();
  ScrFnAdEnt *e = calloc(1, sizeof *e);
  if (e == NULL) {
    fprintf(stderr, "scriptc: out of memory\n");
    abort();
  }
  e->ident = ident;
  e->name = name; /* the +1 */
  e->code = code;
  e->clo = adapter;
  e->hash = scr_fnad_hash(ident, name, code);
  e->next = scr_fnad_tab[e->hash & (scr_fnad_cap - 1)];
  scr_fnad_tab[e->hash & (scr_fnad_cap - 1)] = e;
  scr_fnad_count++;
  ScrBox *sb = scr_box_new_obj(scr_fnad_sentinel_retain, scr_fnad_sentinel_release, NULL);
  scr_box_set_ref(sb, e); /* owns e: the box's release is the unlink */
  adapter->caps[2] = sb;
}

/* A function-typed member read as a VALUE (`const f = field.buffer`, `field.buffer === g`): the engine's function object itself, with no
 * receiver, as Node reads it - so a call through it has `this` undefined. `c` is a closure of the record's slot (borrowed); an adapter
 * of a bound engine method answers the adapter of the engine function it names (the same one every read), anything else answers itself.
 * +1. A member the engine will not read back (a getter that throws, a non-function) leaves the bound adapter as it is. */
ScrClosure *scr_fn_unbind(ScrClosure *c) {
  if (c == NULL || c->rc == SIZE_MAX || scr_closure_ncaps(c) < 2) return c == NULL ? NULL : scr_closure_retain(c);
  /* An adapter of a bound engine method holds two shared cells: caps[0] a FUNC cell, caps[1] a scalar cell with the call thunk. Any other
   * closure with two or more captures reaches this test too, and a COMPILED one may hold a capture by value, whose slot is a tagged pointer to
   * the value (scr_runtime.h, SCR_CAP_TAG_*), not a cell: reading it as one dereferences a pointer with the tag bits set. A tagged slot is
   * never an adapter's cell, so such a closure answers itself. */
  if (scr_cap_tag(c->caps[0]) != 0 || scr_cap_tag(c->caps[1]) != 0) return scr_closure_retain(c);
  ScrDynThunk th = scr_box_get_thunk((const ScrBox *)c->caps[1]);
  if (th != scr_isl_bound_thunk) return scr_closure_retain(c);
  ScrClosure *inner = (ScrClosure *)scr_box_get_ref((ScrBox *)c->caps[0]); /* +1 */
  ScrDyn *recv = (ScrDyn *)scr_box_get_ref((ScrBox *)inner->caps[0]);
  ScrDyn *nm = (ScrDyn *)scr_box_get_ref((ScrBox *)inner->caps[1]);
  scr_closure_release(inner);
  ScrDyn *fv = scr_dyn_jsval_ops()->key_get(recv->v.jsval.cell, nm->v.str);
  scr_dyn_release(recv);
  scr_dyn_release(nm);
  if (fv == NULL) {
    scr_exc_clear();
    return scr_closure_retain(c);
  }
  if (!scr_dyn_isl_is_function(fv)) {
    scr_dyn_release(fv);
    return scr_closure_retain(c);
  }
  ScrDyn *box = scr_dyn_isl_fn_box(fv);
  scr_dyn_release(fv);
  ScrClosure *hit = scr_dyn_fn_adapter_find(box, c->fn);
  if (hit == NULL) {
    /* the same adapter code over the engine function's own call: the shape every emitted adapter site builds */
    hit = scr_closure_new(c->fn, 3);
    hit->caps[0] = scr_box_new(SCR_BOX_FUNC);
    scr_box_set_ref(hit->caps[0], scr_closure_retain(scr_dyn_fn_clo(box)));
    hit->caps[1] = scr_box_new(SCR_BOX_F64);
    scr_box_set_thunk(hit->caps[1], scr_dyn_fn_thunk(box));
    scr_dyn_fn_adapter_remember(box, c->fn, hit);
  }
  scr_dyn_release(box);
  return hit;
}

bool scr_dyn_isl_is_u8(const ScrDyn *d) { return d->kind == SCR_DYN_JSVAL && scr_dyn_jsval_ops()->is_u8(d->v.jsval.cell); }

ScrBytes *scr_dyn_isl_exit_u8(const ScrDyn *d) { return scr_dyn_jsval_ops()->exit_u8(d->v.jsval.cell); }

int scr_dyn_isl_bin(const ScrDyn *d) { return d->kind == SCR_DYN_JSVAL ? scr_dyn_jsval_ops()->bin_kind(d->v.jsval.cell) : SCR_ISL_BIN_NONE; }

bool scr_dyn_isl_is_arraybuffer(const ScrDyn *d) { return scr_dyn_isl_bin(d) == SCR_ISL_BIN_BUFFER; }

/* ArrayBuffer.isView over an engine value: a typed array or a DataView. */
bool scr_dyn_isl_is_view(const ScrDyn *d) {
  int k = scr_dyn_isl_bin(d);
  return k >= 0 || k == SCR_ISL_BIN_DATAVIEW;
}

ScrBytes *scr_dyn_isl_exit_bin(const ScrDyn *d) { return scr_dyn_jsval_ops()->exit_bin(d->v.jsval.cell); }

bool scr_dyn_isl_is_function(const ScrDyn *d) { return d->kind == SCR_DYN_JSVAL && scr_dyn_isl_typeof_is(d, "function"); }

ScrDyn *scr_dyn_isl_fn_box(const ScrDyn *f) {
  ScrClosure *clo = scr_closure_new((void *)scr_isl_call_thunk, 1);
  clo->caps[0] = scr_box_new_dyn();
  scr_box_set_ref(clo->caps[0], scr_dyn_retain((ScrDyn *)f));
  return scr_dyn_new_func(clo, scr_isl_call_thunk, 0, "()", "anonymous");
}

/* A member the declared type calls a function: an engine function there is the method of its receiver, bound. Takes the +1 of `v`. */
static ScrDyn *scr_rec_fn_member(const ScrDyn *d, const char *key, size_t len, ScrDyn *v) {
  if (v->kind != SCR_DYN_JSVAL || !scr_dyn_isl_typeof_is(v, "function")) return v;
  ScrDyn *bound = scr_dyn_isl_bound_method(d, key, len);
  scr_dyn_release(v);
  return bound;
}

ScrDyn *scr_dyn_rec_from_jsval(const ScrDyn *d, const char *const *keys, const unsigned *lens, size_t n, bool all_own) {
  return scr_dyn_rec_from_jsval_fn(d, keys, lens, n, all_own, NULL);
}

ScrDyn *scr_dyn_rec_from_jsval_fn(const ScrDyn *d, const char *const *keys, const unsigned *lens, size_t n, bool all_own,
                                  const unsigned char *fn) {
  ScrDyn *o = scr_dyn_new_obj();
  if (all_own) {
    ScrDyn *ents = scr_dyn_objwalk(d, SCR_OBJWALK_ENTRIES);
    if (ents == NULL) {
      scr_dyn_release(o);
      return NULL;
    }
    for (size_t i = 0; i < ents->v.arr.len; i++) {
      const ScrDyn *pair = ents->v.arr.items[i];
      const ScrDyn *pk = pair->v.arr.items[0];
      ScrDyn *pv = scr_dyn_retain(pair->v.arr.items[1]);
      if (fn != NULL) {
        for (size_t j = 0; j < n; j++) {
          if (fn[j] && lens[j] == pk->v.str->len && memcmp(keys[j], pk->v.str->data, lens[j]) == 0) {
            pv = scr_rec_fn_member(d, keys[j], lens[j], pv);
            break;
          }
        }
      }
      scr_dyn_obj_set(o, pk->v.str->data, pk->v.str->len, pv);
    }
    scr_dyn_release(ents);
  }
  for (size_t i = 0; i < n; i++) {
    if (all_own && scr_dyn_obj_get(o, keys[i], lens[i]) != NULL) continue;
    ScrStr *k = scr_str_new(keys[i], lens[i]);
    ScrDyn *v = scr_dyn_isl_key_get(d, k);
    scr_str_release(k);
    if (v == NULL) {
      scr_dyn_release(o);
      return NULL;
    }
    if (v->kind == SCR_DYN_UNDEF) {
      scr_dyn_release(v);
      continue;
    }
    if (fn != NULL && fn[i]) v = scr_rec_fn_member(d, keys[i], lens[i], v);
    scr_dyn_obj_set_lit(o, keys[i], lens[i], v); /* takes the +1 */
  }
  return o;
}

ScrDyn *scr_dyn_rec_wide_inst(const ScrDyn *d, const char *const *keys, const unsigned *lens, size_t n,
                              bool all_own, ScrDyn *(*kg)(ScrDyn *, ScrStr *, bool)) {
  ScrDyn *o = scr_dyn_new_obj();
  ScrDyn *proto = NULL;
  if (all_own) {
    ScrDyn *ents = scr_dyn_objwalk(d, SCR_OBJWALK_ENTRIES);
    if (ents == NULL) {
      scr_dyn_release(o);
      return NULL;
    }
    for (size_t i = 0; i < ents->v.arr.len; i++) {
      const ScrDyn *pair = ents->v.arr.items[i];
      const ScrDyn *pk = pair->v.arr.items[0];
      scr_dyn_obj_set(o, pk->v.str->data, pk->v.str->len, scr_dyn_retain(pair->v.arr.items[1])); /* a run-time key: copied */
    }
    scr_dyn_release(ents);
  }
  for (size_t i = 0; i < n; i++) {
    const char *kd = keys[i];
    size_t kl = lens[i];
    if (all_own && scr_dyn_obj_get(o, kd, kl) != NULL) continue; /* an own key: already carried */
    ScrDyn *v;
    if (kg != NULL) {
      ScrStr *k = scr_str_new(kd, kl);
      v = kg((ScrDyn *)d, k, false);
      scr_str_release(k);
    } else {
      /* No emitted keyed read in this program (moduleInstanceLaneNeedsKg is false): a member the
       * table lists answers itself, and the shapes asked for hold no function and name nothing
       * Object.prototype answers, so a METHOD row can only be a lying declaration. */
      const ScrDynClassMember *lm = scr_dyn_objinst_member(d, kd, kl);
      if (lm != NULL && lm->get != NULL) {
        v = lm->get(d->v.inst.o);
      } else if (lm != NULL) {
        scr_dyn_objinst_fence(d, "a property read");
        v = NULL;
      } else if (scr_dyn_objinst_error_rooted(d)) {
        ScrStr *ek = scr_str_new(kd, kl);
        v = scr_dyn_error_member_get((ScrDyn *)d, ek);
        scr_str_release(ek);
      } else if (scr_dyn_objinst_class_of(d)->opaque) {
        scr_dyn_objinst_fence(d, "a property read");
        v = NULL;
      } else {
        v = scr_dyn_retain(scr_dyn_undefined());
      }
    }
    if (v == NULL) {
      scr_dyn_release(o);
      if (proto != NULL) scr_dyn_release(proto);
      return NULL;
    }
    const ScrDynClassMember *m = scr_dyn_objinst_member(d, kd, kl);
    if (v->kind == SCR_DYN_UNDEF && !(m != NULL && m->get != NULL && m->enumerable == 1)) {
      /* The absent read: the key is not written and the OBJ body decides. An own member the
       * table lists as present-when-undefined stays an own key holding undefined. */
      scr_dyn_release(v);
      continue;
    }
    if (v->kind == SCR_DYN_FUNC && ((m != NULL && m->call != NULL) || (m == NULL && kg != NULL))) {
      /* A METHOD: the record's field is a COPY, so a call through it has to reach the
       * INSTANCE. The member read hands back the unbound prototype function. A member the class table does not list but the keyed
       * read answered (an emitter's or a stream's `on`, `emit`, `pipe`: their API lives outside the table) is the same method. */
      ScrDyn *bound = scr_dyn_bound_method_to(v, d);
      scr_dyn_release(v);
      v = bound;
    }
    if (m != NULL && m->get != NULL && m->enumerable != 0) {
      scr_dyn_obj_set_lit(o, kd, kl, v); /* takes the +1 */
    } else {
      if (proto == NULL) proto = scr_dyn_new_obj();
      scr_dyn_obj_set_lit(proto, kd, kl, v);
    }
  }
  if (proto != NULL) {
    scr_dyn_obj_set_proto(o, proto);
    scr_dyn_release(proto);
  }
  return o;
}

/* [[Get]] along a saved [[Prototype]] chain, keyed by a ScrStr — the
 * record's miss path. Borrowed in, +1 out (NULL = the chain does not carry
 * the key). Both backends call it rather than reaching into ScrStr: the
 * LLVM lane pins three ScrDyn offsets and no ScrStr ones. */
ScrDyn *scr_dyn_proto_get_str(const ScrDyn *proto, const ScrStr *k) {
  if (proto == NULL || k == NULL) return NULL;
  ScrDyn *m = (ScrDyn *)scr_dyn_obj_data_get(proto, k->data, k->len);
  return m != NULL ? scr_dyn_retain(m) : NULL;
}

/* ...and the `in` half of the same question. */
int scr_dyn_proto_has_str(const ScrDyn *proto, const ScrStr *k) {
  if (proto == NULL || k == NULL) return 0;
  return scr_dyn_obj_data_get(proto, k->data, k->len) != NULL ? 1 : 0;
}

/* The same question keyed by a compiler-emitted literal: the record->dyn
 * walker asking whether the SOURCE's own chain still answers a member,
 * which is when there is nothing to demote and the chain can simply be
 * LINKED (one object, so [[Prototype]] identity survives the crossing). */
int scr_dyn_proto_has(const ScrDyn *proto, const char *k, size_t n) {
  if (proto == NULL) return 0;
  return scr_dyn_obj_data_get(proto, k, n) != NULL ? 1 : 0;
}

/* Buffer-ness is ONE fact with two homes: the PAYLOAD carries it
 * (ScrBytes.flavor, stamped by whichever constructor made the value) and
 * the dyn node re-asks it (ScrDyn.buffer, which every toString/coercion
 * branch reads). Deriving the second from the first is what keeps a
 * Buffer a Buffer across the boundary.
 *
 * It was NOT derived, and that was a silent wrong answer already on the
 * live path: `function f(b) { return b.toString("hex"); }` called with a
 * real Buffer answered "104,105" — the Uint8Array element join — where
 * Node answers "6869", with no diagnostic anywhere. The static spelling
 * of the same call was always right, so the two disagreed by which side
 * of an untyped parameter the value happened to be read on.
 *
 * SCR_BF_UNKNOWN stays PLAIN here rather than guessing: it is the
 * deliberate default for a producer nobody has classified (see the
 * header), and a guess would turn a named fence into a wrong string. */
static bool dyn_bytes_is_buffer(const ScrBytes *b) {
  return b != NULL && b->flavor == SCR_BF_BUFFER;
}

/* `u instanceof Uint8Array` over a checked-dynamic value.
 *
 * SCR_DYN_BYTES is not the answer on its own: DataView rides the SAME
 * u8 kind (types.ts maps it to bytes<u8> so the view can alias its
 * owner's storage), so a boxed DataView used to answer TRUE here where
 * Node answers false -- silently. The flavor the payload carries is the
 * discriminator, and it survives both boxing constructors (ref retains,
 * copy preserves). Never throws: DATAVIEW has exactly one producer, so
 * anything not stamped with it is not a DataView. */
static ScrDyn *scr_u8_proto; /* %Uint8Array.prototype% (defined with the constructor, below) */

bool scr_dyn_is_u8array(const ScrDyn *d) {
  if (d != NULL && d->kind == SCR_DYN_JSVAL) return scr_dyn_isl_bin(d) == SCR_BYTES_U8; /* an engine-held Uint8Array (a Buffer is one) */
  if (d != NULL && d->kind == SCR_DYN_OBJ && scr_u8_proto != NULL) {
    /* An object whose [[Prototype]] chain reaches %Uint8Array.prototype% (Buffer.prototype, Object.create(Uint8Array.prototype)):
     * an instance of Uint8Array by the chain, as OrdinaryHasInstance reads it. */
    const ScrDyn *p = scr_dyn_ext(d)->proto;
    for (size_t steps = 0; p != NULL && steps < SCR_PROTO_MAX_DEPTH; steps++) {
      if (p == scr_u8_proto) return true;
      if (p->kind != SCR_DYN_OBJ) break;
      p = scr_dyn_ext(p)->proto;
    }
    return false;
  }
  return d != NULL && d->kind == SCR_DYN_BYTES && d->v.bytes != NULL &&
         d->v.bytes->elem == SCR_BYTES_U8 && d->v.bytes->flavor != SCR_BF_DATAVIEW;
}

bool scr_dyn_is_typed(const ScrDyn *d, int elem) {
  if (d == NULL) return false;
  if (d->kind == SCR_DYN_JSVAL) return scr_dyn_isl_bin(d) == elem;
  if (d->kind != SCR_DYN_BYTES || d->v.bytes == NULL) return false;
  if (elem == SCR_ISL_BIN_DATAVIEW) return d->v.bytes->flavor == SCR_BF_DATAVIEW;
  return d->v.bytes->flavor != SCR_BF_DATAVIEW && (int)d->v.bytes->elem == elem;
}

/* The element test every SCR_DYN_BYTES match and extraction makes. The
 * kind names only "a typed view", since Uint8Array, Int8Array, the float
 * and bigint views and their clamped twin all box as SCR_DYN_BYTES; the
 * payload's element is what says which one. Borrowed; never throws. */
bool scr_dyn_bytes_is(const ScrDyn *d, ScrBytesElem elem) {
  return d != NULL && d->kind == SCR_DYN_BYTES && d->v.bytes != NULL &&
         d->v.bytes->elem == elem;
}

ScrDyn *scr_dyn_new_bytes_copy(const ScrBytes *b) {
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_BYTES);
  d->v.bytes = scr_bytes_copy(b); /* the CLONING constructor (flavor rides along) */
  d->buffer = dyn_bytes_is_buffer(d->v.bytes);
  return d;
}

ScrDyn *scr_dyn_new_bytes_ref(ScrBytes *b) {
  /* The static→dyn BOUNDARY constructor: one refcounted payload, two
   * views of it. Retaining (rather than copying) is what makes a write
   * through an untyped parameter reach the caller's buffer. */
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_BYTES);
  d->v.bytes = scr_bytes_retain(b);
  d->buffer = dyn_bytes_is_buffer(b);
  return d;
}

/* ── the boundary copy's ORIGIN ────────────────────────────────────────
 *
 * A static array or record that crosses into an `unknown` slot is COPIED
 * — different representations, which is exactly why bytes, maps,
 * closures, handles and class instances can SHARE and these two cannot:
 * a packed ScrArr of monomorphic slots and a C struct of mangled fields
 * against a ScrDyn** vector and a ScrDynEntry table.
 *
 * Recovering one back out used to build a SECOND static object. So
 * `back === original` read false, a write through either side was
 * invisible to the other, and a write made through the original since
 * the crossing was missing from the recovered value — every one of them
 * at exit 0 with no diagnostic.
 *
 * The copy now REMEMBERS the object it was made from, and the recovery
 * hands THAT object back instead of building a new one. It is the answer
 * the by-reference kinds already give (a boxed class instance recovers
 * as the same pointer — scr_dyn_objinst_ptr_of), reached without
 * changing what an ARR or OBJ node physically IS: all 86 runtime
 * functions that read `v.arr.*` or `v.obj.*` keep reading exactly what
 * they read before, and neither backend's hardcoded payload offsets
 * move.
 *
 * A SIDE TABLE rather than a field, because ScrDyn has no room for one:
 * the payload union is 32 bytes wide (the FUNC arm), the ARR arm is 16
 * and the OBJ arm 24, so an origin pointer plus its type key fits the
 * first and overflows the second; and the four flag bools sit exactly in
 * the padding between `kind` and the union, so a fifth would push the
 * union out by 8 bytes on EVERY dyn value in the program.
 *
 * The table is written only at the crossing that already calls
 * scr_dyn_mark_static_copy, and read only where `static_copy` is already
 * true — a bit every one of these paths has loaded anyway. A program
 * that never crosses an observable array or record never allocates it.
 *
 * The type key is the compiler's interned typeKey of the static type the
 * origin WAS, and it is load-bearing rather than tidy: the same dyn value
 * can be recovered at a DIFFERENT static type than it crossed at (a
 * widening `{a, b}` recovered as `{a}`), and handing back the origin
 * there would be a pointer of the wrong shape. A key mismatch falls
 * through to the fresh build that has always happened. It is the FUNC
 * box's `sig` and the MAP box's `tkey`, for the same job. */
typedef struct {
  ScrDyn *d;        /* the boundary copy — the key; NULL = empty slot */
  void *obj;        /* the static origin, RETAINED for the copy's lifetime */
  const char *tkey; /* compiler-emitted static literal; never owned */
  void (*release)(void *);
  const void *elemops; /* the converters of a union-element array's live view (ScrDynElemOps), or NULL; BIT 0 is the traced flag (dyn_origin_ent_traced), the ops are 8-aligned */
} ScrDynOriginEnt;

static ScrDynOriginEnt *dyn_origin_tab = NULL;
static size_t dyn_origin_cap = 0;  /* always a power of two, or 0 */
static size_t dyn_origin_len = 0;
/* How many origin entries name a COLLECTOR-VISIBLE origin (see dyn_origin_ent_traced). Zero in a program that never crosses one, which keeps the
 * collector's trace of a boundary copy to a load and a compare. */
static size_t dyn_origin_ntraced = 0;

/* The origin edge, seen by the collector. A boundary copy owns a counted reference to the static object it was made from, through this table, and
 * that edge was invisible: a cycle (instance -> field -> copy -> origin record -> instance) kept the instance's count above its internal
 * references forever, so it was never collected. An origin that is a cycle node (an ARRAY whose elements are traced, which is allocated
 * under a cycle header, or a record of a traced shape, which the compiler says so by emitting scr_dyn_origin_mark_t) is therefore a traced child
 * of the copy, and the collector's teardown of the copy does not release it again (it frees it itself when it is garbage, and the
 * decrement the trace made is the release when it is not). Any other origin (a leaf array, an untraced record, which are calloc'd or malloc'd
 * with no header) cannot be part of a cycle and keeps the plain counted reference. */
#define SCR_ORIGIN_TRACED 1u /* the flag's bit in ScrDynOriginEnt::elemops; stored at the mark, so asking costs no load of the origin */
static inline bool dyn_origin_ent_traced(const ScrDynOriginEnt *e) { return ((uintptr_t)e->elemops & SCR_ORIGIN_TRACED) != 0; }
static inline const void *dyn_origin_ent_ops(const ScrDynOriginEnt *e) { return (const void *)((uintptr_t)e->elemops & ~(uintptr_t)SCR_ORIGIN_TRACED); }

static size_t dyn_origin_hash(const ScrDyn *d) {
  /* Fibonacci scramble of the pointer: the low bits of a malloc'd
   * ScrDyn are near-constant (the allocator hands out one size class
   * here), so the raw pointer clusters catastrophically under a mask. */
  uint64_t x = (uint64_t)(uintptr_t)d;
  x *= 0x9E3779B97F4A7C15ull;
  return (size_t)(x >> 32);
}

/* The slot `d` occupies, or the first empty one on its probe path.
 * Linear probing with no tombstones: removal back-shifts (below), so a
 * probe stops at the first empty slot and never walks past a hole. */
static size_t dyn_origin_slot(const ScrDyn *d) {
  size_t mask = dyn_origin_cap - 1;
  size_t i = dyn_origin_hash(d) & mask;
  while (dyn_origin_tab[i].d != NULL && dyn_origin_tab[i].d != d) i = (i + 1) & mask;
  return i;
}

/* The table at exit. Unlike the constructor table above this one DOES
 * hold counted references — the origin of every boundary copy still
 * alive — so the release is not optional: without it the RC audit
 * reports each pinned origin as a leak, and the library lane would start
 * its next session holding objects from the previous one. */
static void dyn_origin_teardown(void) {
  /* Detach the table BEFORE releasing anything, for scr_dyn_origin_forget's
   * reason: a release here can re-enter this file, and it must find an
   * empty table rather than one being walked. Every entry is released from
   * the detached copy, so a re-entrant forget is a no-op instead of a
   * double free. */
  ScrDynOriginEnt *tab = dyn_origin_tab;
  size_t cap = dyn_origin_cap;
  dyn_origin_tab = NULL;
  dyn_origin_cap = 0;
  dyn_origin_len = 0;
  dyn_origin_ntraced = 0;
  for (size_t i = 0; i < cap; i++) {
    if (tab[i].d == NULL) continue;
    if (tab[i].release) tab[i].release(tab[i].obj);
  }
  free(tab);
}

static void dyn_origin_grow(void) {
  if (dyn_origin_cap == 0) scr_atexit(dyn_origin_teardown);
  size_t ncap = dyn_origin_cap ? dyn_origin_cap * 2 : 16;
  ScrDynOriginEnt *old = dyn_origin_tab;
  size_t ocap = dyn_origin_cap;
  ScrDynOriginEnt *nt = (ScrDynOriginEnt *)calloc(ncap, sizeof *nt);
  if (nt == NULL) scr_json_oom();
  dyn_origin_tab = nt;
  dyn_origin_cap = ncap;
  for (size_t i = 0; i < ocap; i++) {
    if (old[i].d == NULL) continue;
    dyn_origin_tab[dyn_origin_slot(old[i].d)] = old[i];
  }
  free(old);
}

/* scr_dyn_mark_static_copy over what this crossing BUILT: a node something else also holds (rc > 1: the
 * object a promoted view record is a view of) is not a copy of anything, and marking it would make the
 * view's own writes refuse. */
static void dyn_mark_fresh_copy(ScrDyn *d) {
  if (d == NULL || d->static_copy) return;
  if (d->kind == SCR_DYN_ARR) {
    d->static_copy = true;
    for (size_t i = 0; i < d->v.arr.len; i++) {
      ScrDyn *c = d->v.arr.items[i];
      if (c != NULL && (c->rc == 1 || c->rc == SIZE_MAX)) dyn_mark_fresh_copy(c);
    }
  } else if (d->kind == SCR_DYN_OBJ) {
    d->static_copy = true;
    for (size_t i = 0; i < d->v.obj.len; i++) {
      ScrDyn *c = d->v.obj.entries[i].value;
      if (c != NULL && (c->rc == 1 || c->rc == SIZE_MAX)) dyn_mark_fresh_copy(c);
    }
  }
}

static ScrDyn *dyn_origin_mark_x(ScrDyn *d, void *obj, const char *tkey, void *(*retain)(void *), void (*release)(void *), bool rectraced) {
  /* The crossing's whole effect: the existing static-copy mark over the
   * subtree, plus this node's origin. The mark comes FIRST because the
   * table is only ever consulted behind `static_copy`. */
  /* VIEW GRANT: a converter that answers an object which already EXISTED (a view record's own object,
   * which the view still holds: rc >= 2) did not build a copy, so there is nothing to mark and no
   * origin to remember - marking would turn the caller's real object into a "static copy". A fresh
   * copy is owned by this crossing alone (rc == 1). */
  if (d != NULL && d->rc != 1) return d;
  dyn_mark_fresh_copy(d);
  if (d == NULL || obj == NULL) return d;
  if (d->kind != SCR_DYN_ARR && d->kind != SCR_DYN_OBJ) return d;
  /* A module NAMESPACE snapshot carries `static_copy` too and is NOT a
   * boundary copy of anything the program can name; it never reaches
   * this constructor, and the kind gate above is not what keeps it out —
   * scr_dyn_mark_module_ns is a different entry point. Stated because
   * the two flags travel together everywhere else. */
  if (dyn_origin_len * 10 >= dyn_origin_cap * 7) dyn_origin_grow();
  /* The retain happens BEFORE the table is touched and the displaced
   * entry's release AFTER it is whole again — the reentrancy discipline
   * this whole table is written to, and the reason is in
   * scr_dyn_origin_forget's comment: either call can re-enter here. */
  void *taken = retain ? retain(obj) : obj;
  size_t i = dyn_origin_slot(d);
  ScrDynOriginEnt old = dyn_origin_tab[i];
  if (old.d == NULL) dyn_origin_len++;
  dyn_origin_tab[i].d = d;
  dyn_origin_tab[i].obj = taken;
  dyn_origin_tab[i].tkey = tkey;
  dyn_origin_tab[i].release = release;
  /* Whether the origin is a cycle node the collector can visit: a record or class of a traced shape (the compiler says so, rectraced), or an array whose
   * elements are traced (it is allocated under a cycle header; decided here, once). */
  uintptr_t fl = rectraced || (release == &scr_arr_release_v && ((const ScrArr *)taken)->elem == SCR_ELEM_REF && ((const ScrArr *)taken)->elem_trace != NULL) ? SCR_ORIGIN_TRACED : 0;
  dyn_origin_tab[i].elemops = (const void *)fl;
  if (fl) dyn_origin_ntraced++;
  if (old.d != NULL && dyn_origin_ent_traced(&old)) dyn_origin_ntraced--;
  /* Re-marking a node that already carries an origin: the LAST crossing
   * wins, which is the only one whose static value is still the one this
   * copy was built from. Cannot happen from the emitted crossing (the
   * converter hands back a fresh tree every time) and is handled rather
   * than asserted because nothing here should depend on that staying
   * true. */
  if (old.d != NULL && old.release) old.release(old.obj);
  return d;
}

ScrDyn *scr_dyn_origin_mark(ScrDyn *d, void *obj, const char *tkey, void *(*retain)(void *), void (*release)(void *)) {
  return dyn_origin_mark_x(d, obj, tkey, retain, release, false);
}

/* The same crossing for an origin the compiler knows is a cycle node (a record or class of a traced shape): the entry is born flagged, so the collector
 * follows the copy -> origin edge and no second table lookup is paid. */
ScrDyn *scr_dyn_origin_mark_t(ScrDyn *d, void *obj, const char *tkey, void *(*retain)(void *), void (*release)(void *)) {
  return dyn_origin_mark_x(d, obj, tkey, retain, release, true);
}

/* The crossing of a typed ARRAY whose source local is dead after this call (the compiler proves a single use). The origin exists so a
 * write through the copy, or a recovery of the original, reaches the object the program still names; when the call's temp and the dead
 * local are the ONLY references (rc == 2 here: the local and the operand temp), nothing can name it after the call, so the mark (and the
 * pin it takes on the source) is skipped and the source is freed when the local goes. Any other count (aliased, captured, in a field)
 * keeps the full mark. */
static inline bool dyn_origin_sole_array(const ScrDyn *d, void *obj, void (*release)(void *)) {
  return d != NULL && d->rc == 1 && obj != NULL && release == &scr_arr_release_v && ((ScrArr *)obj)->rc == 2;
}

ScrDyn *scr_dyn_origin_mark_own(ScrDyn *d, void *obj, const char *tkey, void *(*retain)(void *), void (*release)(void *)) {
  if (dyn_origin_sole_array(d, obj, release)) return d;
  return scr_dyn_origin_mark(d, obj, tkey, retain, release);
}

/* The trace of a boundary copy's origin edge (scr_dyn_trace). */
static void dyn_origin_trace(ScrDyn *d, ScrTraceVisit visit, void *ctx) {
  if (dyn_origin_cap == 0) return;
  const ScrDynOriginEnt *e = &dyn_origin_tab[dyn_origin_slot(d)];
  if (e->d == d && dyn_origin_ent_traced(e)) visit(e->obj, ctx);
}

void *scr_dyn_origin_take(const ScrDyn *d, const char *tkey) {
  /* The recovery's question: "was this copy made from a live <tkey>?".
   * Answers the origin at +1, or NULL — in which case the caller builds
   * the fresh object it has always built. */
  if (d == NULL || !d->static_copy || dyn_origin_cap == 0) return NULL;
  if (d->kind != SCR_DYN_ARR && d->kind != SCR_DYN_OBJ) return NULL;
  size_t i = dyn_origin_slot(d);
  ScrDynOriginEnt *e = &dyn_origin_tab[i];
  if (e->d == NULL) return NULL;
  /* Pointer equality first: both sides are the compiler's ONE interned
   * literal for a given typeKey within a TU, so the strcmp is the
   * cross-TU fallback and not the common path. */
  if (e->tkey != tkey && (e->tkey == NULL || tkey == NULL || strcmp(e->tkey, tkey) != 0)) return NULL;
  return e->obj; /* borrowed here; the emitted recovery retains it */
}

void *scr_dyn_origin_peek(const ScrDyn *d, int *is_array) {
  /* scr_dyn_origin_take without the type-key question. The recovery asks
   * "was this copy made from a live <tkey>?" because handing back an
   * origin of the wrong SHAPE would be a pointer the caller reads as
   * something it is not. A weak key asks only "which object is this copy
   * OF?", and the answer is one pointer whatever type key names it — so
   * comparing keys here could only turn a correct address into a NULL.
   *
   * `is_array` IS NOT A CONVENIENCE, and the reason it exists is a bug this
   * function carried for one afternoon before a review caught it. The obvious invariant —
   * "an SCR_DYN_ARR node's origin is an ScrArr, an SCR_DYN_OBJ node's is a
   * record" — IS FALSE. A TUPLE is an IR *record* whose to-dyn converter
   * builds `scr_dyn_new_arr()` (`emit-walkers.ts`, the record arm's
   * `if (shape.tuple)`), so a tuple lvalue crossing the boundary produces
   * an ARR node marked with a RECORD struct as its origin. Measured, not
   * argued: `const t: [number, string] = [1, "a"]` handed to a function
   * taking `object` emits
   *   scr_dyn_origin_mark(sc_td_0(v), (void *)v, "record:r0", …)
   * where `sc_td_0` returns `scr_dyn_new_arr()`. Casting that origin to
   * `ScrArr *` reads `elem_trace` at offset 48 of a record and then stamps
   * a field at offset 28 — or, worse, writes sixteen bytes BEFORE a
   * calloc'd acyclic record. That is exactly the stray store the per-kind
   * stamp rule exists to prevent, re-entered through the one kind pair
   * where the node kind and the origin kind disagree.
   *
   * The RELEASE FUNCTION is the honest test, and not a proxy for one: it
   * is the function that will actually be called to free this origin, so
   * `release == scr_arr_release_v` IS the statement "this object is
   * released as an ScrArr". Every array type gets that exact pair from
   * `rcAdapters` regardless of element type (`emit-types.ts`, the `array`
   * arm is one unconditional line), so the test is total. If the adapters
   * are ever renamed the answer becomes NULL and the caller refuses — a
   * cache miss, never a stray store, which is the direction a boundary
   * check must fail in. */
  if (is_array != NULL) *is_array = 0;
  if (d == NULL || !d->static_copy || dyn_origin_cap == 0) return NULL;
  if (d->kind != SCR_DYN_ARR && d->kind != SCR_DYN_OBJ) return NULL;
  size_t i = dyn_origin_slot(d);
  if (dyn_origin_tab[i].d == NULL) return NULL;
  if (is_array != NULL && dyn_origin_tab[i].release == &scr_arr_release_v) *is_array = 1;
  return dyn_origin_tab[i].obj;
}

/* from_collector: the collector's teardown of a white copy. A traced origin was visited by the trace, so it is accounted for (freed by the collector when
 * it is garbage too, released by the trace's own decrement when it is not): only the table entry goes, the origin is not released a second time. */
static void dyn_origin_forget_x(ScrDyn *d, bool from_collector) {
  /* Called from BOTH teardowns (scr_dyn_release's switch and the
   * collector's scr_dyn_gcfree), behind `static_copy`. Back-shift
   * deletion, so the probe path stays hole-free and no tombstone kind is
   * needed.
   *
   * THE RELEASE IS LAST, AND THAT ORDER IS LOAD-BEARING. Releasing the
   * origin runs an arbitrary amount of teardown: a record's `dyn` field,
   * or an array of dyn, can hold another boundary copy, whose own
   * teardown re-enters this function. If that happened while the slot was
   * still occupied, or mid-back-shift, the re-entrant call would walk a
   * probe path with a hole in it — and a re-entrant scr_dyn_origin_mark
   * could GROW the table and free the very array `dyn_origin_tab[i]` was
   * about to be written through. Emptying the slot and finishing the
   * shift first means the table is whole and consistent before any
   * foreign code runs. */
  if (dyn_origin_cap == 0) return;
  size_t mask = dyn_origin_cap - 1;
  size_t i = dyn_origin_slot(d);
  if (dyn_origin_tab[i].d == NULL) return;
  ScrDynOriginEnt gone = dyn_origin_tab[i];
  bool traced = dyn_origin_ent_traced(&gone);
  if (traced) dyn_origin_ntraced--;
  dyn_origin_tab[i].d = NULL;
  dyn_origin_len--;
  size_t j = i;
  for (;;) {
    j = (j + 1) & mask;
    ScrDyn *k = dyn_origin_tab[j].d;
    if (k == NULL) break;
    size_t want = dyn_origin_hash(k) & mask;
    /* Does slot j's entry belong at or before i on its probe path? */
    bool movable = (j > i) ? (want <= i || want > j) : (want <= i && want > j);
    if (movable) {
      dyn_origin_tab[i] = dyn_origin_tab[j];
      dyn_origin_tab[j].d = NULL;
      i = j;
    }
  }
  /* The table is whole again; now the origin may go, re-entrantly or not. */
  if (gone.release && !(traced && from_collector)) gone.release(gone.obj);
}

void scr_dyn_origin_forget(ScrDyn *d) { dyn_origin_forget_x(d, false); }

/* The live-view unit (scr_dyn_view.c) installs its operations here; NULL in a program that never links it. */
const ScrDynViewOps *scr_dyn_view_ops = NULL;

ScrDyn *scr_dyn_mark_static_copy(ScrDyn *d) {
  /* Only the two kinds the boundary actually copies carry the mark, and
   * the already-marked early exit keeps a shared sub-object from being
   * walked twice. */
  if (d == NULL || d->static_copy) return d;
  if (d->kind == SCR_DYN_ARR) {
    d->static_copy = true;
    for (size_t i = 0; i < d->v.arr.len; i++) scr_dyn_mark_static_copy(d->v.arr.items[i]);
  } else if (d->kind == SCR_DYN_OBJ) {
    d->static_copy = true;
    for (size_t i = 0; i < d->v.obj.len; i++) scr_dyn_mark_static_copy(d->v.obj.entries[i].value);
  }
  return d;
}

ScrDyn *scr_dyn_mark_module_ns(ScrDyn *d) {
  scr_dyn_mark_static_copy(d);
  if (d != NULL && d->kind == SCR_DYN_OBJ) d->module_ns = true;
  return d;
}

ScrDyn *scr_dyn_module_ns_finish(ScrDyn *d) {
  /* A module namespace has a null prototype (Object.getPrototypeOf answers null, `"toString" in ns` is false). */
  if (d != NULL && d->kind == SCR_DYN_OBJ) d->null_proto = true;
  return scr_dyn_retain(scr_dyn_mark_module_ns(d)); /* +1 */
}

/* Object.isFrozen (which 0) / Object.isSealed (1) / Object.isExtensible (2) over a checked-dynamic value. A primitive is frozen, sealed and
 * not extensible (ES2015); a module namespace is sealed (every key non-configurable) but not frozen (its data keys stay writable) and not
 * extensible; a frozen dyn array answers all three as frozen; every other dynamic object or array is an ordinary extensible one. */
bool scr_dyn_integrity(const ScrDyn *d, double which) {
  bool frozen = false, sealed = false, ext = true;
  switch (d == NULL ? SCR_DYN_UNDEF : d->kind) {
  case SCR_DYN_OBJ:
    if (d->module_ns) { sealed = true; ext = false; }
    break;
  case SCR_DYN_ARR:
    if (d->null_proto) { frozen = sealed = true; ext = false; }
    break;
  case SCR_DYN_FUNC:
  case SCR_DYN_MAP:
  case SCR_DYN_PROMISE:
  case SCR_DYN_BYTES:
  case SCR_DYN_ARRBUF:
  case SCR_DYN_HANDLE:
  case SCR_DYN_OBJINST:
  case SCR_DYN_PROXY:
  case SCR_DYN_JSVAL:
    break;
  default: /* null, undefined, boolean, number, string, bigint */
    frozen = sealed = true; ext = false;
    break;
  }
  return which == 0.0 ? frozen : which == 1.0 ? sealed : ext;
}

ScrDyn *scr_dyn_new_buffer_copy(const ScrBytes *b) {
  ScrDyn *d = scr_dyn_new_bytes_copy(b);
  d->buffer = true;
  return d;
}

ScrBytes *scr_dyn_bytes_copy_out(const ScrDyn *d) {
  return scr_bytes_copy(d->v.bytes); /* extraction copies too (+1) */
}

ScrBytes *scr_dyn_bytes_unbox(const ScrDyn *d) {
  /* `u as Uint8Array` / `u as Buffer`: the SAME payload back, retained.
   * This is scr_dyn_arrbuf_unbox's rule asked of the VIEW kind, and the
   * two arms had drifted apart: the static->dyn direction has always
   * aliased (scr_dyn_new_bytes_ref, "one refcounted payload, two views of
   * it"), so copying on the way OUT made the round trip lose the object.
   * `(u as Buffer) === b` answered false where Node answers true, and a
   * write through the recovered value landed on a copy nobody could read
   * while SC1101's hint and scr_dyn_static_copy_refuse's text both
   * promise, unqualified, that "a Uint8Array or Buffer crosses by
   * REFERENCE and its writes do land". They do now.
   *
   * A copy also flattened a VIEW: a subarray/DataView payload keeps its
   * window and its `backing` link, and scr_bytes_copy produced a
   * standalone buffer instead, which is the same silent detach the
   * ArrayBuffer arm above refuses by name. */
  return scr_bytes_retain(d->v.bytes);
}

/* ── the data-chunk encoding window (setEncoding) ─────────────────────
 * Node's readable setEncoding turns 'data' payloads into strings. The
 * delivery ABI carries bytes; the FIRING site (which owns the handle and
 * its encoding flag) opens a window around the listener pass and the
 * boxing helpers below answer string-flavored chunks inside it — the
 * ambient-receiver pattern, one flag instead of a threaded parameter.
 * Per-chunk utf8 decode: a multibyte character split across chunks does
 * not re-join (Node's StringDecoder holds the partial byte); ASCII-clean
 * bodies — the overwhelming test shape — are exact. */
static bool scr_dyn_chunk_utf8;
void scr_dyn_chunk_enc(bool utf8) { scr_dyn_chunk_utf8 = utf8; }

/* One 'data' payload as the dyn value the current window dictates:
 * a Buffer-flavored bytes box, or a string inside a setEncoding window. */
ScrDyn *scr_dyn_new_chunk(const ScrBytes *b) {
  if (scr_dyn_chunk_utf8) {
    ScrStr *s = scr_str_new((const char *)b->data, b->len);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  return scr_dyn_new_buffer_copy(b);
}

/* The Function.prototype.toString sentinels. Only their ADDRESSES matter;
 * the contents are documentation for a debugger. */
const char SCR_FN_SRC_NATIVE[] = "<native>";
const char SCR_FN_SRC_BOUND[] = "<bound>";

/* A boxed static function value (the compiler's static→dyn converters).
 * Ownership of the closure MOVES in; sig/name/src are static literals.
 *
 * A NULL `name` is not "no name", it is "this SITE could not name it":
 * the walker-built boxes (a function reaching dyn as a record field, a
 * union arm) hold a bare closure and have nothing to name it from. The
 * closure's entry point does, through the program's emitted name table
 * — which is keyed on exactly that pointer for exactly this reason
 * (scr_runtime.h, ScrFnName). Still NULL after the lookup means the
 * function really is anonymous, and the renderers already say so. */
/* ── the function descriptors ─────────────────────────────────────────────
 * One ScrFnDesc per distinct (thunk, sig, name, src, arity word) a program boxes, made on first use and never freed (a few hundred records of 24
 * bytes). Two levels: a small direct-mapped cache keyed on the INPUTS of scr_dyn_new_func_src -- the closure's entry, the thunk, the three
 * literals and the arity -- answers the steady state with one compare chain and no table lookup, and skips the two name-table lookups the
 * old path made on every box (scr_fn_name_of, scr_fn_code_of); behind it a hash table of the records themselves, compared whole, makes
 * the record unique. The cache is flushed when the name table is installed again (scr_fn_names_epoch), because the name and the kind code
 * it caches come out of that table. */
extern unsigned scr_fn_names_epoch_v;
/* 4-WAY SET-ASSOCIATIVE, 64 sets. The cache was direct-mapped with 128 slots indexed by a xor of shifted pointers, and measured on the real apps it missed 4-33% of
 * the function boxes (postgres 32.8% after an unrelated change moved the code): two hot box sites whose indexes collide evict each other on EVERY call, and which pairs
 * collide is decided by code addresses. Now the set comes from the HIGH bits of a multiplicative hash of the three pointers that tell sites apart, and a set holds four
 * tuples, so a collision needs five hot sites in one set. A hit still compares the WHOLE tuple, so the answer is exact whatever the hash does. */
#define SCR_FD_SETS 64u
#define SCR_FD_WAYS 4u
typedef struct {
  const void *entry;
  ScrDynThunk thunk;
  const char *sig, *name, *src;
  uint32_t arity;
  unsigned epoch;
  const ScrFnDesc *desc;
} ScrFdWay;
static ScrFdWay scr_fd_cache[SCR_FD_SETS][SCR_FD_WAYS];
static uint8_t scr_fd_victim[SCR_FD_SETS];
#ifdef SCR_FD_STAT
/* LAB ONLY (never in a shipped build): -DSCR_FD_STAT prints the box count and the cache misses at exit, to stderr. */
static unsigned long long scr_fd_stat_calls, scr_fd_stat_miss;
__attribute__((destructor)) static void scr_fd_stat_report(void) {
  fprintf(stderr, "SCR_FD_STAT calls=%llu miss=%llu\n", scr_fd_stat_calls, scr_fd_stat_miss);
}
#endif
static const ScrFnDesc **scr_fd_tab; /* open addressing; a power of two */
static size_t scr_fd_cap, scr_fd_len;
static ScrFnDesc *scr_fd_chunk;
static size_t scr_fd_chunk_left;

static size_t scr_fd_hash(const ScrFnDesc *d) {
  uint64_t x = (uint64_t)(uintptr_t)d->thunk;
  x = x * 0x9e3779b97f4a7c15ull + (uint32_t)d->sig;
  x = x * 0x9e3779b97f4a7c15ull + (uint32_t)d->name;
  x = x * 0x9e3779b97f4a7c15ull + (uint32_t)d->src;
  x = x * 0x9e3779b97f4a7c15ull + d->arity;
  x ^= x >> 29;
  return (size_t)x;
}

static const ScrFnDesc *scr_fd_intern(const ScrFnDesc *want) {
  if (scr_fd_len * 2 >= scr_fd_cap) {
    size_t ncap = scr_fd_cap ? scr_fd_cap * 2 : 256;
    const ScrFnDesc **nt = (const ScrFnDesc **)calloc(ncap, sizeof *nt);
    if (nt == NULL) scr_trap("scriptc: out of memory\n");
    for (size_t i = 0; i < scr_fd_cap; i++) {
      const ScrFnDesc *e = scr_fd_tab[i];
      if (e == NULL) continue;
      size_t k = scr_fd_hash(e) & (ncap - 1);
      while (nt[k] != NULL) k = (k + 1) & (ncap - 1);
      nt[k] = e;
    }
    free(scr_fd_tab);
    scr_fd_tab = nt;
    scr_fd_cap = ncap;
  }
  size_t k = scr_fd_hash(want) & (scr_fd_cap - 1);
  while (scr_fd_tab[k] != NULL) {
    const ScrFnDesc *e = scr_fd_tab[k];
    if (e->thunk == want->thunk && e->sig == want->sig && e->name == want->name && e->src == want->src && e->arity == want->arity) return e;
    k = (k + 1) & (scr_fd_cap - 1);
  }
  if (scr_fd_chunk_left == 0) {
    scr_fd_chunk = (ScrFnDesc *)malloc(170 * sizeof(ScrFnDesc));
    if (scr_fd_chunk == NULL) scr_trap("scriptc: out of memory\n");
    scr_fd_chunk_left = 170;
  }
  ScrFnDesc *nd = scr_fd_chunk++;
  scr_fd_chunk_left--;
  *nd = *want;
  scr_fd_tab[k] = nd;
  scr_fd_len++;
  return nd;
}

/* A box of `clo` described by `desc`. The closure IS the value when it carries no other descriptor yet (it then caches this one) or already carries
 * this very one; a closure boxed at another static type gets a stand-alone node over it. `clo`'s reference moves into the answer either way. */
static ScrDyn *scr_fn_box(ScrClosure *clo, const ScrFnDesc *desc) {
  if (clo != NULL) {
    const void *have = scr_closure_desc(clo);
    if (have == NULL) scr_closure_set_desc(clo, desc);
    if (have == NULL || have == (const void *)desc) return (ScrDyn *)(uintptr_t)clo;
  }
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_FUNC);
  d->v.fn.clo = clo;
  d->v.fn.desc = desc;
  return d;
}

ScrDyn *scr_dyn_new_func_src(ScrClosure *clo, ScrDynThunk thunk, uint32_t arity, const char *sig, const char *name,
                             const char *src) {
  const void *entry = clo != NULL ? clo->fn : NULL;
  const unsigned epoch = scr_fn_names_epoch_v;
  /* The set. ENTRY and SRC tell box sites apart (the thunk and signature belong to the TYPE and are shared by most sites). A plain sum of the two products
   * is an arithmetic progression across sites laid out at fixed strides, and for some strides the step cancels in the top bits (measured: all 40 sites of a
   * program in ONE set), so a xor-fold sits between two multiplications. The top 6 bits of the result: SCR_FD_SETS == 64. */
  uint64_t hx = (uint64_t)(uintptr_t)entry * 0x9E3779B97F4A7C15ull;
  hx ^= (uint64_t)(uintptr_t)src * 0xC2B2AE3D27D4EB4Full;
  hx ^= hx >> 32;
  hx *= 0x165667B19E3779F9ull;
  const size_t set = (size_t)(hx >> 58);
  ScrFdWay *ways = scr_fd_cache[set];
#ifdef SCR_FD_STAT
  scr_fd_stat_calls++;
#endif
  for (unsigned wi = 0; wi < SCR_FD_WAYS; wi++) {
    ScrFdWay *w = &ways[wi];
    if (w->entry == entry && w->src == src && w->thunk == thunk && w->sig == sig && w->name == name && w->arity == arity && w->epoch == epoch &&
        w->desc != NULL) {
      return scr_fn_box(clo, w->desc);
    }
  }
#ifdef SCR_FD_STAT
  scr_fd_stat_miss++;
#endif
  /* NEVER NULL, and the box refuses to exist rather than carry one. The
   * emitted dynCheck for a function type reaches straight for
   * `strcmp(scr_dyn_fn_sig(d), "<typeKey>")` -- so a NULL stored here is a
   * segfault inside GENERATED code, naming no unit and no line, which is
   * exactly how it was found and is the worst diagnostic shape this
   * project has.
   *
   * Substituting the empty string here (what this line used to do) makes
   * the crash go away and makes the DEFECT unnameable: a runtime unit
   * that forgot its signature ships a box that silently takes the
   * per-target adapter forever, and nothing ever says so. A missing
   * signature is a violation of THIS function's contract by its CALLER,
   * so it is answered where the Map box already answers the identical
   * question about its missing type key -- a trap, at the mint, naming
   * the box. The trap is uncatchable on purpose: a catchable throw from
   * a boxing conversion has no site to be caught at. */
  /* …and the same trap, widened rather than duplicated, now that the
   * three literals are stored as 32-bit offsets from the cycle anchor.
   * scr_rva_fits is the ROUND TRIP, not a range guess: the contract these
   * three carry is "a static compiler-emitted literal, never freed", and
   * a pointer that is not one is answered here, at the mint, naming the
   * box -- rather than by a wild read at the first
   * Function.prototype.toString. Widening the existing condition keeps
   * the count of uncatchable abort CALL SITES exactly where it was. */
  if (sig == NULL || !scr_rva_fits(sig) || !scr_rva_fits(name) || !scr_rva_fits(src)) {
    /* TWO whole format strings, not one with a word spliced in, and ONE
     * call site. dyn-fn-sig-contract.test.ts byte-scans the compiled
     * BINARY for "was minted with no signature", because a literal in
     * the image is the only direct evidence that this guard was linked
     * into that build — a sentence assembled at runtime out of "%s" is
     * invisible to it. And one call site keeps the uncatchable-abort
     * census where it was. */
    scr_trap_fmt(sig == NULL
                     ? "scriptc: internal error: a dyn function box was minted with no signature"
                       " (name=%s)\n"
                     : "scriptc: internal error: a dyn function box was minted with a"
                       " NON-STATIC signature, name or source (name=%s); the three are stored"
                       " as 32-bit offsets from the cycle anchor and only a static literal in"
                       " this image round-trips through one\n",
                 name != NULL ? name : "<anonymous>");
  }
  ScrFnDesc want;
  memset(&want, 0, sizeof want);
  want.thunk = thunk;
  want.sig = scr_rva_of(sig);
  {
    const char *n = (name != NULL || clo == NULL) ? name : scr_fn_name_of(clo->fn);
    /* The name table's entries are static literals too, but this one did
     * not go through the check above — it came out of a lookup. */
    if (!scr_rva_fits(n)) n = NULL;
    want.name = scr_rva_of(n);
  }
  want.src = scr_rva_of(src);
  /* The kind code (SCR_FNK_*) rides in the top of the arity word. A
   * compiled closure's code comes from the program's own name table; a box
   * the runtime builds itself (a bound function) passes its code in `arity`. */
  want.arity = (arity & 0xffffffu) | ((uint32_t)(clo != NULL ? scr_fn_code_of(clo->fn) : 0u) << SCR_FNK_SHIFT) | (arity & 0x3f000000u);
  const ScrFnDesc *desc = scr_fd_intern(&want);
  {
    /* an empty way first (a stale-epoch way counts as free), else the set's round-robin victim */
    unsigned slot = SCR_FD_WAYS;
    for (unsigned wi = 0; wi < SCR_FD_WAYS; wi++)
      if (ways[wi].desc == NULL || ways[wi].epoch != epoch) { slot = wi; break; }
    if (slot == SCR_FD_WAYS) slot = scr_fd_victim[set]++ & (SCR_FD_WAYS - 1u);
    ScrFdWay *w = &ways[slot];
    w->entry = entry;
    w->thunk = thunk;
    w->sig = sig;
    w->name = name;
    w->src = src;
    w->arity = arity;
    w->epoch = epoch;
    w->desc = desc;
  }
  return scr_fn_box(clo, desc);
}

/* The RUNTIME's own boxing spelling: every closure minted here is native
 * glue (a stream completion callback, the immediate thunk, the callbackify
 * wrapper), so `[native code]` is the truthful answer and the box says so
 * rather than leaving the slot ambiguous. */
ScrDyn *scr_dyn_new_func(ScrClosure *clo, ScrDynThunk thunk, uint32_t arity, const char *sig, const char *name) {
  /* The SILENT twin of the NULL signature, and the reason this spelling
   * exists separately from _src at all. A box minted HERE holds a dyn
   * thunk in `clo->fn` -- the closure's C entry point takes
   * (ScrClosure *, ScrDyn *const *, size_t) and nothing else. The
   * compiler's exact-signature branch
   *
   *     if (strcmp(scr_dyn_fn_sig(d), "func(f64,dyn)=>void") == 0)
   *         return scr_closure_retain(scr_dyn_fn_clo(d));
   *
   * UNWRAPS the closure and calls `clo->fn` through the STATIC C
   * signature that type key names. So a runtime sig that happens to
   * equal a compiler type key is a call through the wrong signature: a
   * crash, or worse a silent one, inside emitted code naming no unit --
   * the same shape as the NULL, one strcmp later. `typeKey` spells every
   * function type `func(...)=>...` (ir/nodes.ts), and no human-readable
   * spelling starts that way, which is the convention scr_stream.c,
   * scr_dc.c and scr_ws_dispatch.c already follow in comments. This is
   * that convention made checkable. The COMPILER's boxes carry real type
   * keys and go through _src, which is untouched. */
  if (sig != NULL && strncmp(sig, "func(", 5) == 0) {
    scr_trap_fmt("scriptc: internal error: a runtime-minted dyn function box was given the compiler type "
                 "key '%s' as its signature (name=%s); the emitted dynCheck would unwrap its closure and "
                 "call the dyn thunk through that static C signature\n",
                 sig, name != NULL ? name : "<anonymous>");
  }
  return scr_dyn_new_func_src(clo, thunk, arity, sig, name, SCR_FN_SRC_NATIVE);
}

/* Function.prototype.toString — the ONE renderer (scr_runtime.h). JS
 * answers a function's SOURCE TEXT; `[native code]` is right only for a
 * function that has none, and a box that carries neither has no honest
 * answer at all, so it refuses instead of guessing. Never returns NULL:
 * the refusal is a TRAP, not a catchable throw. A catchable one would be
 * worse than the bug it replaces — the display walkers append the empty
 * string and leave the exception pending, and their call sites are not
 * in the may-throw seed, so `console.log(String(f))` would print a blank
 * line and exit 0. Silent is exactly what this whole item is about. The
 * circular-structure conversion trap two hundred lines up is the same
 * stance for the same reason. */
static bool dyn_fn_is_bound_box(const ScrDyn *fn);

/* A function value's OWN `toString` (an expando the program wrote), run with the function as `this`: the text it
 * answers, +1; NULL with no exception when there is none, NULL with the exception pending when it threw. */
/* Installed when the first function own-property table is allocated (scr_dyn_fn_props): until then no function can carry an own
 * `toString`, and the always-linked ToString renderer below reaches none of the dyn call machinery. */
ScrStr *(*scr_fn_own_tostring_hook)(const ScrDyn *d) = NULL;

ScrStr *scr_dyn_fn_own_tostring(const ScrDyn *d) {
  ScrDyn *m = scr_dyn_fn_get(d, "toString", 8);
  if (m == NULL) return NULL;
  if (m->kind != SCR_DYN_FUNC) {
    scr_dyn_release(m);
    return NULL;
  }
  scr_dyn_this_push_dyn(d);
  ScrDyn *r = scr_dyn_call(m, NULL, 0, "toString");
  scr_dyn_this_pop();
  scr_dyn_release(m);
  if (r == NULL) return NULL;
  ScrStr *out = r->kind == SCR_DYN_STR ? scr_str_retain(r->v.str) : scr_dyn_string_coerce(r);
  scr_dyn_release(r);
  return out;
}

ScrStr *scr_fn_to_string(const ScrDyn *d) {
  /* ToString calls the function's `toString`: an OWN one (an expando) wins over the source text. A throw inside it
   * stays pending and the text is empty (this renderer never answers NULL). */
  if (scr_fn_own_tostring_hook != NULL) {
    ScrStr *own = scr_fn_own_tostring_hook(d);
    if (own != NULL) return own;
    if (scr_exc_pending()) return scr_str_new("", 0);
  }
  const char *src = scr_dyn_fn_src(d);
  if (src == NULL && scr_dyn_class_ops != NULL) {
    /* A CLASS VALUE: Node prints the class source, which the class unit's `%dynSrc` row carries. */
    ScrStr *ct = scr_dyn_class_ops->class_text(d);
    if (ct != NULL) return ct;
  }
  if (src == NULL && scr_fn_text_row_hook != NULL) {
    /* A box minted where the creation site was not provable still names a closure whose text the build's table carries. */
    const char *row = scr_fn_text_row_hook(scr_dyn_fn_clo(d));
    if (row != NULL) return scr_str_new(row, strlen(row));
  }
  if (src == NULL) {
    /* A compiled user function whose source text this build did not
     * carry. Printing `[native code]` here would be a silent lie about a
     * function that HAS source — name the boundary and stop. */
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "scriptc: Function.prototype.toString on '");
    scr_jb_puts(&b, scr_dyn_fn_name(d) ? scr_dyn_fn_name(d) : "(anonymous)");
    scr_jb_puts(&b, "': this build carries no source text for that function value, and JS answers a "
                    "function's source text -- '[native code]' would be a wrong answer for a function "
                    "compiled from one. The text rides along where the value's CREATION SITE is "
                    "provable (a JavaScript function, arrow, class, method, or a binding holding one); "
                    "it does not where the compiler cannot see which function a value is, and a "
                    "TypeScript source carries none at all (Node stringifies a .ts program's functions "
                    "type-STRIPPED, so the file's own text would be the wrong answer there).\n");
    /* scr_jb_finish NUL-terminates, and scr_trap never returns, so the
     * string outliving the call is the point rather than a leak. */
    scr_trap(scr_jb_finish(&b)->data); /* _Noreturn */
  }
  if (src == SCR_FN_SRC_BOUND) {
    /* Node prints a bound function WITHOUT its name: `f.bind(o).name` is
     * "bound f", but its toString is the nameless native form. */
    static const char f[] = "function () { [native code] }";
    return scr_str_new(f, sizeof f - 1);
  }
  if (src == SCR_FN_SRC_NATIVE && dyn_fn_is_bound_box(d)) {
    /* A runtime-minted bound function prints the nameless native form, like the
     * SCR_FN_SRC_BOUND arm above (its name is "bound <target>", not its text). */
    static const char bf[] = "function () { [native code] }";
    return scr_str_new(bf, sizeof bf - 1);
  }
  if (src == SCR_FN_SRC_NATIVE) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "function ");
    if (scr_dyn_fn_name(d)) scr_jb_puts(&b, scr_dyn_fn_name(d));
    scr_jb_puts(&b, "() { [native code] }");
    return scr_jb_finish(&b);
  }
  return scr_str_new(src, strlen(src));
}

/* Calling a dyn value: kind check (Node's "<what> is not a function"
 * TypeError, catchable), then the boxed thunk — per-argument validation
 * into the closure's declared parameter types lives THERE (the thunk is
 * compiled per signature). Args borrowed; result owned (+1) or NULL with
 * the exception pending. */
/* The builtin constructor function values (scr_dyn_proto.c, linked only by a program that reads Object/Array as values or a prototype):
 * that unit registers itself here, and the unit that answers a plain object's or an array's `.constructor` (scr_dyn_invoke.c, itself
 * link-gated) reads it. The variable lives HERE, in the unit every dynamic program links, so the provider links with or without the
 * reader; NULL leaves the previous answer in a program that never links the provider. */
ScrDyn *(*scr_builtin_ctor_provider)(double which) = NULL;

#ifdef SCR_CALLREUSE
bool scr_cr_watch;
#endif
ScrDyn *scr_dyn_call(const ScrDyn *d, ScrDyn *const *args, size_t argc, const char *what) {
#ifdef SCR_CALLREUSE
  if (__builtin_expect(scr_cr_watch, 0)) scr_cr_door(d->kind == SCR_DYN_FUNC ? scr_dyn_fn_clo(d) : NULL);
#endif
  if (d->kind == SCR_DYN_JSVAL) {
    /* An ENGINE callee: the call routes through scr_jsval_call with the
     * uniform argument conversion (wrapped cells by reference, dyn data
     * deep-copied, FUNC boxes through the host shim); a non-callable
     * engine value throws the ENGINE's own TypeError, bridged catchably.
     * `what` is unused — the engine's message names the failure. */
    (void)what;
    return scr_dyn_jsval_ops()->call(d->v.jsval.cell, args, argc);
  }
  if (d->kind == SCR_DYN_PROXY) return SCR_PX->call(d, args, argc, what);
  if (d->kind != SCR_DYN_FUNC) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, what);
    scr_jb_puts(&b, " is not a function");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return NULL;
  }
  return scr_dyn_fn_thunk(d)(scr_dyn_fn_clo(d), args, argc);
}

/* scr_dyn_call over a dyn ARRAY's elements — the spread-application form
 * (`f(...args)` after the emitted argument array is built). Borrows both;
 * result owned (+1), or NULL with the exception pending. */
ScrDyn *scr_dyn_apply(const ScrDyn *d, const ScrDyn *args, const char *what) {
  return scr_dyn_call(d, args->v.arr.items, args->v.arr.len, what);
}

ScrDyn *scr_dyn_thunk_apply(ScrClosure *clo, ScrDynThunk thunk, const ScrDyn *args) {
  return thunk(clo, args->v.arr.items, args->v.arr.len);
}

/* ── native handles in the checked-dynamic tree (SCR_DYN_HANDLE) ───────────────────────
 * Per-tag ops stamped by the owning units at main() (scr_http_dyn_install
 * / scr_net_dyn_install — the scr_net_install hook story), so this
 * always-linked core never references gated units. A missing tag at use
 * is an internal error: emitted programs install a unit's ops whenever
 * they can box its handles. */
static const ScrDynHandleOps *scr_dynh_ops[SCR_DYNH_COUNT];

static bool dyn_handle_iterable(const ScrDyn *d) {
  const ScrDynHandleOps *ops = scr_dynh_ops[d->v.handle.tag];
  return ops != NULL && ops->iterate != NULL;
}

int scr_dyn_handle_drain(ScrDyn *arr, const ScrDyn *src) { return dyn_iter_drain_proto(arr, src); }

/* `u instanceof URL` on an unknown value: a URL crosses into 'unknown' as its handle. */
bool scr_url_dyn_instanceof(const ScrDyn *d) { return d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_URL; }
bool scr_url_dyn_is_search_params(const ScrDyn *d) { return d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_SEARCHPARAMS; }

void scr_dyn_handle_install(ScrDynHandleTag tag, const ScrDynHandleOps *ops) {
  scr_dynh_ops[tag] = ops;
}

static const ScrDynHandleOps *scr_dyn_handle_ops(ScrDynHandleTag tag) {
  const ScrDynHandleOps *ops = scr_dynh_ops[tag];
  if (!ops) {
    scr_trap("scriptc: internal error: dyn handle ops not installed\n");
  }
  return ops;
}

/* The class display name for error texts ("IncomingMessage"); safe on
 * uninstalled tags (error paths render before anyone dispatches). */
const char *scr_dyn_handle_cls(const ScrDyn *d) {
  /* One tag, two classes: the codec box names the one it holds. */
  if (d->v.handle.tag == SCR_DYNH_TEXTCODEC) return scr_textcodec_name(d);
  const ScrDynHandleOps *ops = scr_dynh_ops[d->v.handle.tag];
  return ops ? ops->cls : "object";
}

const ScrDynHandleOps *scr_dyn_handle_ops_of(const ScrDyn *d) {
  return scr_dyn_handle_ops(d->v.handle.tag);
}

/* errors.js's determineSpecificType over a dyn value — the "Received
 * ..." tail of Node's ERR_INVALID_ARG_TYPE messages. Renders into buf
 * when the shape needs a payload; returns the text either way. Lives
 * beside the dyn core (not the gated handle unit) because the always-
 * linked argument validators (bytes, fs) render through it too. */
const char *scr_dyn_specific_type(const ScrDyn *cb, char *detail, size_t cap) {
  const char *d = detail;
  switch (cb->kind) {
  case SCR_DYN_NULL: d = "null"; break;
  case SCR_DYN_UNDEF: d = "undefined"; break;
  case SCR_DYN_OBJ: d = "an instance of Object"; break;
  case SCR_DYN_ARR: d = "an instance of Array"; break;
  case SCR_DYN_BYTES:
    /* determineSpecificType names the constructor: a DataView and a Buffer
     * ride this kind too, and each says its own name. */
    d = cb->v.bytes->flavor == SCR_BF_DATAVIEW ? "an instance of DataView"
        : (cb->buffer || cb->v.bytes->flavor == SCR_BF_BUFFER) ? "an instance of Buffer"
                                                                : "an instance of Uint8Array";
    break;
  case SCR_DYN_FUNC:
    /* determineSpecificType: `function ${value.name}` — anonymous
     * functions keep Node's trailing space. */
    snprintf(detail, cap, "function %s", scr_dyn_fn_name(cb) != NULL ? scr_dyn_fn_name(cb) : "");
    break;
  case SCR_DYN_HANDLE:
    snprintf(detail, cap, "an instance of %s", scr_dyn_handle_cls(cb));
    break;
  case SCR_DYN_OBJINST:
    snprintf(detail, cap, "an instance of %s", scr_dyn_objinst_cls(cb));
    break;
  case SCR_DYN_ARRBUF: d = "an instance of ArrayBuffer"; break;
  case SCR_DYN_MAP:
    snprintf(detail, cap, "an instance of %s", scr_dyn_map_cls(cb));
    break;
  case SCR_DYN_BIG: {
    /* "type bigint (5n)" — a PRIMITIVE row, like the boolean and number
     * rows below and unlike every reference kind above. Measured
     * against Node v25.9.0: Buffer.from(5n) says
     * "Received type bigint (5n)". */
    ScrStr *s = scr_dyn_big_ops()->to_str(cb->v.big, 10);
    snprintf(detail, cap, "type bigint (%.*sn)", (int)s->len, s->data);
    scr_str_release(s);
    break;
  }
  case SCR_DYN_PROMISE: d = "an instance of Promise"; break;
  case SCR_DYN_JSVAL:
    /* Engine-held: only objects/arrays/functions survive wrap-time scalar
     * normalization — pick by the engine's typeof. */
    d = scr_dyn_isl_typeof_is(cb, "function") ? "function" : "an instance of Object";
    break;
  case SCR_DYN_BOOL:
    snprintf(detail, cap, "type boolean (%s)", cb->v.b ? "true" : "false");
    break;
  case SCR_DYN_NUM: {
    char num[32];
    size_t n = scr_f64_to_str(cb->v.num, num);
    snprintf(detail, cap, "type number (%.*s)", (int)n, num);
    break;
  }
  case SCR_DYN_STR: {
    const ScrStr *sv = cb->v.str;
    char insp[32];
    size_t n = 0;
    insp[n++] = '\'';
    for (size_t i = 0; i < sv->len && n < 28; i++) insp[n++] = sv->data[i];
    if (sv->len + 2 > 28) {
      n = 25;
      memcpy(insp + n, "...", 3);
      n += 3;
    } else {
      insp[n++] = '\'';
    }
    snprintf(detail, cap, "type string (%.*s)", (int)n, insp);
    break;
  }
  default: d = "an instance of Object"; break;
  }
  return d;
}

/* Node's ERR_INVALID_ARG_TYPE thrower ("The \"chunk\" argument must be
 * of type string or an instance of Buffer or Uint8Array. Received type
 * number (5)") — the handle dispatchers' and argument validators'
 * per-arg gates. `expected` is the full "of type ..."/"an instance of
 * ..." clause. */
/* The compiler-resolved ERR_INVALID_ARG_TYPE throw with a RUNTIME-
 * rendered Received tail (error.argTypeThrow — the always-throwing
 * lowered arms whose offending value is not a literal). Borrows all
 * three; always throws catchably. */
void scr_throw_arg_type(const ScrStr *argname, const ScrStr *expected, const ScrDyn *got) {
  scr_dyn_arg_type_fail(argname->data, expected->data, got);
}

void scr_dyn_arg_type_fail(const char *argname, const char *expected, const ScrDyn *got) {
  char detail[64];
  const char *d = scr_dyn_specific_type(got, detail, sizeof detail);
  char msg[224];
  int len = snprintf(msg, sizeof msg,
                     "The \"%s\" argument must be %s. Received %s", argname, expected, d);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)len, "ERR_INVALID_ARG_TYPE");
}

/* The property flavor of the same ladder — Node renders option-bag
 * members as "The \"options.x\" property must be ..." (errors.js keys the
 * wording on the name, but every property-path caller here knows it is
 * one). Same runtime-rendered Received tail; always throws catchably. */
void scr_dyn_prop_type_fail(const char *name, const char *expected, const ScrDyn *got) {
  char detail[64];
  const char *d = scr_dyn_specific_type(got, detail, sizeof detail);
  char msg[224];
  int len = snprintf(msg, sizeof msg,
                     "The \"%s\" property must be %s. Received %s", name, expected, d);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)len, "ERR_INVALID_ARG_TYPE");
}

/* The compiler-resolved property-typed throw (error.propTypeThrow —
 * argTypeThrow's option-bag sibling). Borrows all three; always throws. */
void scr_throw_prop_type(const ScrStr *name, const ScrStr *expected, const ScrDyn *got) {
  scr_dyn_prop_type_fail(name->data, expected->data, got);
}

/* ERR_INVALID_ARG_VALUE's "Received" tail — util.inspect where ARG_TYPE
 * renders determineSpecificType: strings quote, scalars print plain.
 * Deep shapes render their bracket sketch (enough for the validators'
 * ladders; nothing observable pins the deep forms). */
const char *scr_dyn_inspect_lite(const ScrDyn *v, char *buf, size_t cap) {
  switch (v->kind) {
  case SCR_DYN_NULL: return "null";
  case SCR_DYN_UNDEF: return "undefined";
  case SCR_DYN_BOOL: return v->v.b ? "true" : "false";
  case SCR_DYN_NUM: {
    scr_f64_to_str(v->v.num, buf);
    return buf;
  }
  case SCR_DYN_STR: {
    const ScrStr *s = v->v.str;
    size_t n = 0;
    buf[n++] = '\'';
    for (size_t i = 0; i < s->len && n + 5 < cap; i++) buf[n++] = s->data[i];
    if (s->len + 2 + 5 > cap) {
      memcpy(buf + n, "...", 3);
      n += 3;
    }
    buf[n++] = '\'';
    buf[n] = 0;
    return buf;
  }
  case SCR_DYN_ARR: return "[ ... ]";
  case SCR_DYN_OBJ: return "{ ... }";
  case SCR_DYN_BYTES: {
    const ScrBytes *b = v->v.bytes;
    if (b->flavor == SCR_BF_BUFFER && b->elem == SCR_BYTES_U8) {
      /* util.inspect's Buffer: lower-case hex pairs, at most 50, then the
       * "... N more bytes" tail (singular for one). */
      static const char hex[] = "0123456789abcdef";
      size_t n = 0;
      memcpy(buf, "<Buffer ", 8);
      n = 8;
      size_t shown = b->len < 50 ? b->len : 50;
      for (size_t i = 0; i < shown && n + 4 < cap; i++) {
        if (i != 0) buf[n++] = ' ';
        buf[n++] = hex[b->data[i] >> 4];
        buf[n++] = hex[b->data[i] & 15];
      }
      if (b->len > 50 && n + 32 < cap) {
        size_t more = b->len - 50;
        n += (size_t)snprintf(buf + n, cap - n, " ... %zu more byte%s", more, more == 1 ? "" : "s");
      }
      buf[n++] = '>';
      buf[n] = 0;
      return buf;
    }
    return "<Buffer ...>";
  }
  case SCR_DYN_BIG: {
    /* util.inspect KEEPS the suffix where String() drops it — 5n. */
    ScrStr *s = scr_dyn_big_ops()->to_str(v->v.big, 10);
    snprintf(buf, cap, "%.*sn", (int)s->len, s->data);
    scr_str_release(s);
    return buf;
  }
  default: return "[object]";
  }
}

/* Node's ERR_INVALID_ARG_VALUE thrower: "The <argument|property> '<name>'
 * <reason>. Received <inspected>" — the argument/property choice follows
 * errors.js (a dotted name is a property path). `reason` defaults to
 * "is invalid" when NULL. TypeError, like Node's default. */
void scr_dyn_arg_value_fail(const char *name, const char *reason, const ScrDyn *got) {
  char insp[320];
  const char *d = scr_dyn_inspect_lite(got, insp, sizeof insp);
  char msg[512];
  int len = snprintf(msg, sizeof msg, "The %s '%s' %s. Received %s",
                     strchr(name, '.') != NULL ? "property" : "argument", name,
                     reason != NULL ? reason : "is invalid", d);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)len, "ERR_INVALID_ARG_VALUE");
}

/* The deferred JS lowering fence, thrown from a ladder's post-validation
 * tail: the compiler renders the message (the statement fence's own text,
 * "[SC2020 at file:line]" included) and the ladder throws it verbatim
 * AFTER its Node-order validations pass — Node's validation errors come
 * first, the honest refuse second. Borrowed; always throws catchably. */
void scr_throw_lowering_fence(const ScrStr *msg) {
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg->data, msg->len, "SC2020");
}

static void scr_dyn_handle_release(void *h, ScrDynHandleTag tag) {
  scr_dyn_handle_ops(tag)->release(h);
}

/* The Date box hook: set by scr_date_dyn_install when the Date handle is
 * linked, read by the island's engine-to-native crossing (scr_island.c). A
 * program without the Date handle keeps the engine object by reference. */
ScrDyn *(*scr_dyn_date_box_hook)(double ms) = NULL;

ScrDyn *scr_dyn_new_handle(void *h, ScrDynHandleTag tag) {
  if (tag == SCR_DYNH_CHILD_STREAM && scr_dyn_readable_unadopt != NULL) {
    ScrDyn *orig = scr_dyn_readable_unadopt(h); /* a view of a socket boxes as the socket */
    if (orig != NULL) return orig;
  }
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_HANDLE);
  const ScrDynHandleOps *hops = scr_dyn_handle_ops(tag);
  d->v.handle.ptr = hops->retain(h);
  d->v.handle.tag = tag;
  d->v.handle.cyc = hops->cyc != NULL && hops->cyc(h);
  return d;
}

/* ── TextEncoder / TextDecoder as VALUES (SCR_DYNH_TEXTCODEC) ──────────
 *
 * The static side represents both objects by the one thing they carry: the
 * constant string "utf-8" (types.ts — the Timeout-handle idiom: a stateless
 * stdlib object stands for its only observable value). `new TextEncoder()`
 * and `new TextDecoder()` therefore evaluate to one of the two IMMORTAL
 * strings below instead of a fresh "utf-8", and the two are distinct
 * objects so the boundary can tell an encoder from a decoder.
 *
 * That is the whole of how the value escapes into the checked-dynamic
 * tree: every static string crosses through scr_dyn_new_str (both
 * backends' to-dyn walkers, the union arms, the record fields), which asks
 * `scr_textcodec_box_fn` first and boxes the pair as a native handle —
 * typeof "object", String(x) "[object TextEncoder]", JSON "{}", and the
 * members below. Before this a codec crossed as the plain string "utf-8":
 * `typeof x` answered "string", `x.encoding` undefined, and `x.encode` /
 * `x.decode` threw "is not a function" where Node answers, silently.
 *
 * The state a TextDecoder would need beyond the constants — the pending
 * partial sequence and the BOM-seen bit of a streaming decode — has no
 * home in a value that is the same immortal string for every decoder, so
 * `decode(x, { stream: true })` (and the `null` options Node treats as
 * "do not flush") refuses loudly instead of answering from state it does
 * not have. Every other call is exact: a non-streaming decode is a pure
 * function of its input, and a refused streaming call never leaves state
 * behind that a later call would need. Identity is the one other casualty
 * of the representation: two `new TextEncoder()` values are the same
 * object here and `===` says so (the static side already says the same
 * thing about two strings). Both are stated in SEMANTICS.md's neighbours
 * and in the types.ts comment this arm lives beside. */
/* What marks them is the header: an immortal string whose `cap` is one of two
 * values no real string can carry (a literal's cap is its length), so the test in
 * scr_dyn_new_str reads two header words and names NOTHING from this section --
 * the lits, the ops and every member below link only into a program that
 * evaluates `new TextEncoder()` / `new TextDecoder()` (scr_text_*_value, which
 * installs the box function on first use). The two caps also keep the pair
 * distinct objects: two identical immortal constants are mergeable. */
#define SCR_TC_CAP_ENCODER 0xFFFFFFF1u
#define SCR_TC_CAP_DECODER 0xFFFFFFF2u
static const SCR_STR_LIT(6) scr_tc_encoder_lit = {SCR_STR_IMMORTAL, 5, SCR_TC_CAP_ENCODER, "utf-8"};
static const SCR_STR_LIT(6) scr_tc_decoder_lit = {SCR_STR_IMMORTAL, 5, SCR_TC_CAP_DECODER, "utf-8"};

static ScrDyn *scr_textcodec_box_impl(ScrStr *s);

ScrStr *scr_text_encoder_value(void) {
  scr_textcodec_box_fn = &scr_textcodec_box_impl;
  return (ScrStr *)(uintptr_t)&scr_tc_encoder_lit;
}
ScrStr *scr_text_decoder_value(void) {
  scr_textcodec_box_fn = &scr_textcodec_box_impl;
  return (ScrStr *)(uintptr_t)&scr_tc_decoder_lit;
}

/* The flagged decoders: the same immortal "utf-8", one cap per flag set (bit 0 fatal, bit 1 ignoreBOM).
 * The cap is the decoder's whole state, so a stored decoder carries its flags through any slot and the
 * dyn boundary, and scr_dyn_new_str still boxes all of them (cap >= 0xFFFFFFF1). */
#define SCR_TC_CAP_DEC_FATAL 0xFFFFFFF3u
#define SCR_TC_CAP_DEC_NOBOM 0xFFFFFFF4u
#define SCR_TC_CAP_DEC_BOTH 0xFFFFFFF5u
static const SCR_STR_LIT(6) scr_tc_dec_fatal_lit = {SCR_STR_IMMORTAL, 5, SCR_TC_CAP_DEC_FATAL, "utf-8"};
static const SCR_STR_LIT(6) scr_tc_dec_nobom_lit = {SCR_STR_IMMORTAL, 5, SCR_TC_CAP_DEC_NOBOM, "utf-8"};
static const SCR_STR_LIT(6) scr_tc_dec_both_lit = {SCR_STR_IMMORTAL, 5, SCR_TC_CAP_DEC_BOTH, "utf-8"};

/* The decoders of the OTHER encodings and the streaming state (scr_text_tables.h, generated from the WHATWG
 * data). The cap carries the encoding index (bits 2-7) and the flags (bit 0 fatal, bit 1 ignoreBOM) in two
 * families:
 *   0xFFFF0000 | index << 2 | flags   an IMMORTAL codec: a composed decoder, stateless, nothing to release;
 *   0xFFFD0000 | index << 2 | flags   a HEAP codec: a stored decoder, refcounted, carrying its streaming state.
 * Index 0 is utf-8. The encoder (0xFFFFFFF1) and the utf-8 immortals (0xFFFFFFF2..5) sit outside both. */
#include "scr_text_mb.h" /* the multi-byte state; the decoders are the gated scr_text_mb.c */
#include "scr_text_tables.h"
#define SCR_TC_CAP_IMM_BASE 0xFFFF0000u
#define SCR_TC_CAP_HEAP_BASE 0xFFFD0000u
static bool scr_tc_is_heap(uint32_t cap) { return (cap & 0xFFFFFF00u) == SCR_TC_CAP_HEAP_BASE; }
static bool scr_tc_is_enc_cap(uint32_t cap) {
  return (cap >= 0xFFFF0004u && cap <= 0xFFFF00FFu) || scr_tc_is_heap(cap);
}
static int scr_tc_enc(const ScrStr *c) { return scr_tc_is_enc_cap(c->cap) ? (int)((c->cap >> 2) & 0x3Fu) : 0; }

static bool scr_tc_fatal(const ScrStr *c) {
  if (scr_tc_is_enc_cap(c->cap)) return (c->cap & 1u) != 0;
  return c->cap == SCR_TC_CAP_DEC_FATAL || c->cap == SCR_TC_CAP_DEC_BOTH;
}
static bool scr_tc_ignore_bom(const ScrStr *c) {
  if (scr_tc_is_enc_cap(c->cap)) return (c->cap & 2u) != 0;
  return c->cap == SCR_TC_CAP_DEC_NOBOM || c->cap == SCR_TC_CAP_DEC_BOTH;
}

/* The WHATWG Encoding Standard's decoder state, per decoder: the utf-8 sequence in progress, the utf-16 pending
 * byte and lead surrogate, and the BOM-seen flag. A stream call keeps it; a non-stream call (and the end of
 * a stream) flushes it and resets it. A fatal error resets it too (measured on Node 24.15). */
typedef struct ScrTcSt {
  uint8_t need, seen, lo, hi; /* utf-8: bytes still needed, bytes seen, the allowed next-byte bounds */
  uint32_t cp;                /* utf-8: the code point so far */
  uint8_t lead_set, lead;     /* utf-16: a pending first byte */
  uint32_t surr;              /* utf-16: a pending lead surrogate (0: none) */
  uint8_t bom;                /* the BOM-seen flag */
  ScrTcMbSt mb;               /* the multi-byte families' state (scr_text_mb.c) */
} ScrTcSt;
static void scr_tc_st_reset(ScrTcSt *st) {
  st->need = 0; st->seen = 0; st->lo = 0x80; st->hi = 0xBF; st->cp = 0;
  st->lead_set = 0; st->lead = 0; st->surr = 0; st->bom = 0;
  st->mb = (ScrTcMbSt){0};
}
/* A heap codec is an ORDINARY string block (scr_str_new), so the RC audit counts it and the release path frees it
 * with no codec-specific code (scr_string.c is always linked: it must not change). Its name is data[0..len); the
 * state sits at data[SCR_TC_STATE_OFF] inside the same block (the block is sized for it). Its cap is the marker:
 * above any real length, so the release path never pools it (scr_pool_give refuses the size) and it goes to the
 * spare/free path. */
#define SCR_TC_STATE_OFF 16
/* The physical payload of a heap codec: above the pool's largest class (SCR_POOL_MAX), so the block is a plain
 * malloc block and the release path's spare/free route is a valid free (a pooled or arena-carved block is not). */
#define SCR_TC_BLOCK_BYTES 320
static ScrTcSt *scr_tc_state_of(const ScrStr *s) {
  return (ScrTcSt *)(void *)((char *)s->data + SCR_TC_STATE_OFF);
}

/* UTF-8 of one code point, appended. */
static void scr_txt_put(uint8_t *o, size_t *k, uint32_t cp) {
  if (cp < 0x80) {
    o[(*k)++] = (uint8_t)cp;
  } else if (cp < 0x800) {
    o[(*k)++] = (uint8_t)(0xC0 | (cp >> 6));
    o[(*k)++] = (uint8_t)(0x80 | (cp & 0x3F));
  } else if (cp < 0x10000) {
    o[(*k)++] = (uint8_t)(0xE0 | (cp >> 12));
    o[(*k)++] = (uint8_t)(0x80 | ((cp >> 6) & 0x3F));
    o[(*k)++] = (uint8_t)(0x80 | (cp & 0x3F));
  } else {
    o[(*k)++] = (uint8_t)(0xF0 | (cp >> 18));
    o[(*k)++] = (uint8_t)(0x80 | ((cp >> 12) & 0x3F));
    o[(*k)++] = (uint8_t)(0x80 | ((cp >> 6) & 0x3F));
    o[(*k)++] = (uint8_t)(0x80 | (cp & 0x3F));
  }
}


/* The output sink: UTF-8 bytes, the BOM rule (utf-8 and utf-16 only), and the fatal rule. */
typedef struct ScrTcW {
  uint8_t *o;
  size_t k;
  bool ign;
  bool fatal;
  bool bomable;
} ScrTcW;
static int scr_tc_emit(ScrTcW *w, ScrTcSt *st, uint32_t t) {
  if (w->bomable && !st->bom) {
    st->bom = 1;
    if (!w->ign && t == 0xFEFFu) return 0; /* the BOM is the first token: dropped */
  }
  scr_txt_put(w->o, &w->k, t);
  return 0;
}
/* One error token (U+FFFD), or the fatal TypeError (-1). */
static int scr_tc_fail(ScrTcW *w, ScrTcSt *st) {
  if (w->fatal) return -1;
  return scr_tc_emit(w, st, 0xFFFDu);
}

static int scr_tc_u8(ScrTcW *w, ScrTcSt *st, uint8_t b) {
  for (;;) {
    if (st->need == 0) {
      if (b <= 0x7Fu) return scr_tc_emit(w, st, b);
      if (b >= 0xC2u && b <= 0xDFu) {
        st->need = 1;
        st->cp = b & 0x1Fu;
      } else if (b >= 0xE0u && b <= 0xEFu) {
        if (b == 0xE0u) st->lo = 0xA0;
        if (b == 0xEDu) st->hi = 0x9F;
        st->need = 2;
        st->cp = b & 0x0Fu;
      } else if (b >= 0xF0u && b <= 0xF4u) {
        if (b == 0xF0u) st->lo = 0x90;
        if (b == 0xF4u) st->hi = 0x8F;
        st->need = 3;
        st->cp = b & 0x07u;
      } else {
        return scr_tc_fail(w, st);
      }
      st->seen = 0;
      return 0;
    }
    if (b < st->lo || b > st->hi) {
      st->need = 0; st->seen = 0; st->cp = 0; st->lo = 0x80; st->hi = 0xBF;
      if (scr_tc_fail(w, st) < 0) return -1;
      continue; /* the byte is read again, as a lead */
    }
    st->lo = 0x80; st->hi = 0xBF;
    st->cp = (st->cp << 6) | (b & 0x3Fu);
    if (++st->seen == st->need) {
      const uint32_t cp = st->cp;
      st->need = 0; st->seen = 0; st->cp = 0;
      return scr_tc_emit(w, st, cp);
    }
    return 0;
  }
}

static int scr_tc_u16_unit(ScrTcW *w, ScrTcSt *st, uint32_t u) {
  if (st->surr != 0) {
    const uint32_t lead = st->surr;
    st->surr = 0;
    if (u >= 0xDC00u && u <= 0xDFFFu) return scr_tc_emit(w, st, 0x10000u + ((lead - 0xD800u) << 10) + (u - 0xDC00u));
    if (scr_tc_fail(w, st) < 0) return -1; /* a lone lead; the unit is read again */
    return scr_tc_u16_unit(w, st, u);
  }
  if (u >= 0xD800u && u <= 0xDBFFu) {
    st->surr = u;
    return 0;
  }
  if (u >= 0xDC00u && u <= 0xDFFFu) return scr_tc_fail(w, st);
  return scr_tc_emit(w, st, u);
}
static int scr_tc_u16(ScrTcW *w, ScrTcSt *st, bool be, uint8_t b) {
  if (!st->lead_set) {
    st->lead = b;
    st->lead_set = 1;
    return 0;
  }
  st->lead_set = 0;
  const uint32_t u = be ? (((uint32_t)st->lead << 8) | b) : (((uint32_t)b << 8) | st->lead);
  return scr_tc_u16_unit(w, st, u);
}

static int scr_tc_sb(ScrTcW *w, ScrTcSt *st, const ScrTxtEnc *e, uint8_t b) {
  if (b < 0x80u) {
    scr_txt_put(w->o, &w->k, b);
    return 0;
  }
  if (e->kind == SCR_TXT_KIND_USERDEF) {
    scr_txt_put(w->o, &w->k, 0xF780u + (uint32_t)(b - 0x80));
    return 0;
  }
  const uint32_t cp = e->tab[b - 0x80];
  if (cp == SCR_TXT_UNMAPPED) return scr_tc_fail(w, st);
  scr_txt_put(w->o, &w->k, cp);
  return 0;
}

/* The end of a stream: a sequence or lead still pending is one error. */
static int scr_tc_flush(ScrTcW *w, ScrTcSt *st, int kind) {
  if (kind == SCR_TXT_KIND_UTF8 && st->need != 0) {
    st->need = 0; st->seen = 0; st->cp = 0; st->lo = 0x80; st->hi = 0xBF;
    return scr_tc_fail(w, st);
  }
  if ((kind == SCR_TXT_KIND_UTF16LE || kind == SCR_TXT_KIND_UTF16BE) && (st->lead_set != 0 || st->surr != 0)) {
    st->lead_set = 0; st->lead = 0; st->surr = 0;
    return scr_tc_fail(w, st);
  }
  return 0;
}

/* The multi-byte decoders, installed by scr_text_mb.c's scr_text_mb_install (a link-gated unit). A program that
 * constructs a multi-byte codec links it; no other program can reach these pointers. */
static ScrTcMbFeedFn scr_txt_mb_feed_fn = NULL;
static ScrTcMbFinishFn scr_txt_mb_finish_fn = NULL;
void scr_txt_mb_set(ScrTcMbFeedFn feed, ScrTcMbFinishFn finish) {
  scr_txt_mb_feed_fn = feed;
  scr_txt_mb_finish_fn = finish;
}
/* The sink of one decode run, as the multi-byte decoders see it. */
typedef struct ScrTcCtx {
  ScrTcW *w;
  ScrTcSt *st;
} ScrTcCtx;
static int scr_tc_cb_tok(void *c, uint32_t cp) {
  ScrTcCtx *x = (ScrTcCtx *)c;
  return scr_tc_emit(x->w, x->st, cp);
}
static int scr_tc_cb_fail(void *c) {
  ScrTcCtx *x = (ScrTcCtx *)c;
  return scr_tc_fail(x->w, x->st);
}

/* One decode of an input under a codec's encoding and flags. A heap codec's state is used and kept when
 * `stream` is set, and flushed (then reset) when not. An immortal codec has no state: every call is fresh.
 * +1 string, or NULL with the TypeError pending. */
static ScrStr *scr_tc_run(const ScrStr *codec, const uint8_t *in, size_t n, bool stream) {
  const ScrTxtEnc *e = &scr_txt_encs[scr_tc_enc(codec)];
  ScrTcSt local;
  scr_tc_st_reset(&local);
  ScrTcSt *st = &local;
  if (scr_tc_is_heap(codec->cap)) st = scr_tc_state_of(codec);
  const bool bomable = e->kind == SCR_TXT_KIND_UTF8 || e->kind == SCR_TXT_KIND_UTF16LE || e->kind == SCR_TXT_KIND_UTF16BE;
  uint8_t *o = (uint8_t *)malloc(3 * n + 8);
  if (o == NULL) scr_trap("scriptc: out of memory\n");
  ScrTcW w = {o, 0, scr_tc_ignore_bom(codec), scr_tc_fatal(codec), bomable};
  int rc = 0;
  for (size_t i = 0; i < n && rc == 0; i++) {
    const uint8_t b = in[i];
    if (e->kind == SCR_TXT_KIND_UTF8) rc = scr_tc_u8(&w, st, b);
    else if (e->kind == SCR_TXT_KIND_UTF16LE) rc = scr_tc_u16(&w, st, false, b);
    else if (e->kind == SCR_TXT_KIND_UTF16BE) rc = scr_tc_u16(&w, st, true, b);
    else if (e->kind == SCR_TXT_KIND_MB) {
      if (scr_txt_mb_feed_fn == NULL) scr_trap("scriptc: a multi-byte codec without its decoder unit (scr_text_mb.c)\n");
      ScrTcCtx cx = {&w, st};
      rc = scr_txt_mb_feed_fn(e->fam, &st->mb, b, &cx, &scr_tc_cb_tok, &scr_tc_cb_fail);
    } else rc = scr_tc_sb(&w, st, e, b);
  }
  if (rc == 0 && !stream && e->kind == SCR_TXT_KIND_MB) {
    if (scr_txt_mb_finish_fn == NULL) scr_trap("scriptc: a multi-byte codec without its decoder unit (scr_text_mb.c)\n");
    ScrTcCtx cx = {&w, st};
    rc = scr_txt_mb_finish_fn(e->fam, &st->mb, &cx, &scr_tc_cb_tok, &scr_tc_cb_fail);
  } else if (rc == 0 && !stream) rc = scr_tc_flush(&w, st, e->kind);
  if (rc < 0 || !stream) scr_tc_st_reset(st);
  if (rc < 0) {
    free(o);
    char msg[160];
    const int m = snprintf(msg, sizeof msg, "The encoded data was not valid for encoding %s", e->name);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)m, "ERR_ENCODING_INVALID_ENCODED_DATA");
    return NULL;
  }
  ScrStr *s = scr_str_new((const char *)o, w.k);
  free(o);
  return s;
}

/* The bytes of a typed array or ArrayBuffer of any element kind: its image (len elements of elem_size bytes). */
static size_t scr_tc_image_len(const ScrBytes *b) { return b->len * scr_bytes_elem_size(b->elem); }

/* new TextDecoder(label, { fatal, ignoreBOM }) for a CONSTANT canonical encoding name (the lowering resolved
 * the WHATWG label at build time): the immortal codec of that encoding and flags (a composed decoder). */
ScrStr *scr_text_decoder_named(const ScrStr *name, double flags) {
  scr_textcodec_box_fn = &scr_textcodec_box_impl;
  const int f = (int)flags & 3;
  for (int e = 1; e < SCR_TXT_ENC_COUNT; e++) {
    const size_t n = strlen(scr_txt_encs[e].name);
    if (name->len == n && memcmp(name->data, scr_txt_encs[e].name, n) == 0) {
      return (ScrStr *)(uintptr_t)scr_txt_lits[e][f];
    }
  }
  return scr_text_decoder_opt((double)f); /* utf-8 */
}

/* A STORED decoder: a fresh heap codec for a canonical name and flags (+1). It is the only codec with state. */
ScrStr *scr_text_decoder_new(const ScrStr *name, double flags) {
  scr_textcodec_box_fn = &scr_textcodec_box_impl;
  int enc = 0;
  for (int e = 1; e < SCR_TXT_ENC_COUNT; e++) {
    const size_t n = strlen(scr_txt_encs[e].name);
    if (name->len == n && memcmp(name->data, scr_txt_encs[e].name, n) == 0) {
      enc = e;
      break;
    }
  }
  char buf[SCR_TC_BLOCK_BYTES];
  memset(buf, 0, sizeof buf);
  const char *cn = scr_txt_encs[enc].name;
  const size_t cl = strlen(cn);
  memcpy(buf, cn, cl);
  ScrStr *h = scr_str_new(buf, sizeof buf); /* +1, rc 1, a fresh block (never interned) */
  h->len = (uint32_t)cl;
  h->cap = SCR_TC_CAP_HEAP_BASE | ((uint32_t)enc << 2) | ((uint32_t)flags & 3u);
  scr_tc_st_reset(scr_tc_state_of(h));
  return h;
}

/* decode(bytes) on a codec: a stream call keeps the state, a non-stream call flushes it. +1, or NULL with the
 * TypeError pending. */
ScrStr *scr_text_decode_state(const ScrStr *codec, const ScrBytes *b, double stream) {
  return scr_tc_run(codec, b->data, scr_tc_image_len(b), stream != 0.0);
}
/* decode(x) on a codec, x checked-dynamic: undefined is "" (and the flush); a view or an ArrayBuffer decodes
 * its bytes; anything else throws Node's ERR_INVALID_ARG_TYPE. */
ScrStr *scr_text_decode_state_dyn(const ScrStr *codec, const ScrDyn *v, double stream) {
  if (v->kind == SCR_DYN_UNDEF) return scr_tc_run(codec, NULL, 0, stream != 0.0);
  if ((v->kind == SCR_DYN_BYTES || v->kind == SCR_DYN_ARRBUF) && v->v.bytes != NULL) {
    return scr_text_decode_state(codec, v->v.bytes, stream);
  }
  const char *m = "The \"list\" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.";
  scr_throw_error_msg_code(SCR_ERR_TYPE, m, strlen(m), "ERR_INVALID_ARG_TYPE");
  return NULL;
}
/* decode() or decode(undefined) on a codec: no input, the stream flag decides flush or keep. */
ScrStr *scr_text_decode_end(const ScrStr *codec, double stream) {
  return scr_tc_run(codec, NULL, 0, stream != 0.0);
}
/* decode(bytes, { stream: true }) on a COMPOSED decoder: a fresh decoder whose pending state is dropped after
 * the call (Node's answer for a decoder nothing else holds). */
ScrStr *scr_text_decode_fresh(const ScrStr *name, double flags, const ScrBytes *b) {
  return scr_tc_run(scr_text_decoder_named(name, flags), b->data, scr_tc_image_len(b), true);
}
ScrStr *scr_text_decode_fresh_dyn(const ScrStr *name, double flags, const ScrDyn *v) {
  if (v->kind == SCR_DYN_UNDEF) return scr_str_new("", 0);
  if ((v->kind == SCR_DYN_BYTES || v->kind == SCR_DYN_ARRBUF) && v->v.bytes != NULL) {
    return scr_text_decode_fresh(name, flags, v->v.bytes);
  }
  const char *m = "The \"list\" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.";
  scr_throw_error_msg_code(SCR_ERR_TYPE, m, strlen(m), "ERR_INVALID_ARG_TYPE");
  return NULL;
}

/* A flushing decode of a byte image, as the non-stream paths use it. */
static ScrStr *scr_tc_decode_raw(const ScrStr *codec, const uint8_t *in, size_t n) {
  return scr_tc_run(codec, in, n, false);
}
static ScrStr *scr_tc_decode_bytes(const ScrStr *codec, const ScrBytes *b) {
  return scr_text_decode_state(codec, b, 0.0);
}
/* decode of ANY typed array / ArrayBuffer under a codec: its byte image, flushed. */
ScrStr *scr_text_decode_view(const ScrStr *codec, const ScrBytes *b) {
  return scr_tc_decode_raw(codec, b->data, scr_tc_image_len(b));
}

/* The canonical encoding name of a codec value: a fresh string (+1); the encoder is utf-8. */
ScrStr *scr_text_codec_encoding(const ScrStr *codec) {
  const char *n = scr_txt_encs[scr_tc_enc(codec)].name;
  return scr_str_new(n, strlen(n));
}

/* new TextDecoder(label, { fatal, ignoreBOM }) with literal utf-8 options, by its flags (the lowering's). */
ScrStr *scr_text_decoder_opt(double flags) {
  scr_textcodec_box_fn = &scr_textcodec_box_impl;
  switch ((int)flags) {
    case 1: return (ScrStr *)(uintptr_t)&scr_tc_dec_fatal_lit;
    case 2: return (ScrStr *)(uintptr_t)&scr_tc_dec_nobom_lit;
    case 3: return (ScrStr *)(uintptr_t)&scr_tc_dec_both_lit;
    default: return (ScrStr *)(uintptr_t)&scr_tc_decoder_lit;
  }
}

/* decode(bytes) on a decoder value, flushed: the flags and the state are the value's own. +1, or NULL. */
ScrStr *scr_text_decode_opt(const ScrStr *codec, const ScrBytes *b) {
  return scr_tc_decode_bytes(codec, b);
}

bool scr_text_decoder_fatal(const ScrStr *codec) { return scr_tc_fatal(codec); }
bool scr_text_decoder_ignore_bom(const ScrStr *codec) { return scr_tc_ignore_bom(codec); }

static bool scr_tc_is_encoder(const void *h) { return ((const ScrStr *)h)->cap == SCR_TC_CAP_ENCODER; }

/* A codec handle owns one count of its string (an immortal codec ignores it; a heap codec is freed at zero). */
static void *scr_tc_retain(void *h) { scr_str_retain((ScrStr *)h); return h; }
static void scr_tc_release(void *h) { scr_str_release((ScrStr *)h); }

static ScrDyn *scr_tc_new_plain_str(const char *lit) {
  ScrStr *s = scr_str_new(lit, strlen(lit));
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

/* The ScrBytes behind a BYTES/ARRBUF box, for the decoder's input: any
 * ArrayBufferView or ArrayBuffer. Borrowed; NULL for anything else. */
static const ScrBytes *scr_tc_input_bytes(const ScrDyn *d) {
  if (d->kind == SCR_DYN_BYTES || d->kind == SCR_DYN_ARRBUF) return d->v.bytes;
  return NULL;
}

static ScrDyn *scr_tc_encode(ScrDyn *const *args, size_t argc) {
  /* `input = ""`: only an ABSENT or undefined argument takes the default;
   * null is ToString'd to "null" (measured). */
  ScrStr *s;
  if (argc == 0 || args[0]->kind == SCR_DYN_UNDEF) {
    s = scr_str_new("", 0);
  } else {
    s = scr_dyn_string_coerce_js(args[0]);
    if (s == NULL) return NULL; /* ToString threw: pending */
  }
  ScrStr *enc = scr_str_new("utf8", 4);
  ScrBytes *b = scr_bytes_from_str(s, enc);
  scr_str_release(enc);
  scr_str_release(s);
  scr_bytes_stamp_plain(b); /* a plain Uint8Array, not a Buffer */
  ScrDyn *d = scr_dyn_new_bytes_ref(b);
  scr_bytes_release(b);
  return d;
}

static ScrDyn *scr_tc_encode_into(ScrDyn *const *args, size_t argc) {
  ScrDyn *src = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *dest = argc > 1 ? args[1] : scr_dyn_undefined();
  /* Node's order: the source is checked as a string, then the destination
   * as a Uint8Array (a Buffer is one; a DataView or ArrayBuffer is not). */
  if (src->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("src", "of type string", src);
    return NULL;
  }
  if (dest->kind != SCR_DYN_BYTES || dest->v.bytes->flavor == SCR_BF_DATAVIEW) {
    scr_dyn_arg_type_fail("dest", "an instance of Uint8Array", dest);
    return NULL;
  }
  ScrBytes *db = dest->v.bytes;
  ScrStr *enc = scr_str_new("utf8", 4);
  /* Whole characters only, into the destination's own length — the
   * static lowering's write (scr_bytes_write_str: the encodeInto rule
   * verbatim). `read` is then a walk of the written prefix: every lead
   * byte is one code point, one UTF-16 unit below U+10000 and two (a
   * surrogate pair) from the 0xF0 lead. */
  double written = scr_bytes_write_str(db, src->v.str, enc, 0, 0, false);
  scr_str_release(enc);
  if (scr_exc_pending()) return NULL;
  double read = 0;
  for (size_t i = 0; i < (size_t)written; i++) {
    uint8_t c = db->data[i];
    if ((c & 0xC0) != 0x80) read += c < 0xF0 ? 1 : 2;
  }
  ScrDyn *o = scr_dyn_new_obj();
  scr_dyn_obj_set_lit(o, "read", 4, scr_dyn_new_num(read));
  scr_dyn_obj_set_lit(o, "written", 7, scr_dyn_new_num(written));
  return o;
}

static ScrDyn *scr_tc_decode(const ScrStr *codec, ScrDyn *const *args, size_t argc) {
  /* `decode(input = empty, options = kEmptyObject)`: the options are validated FIRST (an object, an array,
   * a function, null or undefined; anything else is ERR_INVALID_ARG_TYPE), then the input. Only an object
   * with a truthy `stream` streams: null and undefined flush (measured on Node 24.15). */
  ScrDyn *input = argc > 0 ? args[0] : scr_dyn_undefined();
  ScrDyn *opts = argc > 1 ? args[1] : scr_dyn_undefined();
  bool stream = false;
  if (opts->kind == SCR_DYN_OBJ) {
    ScrDyn *sv = scr_dyn_obj_key_get(opts, "stream", 6); /* +1, or NULL when a getter threw */
    if (sv == NULL) return NULL;
    stream = scr_dyn_truthy(sv);
    scr_dyn_release(sv);
  } else if (opts->kind != SCR_DYN_UNDEF && opts->kind != SCR_DYN_NULL && opts->kind != SCR_DYN_ARR &&
             opts->kind != SCR_DYN_FUNC) {
    scr_dyn_arg_type_fail("options", "of type object", opts);
    return NULL;
  }
  ScrStr *s;
  if (input->kind == SCR_DYN_UNDEF) {
    s = scr_text_decode_end(codec, stream ? 1.0 : 0.0);
  } else if ((input->kind == SCR_DYN_BYTES || input->kind == SCR_DYN_ARRBUF) && input->v.bytes != NULL) {
    s = scr_text_decode_state(codec, input->v.bytes, stream ? 1.0 : 0.0);
  } else {
    static const char msg[] =
        "The \"list\" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_TYPE");
    return NULL;
  }
  if (s == NULL) return NULL; /* a fatal decode of invalid bytes: the TypeError is pending */
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

static ScrDyn *scr_tc_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args,
                             size_t argc, const char *what) {
  const bool enc = scr_tc_is_encoder(h);
  if (enc && strcmp(method, "encode") == 0) return scr_tc_encode(args, argc);
  if (enc && strcmp(method, "encodeInto") == 0) return scr_tc_encode_into(args, argc);
  if (!enc && strcmp(method, "decode") == 0) return scr_tc_decode((const ScrStr *)h, args, argc);
  /* Object.prototype's, which a codec inherits (it declares none of its
   * own beyond the three above): toString answers the @@toStringTag form,
   * valueOf the receiver, hasOwnProperty false (a codec has no own data
   * properties — its three accessors and methods live on the prototype). */
  if (strcmp(method, "toString") == 0 || strcmp(method, "toLocaleString") == 0) {
    return scr_tc_new_plain_str(enc ? "[object TextEncoder]" : "[object TextDecoder]");
  }
  if (strcmp(method, "valueOf") == 0) return scr_dyn_retain(self);
  if (strcmp(method, "hasOwnProperty") == 0) return scr_dyn_new_bool(false);
  char msg[160];
  const int n = snprintf(msg, sizeof msg, "%s is not a function", what);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  return NULL;
}

static ScrDyn *scr_tc_get(void *h, const char *key, size_t key_len) {
  (void)key_len;
  const bool enc = scr_tc_is_encoder(h);
  if (strcmp(key, "encoding") == 0) return scr_tc_new_plain_str(scr_txt_encs[scr_tc_enc((const ScrStr *)h)].name);
  if (!enc && strcmp(key, "fatal") == 0) return scr_dyn_new_bool(scr_tc_fatal((const ScrStr *)h));
  if (!enc && strcmp(key, "ignoreBOM") == 0) return scr_dyn_new_bool(scr_tc_ignore_bom((const ScrStr *)h));
  return NULL; /* not a modeled property — the caller answers undefined */
}

static bool scr_tc_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)key_len;
  (void)value;
  const bool enc = scr_tc_is_encoder(h);
  /* The accessors have no setter: a strict-mode write is V8's TypeError
   * (sloppy mode drops it silently, which this runtime does not do). */
  if (strcmp(key, "encoding") == 0 || (!enc && (strcmp(key, "fatal") == 0 || strcmp(key, "ignoreBOM") == 0))) {
    char msg[160];
    const int n = snprintf(msg, sizeof msg, "Cannot set property %s of #<%s> which has only a getter", key,
                           enc ? "TextEncoder" : "TextDecoder");
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
    return true; /* handled, with the exception pending */
  }
  return false; /* an expando: the loud ladder every handle shares */
}

static const ScrDynHandleOps scr_tc_ops = {
  .cls = "TextCodec", .retain = &scr_tc_retain, .release = &scr_tc_release, .invoke = &scr_tc_invoke, .get = &scr_tc_get, .set = &scr_tc_set, .pipe_from = NULL,
};

/* The other direction of the boundary. A codec crossed as a handle; a
 * static slot typed TextEncoder/TextDecoder (which is a string slot) takes
 * it back through a dynCheck/dynMatch against `string`, so the string
 * checks must accept the codec box and answer the immortal string it
 * stands for (scr_dyn_str_like / scr_dyn_str_value). A slot that really is
 * a `string` accepting one is the cast lying about its type, and receives
 * "utf-8". */
bool scr_dyn_is_textcodec(const ScrDyn *d) {
  return d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_TEXTCODEC;
}
bool scr_dyn_str_like(const ScrDyn *d) { return d->kind == SCR_DYN_STR || scr_dyn_is_textcodec(d); }
ScrStr *scr_dyn_str_value(const ScrDyn *d) {
  return d->kind == SCR_DYN_STR ? d->v.str : (ScrStr *)d->v.handle.ptr;
}

static ScrDyn *scr_textcodec_box_impl(ScrStr *s) {
  /* The ops install lazily: the box is the only way a handle of this tag
   * comes to exist, and the value functions above are the only way a codec
   * string comes to exist, so no emitted main() has to know. */
  if (scr_dynh_ops[SCR_DYNH_TEXTCODEC] == NULL) scr_dyn_handle_install(SCR_DYNH_TEXTCODEC, &scr_tc_ops);
  return scr_dyn_new_handle(s, SCR_DYNH_TEXTCODEC);
}

/* new StringDecoder(enc) over a run-time value: Node's normalization. undefined
 * and null are utf8; any other value must name an encoding in Node's alias set
 * (case-insensitive), which folds to the canonical name the strdec steps
 * dispatch on. Anything else throws Node's ERR_UNKNOWN_ENCODING TypeError and
 * the result is a placeholder the pending check discards. +1. */
ScrStr *scr_strdec_enc_of(const ScrDyn *v) {
  if (v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) return scr_str_new("utf8", 4);
  const char *canon = v->kind == SCR_DYN_STR ? scr_bytes_enc_canon(v->v.str) : NULL;
  if (canon != NULL) return scr_str_new(canon, strlen(canon));
  /* Node interpolates the value (`Unknown encoding: ${enc}`): ToString of it. */
  ScrStr *shown = scr_dyn_string_coerce_js(v);
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Unknown encoding: ");
  for (size_t i = 0; i < shown->len; i++) scr_jb_putc(&b, shown->data[i]);
  scr_str_release(shown);
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_UNKNOWN_ENCODING");
  scr_str_release(msg);
  return scr_str_new("utf8", 4);
}

/* ── StringDecoder as a checked-dynamic OBJECT (constructor name "StringDecoder") ─
 * The record-to-dyn converter gives a StringDecoder its dyn OBJECT form, as on
 * main: `encoding` is an ordinary key, the packed pending partial sequence is an
 * internal slot out of band (`%pending`, the field's storage key), and the
 * constructor name is set. On that object the decoder's own methods answer here:
 * write(buf) and end([buf]) run the strdec steps and thread the slot, and the
 * accessors lastNeed / lastTotal / lastChar answer from the same state. */
bool scr_dyn_obj_is_strdec(const ScrDyn *d) {
  return d->kind == SCR_DYN_OBJ && d->v.obj.ext != NULL && d->v.obj.ext->cname != NULL &&
         strcmp(d->v.obj.ext->cname, "StringDecoder") == 0;
}

static bool scr_strdec_obj_is_bytes(const ScrDyn *d) {
  return d->kind == SCR_DYN_BYTES || d->kind == SCR_DYN_ARRBUF;
}

/* The canonical encoding (the `encoding` member, +1 dyn string) and the packed pending
 * state (the %pending slot, borrowed as a number). NULL when reading the member threw. */
static ScrDyn *scr_strdec_obj_state(ScrDyn *recv, double *pend) {
  ScrDyn *ev = scr_dyn_obj_key_get(recv, "encoding", 8);
  if (ev == NULL) return NULL;
  const ScrDyn *pv = scr_dyn_obj_slot_get(recv, "%pending", 8);
  *pend = (pv != NULL && pv->kind == SCR_DYN_NUM) ? pv->v.num : 0;
  return ev;
}

static void scr_strdec_obj_store(ScrDyn *recv, double pend) {
  scr_dyn_obj_set_slot(recv, "%pending", 8, scr_dyn_new_num(pend));
}

ScrDyn *scr_strdec_obj_invoke(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc,
                              const char *what) {
  if (strcmp(method, "write") != 0 && strcmp(method, "end") != 0) {
    char msg[160];
    const int n = snprintf(msg, sizeof msg, "%s is not a function", what);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
    return NULL;
  }
  double pend = 0;
  ScrDyn *ev = scr_strdec_obj_state(recv, &pend);
  if (ev == NULL) return NULL;
  ScrStr *utf8 = NULL;
  const ScrStr *enc = ev->kind == SCR_DYN_STR ? ev->v.str : NULL;
  if (enc == NULL) {
    utf8 = scr_str_new("utf8", 4);
    enc = utf8;
  }
  ScrDyn *result = NULL;
  ScrStr *head = NULL;
  const ScrBytes *ib = NULL;
  if (strcmp(method, "write") == 0) {
    if (argc < 1 || !scr_strdec_obj_is_bytes(args[0])) {
      scr_dyn_arg_type_fail("buf", "an instance of Buffer, TypedArray, or DataView", argc < 1 ? scr_dyn_undefined() : args[0]);
    } else {
      ib = args[0]->v.bytes;
      head = scr_strdec_write(enc, pend, ib);
      scr_strdec_obj_store(recv, scr_strdec_next(enc, pend, ib));
      result = scr_dyn_new_str(head);
      scr_str_release(head);
    }
  } else {
    /* end([buf]) is write(buf) followed by end(): both halves, concatenated. */
    bool ok = true;
    ScrStr *first = NULL;
    if (argc > 0 && args[0]->kind != SCR_DYN_UNDEF) {
      if (!scr_strdec_obj_is_bytes(args[0])) {
        scr_dyn_arg_type_fail("buf", "an instance of Buffer, TypedArray, or DataView", args[0]);
        ok = false;
      } else {
        ib = args[0]->v.bytes;
        first = scr_strdec_write(enc, pend, ib);
        pend = scr_strdec_next(enc, pend, ib);
      }
    }
    if (ok) {
      ScrStr *tail = scr_strdec_end(enc, pend);
      ScrStr *out = first == NULL ? tail : scr_str_concat(first, tail);
      if (first != NULL) {
        scr_str_release(first);
        scr_str_release(tail);
      }
      scr_strdec_obj_store(recv, 0);
      result = scr_dyn_new_str(out);
      scr_str_release(out);
    }
  }
  if (utf8 != NULL) scr_str_release(utf8);
  scr_dyn_release(ev);
  return result;
}

/* lastNeed / lastTotal / lastChar of the decoder object (+1), from the same state. */
ScrDyn *scr_strdec_obj_last(ScrDyn *recv, const char *key) {
  double pend = 0;
  ScrDyn *ev = scr_strdec_obj_state(recv, &pend);
  if (ev == NULL) return NULL;
  ScrStr *utf8 = NULL;
  const ScrStr *enc = ev->kind == SCR_DYN_STR ? ev->v.str : NULL;
  if (enc == NULL) {
    utf8 = scr_str_new("utf8", 4);
    enc = utf8;
  }
  size_t need = 0, total = 0;
  uint8_t last[4];
  scr_strdec_state_info(enc, pend, &need, &total, last);
  ScrDyn *out = NULL;
  if (strcmp(key, "lastNeed") == 0) {
    out = scr_dyn_new_num((double)need);
  } else if (strcmp(key, "lastTotal") == 0) {
    out = scr_dyn_new_num((double)total);
  } else {
    /* lastChar: Node's four-byte native scratch, as a Buffer. */
    ScrBytes *bb = scr_bytes_new(SCR_BYTES_U8, 4);
    memcpy(bb->data, last, 4);
    ScrBytes *st = scr_bytes_stamp_buffer(bb);
    out = scr_dyn_new_bytes_copy(st);
    scr_bytes_release(st);
  }
  if (utf8 != NULL) scr_str_release(utf8);
  scr_dyn_release(ev);
  return out;
}

/* `Array.prototype.<m>.call(recv, ...)` over a checked-dynamic receiver: the array-like
 * the generic method reads (+1). A checked-dynamic array is SHARED (a mutator writes
 * through, as in Node); a Buffer or typed array becomes a fresh array of its elements;
 * a number or boolean has no elements (an empty array, as ToObject+length gives).
 * null and undefined throw Node's TypeError. Any other object is a loud, named gap
 * (its indexed reads are not modeled here), never a silent empty array. */
ScrDyn *scr_arrlike_from(const ScrDyn *v) {
  if (v->kind == SCR_DYN_ARR) return scr_dyn_retain((ScrDyn *)v);
  if (v->kind == SCR_DYN_BYTES || v->kind == SCR_DYN_ARRBUF) {
    const ScrBytes *b = v->v.bytes;
    ScrDyn *d = scr_dyn_new_arr();
    for (size_t i = 0; i < b->len; i++) scr_dyn_arr_push(d, scr_dyn_new_num((double)b->data[i]));
    return d;
  }
  if (v->kind == SCR_DYN_NUM || v->kind == SCR_DYN_BOOL) return scr_dyn_new_arr();
  if (v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) {
    static const char msg[] = "Array.prototype method called on null or undefined";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return scr_dyn_new_arr();
  }
  static const char gap[] =
      "Array.prototype.<method>.call on this receiver is not supported yet (only a Buffer, a typed array,"
      " an array, a number or a boolean is an array-like the runtime reads here)";
  scr_throw_error_msg(SCR_ERR_ERROR, gap, sizeof gap - 1);
  return scr_dyn_new_arr();
}

/* The READ-ONLY twin of scr_arrlike_from: `Array.prototype.<read>.call(recv, ...)` where the method only reads the
 * receiver and hands the callback no reference to it, so a COPY of the array-like is exact. Beyond scr_arrlike_from's
 * receivers it reads a string (one element per UTF-16 unit) and a plain object's array-like shape (`length` and the
 * dense `"0".."length-1"` members, own or inherited). An object with a missing index in range keeps the loud gap: a
 * hole is not an undefined element (map/forEach skip it) and the copy has no way to say so. */
ScrDyn *scr_arrlike_from_read(const ScrDyn *v) {
  if (v->kind == SCR_DYN_STR) {
    ScrStr *s = (ScrStr *)v->v.str;
    double n = scr_str_utf16_len(s);
    ScrDyn *d = scr_dyn_new_arr();
    for (double i = 0; i < n; i++) {
      ScrStr *c = scr_str_char_at(s, i);
      ScrDyn *e = scr_dyn_new_str(c);
      scr_str_release(c);
      scr_dyn_arr_push(d, e);
    }
    return d;
  }
  if (v->kind == SCR_DYN_OBJ) {
    const ScrDyn *len = scr_dyn_obj_data_get(v, "length", 6);
    double n = 0;
    bool ok = true;
    if (len != NULL) {
      if (len->kind == SCR_DYN_NUM) {
        n = len->v.num;
        n = isnan(n) || n <= 0 ? 0 : floor(n);
        if (n > 16777216.0) ok = false;
      } else {
        ok = false; /* ToLength of a non-number runs ToPrimitive: keep the gap */
      }
    }
    if (ok) {
      ScrDyn *d = scr_dyn_new_arr();
      for (double i = 0; i < n; i++) {
        char key[32];
        int kl = snprintf(key, sizeof key, "%.0f", i);
        const ScrDyn *item = scr_dyn_obj_data_get(v, key, (size_t)kl);
        if (item == NULL) {
          scr_dyn_release(d);
          ok = false;
          break;
        }
        scr_dyn_arr_push(d, scr_dyn_retain((ScrDyn *)item));
      }
      if (ok) return d;
    }
  }
  return scr_arrlike_from(v);
}

/* ── class instances in the checked-dynamic tree (SCR_DYN_OBJINST) ────
 * The whole kind is five functions, and that is the point: the box
 * CARRIES an instance and hands it back, and every question that would
 * need the instance's LAYOUT is answered by the loud ladder rather than
 * by a fabricated shape. The descriptor is compiler-emitted, so nothing
 * here needs an install hook the way handles do. */

ScrDyn *scr_dyn_new_objinst(void *o, const ScrDynClass *cls) {
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_OBJINST);
  d->v.inst.o = cls->retain(o);
  d->v.inst.cls = cls;
  return d;
}

size_t scr_dyn_objinst_pre(const ScrDyn *d) {
  /* Every hierarchy class shares the rc+vt prefix; ScrError names it —
   * the same reinterpret scr_caught_instanceof does, for the same
   * reason. A standalone class carries no vt word and can have no
   * subclass, so its descriptor's `pre` IS the instance's position. */
  if (!d->v.inst.cls->vt) return d->v.inst.cls->pre;
  return ((const ScrError *)d->v.inst.o)->vt->pre;
}

bool scr_dyn_objinst_is(const ScrDyn *d, size_t pre, size_t post) {
  /* A per-evaluation CLASS VALUE is a function object holding its evaluation's instance box: the
   * static side's interval (a standalone class) names exactly that box. */
  if (d->kind == SCR_DYN_FUNC) {
    const ScrDyn *in = scr_dyn_class_eval_inner(d);
    return in != NULL && scr_dyn_objinst_is(in, pre, post);
  }
  if (d->kind != SCR_DYN_OBJINST) return false;
  size_t p = scr_dyn_objinst_pre(d);
  return pre <= p && p <= post;
}

void *scr_dyn_objinst_unbox(const ScrDyn *d, size_t pre, size_t post,
                            const ScrDynPath *path, const char *want) {
  if (!scr_dyn_objinst_is(d, pre, post)) {
    scr_dyn_check_fail(path, want, d);
    return NULL;
  }
  if (d->kind == SCR_DYN_FUNC) d = scr_dyn_class_eval_inner(d); /* the evaluation's own box */
  /* The SAME pointer, retained — identity survives box/unbox. */
  return d->v.inst.cls->retain(d->v.inst.o);
}

const char *scr_dyn_objinst_cls(const ScrDyn *d) {
  return d->v.inst.cls->name;
}

/* The boxed instance pointer, and only when the instance's OWN class is
 * `cls` or below it. The one thing a compiled walker needs before it may
 * GEP into a class struct through a box, and the reason it lives here
 * rather than as a pair of byte offsets in each backend: the offsets of
 * `o` and `cls` inside the ScrDyn payload union are this file's fact,
 * and the two lanes had already hardcoded three of the FUNC arm's.
 *
 * The test is `scr_dyn_objinst_is`, i.e. the RUN-TIME preorder position
 * against this descriptor's interval -- the very predicate `instanceof`
 * uses, and it is the whole point. This function used to compare
 * `d->v.inst.cls == cls`, which is a test on the box's STATIC descriptor:
 * a Derived instance in a Base-typed slot boxes as Base, so the walker
 * that asked about Derived was told no and every hierarchy class had to
 * be refused an arm. But the descriptor is not the only thing the box
 * carries. A hierarchy instance carries its VTABLE, scr_dyn_objinst_pre
 * reads the class's own position out of it, and that position is a fact
 * about the OBJECT -- never about the declared type of a slot the value
 * happened to pass through, which is the property that made the
 * descriptor test unusable in the first place.
 *
 * The INTERVAL rather than equality because a subclass's layout opens
 * with its base chain's fields as an identical prefix (that is what makes
 * an upcast a reinterpret), so a field at index i in `cls` is at index i
 * in every class below it. Today that buys nothing: the only caller is
 * the emitted [[Get]] arm, and the frontend refuses a run-time property
 * table on a class that has a subclass, so every descriptor reaching here
 * has pre == post. The interval is still the right spelling -- it is the
 * predicate `instanceof` already uses, so this is one shared narrowing
 * rule and not a second one, and it stays correct if that leaf rule
 * lifts. Answers NULL for every other kind, for a position outside the
 * interval, and for a NULL box or descriptor; never throws. */
void *scr_dyn_objinst_ptr_of(const ScrDyn *d, const ScrDynClass *cls) {
  if (d == NULL || cls == NULL) return NULL;
  /* The class test FUSED into one body (it was ptr_of -> objinst_is -> objinst_pre, three calls and three kind tests per read, about
   * 39 Ir on every keyed read of a class instance). The answer is unchanged: the instance's position is its vtable's `pre` for a
   * hierarchy class and its descriptor's `pre` for a standalone one (scr_dyn_objinst_pre), tested against this interval. A FUNC box
   * (a per-evaluation class value) keeps the evaluation's own path. */
  if (d->kind == SCR_DYN_OBJINST) {
    const ScrDynClass *own = d->v.inst.cls;
    const size_t p = own->vt ? ((const ScrError *)d->v.inst.o)->vt->pre : own->pre;
    return (cls->pre <= p && p <= cls->post) ? d->v.inst.o : NULL;
  }
  return scr_dyn_objinst_is(d, cls->pre, cls->post) ? d->v.inst.o : NULL;
}

/* ── the class MEMBER REGISTRY ─────────────────────────────────────
 *
 * The emitted table of every boxable class descriptor in the program,
 * installed by main() exactly like the handle ops: this unit is always
 * linked and cannot name an emitted symbol, so the emitted TU hands it
 * the array. Borrowed statics -- nothing here owns or frees them.
 *
 * A program that installs nothing keeps every pre-table behaviour, and
 * that is the whole safety argument for the feature: every reader below
 * falls back to the box's own descriptor, whose `members` is then NULL. */
static const ScrDynClass *const *scr_cls_reg = NULL;
static size_t scr_cls_reg_n = 0;

const ScrDynClassOps *scr_dyn_class_ops = NULL;
const ScrDynEeOps *scr_dyn_ee_ops = NULL;
const ScrDynStreamHooks *scr_dyn_stream_hooks = NULL;
bool scr_dyn_stream_has_own = false;

static const ScrDynClass *scr_dyn_error_user_class(const ScrError *e);
/* scr_error_mark_own's member count: the class's own enumerable rows that exist on `e` now (the rows the key walk will list). */
static size_t scr_error_members_present_impl(const ScrError *e, size_t limit) {
  const ScrDynClass *c = scr_dyn_error_user_class(e);
  if (c == NULL || c->members == NULL) return 0;
  size_t n = 0;
  for (size_t i = 0; i < c->nmembers && limit > 0; i++) {
    if (!c->members[i].enumerable || c->members[i].get == NULL) continue;
    limit--;
    if (!scr_dyn_member_hidden(&c->members[i], (void *)e)) n++;
  }
  return n;
}

/* The memo of scr_dyn_objinst_class_of's registry walk (see there): preorder position -> class, one entry per position ever asked about. */
typedef struct { uint32_t p1; /* position + 1, 0 = empty */ const ScrDynClass *cls; } ScrClsMemo;
static ScrClsMemo *scr_cls_memo = NULL;
static uint32_t scr_cls_memo_cap = 0, scr_cls_memo_used = 0;

void scr_dyn_objinst_registry(const ScrDynClass *const *descs, size_t n) {
  scr_cls_reg = descs;
  scr_cls_reg_n = n;
  free(scr_cls_memo);
  scr_cls_memo = NULL;
  scr_cls_memo_cap = scr_cls_memo_used = 0;
  scr_error_install_members_present(&scr_error_members_present_impl);
}

const ScrDynClass *const *scr_dyn_class_registry(size_t *n) {
  *n = scr_cls_reg_n;
  return scr_cls_reg;
}

/* props_off by class position: tab[p] is the props offset of the class a position p names (-1: none), built once from the registry. A
 * preorder numbering nests, so a table-carrying class's offset is written over its whole interval; the instance's own position then
 * reads the answer of the class it IS, whatever static type its box was made from. */
static int32_t *scr_props_tab;
static size_t scr_props_tab_n;
static bool scr_props_tab_built;

static void scr_props_tab_build(void) {
  scr_props_tab_built = true;
  size_t top = 0;
  for (size_t i = 0; i < scr_cls_reg_n; i++) {
    if (scr_cls_reg[i]->props_off >= 0 && scr_cls_reg[i]->post + 1 > top) top = scr_cls_reg[i]->post + 1;
  }
  if (top == 0) return;
  int32_t *tab = (int32_t *)malloc(top * sizeof *tab);
  if (tab == NULL) {
    fputs("scriptc: out of memory\n", stderr);
    abort();
  }
  for (size_t i = 0; i < top; i++) tab[i] = -1;
  /* A subclass of a table-carrying class carries the same offset (an identical field prefix), so the intervals can be written in any order. */
  for (size_t i = 0; i < scr_cls_reg_n; i++) {
    const ScrDynClass *c = scr_cls_reg[i];
    if (c->props_off < 0) continue;
    for (size_t q = c->pre; q <= c->post; q++) tab[q] = (int32_t)c->props_off;
  }
  scr_props_tab = tab;
  scr_props_tab_n = top;
}

const ScrDyn *scr_dyn_objinst_props_table(const ScrDyn *d) {
  const ScrDynClass *own = d->v.inst.cls;
  long long off;
  if (!own->vt) {
    off = own->props_off;
  } else {
    if (!scr_props_tab_built) scr_props_tab_build();
    const size_t p = ((const ScrError *)d->v.inst.o)->vt->pre;
    off = p < scr_props_tab_n ? scr_props_tab[p] : -1;
  }
  if (off < 0) return NULL;
  return *(const ScrDyn *const *)((const char *)d->v.inst.o + off);
}

/* Remember `c` as the answer for position `p`. The table is small (a program asks about the positions of the hierarchy classes it
 * actually instantiates) and grows by doubling at two thirds full. */
static __attribute__((noinline)) void scr_cls_memo_put(size_t p, const ScrDynClass *c) {
  if (p >= 0xfffffff0u) return;
  if (3u * (scr_cls_memo_used + 1u) > 2u * scr_cls_memo_cap) {
    const uint32_t ncap = scr_cls_memo_cap ? scr_cls_memo_cap * 2u : 64u;
    ScrClsMemo *nt = (ScrClsMemo *)calloc(ncap, sizeof *nt);
    if (nt == NULL) scr_json_oom();
    for (uint32_t i = 0; i < scr_cls_memo_cap; i++) {
      if (scr_cls_memo[i].p1 == 0) continue;
      uint32_t h = (scr_cls_memo[i].p1 * 0x9E3779B1u) & (ncap - 1u);
      while (nt[h].p1 != 0) h = (h + 1u) & (ncap - 1u);
      nt[h] = scr_cls_memo[i];
    }
    free(scr_cls_memo);
    scr_cls_memo = nt;
    scr_cls_memo_cap = ncap;
  }
  uint32_t h = (((uint32_t)p + 1u) * 0x9E3779B1u) & (scr_cls_memo_cap - 1u);
  while (scr_cls_memo[h].p1 != 0) h = (h + 1u) & (scr_cls_memo_cap - 1u);
  scr_cls_memo[h].p1 = (uint32_t)p + 1u;
  scr_cls_memo[h].cls = c;
  scr_cls_memo_used++;
}

const ScrDynClass *scr_dyn_objinst_class_of(const ScrDyn *d) {
  const ScrDynClass *own = d->v.inst.cls;
  /* A STANDALONE class needs no scan, and this is not an optimization
   * bolted on afterwards -- it is the same fact scr_dyn_objinst_pre reads
   * two functions up. `vt` false means no base and no subclass, so the
   * descriptor's interval is a single point and the box's own descriptor
   * IS the instance's class. Every member lookup on every boxed instance
   * runs through here, so the scan has to be the exception rather than
   * the rule; on a program whose classes are all standalone (which is
   * most of them) the registry is never walked at all. */
  if (!own->vt) return own;
  if (scr_cls_reg == NULL) return own;
  /* The instance's OWN position, read out of its vtable for a hierarchy
   * class -- the fact `instanceof` reads, and the reason this cannot be
   * answered from `own` alone: a Derived instance in a Base-typed slot
   * boxes with the BASE's descriptor, so `own->members` would be the
   * base's table and every derived method would read as absent. */
  const size_t p = scr_dyn_objinst_pre(d);
  /* A preorder numbering NESTS, so every ancestor's interval contains the
   * instance's position and the TIGHTEST containing one is the instance's
   * own class. Linear over the program's boxable classes, which is
   * nothing beside the call this is about to dispatch. */
  /* The answer depends only on `p` (the registry is installed once, at startup, and never changes), so it is remembered per position: the same
   * tightest-containing-interval rule, walked once per position instead of once per call (one walk was ~1,000 Ir over a few hundred classes, per call,
   * on every dyn member read of a hierarchy instance). Only a walk that FOUND a class is remembered, so the memo can only answer what the walk answers. */
#ifndef SCR_OBJ_NOIDX
  if (scr_cls_memo_cap != 0 && p < 0xfffffff0u) {
    uint32_t h = (((uint32_t)p + 1u) * 0x9E3779B1u) & (scr_cls_memo_cap - 1u);
    while (scr_cls_memo[h].p1 != 0) {
      if (scr_cls_memo[h].p1 == (uint32_t)p + 1u) return scr_cls_memo[h].cls;
      h = (h + 1u) & (scr_cls_memo_cap - 1u);
    }
  }
#endif
  const ScrDynClass *best = NULL;
  for (size_t i = 0; i < scr_cls_reg_n; i++) {
    const ScrDynClass *c = scr_cls_reg[i];
    if (c->pre <= p && p <= c->post &&
        (best == NULL || (c->post - c->pre) < (best->post - best->pre))) {
      best = c;
    }
  }
#ifndef SCR_OBJ_NOIDX
  if (best != NULL) {
#ifdef SCR_OBJ_PLANT_BUG
    if (SCR_OBJ_PLANT_BUG == 5) { /* the planted defect: the LOOSEST containing class is what gets remembered */
      const ScrDynClass *loose = NULL;
      for (size_t i = 0; i < scr_cls_reg_n; i++) {
        const ScrDynClass *c = scr_cls_reg[i];
        if (c->pre <= p && p <= c->post && (loose == NULL || (c->post - c->pre) > (loose->post - loose->pre))) loose = c;
      }
      scr_cls_memo_put(p, loose);
      return loose;
    }
#endif
    scr_cls_memo_put(p, best);
  }
#endif
  return best != NULL ? best : own;
}

/* The descriptor of the runtime's own EventEmitter class (the root of every emitter-rooted chain: the instance IS the
 * ScrEmitter prefix and the class has no base), or NULL when the program registered none. */
const ScrDynClass *scr_dyn_runtime_emitter_class(void) {
  for (size_t i = 0; i < scr_cls_reg_n; i++) {
    const ScrDynClass *c = scr_cls_reg[i];
    if (c->ee_off == 0 && c->base == NULL && c->rt_root == 1) return c;
  }
  return NULL;
}

/* The `constructor.name` of a boxed class instance: its class's display name, except for the class that applied
 * applyMixin(Y, EventEmitter) (rt_root 7), whose `constructor` is EventEmitter's. */
const char *scr_dyn_objinst_ctor_name(const ScrDyn *d) {
  const ScrDynClass *c = scr_dyn_objinst_class_of(d);
  return c->rt_root == 7 || c->rt_root == 8 ? "EventEmitter" : scr_dyn_objinst_cls(d);
}

ScrEmitter *scr_dyn_objinst_emitter(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST) return NULL;
  const ScrDynClass *c = scr_dyn_objinst_class_of(d);
  if (c->ee_off < 0) return NULL;
  if (c->ee_off == 0) return (ScrEmitter *)d->v.inst.o; /* the ScrEmitter prefix */
  return *(ScrEmitter **)((char *)d->v.inst.o + c->ee_off); /* a grafted class's hidden slot */
}

bool scr_dyn_objinst_emitter_api(const ScrDyn *d, size_t pre, size_t post, const char *member, size_t mlen) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST) return false;
  if (!scr_dyn_objinst_is(d, pre, post) && !(scr_dyn_objinst_class_of(d)->ee_off > 0)) return false;
  return scr_dyn_objinst_member(d, member, mlen) == NULL;
}

/* The PURE half of a member lookup: the first row of `c`'s table that names `k` and is not an own-shadow row (enumerable 3), or NULL.
 * A function of (class table, key bytes) alone, and the class tables are emitted `const` data that no runtime code writes, so its
 * answer for a fixed (class, key) can never change. The per-INSTANCE half (an own property shadowing a method) is
 * scr_dyn_objinst_row_visible, evaluated on every read. */
/* A class with a LARGE member table (ioredis's Redis class lists every command: hundreds of rows) is looked up through a hash of positions built
 * once per descriptor, instead of a walk that compared every row's name on every dyn call (~5,000 Ir per call there). Descriptors are
 * compiler-emitted `const` statics, never freed or edited, so a built index stays exact for the life of the process. It answers what the walk
 * answers: the FIRST non-shadow (enumerable != 3) row of a name wins, a later duplicate is skipped at build. A table too small to be worth it, or
 * a cache that is full, walks. -DSCR_OBJ_NOIDX restores the walk; -DSCR_OBJ_PLANT_BUG=4 makes a hit answer the next row. */
#ifndef SCR_CM_IDX_MIN
#define SCR_CM_IDX_MIN 16
#endif
#define SCR_CM_IDX_SLOTS 64
static struct ScrCmIdx {
  const ScrDynClass *cls;
  uint32_t mask;
  uint16_t *slots; /* position + 1, 0 = empty (a table of 65,535 rows or more is never indexed) */
} scr_cm_idx[SCR_CM_IDX_SLOTS];
static size_t scr_cm_idx_n = 0;
/* A direct-mapped cache over scr_cm_idx by descriptor address (a slot holds the index last found for a class that hashes there, checked against
 * the class on every use). Entries of scr_cm_idx never move or die, so a cached pointer stays valid. */
#define SCR_CM_IXC_SLOT(c) ((size_t)(((uint64_t)(uintptr_t)(c) * 0x9E3779B97F4A7C15ull) >> 58))
static const struct ScrCmIdx *scr_cm_ixc[64];

static __attribute__((noinline)) const struct ScrCmIdx *scr_cm_idx_build(const ScrDynClass *c) {
  if (scr_cm_idx_n == SCR_CM_IDX_SLOTS || c->nmembers >= 65535u) return NULL;
  uint32_t cap = 32;
  while (cap < (uint32_t)c->nmembers + (uint32_t)c->nmembers / 2u + 2u) cap <<= 1;
  uint16_t *slots = (uint16_t *)calloc(cap, sizeof *slots);
  if (slots == NULL) scr_json_oom();
  for (size_t i = 0; i < c->nmembers; i++) {
    const ScrDynClassMember *m = &c->members[i];
    if (m->enumerable == 3) continue;
    uint32_t h = scr_dyn_key_hash(m->name, m->len) & (cap - 1);
    bool dup = false;
    while (slots[h] != 0) {
      const ScrDynClassMember *o = &c->members[slots[h] - 1];
      if (o->len == m->len && scr_dyn_bytes_eq(o->name, m->name, m->len)) {
        dup = true;
        break;
      }
      h = (h + 1) & (cap - 1);
    }
    if (!dup) slots[h] = (uint16_t)(i + 1);
  }
  struct ScrCmIdx *e = &scr_cm_idx[scr_cm_idx_n++];
  e->cls = c;
  e->mask = cap - 1;
  e->slots = slots;
  return e;
}

static __attribute__((noinline)) const ScrDynClassMember *scr_cm_probe(const ScrDynClass *c, const struct ScrCmIdx *ix, const char *k, size_t klen) {
  uint32_t h = scr_dyn_key_hash(k, klen) & ix->mask;
  for (;;) {
    const uint32_t s = ix->slots[h];
    if (s == 0) return NULL;
    const ScrDynClassMember *m = &c->members[s - 1];
    if (m->len == klen && scr_dyn_bytes_eq(m->name, k, klen)) {
#ifdef SCR_OBJ_PLANT_BUG
      if (SCR_OBJ_PLANT_BUG == 4 && s < c->nmembers) return &c->members[s];
#endif
      return m;
    }
    h = (h + 1) & ix->mask;
  }
}

/* A HINT over the indexed lookup: (class, key address) -> the row the probe answered last time. A program asks the same few hundred (class, name)
 * pairs over and over, and the name usually arrives as one emitted literal at one address, so the probe's hash and compares (~85 Ir) become a
 * slot load and a name compare. The hint is a STARTING POINT that proves itself: it answers only when its row's own name equals the key's bytes
 * (and the class is the slot's class), and then it is exactly the row the probe would answer, because the stored row is the probe's answer (the
 * first non-shadow row named so, a function of the class table and the name alone) for bytes that are the very ones just compared. A key from a
 * fresh buffer, a reused address, a collision, or a miss (NULL is never stored) takes the probe and re-points the slot. Main thread only. */
#define SCR_CM_HINT_BITS 10
typedef struct { const ScrDynClass *cls; const ScrDynClassMember *row; } ScrCmHint;
static ScrCmHint scr_cm_hint[1u << SCR_CM_HINT_BITS];

const ScrDynClassMember *scr_dyn_objinst_row_scan(const ScrDynClass *c, const char *k, size_t klen) {
#ifndef SCR_OBJ_NOIDX
  if (__builtin_expect(c->nmembers >= SCR_CM_IDX_MIN, 0)) {
    ScrCmHint *hs = &scr_cm_hint[(size_t)((((uint64_t)(uintptr_t)c * 0x9E3779B97F4A7C15ull) ^ ((uint64_t)(uintptr_t)k * 0xC2B2AE3D27D4EB4Full)) >> (64 - SCR_CM_HINT_BITS))];
    if (hs->cls == c) {
      const ScrDynClassMember *r = hs->row;
#ifdef SCR_OBJ_PLANT_BUG
      if (SCR_OBJ_PLANT_BUG == 13) return r; /* the planted defect: the hint answers without comparing the name */
#endif
      if (r->len == klen && scr_dyn_bytes_eq(r->name, k, klen)) return r;
    }
    /* The index of `c` comes from a direct-mapped cache of the list below (the walk of up to 64 entries was ~50 Ir of every lookup). */
    const struct ScrCmIdx **ixc = &scr_cm_ixc[SCR_CM_IXC_SLOT(c)];
    const struct ScrCmIdx *ix = *ixc;
    bool stale = ix == NULL || ix->cls != c;
#ifdef SCR_OBJ_PLANT_BUG
    if (SCR_OBJ_PLANT_BUG == 11 && ix != NULL) { ix = &scr_cm_idx[0]; stale = false; } /* the planted defect: a cache hit answers with the first class's index, unchecked */
#endif
    if (stale) {
      ix = NULL;
      for (size_t i = 0; i < scr_cm_idx_n; i++)
        if (scr_cm_idx[i].cls == c) {
          ix = &scr_cm_idx[i];
          break;
        }
      if (ix == NULL) ix = scr_cm_idx_build(c);
      if (ix != NULL) *ixc = ix;
    }
    if (ix != NULL) {
      const ScrDynClassMember *row = scr_cm_probe(c, ix, k, klen);
      if (row != NULL) {
        hs->cls = c;
        hs->row = row;
      }
      return row;
    } /* NULL (a full cache) falls through to the walk */
  }
#endif
  /* nmembers and not a NULL `members`: a class with an empty table is a
   * class with no members, and reading through a NULL pointer to prove
   * it would be the same bug the SCR_DYN_KIND_COUNT note above records. */
  for (size_t i = 0; i < c->nmembers; i++) {
    /* enumerable 3 is an OWN property that shadows a method of the same name:
     * it is listed by the enumerating walks, and a read or call by name
     * belongs to the method row that follows it. */
    if (c->members[i].enumerable == 3) continue;
    if (c->members[i].len == klen && scr_dyn_bytes_eq(c->members[i].name, k, klen)) return &c->members[i];
  }
  return NULL;
}

/* The per-instance half: a METHOD row of a class carrying the run-time property table is on the PROTOTYPE, so an own property of the
 * same name (`this[k] = v` with k naming the method) shadows it, and the name then belongs to the table. */
const ScrDynClassMember *scr_dyn_objinst_row_visible(const ScrDyn *d, const ScrDynClassMember *m, const char *k, size_t klen) {
  if (m != NULL && m->call != NULL && m->get == NULL && klen > 0 && k[0] != '%' && scr_dyn_class_ops != NULL &&
      scr_dyn_class_ops->objinst_own_shadows != NULL && scr_dyn_class_ops->objinst_own_shadows(d, k, klen)) {
    return NULL;
  }
  return m;
}

const ScrDynClassMember *scr_dyn_objinst_member(const ScrDyn *d, const char *k, size_t klen) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST) return NULL;
  return scr_dyn_objinst_row_visible(d, scr_dyn_objinst_row_scan(scr_dyn_objinst_class_of(d), k, klen), k, klen);
}

/* The two synthesized rows the dyn class machinery asks of an instance on every property write and every own-shadow question (`%dynSet`,
 * `%props`), answered from a per-class cache. scr_dyn_objinst_member(d, "%dynSet", 7) is row_visible(row_scan(class_of(d), ...)), and
 * row_visible answers the row unchanged for a key that starts with '%', so the answer is a pure function of (class, id): the class tables are
 * emitted `const` data nobody writes. A slot belongs to one class at a time (direct-mapped by descriptor address); a different class that hashes
 * there takes it over, so a stale answer cannot be served. Main thread only, like the other dyn caches. */
typedef struct {
  const ScrDynClass *cls;
  const ScrDynClassMember *row[SCR_META_COUNT];
  uint8_t have; /* bit id set: row[id] is the answer for cls (NULL included, a proven miss) */
} ScrMetaSlot;
static ScrMetaSlot scr_meta[64];

static __attribute__((noinline)) const ScrDynClassMember *scr_dyn_objinst_meta_fill(ScrMetaSlot *s, const ScrDynClass *c, unsigned id) {
  static const char *const names[SCR_META_COUNT] = {"%props", "%dynSet"};
  const ScrDynClassMember *row = scr_dyn_objinst_row_scan(c, names[id], strlen(names[id]));
  if (s->cls != c) {
    s->cls = c;
    s->have = 0;
  }
  s->row[id] = row;
  s->have |= (uint8_t)(1u << id);
  return row;
}

const ScrDynClassMember *scr_dyn_objinst_meta(const ScrDyn *d, unsigned id) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST) return NULL;
  const ScrDynClass *c = scr_dyn_objinst_class_of(d);
  ScrMetaSlot *s = &scr_meta[(size_t)(((uint64_t)(uintptr_t)c * 0x9E3779B97F4A7C15ull) >> 58)];
  if (__builtin_expect(s->cls == c && ((s->have >> id) & 1u), 1)) {
#ifdef SCR_OBJ_PLANT_BUG
    if (SCR_OBJ_PLANT_BUG == 12) return s->row[id ^ 1u]; /* the planted defect: the other meta row answers */
#endif
    return s->row[id];
  }
  return scr_dyn_objinst_meta_fill(s, c, id);
}

size_t scr_dyn_objinst_member_count(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST) return 0;
  return scr_dyn_objinst_class_of(d)->nmembers;
}

bool scr_dyn_member_hidden(const ScrDynClassMember *m, void *obj) {
  if (!m->enumerable || m->get == NULL) return true;
  if (m->enumerable < 2) return false;
  ScrDyn *v = m->get(obj); /* a plain slot read: no side effects */
  if (v == NULL) return false; /* threw: the caller's own read reports it */
  /* 2 (and 3): a field whose undefined arm means "not assigned yet". 4: a dyn slot,
   * absent only when `delete` stored the absent marker (an explicit
   * `x.v = undefined` is an own property and stays listed). */
  bool absent = m->enumerable != 4 ? v->kind == SCR_DYN_UNDEF : v == scr_dyn_absent();
  scr_dyn_release(v);
  return absent;
}

/* The function value of an own property that shadows a method with a sibling
 * method (`this.parseRow = this._parseRowAsArray`): a function box named
 * `name` (a static literal), which util.inspect prints as [Function: name]. A
 * JS method read off its object is not bound, so a call through THIS value has
 * no receiver, and the boxed method cannot run without one: the call throws
 * the TypeError Node's method bodies throw on `this.x` of undefined. */
static ScrDyn *scr_shadow_method_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  /* The receiver the call supplies (`f.call(x, ...)`, `f.apply(x, ...)`, a call
   * through a property of x) is `this`: run the sibling method named in the
   * closure on it. No receiver, or one that is not a class instance with that
   * method: the TypeError Node's method bodies throw on `this.x` of undefined. */
  ScrDyn *recv = scr_dyn_this_get(); /* +1 */
  ScrDyn *nm = (ScrDyn *)scr_box_get_ref(clo->caps[0]); /* +1 */
  const ScrDynClassMember *cm = scr_dyn_objinst_member(recv, nm->v.str->data, nm->v.str->len);
  ScrDyn *r = NULL;
  if (cm != NULL && cm->call != NULL) {
    r = cm->call(recv->v.inst.o, args, argc, "method");
  } else {
    scr_throw_error_named(scr_str_new("TypeError", 9),
                          scr_str_new("Cannot read properties of undefined", 35));
  }
  scr_dyn_release(nm);
  scr_dyn_release(recv);
  return r;
}

ScrDyn *scr_dyn_shadow_method(const char *name) {
  ScrClosure *clo = scr_closure_new((void *)scr_shadow_method_thunk, 1);
  clo->caps[0] = scr_box_new_dyn();
  ScrStr *ns = scr_str_new(name, strlen(name));
  scr_box_set_ref(clo->caps[0], scr_dyn_new_str(ns));
  scr_str_release(ns);
  return scr_dyn_new_func(clo, scr_shadow_method_thunk, 0, "()", name);
}

/* The i-th member of an instance in its OWN-PROPERTY order. Static members
 * (ordk 0: declared fields and methods) keep table order and come first; the
 * inferred fields follow in the order the instance wrote them (its record),
 * then the ones it has not written yet, in table order (those are absent until
 * written, so every walk hides them). Positions cover all nmembers exactly. */
static bool ord_written(const uint8_t *rec, uint8_t k) {
  for (uint8_t j = 1; j <= rec[0]; j++) if (rec[j] == k) return true;
  return false;
}
const ScrDynClassMember *scr_dyn_objinst_member_at(const ScrDyn *d, size_t i) {
  const ScrDynClass *c = scr_dyn_objinst_class_of(d);
  if (i >= c->nmembers) return NULL;
  if (c->nord == 0) return &c->members[i];
  const uint8_t *rec = (const uint8_t *)d->v.inst.o + c->ord_off;
  size_t nstat = 0;
  for (size_t k = 0; k < c->nmembers; k++) if (c->members[k].ordk == 0) nstat++;
  if (i < nstat) {
    size_t seen = 0;
    for (size_t k = 0; k < c->nmembers; k++) {
      if (c->members[k].ordk != 0) continue;
      if (seen == i) return &c->members[k];
      seen++;
    }
    return NULL;
  }
  size_t j = i - nstat;
  if (j < rec[0]) {
    uint8_t want = (uint8_t)(rec[1 + j] + 1);
    for (size_t k = 0; k < c->nmembers; k++) if (c->members[k].ordk == want) return &c->members[k];
    return NULL;
  }
  size_t t = j - rec[0];
  for (size_t k = 0; k < c->nmembers; k++) {
    uint8_t ok = c->members[k].ordk;
    if (ok == 0 || ord_written(rec, (uint8_t)(ok - 1))) continue;
    if (t == 0) return &c->members[k];
    t--;
  }
  return NULL;
}

void scr_ord_note(uint8_t *rec, uint8_t k) {
  if (ord_written(rec, k)) return;
  rec[0]++;
  rec[rec[0]] = k;
}

bool scr_ord_has(const uint8_t *rec, uint8_t k) {
  for (uint8_t j = 1; j <= rec[0]; j++) {
    if (rec[j] == k) return true;
  }
  return false;
}

void scr_ord_forget(uint8_t *rec, uint8_t k) {
  for (uint8_t j = 1; j <= rec[0]; j++) {
    if (rec[j] != k) continue;
    for (uint8_t m = j; m < rec[0]; m++) rec[m] = rec[m + 1];
    rec[0]--;
    return;
  }
}

bool scr_dyn_objinst_has_members(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST) return false;
  return scr_dyn_objinst_class_of(d)->nmembers > 0;
}

/* An Error subclass instance's own enumerable properties as a plain object: the walk Object.entries answers from, so
 * JSON.stringify writes exactly the keys Object.keys lists. NULL with *unsup false means a read threw. */
static ScrDyn *scr_dyn_objinst_error_snapshot(const ScrDyn *d, bool *unsup) {
  if (scr_dyn_class_ops == NULL) {
    *unsup = true;
    return NULL;
  }
  ScrDyn *pairs = scr_dyn_class_ops->walk_error(d, SCR_OBJWALK_ENTRIES);
  if (pairs == NULL) return NULL;
  ScrDyn *out = scr_dyn_new_obj();
  for (size_t i = 0; i < pairs->v.arr.len; i++) {
    const ScrDyn *pair = pairs->v.arr.items[i];
    const ScrStr *k = pair->v.arr.items[0]->v.str;
    scr_dyn_obj_set(out, k->data, k->len, scr_dyn_retain(pair->v.arr.items[1]));
  }
  scr_dyn_release(pairs);
  return out;
}

ScrDyn *scr_dyn_objinst_snapshot(const ScrDyn *d, bool *unsup) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST || !scr_dyn_objinst_class_of(d)->props || scr_dyn_class_ops == NULL ||
      scr_dyn_class_ops->objinst_snapshot == NULL) {
    *unsup = true;
    return NULL;
  }
  return scr_dyn_class_ops->objinst_snapshot(d, unsup);
}

bool scr_dyn_objinst_has_props(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST) return false;
  return scr_dyn_objinst_class_of(d)->props;
}

/* The gate every ENUMERATING surface opens with: a class answers its own
 * key set only when it HAS a member table and carries no run-time
 * property table beside it. Written once, read by Object.keys, both JSON
 * writers, util.inspect and Object.assign, so the five cannot come to
 * disagree about which instances they can enumerate -- which is the very
 * failure the gate exists to prevent, one level up. */
bool scr_dyn_objinst_enumerable(const ScrDyn *d) {
  return scr_dyn_objinst_has_members(d) && !scr_dyn_objinst_has_props(d) &&
         !scr_dyn_objinst_error_rooted(d);
}

bool scr_dyn_objinst_fence(const ScrDyn *d, const char *what) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, what);
  scr_jb_puts(&b, " on a dynamic ");
  scr_jb_puts(&b, scr_dyn_objinst_cls(d));
  scr_jb_puts(&b, " is not supported yet");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
  return false;
}

/* ── maps and sets in the checked-dynamic tree (SCR_DYN_MAP) ──────────
 * Five functions, and the shape is the OBJINST block's exactly: a Map is
 * an OPAQUE box on this side of the boundary. It carries a payload the
 * static side still owns, four questions have constant answers (typeof,
 * truthiness, String(), JSON) and every other one is answered by the
 * loud ladder rather than by a fabricated shape.
 *
 * The one thing that is NOT the OBJINST block's is the identity test.
 * OBJINST has a compiler-emitted descriptor with a preorder interval to
 * check against; ScrMap has nothing — key_kind, val_kind and three RC
 * hooks, none of which names an IR type. So the box carries the interned
 * typeKey, and both `_is` and `_unbox` go through it. See the kind's
 * comment in scr_runtime.h for the Map<string,number> / Set<string>
 * collision that makes that mandatory rather than tidy.
 *
 * scr_map.c sits in the same always-linked RUNTIME_SOURCES core as this
 * file (cc.ts:11), so scr_map_retain/scr_map_release are named directly
 * here — no installed ops table, unlike the bigint and island kinds
 * whose units are gated. */

ScrDyn *scr_dyn_new_map_ref(ScrMap *m, const char *tkey) {
  if (tkey == NULL) {
    /* An untagged box is the ONE shape that turns this kind into the
     * silent wrong answer it exists to prevent: dynMatch and dynCheck
     * would have nothing to compare and would have to fall back to the
     * kind test, which cannot tell a Map from a Set. A compiler that
     * reaches here has a bug, and a loud abort is the only honest
     * response — a fence would let the box escape into a union tag. */
    scr_trap("emitter bug: a dyn Map box with no interned type key");
  }
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_MAP);
  /* The SAME ScrMap, retained — a write through either side is seen by
   * the other, the reference stance the shared representation forces. */
  d->v.map.m = scr_map_retain(m);
  d->v.map.tkey = tkey; /* a static emitted literal; never owned */
  d->v.map.ops = NULL;
  return d;
}

ScrDyn *scr_dyn_new_map_ops(ScrMap *m, const char *tkey, const ScrDynMapOps *ops) {
  ScrDyn *d = scr_dyn_new_map_ref(m, tkey);
  d->v.map.ops = ops; /* a static emitted table; never owned */
  return d;
}

bool scr_dyn_map_is(const ScrDyn *d, const char *tkey) {
  if (d->kind != SCR_DYN_MAP) return false;
  return strcmp(d->v.map.tkey, tkey) == 0;
}

ScrMap *scr_dyn_map_unbox(const ScrDyn *d, const char *tkey,
                          const ScrDynPath *path, const char *want) {
  if (!scr_dyn_map_is(d, tkey)) {
    scr_dyn_check_fail(path, want, d);
    return NULL;
  }
  /* The SAME pointer, retained — identity survives box/unbox. */
  return scr_map_retain(d->v.map.m);
}

const char *scr_dyn_map_cls(const ScrDyn *d) {
  /* The typeKey's own spelling decides the word: nodes.ts renders a map
   * as "map<K,V>" and a set as "set<E>", so the first byte separates
   * them and no second field is needed. */
  switch (scr_dyn_map_flavor(d)) {
    case 1: return "Set";
    case 2: return "WeakMap";
    case 3: return "WeakSet";
    default: return "Map";
  }
}

/* `u instanceof Map` / `u instanceof Set` on an unknown value. SCR_DYN_MAP
 * is SHARED by both (scr_dyn_map_cls's own comment: the tkey's first byte
 * is the only thing that tells them apart -- 'm' for "map<K,V>", 's' for
 * "set<E>"), so the kind compare alone answers for neither; these two
 * predicates are the kind compare PLUS that one-byte discriminant, the
 * same shape as scr_dyn_is_u8array (SCR_DYN_BYTES is shared with
 * DataView, and u8array needs the extra flavor check the kind alone
 * cannot give). Borrowed; never throws. */
bool scr_dyn_is_map(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_MAP && scr_dyn_map_flavor(d) == 0;
}
bool scr_dyn_is_set(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_MAP && scr_dyn_map_flavor(d) == 1;
}
/* Is this dyn the handle box of `tag`? (dynMatch / dynArm for a Date leaf.)
 * Borrowed; never throws. */
bool scr_dyn_handle_is(const ScrDyn *d, ScrDynHandleTag tag) {
  return d != NULL && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == tag;
}
/* `u instanceof Date` on an unknown value: the Date handle tag. */
bool scr_dyn_is_date(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_DATE;
}
/* `u instanceof RegExp` on an unknown value: the RegExp handle tag. */
bool scr_dyn_is_regex(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_REGEX;
}

bool scr_dyn_map_fence(const ScrDyn *d, const char *what) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, what);
  scr_jb_puts(&b, " on a dynamic ");
  scr_jb_puts(&b, scr_dyn_map_cls(d));
  scr_jb_puts(&b, " is not supported yet");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
  return false;
}

/* ── DYN-FLAVORED maps and sets (untyped JavaScript's `new Map()`) ──────
 *
 * A Map or Set built where no static key/value type exists (every argument
 * of the constructor's type is `any`) cannot ride a typed ScrMap, so it is a
 * SCR_DYN_MAP box over a ScrMap whose KEYS are ScrDyn boxes (SCR_MAP_KEY_DYN:
 * SameValueZero over the value the box carries, scr_map.c) and whose VALUES
 * are ScrDyn boxes. Its typeKey is the compiler's own spelling of that type,
 * "map<dyn,dyn>" / "set<dyn>", so dynMatch on `Map` / `Set` answers for it
 * exactly as for a typed one. The methods are scr_dyn_map_invoke
 * (scr_dyn_invoke.c); `size` is scr_dyn_map_key_get; iteration drains
 * through scr_dyn_map_snapshot. */
/* ── the DYN key kind's hash and equality (SCR_MAP_KEY_DYN) ─────────────
 * Installed into the map's key_hash / key_eq hooks by the two constructors
 * below, so scr_map.c (the typed core) never references the dyn layer.
 *
 * The stored key is a ScrDyn box (retained), and SameValueZero over the
 * VALUE it carries is decided by the box's kind, exactly as
 * scr_dyn_strict_eq decides === (which this follows arm for arm) plus the
 * two rules Map adds to ===: NaN equals NaN, and -0 is +0.
 *   undefined / null / boolean  by value;
 *   number                      the normalized double;
 *   string                      by content;
 *   bigint                      by value (sign + limbs);
 *   function / handle / promise / class instance / bytes / arraybuffer / map
 *                               by the PAYLOAD pointer (the box is a boundary
 *                               artifact: two boxes of one payload are one
 *                               JS value, and strict_eq says so too);
 *   array / object              by the ORIGIN of a boundary copy (the side
 *                               table the weak keys read) or else by box;
 *   every other kind            by BOX identity.
 * Two boxes of different kinds are never equal; the kind decides first. */
static uint64_t dm_f64_bits(double k) {
  if (k != k) return UINT64_C(0x7ff8000000000000); /* canonical NaN */
  if (k == 0) k = 0;                               /* -0 -> +0 */
  uint64_t bits;
  memcpy(&bits, &k, sizeof bits);
  return bits;
}

static uint64_t dm_hash_key(void *p) {
  const ScrDyn *d = (const ScrDyn *)p;
  uint64_t parts[2];
  parts[0] = (uint64_t)d->kind;
  switch (d->kind) {
    case SCR_DYN_UNDEF:
    case SCR_DYN_NULL:
      parts[1] = 0;
      break;
    case SCR_DYN_BOOL:
      parts[1] = d->v.b ? 1 : 0;
      break;
    case SCR_DYN_NUM:
      parts[1] = dm_f64_bits(d->v.num);
      break;
    case SCR_DYN_STR:
      parts[1] = scr_map_hash_bytes((const unsigned char *)d->v.str->data, d->v.str->len);
      break;
    case SCR_DYN_BIG: {
      const ScrBigInt *b = d->v.big;
      uint64_t h = scr_map_hash_bytes((const unsigned char *)b->limbs, b->n * sizeof(uint32_t));
      parts[1] = h ^ (uint64_t)(b->sign < 0 ? 1 : 0);
      break;
    }
    case SCR_DYN_FUNC:
      parts[1] = (uint64_t)(uintptr_t)scr_dyn_fn_ident(d);
      break;
    case SCR_DYN_HANDLE:
      parts[0] ^= ((uint64_t)d->v.handle.tag + 1) << 8;
      parts[1] = (uint64_t)(uintptr_t)d->v.handle.ptr;
      break;
    case SCR_DYN_PROMISE:
      parts[1] = (uint64_t)(uintptr_t)d->v.promise;
      break;
    case SCR_DYN_OBJINST:
      parts[1] = (uint64_t)(uintptr_t)d->v.inst.o;
      break;
    case SCR_DYN_BYTES:
    case SCR_DYN_ARRBUF:
      parts[1] = (uint64_t)(uintptr_t)d->v.bytes;
      break;
    case SCR_DYN_MAP:
      parts[1] = (uint64_t)(uintptr_t)d->v.map.m;
      break;
    case SCR_DYN_JSVAL:
      parts[1] = 0; /* engine identity is not addressable here: one bucket, strict_eq decides */
      break;
    case SCR_DYN_ARR:
    case SCR_DYN_OBJ: {
      void *o = scr_dyn_origin_peek(d, NULL);
      parts[1] = (uint64_t)(uintptr_t)(o != NULL ? o : (const void *)d);
      break;
    }
    default:
      parts[1] = (uint64_t)(uintptr_t)d;
      break;
  }
  return scr_map_hash_bytes((const unsigned char *)parts, sizeof parts);
}

static bool dm_eq_key(void *pa, void *pb) {
  const ScrDyn *a = (const ScrDyn *)pa, *b = (const ScrDyn *)pb;
  if (a == b) return true;
  if (a->kind != b->kind) return false;
  if (a->kind == SCR_DYN_NUM) return dm_f64_bits(a->v.num) == dm_f64_bits(b->v.num);
  if (a->kind == SCR_DYN_ARR || a->kind == SCR_DYN_OBJ) {
    void *oa = scr_dyn_origin_peek(a, NULL);
    void *ob = scr_dyn_origin_peek(b, NULL);
    return oa != NULL && oa == ob; /* a != b settled above: one value only through one origin */
  }
  return scr_dyn_strict_eq(a, b);
}

/* DYN-KEYED containers: keys are retained ScrDyn boxes hashed and compared by
 * the value they carry. A Map's values are ScrDyn boxes too (retain/release
 * adapters, no trace: cycles through the checked-dynamic tree are never
 * collected, the tree's standing stance); a Set has no value side. */
ScrMap *scr_map_new_dynkey(void) {
  ScrMap *m = scr_map_new(SCR_MAP_KEY_DYN, SCR_MAP_VAL_REF, scr_dyn_retain_v, scr_dyn_release_v, NULL);
  m->key_retain = scr_dyn_retain_v;
  m->key_release = scr_dyn_release_v;
  m->key_hash = dm_hash_key;
  m->key_eq = dm_eq_key;
  return m;
}

ScrMap *scr_set_new_dynkey(void) {
  ScrMap *m = scr_map_new(SCR_MAP_KEY_DYN, SCR_MAP_VAL_F64, NULL, NULL, NULL);
  m->key_retain = scr_dyn_retain_v;
  m->key_release = scr_dyn_release_v;
  m->key_hash = dm_hash_key;
  m->key_eq = dm_eq_key;
  return m;
}

/* A Map whose KEYS are dyn boxes (SameValueZero over the value a box carries)
 * with a typed value side: the static `Map<unknown, V>` the untyped
 * constructor cannot reach. The slot API does the work (normalization, hash,
 * retain on a new entry); these wrappers only name the key as a ScrDyn box. */
ScrMap *scr_map_new_dyn(ScrMapValKind val_kind, void *(*val_retain)(void *),
                        void (*val_release)(void *), ScrTraceFn val_trace) {
  ScrMap *m = scr_map_new(SCR_MAP_KEY_DYN, val_kind, val_retain, val_release, val_trace);
  m->key_retain = scr_dyn_retain_v;
  m->key_release = scr_dyn_release_v;
  m->key_hash = dm_hash_key;
  m->key_eq = dm_eq_key;
  return m;
}

static uint64_t dyn_key_slot(const ScrDyn *k) { return (uint64_t)(uintptr_t)k; }

bool scr_map_has_dyn(const ScrMap *m, const ScrDyn *k) { return scr_map_has_slot(m, dyn_key_slot(k)); }

bool scr_map_delete_dyn(ScrMap *m, const ScrDyn *k) { return scr_map_delete_slot(m, dyn_key_slot(k)); }

void scr_map_set_dyn_f64(ScrMap *m, const ScrDyn *k, double v) {
  uint64_t bits;
  memcpy(&bits, &v, sizeof bits);
  scr_map_set_slot(m, dyn_key_slot(k), bits);
}

void scr_map_set_dyn_bool(ScrMap *m, const ScrDyn *k, bool v) {
  scr_map_set_slot(m, dyn_key_slot(k), v ? 1u : 0u);
}

/* The value MOVES in, as a typed ref-key set does. */
void scr_map_set_dyn_ref(ScrMap *m, const ScrDyn *k, void *v) {
  scr_map_set_slot(m, dyn_key_slot(k), (uint64_t)(uintptr_t)v);
}

bool scr_map_get_dyn_f64(const ScrMap *m, const ScrDyn *k, double *out) {
  uint64_t bits;
  if (!scr_map_get_slot(m, dyn_key_slot(k), &bits)) return false;
  memcpy(out, &bits, sizeof *out);
  return true;
}

bool scr_map_get_dyn_bool(const ScrMap *m, const ScrDyn *k, bool *out) {
  uint64_t bits;
  if (!scr_map_get_slot(m, dyn_key_slot(k), &bits)) return false;
  *out = bits != 0;
  return true;
}

/* +1 on a hit, NULL on a miss (scr_map_get_ref_ref's convention). */
void *scr_map_get_dyn_ref(const ScrMap *m, const ScrDyn *k) {
  uint64_t bits;
  if (!scr_map_get_slot(m, dyn_key_slot(k), &bits)) return NULL;
  return m->val_retain((void *)(uintptr_t)bits);
}

/* The key at iteration index i, +1 (scr_map_iter_key_ref's convention). */
ScrDyn *scr_map_iter_key_dyn(const ScrMap *m, double i) {
  return (ScrDyn *)scr_dyn_retain_v((void *)(uintptr_t)scr_map_iter_key_slot(m, i));
}

static const char scr_dynmap_tkey_map[] = "map<dyn,dyn>";
static const char scr_dynmap_tkey_set[] = "set<dyn>";
static const char scr_dynmap_tkey_wmap[] = "dynweakmap";
static const char scr_dynmap_tkey_wset[] = "dynweakset";

/* The class of a map box from its interned typeKey. A typed box's key is
 * always "map<K,V>" or "set<E>"; the two weak dyn-flavored boxes spell
 * "dynweakmap" / "dynweakset" (distinct from the typed IR's own
 * "weakmap<..>", which never boxes into SCR_DYN_MAP). */
int scr_dyn_map_flavor(const ScrDyn *d) {
  const char *k = d->v.map.tkey;
  if (k[0] == 's') return 1;
  if (k[0] == 'd') return k[7] == 'm' ? 2 : 3;
  return 0;
}

/* A WeakMap key / WeakSet element must be an OBJECT (or a symbol): the
 * primitives throw at set()/add() and simply miss at get/has/delete. */
static bool scr_dynmap_weak_key_ok(const ScrDyn *k) {
  switch (k->kind) {
    case SCR_DYN_UNDEF:
    case SCR_DYN_NULL:
    case SCR_DYN_BOOL:
    case SCR_DYN_NUM:
    case SCR_DYN_STR:
    case SCR_DYN_BIG:
      return false;
    default:
      return true;
  }
}

bool scr_dynmap_weak_key_check(const ScrDyn *k, bool is_set) {
  if (scr_dynmap_weak_key_ok(k)) return true;
  const char *msg = is_set ? "Invalid value used in weak set" : "Invalid value used as weak map key";
  scr_throw_error_msg(SCR_ERR_TYPE, msg, strlen(msg));
  return false;
}

bool scr_dyn_is_dynmap(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_MAP &&
         (d->v.map.ops != NULL || d->v.map.m->key_kind == SCR_MAP_KEY_DYN);
}

/* One entry as a +1 dyn. A dyn-flavored map stores dyn boxes (retained out);
 * a typed one converts its raw slot through the box's emitted table. */
ScrDyn *scr_dyn_map_key_at(const ScrDyn *d, double i) {
  if (d->v.map.ops == NULL) return (ScrDyn *)scr_map_iter_key_ref(d->v.map.m, i);
  return d->v.map.ops->key_to_dyn(scr_map_iter_key_slot(d->v.map.m, i));
}
ScrDyn *scr_dyn_map_val_at(const ScrDyn *d, double i) {
  if (d->v.map.ops == NULL) return (ScrDyn *)scr_map_iter_val_ref(d->v.map.m, i);
  return d->v.map.ops->val_to_dyn(scr_map_iter_val_slot(d->v.map.m, i));
}

/* The key a dyn-flavored map STORES for `k`: Map normalizes -0 to +0 on the
 * way in (`[...m.keys()]` shows 0 after set(-0)). Borrowed unless the answer
 * is `*hold`, which is then +1 and the caller's to release. */
/* A dyn-flavored Map or Set (not a weak collection): the two that iterate. */
bool scr_dyn_is_iterable_dynmap(const ScrDyn *d) {
  return scr_dyn_is_dynmap(d) && scr_dyn_map_flavor(d) < 2;
}

ScrDyn *scr_dynmap_store_key(ScrDyn *k, ScrDyn **hold) {
  *hold = NULL;
  if (k->kind == SCR_DYN_NUM && k->v.num == 0 && signbit(k->v.num)) {
    *hold = scr_dyn_new_num(0);
    return *hold;
  }
  return k;
}

/* set(k, v) / add(k): the value is BORROWED here (a +1 is taken for the
 * store). Sets pass v == NULL. Never throws. */
void scr_dynmap_put(ScrMap *m, ScrDyn *k, ScrDyn *v) {
  ScrDyn *hold;
  ScrDyn *sk = scr_dynmap_store_key(k, &hold);
  if (v == NULL) scr_map_set_ref_f64(m, sk, 0);
  else scr_map_set_ref_ref(m, sk, scr_dyn_retain(v));
  scr_dyn_release(hold);
}

ScrDyn *scr_dyn_new_dynmap(int flavor, const ScrDyn *seed) {
  bool is_set = flavor == 1 || flavor == 3;
  bool weak = flavor >= 2;
  ScrMap *m = is_set ? scr_set_new_dynkey() : scr_map_new_dynkey();
  ScrDyn *box = scr_dyn_new_map_ref(
      m, flavor == 0 ? scr_dynmap_tkey_map : flavor == 1 ? scr_dynmap_tkey_set
         : flavor == 2 ? scr_dynmap_tkey_wmap : scr_dynmap_tkey_wset);
  scr_map_release(m); /* the box holds its own +1 */
  if (seed == NULL || seed->kind == SCR_DYN_UNDEF || seed->kind == SCR_DYN_NULL) return box;
  ScrDyn *pack = scr_dyn_iter_pack(seed, NULL);
  if (pack == NULL) {
    scr_dyn_release(box);
    return NULL;
  }
  for (size_t i = 0; i < pack->v.arr.len; i++) {
    ScrDyn *item = pack->v.arr.items[i];
    if (is_set) {
      if (weak && !scr_dynmap_weak_key_check(item, true)) {
        scr_dyn_release(pack);
        scr_dyn_release(box);
        return NULL;
      }
      scr_dynmap_put(m, item, NULL);
      continue;
    }
    if (item->kind != SCR_DYN_ARR) {
      /* V8: "Iterator value x is not an entry object". Anything that is not
       * an array has no [0]/[1] this tier can read, and a primitive never
       * does in Node either. */
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "Iterator value ");
      ScrStr *img = scr_dyn_string_coerce(item);
      if (img != NULL) {
        for (size_t j = 0; j < img->len; j++) scr_jb_putc(&b, img->data[j]);
        scr_str_release(img);
      }
      scr_jb_puts(&b, " is not an entry object");
      scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
      scr_dyn_release(pack);
      scr_dyn_release(box);
      return NULL;
    }
    ScrDyn *und = scr_dyn_undefined();
    ScrDyn *ek = item->v.arr.len > 0 ? item->v.arr.items[0] : und;
    ScrDyn *ev = item->v.arr.len > 1 ? item->v.arr.items[1] : und;
    if (weak && !scr_dynmap_weak_key_check(ek, false)) {
      scr_dyn_release(pack);
      scr_dyn_release(box);
      return NULL;
    }
    scr_dynmap_put(m, ek, ev);
  }
  scr_dyn_release(pack);
  return box;
}

/* The drain of a dyn-flavored map or set into a fresh ARR (+1), in
 * insertion order: mode 0 = the default iteration (a Map's [k, v] pairs, a
 * Set's elements), 1 = keys, 2 = values, 3 = entries. A Set's keys() and
 * values() are its elements and its entries() are [v, v] pairs. A snapshot,
 * which is exactly what an immediate drain observes. */
ScrDyn *scr_dyn_map_snapshot(const ScrDyn *d, int mode) {
  ScrMap *m = d->v.map.m;
  bool is_set = scr_dyn_map_flavor(d) == 1;
  ScrDyn *out = scr_dyn_new_arr();
  if (mode == 0) mode = is_set ? 2 : 3;
  for (double i = 0; i < scr_map_iter_count(m); i++) {
    if (!scr_map_iter_live(m, i)) continue;
    ScrDyn *k = scr_dyn_map_key_at(d, i); /* +1 */
    ScrDyn *v = is_set ? NULL : scr_dyn_map_val_at(d, i); /* +1 */
    if (mode == 1 || (mode == 2 && is_set)) {
      scr_dyn_arr_push(out, k);
      scr_dyn_release(v);
    } else if (mode == 2) {
      scr_dyn_arr_push(out, v);
      scr_dyn_release(k);
    } else {
      ScrDyn *pair = scr_dyn_new_arr();
      scr_dyn_arr_push(pair, scr_dyn_retain(k));
      if (is_set) scr_dyn_arr_push(pair, k);
      else {
        scr_dyn_arr_push(pair, v);
        scr_dyn_release(k);
      }
      scr_dyn_arr_push(out, pair);
    }
  }
  return out;
}

/* The keyed READ off a map box (the emitted sc_dyn_key_get's MAP arm).
 * `size` is a live count for EVERY map and set, typed or dyn-flavored. A
 * member of the Map/Set prototype that is not `size` would be read as a
 * function VALUE, which this box has no bound-method form for, and answering
 * undefined for it would be the wrong answer for a member Node has: loud.
 * Any other name is not a member of a Map or a Set, and reads undefined. */
ScrDyn *scr_dyn_map_key_get(ScrDyn *d, const ScrStr *k) {
  /* A weak collection has no `size`: the read is undefined, like Node's. */
  if (k->len == 4 && memcmp(k->data, "size", 4) == 0 && scr_dyn_map_flavor(d) < 2) {
    return scr_dyn_new_num(scr_map_size(d->v.map.m));
  }
  static const char *const members[] = {
    "get", "set", "has", "delete", "clear", "add", "forEach", "keys", "values", "entries",
    "constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf",
    "propertyIsEnumerable", "toLocaleString", "__proto__", NULL };
  for (size_t i = 0; members[i]; i++) {
    if (strlen(members[i]) == k->len && memcmp(members[i], k->data, k->len) == 0) {
      scr_dyn_map_fence(d, "reading a method as a value");
      return NULL;
    }
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* ── bigints in the checked-dynamic tree (SCR_DYN_BIG) ────────────────
 *
 * The ops table is installed by the GATED constructor (scr_dyn_from_big,
 * scr_bigint.c) exactly as scr_dyn_alloc_jsval installs the island's, and
 * for the identical link-time reason: this file is always linked and
 * scr_bigint.c is not, so a direct scr_big_release() here would leave an
 * undefined symbol in every bigint-free binary. The gating is exact
 * rather than lucky — a program cannot hold a BIG node without having
 * produced a bigint, and producing one links the unit that installs the
 * table.
 *
 * Every entry routes to an existing scr_big_* entry point, so the dyn
 * answers and the static answers are the same code and cannot drift. */
static const ScrDynBigOps *scr_dynbig_ops = NULL;

/* See scr_runtime.h: the one gated-unit entry the dyn core and the
 * dispatch unit reach by pointer. */
ScrDyn *(*scr_dyn_big_from_bits_fn)(uint64_t bits, bool is_signed) = NULL;
/* The BigInt write ladder (scr_bigint.c installs it with the bits hook): 1 with *bits set when the value
 * fits the signed or unsigned 64-bit range, 0 with `shown` holding Node's rendering of the value. */
int (*scr_dyn_big_store_fn)(const ScrDyn *v, bool is_signed, uint64_t *bits, char *shown, size_t cap) = NULL;

/* The bigint view hooks (scr_bigint.c installs them with its unit). A
 * bigint view's dynamic element is a bigint box, so every keyed access that
 * can reach one goes through these, not the double accessors. */
void (*scr_dyn_bytes_big_store_fn)(ScrBytes *b, size_t idx, const ScrDyn *v) = NULL;
ScrDyn *(*scr_dyn_bytes_big_load_fn)(const ScrBytes *b, size_t idx) = NULL;

bool scr_dyn_bytes_is_big(const ScrBytes *b) { return b->elem == SCR_BYTES_I64 || b->elem == SCR_BYTES_U64; }

ScrDyn *scr_dyn_bytes_elem(const ScrBytes *b, size_t idx) {
  if (scr_dyn_bytes_is_big(b)) {
    if (scr_dyn_bytes_big_load_fn == NULL) scr_trap_fmt("scriptc: internal error: a BigInt view read without its bigint unit\n");
    return scr_dyn_bytes_big_load_fn(b, idx);
  }
  return scr_dyn_new_num(scr_bytes_get(b, (double)idx));
}

ScrDyn *scr_dyn_alloc_big(ScrBigInt *b, const ScrDynBigOps *ops) {
  scr_dynbig_ops = ops;
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_BIG);
  d->v.big = ops->retain(b); /* the box owns a strong reference */
  return d;
}

const ScrDynBigOps *scr_dyn_big_ops(void) {
  if (!scr_dynbig_ops) {
    scr_trap("scriptc: internal error: dyn bigint ops not installed\n");
  }
  return scr_dynbig_ops;
}

ScrBigInt *scr_dyn_big_of(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_BIG ? d->v.big : NULL;
}

ScrBigInt *scr_dyn_big_unbox(const ScrDyn *d, const ScrDynPath *path, const char *want) {
  if (d == NULL || d->kind != SCR_DYN_BIG) {
    scr_dyn_check_fail(path, want, d);
    return NULL;
  }
  /* +1, and the SAME digits: a bigint is immutable, so sharing them is
   * unobservable and `unbox(box(x))` compares === to x either way. */
  return scr_dyn_big_ops()->retain(d->v.big);
}

/* V8's own wording, and a TypeError rather than a scriptc fence: this is
 * the ANSWER JSON.stringify gives a bigint, not a gap in the tier. */
void scr_dyn_big_json_throw(void) {
  static const char msg[] = "Do not know how to serialize a BigInt";
  scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
}

bool scr_dyn_big_fence(const ScrDyn *d, const char *what) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, what);
  scr_jb_puts(&b, " on a dynamic bigint is not supported yet");
  (void)d;
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
  return false;
}

/* ── ArrayBuffer in the checked-dynamic tree (SCR_DYN_ARRBUF) ──────────
 * Three functions, because an ArrayBuffer is an OPAQUE box of bytes in
 * JS too: it carries a payload and answers `byteLength`, and every other
 * question either has a constant answer (typeof, truthiness, String(),
 * JSON) or is genuinely undefined in Node (length, indices). The arms
 * for those live beside their SCR_DYN_BYTES neighbours so the two kinds'
 * answers can be read against each other.
 *
 * The payload is the SAME ScrBytes the static side holds. That is not an
 * optimisation, it is the semantics: `new Uint8Array(buf)` taken on
 * either side of the boundary must see the other's writes, and Node has
 * no copy here at all. */

ScrDyn *scr_dyn_new_arrbuf_ref(ScrBytes *b) {
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_ARRBUF);
  d->v.bytes = scr_bytes_retain(b);
  return d;
}

ScrBytes *scr_dyn_arrbuf_unbox(const ScrDyn *d, const ScrDynPath *path, const char *want) {
  if (d->kind != SCR_DYN_ARRBUF) {
    scr_dyn_check_fail(path, want, d);
    return NULL;
  }
  /* The SAME payload, retained — a view taken after the round trip still
   * aliases the buffer that went in. */
  return scr_bytes_retain(d->v.bytes);
}

ScrDyn *scr_dyn_arrbuf_key_get(const ScrDyn *d, const ScrStr *k) {
  if (k->len == 10 && memcmp(k->data, "byteLength", 10) == 0) {
    return scr_dyn_new_num((double)d->v.bytes->len);
  }
  /* A fixed-length, attached ArrayBuffer: maxByteLength is its length and
   * neither resizable nor detached can be true (no resizable buffer or
   * detach exists in this tier). */
  if (k->len == 13 && memcmp(k->data, "maxByteLength", 13) == 0) {
    return scr_dyn_new_num((double)d->v.bytes->len);
  }
  if ((k->len == 9 && memcmp(k->data, "resizable", 9) == 0) ||
      (k->len == 8 && memcmp(k->data, "detached", 8) == 0)) {
    return scr_dyn_new_bool(false);
  }
  /* `length`, every index, and every other name: undefined, and that is
   * Node's real answer rather than a fence standing in for one. An
   * ArrayBuffer has no index signature and no length — the typed-array
   * arm's `.length` and canonical-index reads would each have been a
   * confident wrong number here, which is exactly why this kind is not
   * SCR_DYN_BYTES with a flag. */
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The gated promise boxes (scr_async_dyn.c) build through this thin
 * allocator view; the freelist stays private, and the release arm's
 * scr_promise_release edge installs HERE — a promise-free link never
 * references the fiber machinery (the unit-test subset links). */
void (*scr_dyn_promise_release_fn)(ScrPromise *p) = NULL;

ScrDyn *scr_dyn_alloc_promise(void (*release_fn)(ScrPromise *p)) {
  scr_dyn_promise_release_fn = release_fn;
  return scr_dyn_alloc(SCR_DYN_PROMISE);
}

/* ── island values in the checked-dynamic tree (SCR_DYN_JSVAL) ─────────────────────────
 * The gated constructor (scr_dyn_from_jsval, scr_island.c) builds through
 * this allocator view and installs the engine-routing ops — the
 * scr_dyn_alloc_promise story: a dynamic-free link never references
 * engine symbols, and JSVAL nodes exist only after an install. */
static const ScrDynJsvalOps *scr_dynjs_ops = NULL;

ScrDyn *scr_dyn_alloc_jsval(ScrJsval *cell, const ScrDynJsvalOps *ops) {
  scr_dynjs_ops = ops;
  ScrDyn *d = scr_dyn_alloc(SCR_DYN_JSVAL);
  d->v.jsval.cell = cell; /* ownership moves in */
  return d;
}

const ScrDynJsvalOps *scr_dyn_jsval_ops(void) {
  if (!scr_dynjs_ops) {
    scr_trap("scriptc: internal error: dyn jsval ops not installed\n");
  }
  return scr_dynjs_ops;
}

bool scr_dyn_isl_typeof_is(const ScrDyn *d, const char *name) {
  if (d->kind != SCR_DYN_JSVAL) return false;
  ScrStr *t = scr_dyn_jsval_ops()->type_of(d->v.jsval.cell);
  size_t n = strlen(name);
  bool r = t->len == n && memcmp(t->data, name, n) == 0;
  scr_str_release(t);
  return r;
}

bool scr_dyn_isl_is_array(const ScrDyn *d) {
  return d->kind == SCR_DYN_JSVAL && scr_dyn_jsval_ops()->is_array(d->v.jsval.cell);
}

bool scr_dyn_isl_is_error(const ScrDyn *d) {
  return d->kind == SCR_DYN_JSVAL && scr_dyn_jsval_ops()->is_error(d->v.jsval.cell);
}

bool scr_dyn_isl_fence(const ScrDyn *d, const char *what) {
  if (d->kind != SCR_DYN_JSVAL) return false;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, what);
  scr_jb_puts(&b, " on an island value held in 'unknown' is not supported yet");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
  return false;
}

ScrDyn *scr_dyn_isl_key_get(const ScrDyn *d, const ScrStr *k) {
  /* The emitted keyed read's JSVAL arm: o[k] runs in the ENGINE (getters
   * included, their throws bridged) and the result wraps back scalar-
   * normalized — the retired `.length -> fence` row (and before that,
   * the fence box's silent `.length -> 0`). */
  return scr_dyn_jsval_ops()->key_get(d->v.jsval.cell, k);
}

bool scr_dyn_is_nullish(const ScrDyn *d) {
  if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL) return true;
  /* JSVAL defensively routes to the engine's own test — the wrap
   * constructor scalar-normalizes engine null/undefined away, so this
   * arm answers false unless a producer bypassed it. */
  if (d->kind == SCR_DYN_JSVAL) return scr_dyn_jsval_ops()->is_nullish(d->v.jsval.cell);
  return false;
}

void scr_dyn_isl_tostr_buf(ScrJsonBuf *b, const ScrDyn *d) {
  ScrStr *s = scr_dyn_jsval_ops()->to_str(d->v.jsval.cell);
  if (!s) return; /* bridged — the exception is pending, append nothing */
  for (size_t i = 0; i < s->len; i++) scr_jb_putc(b, s->data[i]);
  scr_str_release(s);
}

void *(*scr_dyn_readable_adopt)(const ScrDyn *d);
ScrDyn *(*scr_dyn_readable_unadopt)(void *view);

void *scr_dyn_handle_unbox(const ScrDyn *d, ScrDynHandleTag tag, const ScrDynPath *path, const char *want) {
  /* A ReadableStream-typed slot takes any handle that is a Readable in Node's class hierarchy (a net.Socket: Duplex): the typed
   * value is a view that forwards to the object itself. */
  if (tag == SCR_DYNH_CHILD_STREAM && d->kind == SCR_DYN_HANDLE && d->v.handle.tag != tag && scr_dyn_readable_adopt != NULL) {
    void *view = scr_dyn_readable_adopt(d);
    if (view != NULL) return view;
  }
  if (d->kind != SCR_DYN_HANDLE || d->v.handle.tag != tag) {
    scr_dyn_check_fail(path, want, d);
    return NULL;
  }
  return scr_dyn_handle_ops(tag)->retain(d->v.handle.ptr);
}

ScrDyn *scr_dyn_handle_key_get(const ScrDyn *d, const ScrStr *k) {
  const ScrDynHandleOps *ops = scr_dyn_handle_ops(d->v.handle.tag);
  ScrDyn *r = ops->get(d->v.handle.ptr, k->data, k->len);
  if (scr_exc_pending()) {
    scr_dyn_release(r);
    return NULL;
  }
  /* Unmodeled names answer undefined — the checked-dynamic tree's own-property stance
   * (real-but-unmodeled members fence loudly inside ops->get instead;
   * SEMANTICS.md documents the remainder). */
  return r ? r : scr_dyn_retain(scr_dyn_undefined());
}

/* ── the ambient receiver (scr_runtime.h's design note) ───────────────
 * A strictly nested push/pop stack: firing sites bind the owner around
 * each listener call, dyn OBJ method dispatch binds the object, and the
 * emitted dyn.this read answers the innermost binding. Handle entries
 * are BORROWED (the firing site retains the owner across the call);
 * dyn entries are retained for the window. */
typedef struct {
  void *ptr;            /* handle entry (borrowed); NULL when dv or undefined */
  ScrDynHandleTag tag;
  ScrDyn *dv;           /* dyn entry (+1); NULL for handle/undefined entries */
} ScrDynThisEnt;

static ScrDynThisEnt *scr_dyn_this_stack;
static size_t scr_dyn_this_n, scr_dyn_this_cap;

static ScrDynThisEnt *scr_dyn_this_grow(void) {
  if (scr_dyn_this_n == scr_dyn_this_cap) {
    size_t cap = scr_dyn_this_cap ? scr_dyn_this_cap * 2 : 8;
    ScrDynThisEnt *s = realloc(scr_dyn_this_stack, cap * sizeof *s);
    if (!s) {
      scr_trap("scriptc: out of memory\n");
    }
    scr_dyn_this_stack = s;
    scr_dyn_this_cap = cap;
  }
  return &scr_dyn_this_stack[scr_dyn_this_n++];
}

void scr_dyn_this_push(void *h, ScrDynHandleTag tag) {
  ScrDynThisEnt *e = scr_dyn_this_grow();
  e->ptr = h;
  e->tag = tag;
  e->dv = NULL;
}

void scr_dyn_this_push_dyn(const ScrDyn *v) {
  ScrDynThisEnt *e = scr_dyn_this_grow();
  e->ptr = NULL;
  e->tag = 0;
  e->dv = scr_dyn_retain((ScrDyn *)v);
}

void scr_dyn_this_pop(void) {
  if (scr_dyn_this_n == 0) {
    scr_trap("scriptc: internal error: receiver stack underflow\n");
  }
  ScrDynThisEnt *e = &scr_dyn_this_stack[--scr_dyn_this_n];
  if (e->dv) scr_dyn_release(e->dv);
}

ScrDyn *scr_dyn_this_get(void) {
  if (scr_dyn_this_n > 0) {
    ScrDynThisEnt *e = &scr_dyn_this_stack[scr_dyn_this_n - 1];
    if (e->dv) return scr_dyn_retain(e->dv);
    /* An uninstalled tag never binds: a unit that fires without its dyn
     * half (no boxes can exist there) keeps the undefined answer. */
    if (e->ptr && scr_dynh_ops[e->tag]) return scr_dyn_new_handle(e->ptr, e->tag);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The keyed-write arm (see scr_dyn_key_set): modeled setters land on the
 * handle; everything else fences loudly — Node would take a silent
 * expando, but expandos per BOX would break handle identity. */
static void scr_dyn_handle_key_set(ScrDyn *recv, ScrStr *key, ScrDyn *value) {
  const ScrDynHandleOps *ops = scr_dyn_handle_ops(recv->v.handle.tag);
  if (ops->set(recv->v.handle.ptr, key->data, key->len, value)) return;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "setting '");
  for (size_t i = 0; i < key->len; i++) scr_jb_putc(&b, key->data[i]);
  scr_jb_puts(&b, "' on a dynamic ");
  scr_jb_puts(&b, ops->cls);
  scr_jb_puts(&b, " is not supported yet");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
}

/* Public obj insertion: COPIES the key bytes (the internal put takes a
 * malloc'd buffer), owns the value, later duplicate keys win. */
void scr_dyn_obj_set(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value) {
#ifdef SCR_DYNCEN_ON
  scr_dyncen_note_korigin(SCR_DYNCEN_KO_SET);
#endif
  /* `key_len` is a uint32 in the entry now. The ceiling is ENFORCED here
   * rather than assumed from the measured maximum of 62, and it rides the
   * allocation that is already on this line instead of adding an abort
   * call site: a 4 GB property name is out of memory, which is both the
   * truthful answer and the one this path already had. */
  if (key_len > SCR_DYN_KEY_MAX) scr_json_oom();
  char *copy = scr_json_key_alloc(key_len);
  memcpy(copy, key, key_len);
  copy[key_len] = '\0';
  scr_dyn_obj_put(obj, copy, key_len, value);
}

/* scr_dyn_obj_set_lit for a key the caller knows the object does not hold, that is neither toString nor valueOf, and for which room was
 * reserved: no duplicate probe. Without room it is the ordinary store. */
void scr_dyn_obj_append_lit(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value) {
  if (obj->v.obj.len >= obj->v.obj.cap || key_len > SCR_DYN_KEY_MAX) {
    scr_dyn_obj_set_lit(obj, key, key_len, value);
    return;
  }
  ScrDynEntry *e = &obj->v.obj.entries[obj->v.obj.len++];
  e->key = (char *)key;
  e->key_len = (uint32_t)key_len;
  e->key_static = 1;
  e->value_borrowed = 0;
  e->value = value;
  scr_dyn_obj_idx_note_append(obj, obj->v.obj.len - 1);
}

/* A NON-OWNING member: `value` is stored without a reference, so the holder's
 * release never releases it, the cycle walk never traces it, and an overwrite
 * or delete skips it. Used for the one back-reference a value can hold to its
 * own holder (the peer certificate's self-issued issuerCertificate): the
 * holder is `value` itself, so the only way to reach the member is through a
 * live holder, and reads hand out a reference only through that holder.
 * scr_runtime.h states the contract. */
void scr_dyn_obj_set_borrowed(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value) {
  scr_dyn_obj_set(obj, key, key_len, scr_dyn_retain(value)); /* the store takes one ... */
  value->rc--; /* ... and the member does not keep it: give that reference back */
  for (size_t i = obj->v.obj.len; i-- > 0;) {
    ScrDynEntry *e = &obj->v.obj.entries[i];
    if (e->value == value && SCR_DYN_KEY_EQ(e, key, key_len)) {
      e->value_borrowed = 1;
      return;
    }
  }
}

/* The same store for a key the COMPILER already put in the image: the
 * bytes are pointed at, not copied, and no free site will ever hand them
 * back. scr_runtime.h states what `key` must outlive. */
void scr_dyn_obj_set_lit(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value) {
  if (key_len > SCR_DYN_KEY_MAX) scr_json_oom();
  scr_dyn_obj_put_k(obj, (char *)key, key_len, value, 1);
}

/* A member of an object LITERAL whose keys the compiler holds and has seen to be distinct, stored into the object the literal is
 * building: nothing can have written that key, so the table is not searched for it. The table is sized by scr_dyn_obj_reserve. */
void scr_dyn_obj_add_lit(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value) {
  if (key_len > SCR_DYN_KEY_MAX) scr_json_oom();
#ifdef SCR_DYNCEN_ON
  scr_dyncen_key_note(&scr_dyncen_keyrun, key, (long long)key_len);
#endif
  scr_dyn_obj_append(obj, (char *)key, key_len, value, 1);
}

/* scr_dyn_obj_set_present's literal twin: the same presence gate, and the
 * same spelled-out skip of the release on the immortal undefined. */
void scr_dyn_obj_set_present_lit(ScrDyn *obj, const char *key, size_t key_len,
                                 ScrDyn *value) {
  if (value != NULL && value->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(value);
    return;
  }
  scr_dyn_obj_set_lit(obj, key, key_len, value);
}

/* The PRESENCE-GATED member store: the same set, except that an UNDEFINED
 * value does not create a key at all. The compiler's record→dyn converters
 * call this for a field whose static type carries an undefined arm, which
 * is the only way a record can hold "this key is not there".
 *
 * A record struct has one slot per declared field and a per-instance tag
 * saying which arm that slot holds, so the ABSENCE of an optional field is
 * a run-time fact the value really carries. Setting the key anyway threw
 * that fact away and answered the shape's declared field list instead:
 * `Object.keys` of `{a: 1}` widened to `object` said "a,b,c" while the SAME
 * value read as its own record said "a", and Object.values/entries walked
 * into the boundary validator and aborted on the undefined. Skipping the
 * store is the same rule the frontend's interned keys helper already writes
 * for a record receiver (recordKeysArrayCall's tag test), applied at the
 * one boundary that was answering it from the static table.
 *
 * It is NOT a rule about undefined values in general: a checked-dynamic
 * object really can hold an undefined-valued key (`{a: undefined}` built
 * dynamically lists "a" in JS, exactly as scr_dyn_obj_set leaves it). Only
 * the static→dyn record converter routes here, because only there is
 * "undefined" the representation of an absent key.
 *
 * MOVES the value like scr_dyn_obj_set — the skipped release is a no-op on
 * the immortal undefined singleton, and is spelled out rather than assumed
 * so a future non-immortal undefined cannot leak here. */
void scr_dyn_obj_set_present(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value) {
  if (value != NULL && value->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(value);
    return;
  }
  scr_dyn_obj_set(obj, key, key_len, value);
}

/* ToBoolean over a dyn value (`v || dflt`, `if (v)` on a dyn operand):
 * bool by value; number falsy exactly for 0, -0, and NaN; string falsy
 * exactly when empty; obj/arr/bytes/func always true; undefined and null
 * always false — JS-exact for every kind. Borrowed; never throws. */
bool scr_dyn_truthy(const ScrDyn *d) {
  switch (d->kind) {
  case SCR_DYN_BOOL: return d->v.b;
  case SCR_DYN_NUM: return d->v.num == d->v.num && d->v.num != 0;
  case SCR_DYN_STR: return d->v.str->len != 0;
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_BYTES:
  case SCR_DYN_ARRBUF: /* an ArrayBuffer is a JS object — a zero-byte one too */
  case SCR_DYN_FUNC:
  case SCR_DYN_HANDLE:
  case SCR_DYN_OBJINST: /* a class instance is a JS object: always truthy */
  case SCR_DYN_MAP: /* a Map/Set is a JS object — an EMPTY one too */
  case SCR_DYN_PROXY:
  case SCR_DYN_PROMISE: return true;
  case SCR_DYN_BIG:
    /* The ONE non-scalar kind whose truthiness is not constant: 0n is
     * FALSE. Inheriting the reference kinds' unconditional true — or the
     * default's unconditional false, which is what an unadded kind gets
     * here — is a wrong branch in silence, not a fence. */
    return scr_dyn_big_ops()->truthy(d->v.big);
  case SCR_DYN_JSVAL:
    /* Route to the engine's ToBoolean: objects/arrays/functions are
     * true, but the symbol/bigint edge (0n is falsy) needs the engine. */
    return scr_dyn_jsval_ops()->truthy(d->v.jsval.cell);
  default: return false; /* undefined, null */
  }
}

/* ── JS operator semantics over checked-dynamic operands ───────────────── */

/* True for the dyn kinds whose ToPrimitive is the IDENTITY and whose
 * operator semantics are the NUMBER-or-STRING pair below. The reference
 * kinds answer false: their ToPrimitive calls a user valueOf/toString,
 * and the dyn model holds no prototype chain to call one from, so the
 * operators below refuse them loudly instead of guessing (a guess there
 * would be the silent wrong value the whole checked-dynamic tier exists
 * to avoid).
 *
 * SCR_DYN_BIG is a primitive and is deliberately NOT here. A bigint's
 * ToPrimitive is the identity, but its OPERATORS are a third algebra
 * this pair does not implement: 5n + 1 is a TypeError in JS ("Cannot mix
 * BigInt and other types"), 5n + 5n is bigint addition rather than
 * double addition, and 5n < 6 compares exactly rather than through
 * ToNumber. Admitting the kind here would route all three into the
 * double path and answer a wrong NUMBER; leaving it out routes them into
 * scr_dyn_check_fail, which is a loud catchable refusal. A refusal is a
 * gap; a wrong number is a bug. (String concatenation, "x" + 5n, is the
 * one case the refusal costs a real answer — spelled String(u) it works,
 * because scr_dyn_string_coerce has the arm.) */
static bool scr_dyn_is_prim(const ScrDyn *d) {
  if (!d) return false;
  switch (d->kind) {
  case SCR_DYN_NUM:
  case SCR_DYN_STR:
  case SCR_DYN_BOOL:
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF: return true;
  default: return false;
  }
}

/* Number(v) over a checked-dynamic value (dyn.numberOf): scr_dyn_to_number,
 * except that a BigInt answers its nearest double (Number(5n) is 5, where the
 * arithmetic conversion refuses it) and a Symbol throws the TypeError that
 * Number() throws. Borrows; throws on the reference kinds as scr_dyn_to_number
 * does. */
double scr_dyn_number_of(const ScrDyn *d) {
  /* A BIG value exists only when the gated bigint unit is linked, so its ops table is installed. */
  if (d && d->kind == SCR_DYN_BIG) return scr_dyn_big_ops()->to_f64(d->v.big);
  if (d && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_SYMBOL) {
    static const char msg[] = "Cannot convert a Symbol value to a number";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return (double)NAN;
  }
  return scr_dyn_to_number(d);
}

/* ToNumber (ECMA-262 7.1.4) over a dyn value — the numeric sibling of
 * scr_dyn_truthy (ToBoolean) and scr_dyn_string_coerce (ToString), and the
 * conversion every arithmetic, bitwise and relational operator performs on
 * an untyped operand before it computes:
 *
 *   number     itself                      string     StringToNumber
 *   boolean    1 / 0                       null       +0
 *   undefined  NaN
 *
 * ToInt32/ToUint32 (the bitwise six) are this followed by the truncating
 * wrap the f64 nodes already perform, so they need nothing further.
 * Borrowed; throws (scr_exc_pending) only on the reference kinds, with the
 * same "expected number at $, got <kind>" text as the checked cast this
 * replaces — the loud half of the old behaviour, kept exactly where the
 * value really is unknowable. */
double scr_dyn_to_number(const ScrDyn *d) {
  if (d) {
    switch (d->kind) {
    case SCR_DYN_NUM: return d->v.num;
    case SCR_DYN_STR: return scr_string_to_number(d->v.str);
    case SCR_DYN_BOOL: return d->v.b ? 1.0 : 0.0;
    case SCR_DYN_NULL: return 0.0;
    case SCR_DYN_UNDEF: return (double)NAN;
    case SCR_DYN_BIG: break; /* the documented BigInt refusal, unchanged */
    case SCR_DYN_FUNC:
      /* A function's ToPrimitive is its source text (Function.prototype
       * .toString), which this build cannot always produce. The NUMBER of
       * any function source text is NaN regardless of the text: it always
       * starts with a keyword, an identifier or punctuation and carries a
       * parameter list or an arrow, so it is never a StringToNumber literal.
       * Answering NaN here is the exact result and avoids stringifying. */
      return (double)NAN;
    default: {
      /* A REFERENCE kind. ToNumber's first step is ToPrimitive with the
       * NUMBER hint (7.1.4 step 1), which runs a user valueOf/toString;
       * only an object that answers neither still takes the loud
       * dynCheck throw that names the site. */
      ScrDyn *p = scr_dyn_to_primitive(d, SCR_TOPRIM_NUMBER);
      if (!p) return (double)NAN; /* pending */
      double out;
      if (scr_dyn_is_prim(p)) {
        out = scr_dyn_to_number(p); /* depth 1: p is primitive */
      } else {
        scr_dyn_check_fail(NULL, "number", p);
        out = (double)NAN;
      }
      scr_dyn_release(p);
      return out;
    }
    }
  }
  scr_dyn_check_fail(NULL, "number", d);
  return (double)NAN;
}

/* JS `+` over two dyn operands (ECMA-262 13.15.3,
 * ApplyStringOrNumericBinaryOperator with opText "+"): ToPrimitive both
 * with no hint, then EITHER side being a String makes the operator
 * CONCATENATION of the two ToString results, and only otherwise is it
 * ToNumber addition. `+` is the one arithmetic operator that is not a
 * number context, which is why it cannot be a checked cast to number and
 * why its result KIND is decided here rather than by the compiler.
 * Borrows both; +1 result, or NULL with the exception pending when either
 * side is a reference kind. */
ScrDyn *scr_dyn_add(const ScrDyn *pa_in, const ScrDyn *pb_in) {
  /* ToPrimitive BOTH with no hint, which is what the doc above always
   * said the operator does and what the refusal below used to stand in
   * for. A bigint survives ToPrimitive unchanged and is still not
   * scr_dyn_is_prim, so `"x" + 5n` keeps its documented refusal. */
  ScrDyn *a = scr_dyn_to_primitive(pa_in, SCR_TOPRIM_DEFAULT);
  if (!a) return NULL;
  ScrDyn *b = scr_dyn_to_primitive(pb_in, SCR_TOPRIM_DEFAULT);
  if (!b) {
    scr_dyn_release(a);
    return NULL;
  }
  ScrDyn *scr_add_out = NULL;
  if (!scr_dyn_is_prim(a)) {
    scr_dyn_check_fail(NULL, "a number or a string", a);
    goto scr_add_done;
  }
  if (!scr_dyn_is_prim(b)) {
    scr_dyn_check_fail(NULL, "a number or a string", b);
    goto scr_add_done;
  }
  if (a->kind == SCR_DYN_STR || b->kind == SCR_DYN_STR) {
    /* scr_dyn_string_coerce is String() over the kind — the units render
     * "null"/"undefined" instead of throwing, which is exactly what `+`
     * asks for ('' + undefined is 'undefined'). */
    ScrStr *ls = scr_dyn_string_coerce(a);
    ScrStr *rs = scr_dyn_string_coerce(b);
    ScrStr *cat = scr_str_concat(ls, rs);
    scr_str_release(ls);
    scr_str_release(rs);
    scr_add_out = scr_dyn_new_str(cat); /* retains cat into the node */
    scr_str_release(cat);
    goto scr_add_done;
  }
  scr_add_out = scr_dyn_new_num(scr_dyn_to_number(a) + scr_dyn_to_number(b));
scr_add_done:
  scr_dyn_release(a);
  scr_dyn_release(b);
  return scr_add_out;
}

/* Abstract relational comparison (ECMA-262 7.2.13 IsLessThan) over two dyn
 * operands: both sides ToPrimitive with the number hint, and when BOTH
 * results are strings the answer is the STRING ordering — `'a' < 'b'` is
 * not a number question — otherwise both go through ToNumber and an
 * unordered (NaN) result answers false for all four operators.
 *
 * String ordering is scr_str_cmp, ECMAScript's UTF-16 code-unit order:
 * the same order the statically-typed `<` on strings uses (the strCmp
 * node). Borrows; throws only on the reference kinds. */
/* One side a BigInt (IsLessThan's ToNumeric and StringToBigInt arms): the
 * order of x against y, -1/0/1, or 2 when unordered. A non-BigInt side
 * other than a string is ToNumeric'd; the BigInt side never is. */
static int scr_dyn_big_rel(const ScrDyn *x, const ScrDyn *y) {
  const ScrDynBigOps *ops = scr_dyn_big_ops();
  if (x->kind == SCR_DYN_BIG && y->kind == SCR_DYN_BIG) return ops->rel_big(x->v.big, y->v.big);
  if (x->kind == SCR_DYN_BIG && y->kind == SCR_DYN_STR) return ops->rel_str(x->v.big, y->v.str);
  if (x->kind == SCR_DYN_STR && y->kind == SCR_DYN_BIG) {
    int r = ops->rel_str(y->v.big, x->v.str);
    return r == 2 ? 2 : -r;
  }
  if (x->kind == SCR_DYN_BIG) return ops->rel_f64(x->v.big, scr_dyn_to_number(y));
  int r = ops->rel_f64(y->v.big, scr_dyn_to_number(x));
  return r == 2 ? 2 : -r;
}

static __attribute__((noinline)) bool scr_dyn_rel(const ScrDyn *pa_in, const ScrDyn *pb_in, int op) {
  int c;
  /* Both sides ToPrimitive with the NUMBER hint, as 7.2.13 step 1 says.
   * A bigint is still not scr_dyn_is_prim, so it keeps its refusal. */
  /* A primitive or bigint operand IS its own ToPrimitive (scr_dyn_to_primitive answers a retained alias of it), so it is borrowed as is:
   * the retain and the matching release at the end are skipped, which is most of what a string or mixed compare paid. */
  const ScrDyn *a = pa_in, *b = pb_in;
  bool a_own = false, b_own = false;
  if (pa_in == NULL || !(scr_dyn_is_prim(pa_in) || pa_in->kind == SCR_DYN_BIG)) {
    a = scr_dyn_to_primitive(pa_in, SCR_TOPRIM_NUMBER);
    if (!a) return false;
    a_own = true;
  }
  if (pb_in == NULL || !(scr_dyn_is_prim(pb_in) || pb_in->kind == SCR_DYN_BIG)) {
    b = scr_dyn_to_primitive(pb_in, SCR_TOPRIM_NUMBER);
    if (!b) {
      if (a_own) scr_dyn_release((ScrDyn *)a);
      return false;
    }
    b_own = true;
  }
  bool scr_rel_out = false;
  bool a_big = a->kind == SCR_DYN_BIG, b_big = b->kind == SCR_DYN_BIG;
  if (!a_big && !scr_dyn_is_prim(a)) {
    scr_dyn_check_fail(NULL, "a number or a string", a);
    goto scr_rel_done;
  }
  if (!b_big && !scr_dyn_is_prim(b)) {
    scr_dyn_check_fail(NULL, "a number or a string", b);
    goto scr_rel_done;
  }
  if (a->kind == SCR_DYN_STR && b->kind == SCR_DYN_STR) {
    c = scr_str_cmp(a->v.str, b->v.str);
    c = c < 0 ? -1 : (c > 0 ? 1 : 0);
  } else if (a_big || b_big) {
    c = scr_dyn_big_rel(a, b);
    if (c == 2) goto scr_rel_done; /* unordered: every relational op is false */
  } else {
    double x = scr_dyn_to_number(a);
    double y = scr_dyn_to_number(b);
    if (x != x || y != y) goto scr_rel_done; /* NaN: every relational op is false */
    c = x < y ? -1 : (x > y ? 1 : 0);   /* ±0 compare equal, like JS */
  }
  switch (op) {
  case 0: scr_rel_out = c < 0; break;   /* <  */
  case 1: scr_rel_out = c <= 0; break;  /* <= */
  case 2: scr_rel_out = c > 0; break;   /* >  */
  default: scr_rel_out = c >= 0; break; /* >= */
  }
scr_rel_done:
  if (a_own) scr_dyn_release((ScrDyn *)a);
  if (b_own) scr_dyn_release((ScrDyn *)b);
  return scr_rel_out;
}

/* One entry point per operator, so the emitted call needs no synthesized
 * constant argument and both backends map it by name alone. */
/* Number against number is the hot case (MEASURED on the mysql arm: 4.37 M compares at 216 Ir each through ToPrimitive and two retains and
 * releases). IsLessThan on two numbers is the IEEE comparison itself: a NaN on either side makes every one of the four answer false, and
 * +0 and -0 compare equal, exactly C's `<`, `<=`, `>`, `>=` on doubles. Every other pair takes the general path above. */
#define SCR_DYN_REL_ENTRY(name, op, cop) \
  bool name(const ScrDyn *a, const ScrDyn *b) { \
    if (a != NULL && b != NULL && a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM) return a->v.num cop b->v.num; \
    return scr_dyn_rel(a, b, op); \
  }
SCR_DYN_REL_ENTRY(scr_dyn_lt, 0, <)
SCR_DYN_REL_ENTRY(scr_dyn_le, 1, <=)
SCR_DYN_REL_ENTRY(scr_dyn_gt, 2, >)
SCR_DYN_REL_ENTRY(scr_dyn_ge, 3, >=)

/* The same operators with one side still a double, and `+` answering a double where its result is only converted:
 * a number on the dyn side is read in place, everything else boxes the double and takes the operator above. */
#define SCR_DYN_REL_F64(name, cop) \
  bool name##_df(const ScrDyn *a, double y) { \
    if (a->kind == SCR_DYN_NUM) return a->v.num cop y; \
    ScrDyn *b = scr_dyn_new_num(y); \
    bool r = name(a, b); \
    scr_dyn_release(b); \
    return r; \
  } \
  bool name##_fd(double x, const ScrDyn *b) { \
    if (b->kind == SCR_DYN_NUM) return x cop b->v.num; \
    ScrDyn *a = scr_dyn_new_num(x); \
    bool r = name(a, b); \
    scr_dyn_release(a); \
    return r; \
  } \
  bool name##_f_len(double x, ScrDyn *obj, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool)) { \
    double n; \
    if (scr_dyn_plain_length(obj, &n)) return x cop n; \
    ScrDyn *v = scr_dyn_length_read(obj, slow); \
    if (v == NULL) return false; \
    bool r = name##_fd(x, v); \
    scr_dyn_release(v); \
    return r; \
  }

/* `.length` where it is a fact of the storage: an array, a string, or a byte view with no own properties. */
static bool scr_dyn_plain_length(const ScrDyn *d, double *out) {
  if (d->kind == SCR_DYN_ARR && !d->static_copy) {
    *out = (double)d->v.arr.len;
    return true;
  }
  if (d->kind == SCR_DYN_STR) {
    *out = (double)scr_str_utf16_len(d->v.str);
    return true;
  }
  if (d->kind == SCR_DYN_BYTES && scr_bytes_own_of(d->v.bytes) == NULL && d->v.bytes->flavor != SCR_BF_DATAVIEW) {
    *out = (double)d->v.bytes->len;
    return true;
  }
  return false;
}

static ScrDyn *scr_dyn_length_read(ScrDyn *d, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool)) {
  ScrStr *k = scr_str_new("length", 6);
  ScrDyn *v = slow(d, k, false);
  scr_str_release(k);
  return v;
}

SCR_DYN_REL_F64(scr_dyn_lt, <)
SCR_DYN_REL_F64(scr_dyn_le, <=)
SCR_DYN_REL_F64(scr_dyn_gt, >)
SCR_DYN_REL_F64(scr_dyn_ge, >=)

double scr_dyn_length_num(ScrDyn *obj, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool)) {
  double n;
  if (scr_dyn_plain_length(obj, &n)) return n;
  ScrDyn *v = scr_dyn_length_read(obj, slow);
  if (v == NULL) return 0;
  n = scr_dyn_to_number(v);
  scr_dyn_release(v);
  return n;
}

ScrDyn *scr_dyn_add_df(const ScrDyn *a, double y) {
  if (a->kind == SCR_DYN_NUM) return scr_dyn_new_num(a->v.num + y);
  ScrDyn *b = scr_dyn_new_num(y);
  ScrDyn *r = scr_dyn_add(a, b);
  scr_dyn_release(b);
  return r;
}

ScrDyn *scr_dyn_add_fd(double x, const ScrDyn *b) {
  if (b->kind == SCR_DYN_NUM) return scr_dyn_new_num(x + b->v.num);
  ScrDyn *a = scr_dyn_new_num(x);
  ScrDyn *r = scr_dyn_add(a, b);
  scr_dyn_release(a);
  return r;
}

/* Number(a + b). `r` is NULL with the exception pending. */
static double scr_dyn_add_result_num(ScrDyn *r) {
  if (r == NULL) return 0;
  double n = scr_dyn_to_number(r);
  scr_dyn_release(r);
  return n;
}

double scr_dyn_add_num(const ScrDyn *a, const ScrDyn *b) {
  if (a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM) return a->v.num + b->v.num;
  return scr_dyn_add_result_num(scr_dyn_add(a, b));
}

double scr_dyn_add_num_df(const ScrDyn *a, double y) {
  if (a->kind == SCR_DYN_NUM) return a->v.num + y;
  return scr_dyn_add_result_num(scr_dyn_add_df(a, y));
}

double scr_dyn_add_num_fd(double x, const ScrDyn *b) {
  if (b->kind == SCR_DYN_NUM) return x + b->v.num;
  return scr_dyn_add_result_num(scr_dyn_add_fd(x, b));
}

/* THE typeof table for the native dyn kinds — one list, no allocation.
 * `typeof v` and `typeof v === "object"` are the same question asked two
 * ways, and both emitters ask the second one constantly (every predicate
 * that probes an unknown value opens with it). Before this they each
 * spelled their own kind list inline, three copies of the table below,
 * and adding SCR_DYN_OBJINST to two of them left the third answering
 * "string" for a boxed class instance. Now there is one list. JSVAL is
 * absent on purpose: an island value's answer is the ENGINE's, which
 * needs the ops call the two callers below make. */
static const char *scr_dyn_typeof_native(const ScrDyn *d) {
  switch (d->kind) {
  case SCR_DYN_UNDEF: return "undefined";
  case SCR_DYN_NULL:      /* JS's oldest wart, preserved */
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_BYTES:
  case SCR_DYN_ARRBUF:
  case SCR_DYN_OBJINST:
  case SCR_DYN_MAP:
  case SCR_DYN_PROMISE: return "object";
  case SCR_DYN_HANDLE:
    /* A boxed Symbol is a PRIMITIVE: typeof answers "symbol". Every other
     * handle (a Date included) is an object. */
    return d->v.handle.tag == SCR_DYNH_SYMBOL ? "symbol" : "object";
  case SCR_DYN_PROXY: return SCR_PX->is_function(d) ? "function" : "object";
  case SCR_DYN_BOOL: return "boolean";
  case SCR_DYN_NUM: return "number";
  case SCR_DYN_STR: return "string";
  case SCR_DYN_FUNC: return "function";
  case SCR_DYN_BIG: return "bigint"; /* its own answer, shared with no
    * other kind — the whole reason this is a kind and not a flag. The
    * "starts with 'o'" test in scr_dyn_typeof_is_object below still
    * holds: "bigint" starts with 'b', like "boolean", and only "object"
    * starts with 'o'. */
  default: return "undefined";
  }
}

/* The answers of `typeof`, as immortal strings: an answer costs no allocation and its release is a no-op. */
#define SCR_TYPEOF_LIT(id, text) static const SCR_STR_LIT(sizeof(text)) id = {SCR_STR_IMMORTAL, sizeof(text) - 1, sizeof(text), text}
SCR_TYPEOF_LIT(scr_to_undefined, "undefined");
SCR_TYPEOF_LIT(scr_to_object, "object");
SCR_TYPEOF_LIT(scr_to_symbol, "symbol");
SCR_TYPEOF_LIT(scr_to_function, "function");
SCR_TYPEOF_LIT(scr_to_boolean, "boolean");
SCR_TYPEOF_LIT(scr_to_number, "number");
SCR_TYPEOF_LIT(scr_to_string, "string");
SCR_TYPEOF_LIT(scr_to_bigint, "bigint");

/* Bare `typeof v` on a dyn value: the dyn kind's JS answer (+1 string). */
ScrStr *scr_dyn_typeof(const ScrDyn *d) {
  /* An island value answers the ENGINE's typeof — "object" for the
   * wrapped objects/arrays, "function" for engine functions (row 1 of
   * the jsval→dyn op table; scalars normalized away at wrap time). */
  if (d->kind == SCR_DYN_JSVAL) return scr_dyn_jsval_ops()->type_of(d->v.jsval.cell);
  const char *s = scr_dyn_typeof_native(d);
  switch (s[0]) {
  case 'o': return (ScrStr *)&scr_to_object;
  case 'f': return (ScrStr *)&scr_to_function;
  case 'n': return (ScrStr *)&scr_to_number;
  case 'u': return (ScrStr *)&scr_to_undefined;
  case 'b': return (ScrStr *)(s[1] == 'o' ? (const void *)&scr_to_boolean : (const void *)&scr_to_bigint);
  default: return (ScrStr *)(s[1] == 't' ? (const void *)&scr_to_string : (const void *)&scr_to_symbol);
  }
}

/* `typeof v === "object"` — the emitted form both backends call, reading
 * the one table above. Borrowed; never throws, never allocates. */
bool scr_dyn_typeof_is_object(const ScrDyn *d) {
  if (d->kind == SCR_DYN_JSVAL) return scr_dyn_isl_typeof_is(d, "object");
  return scr_dyn_typeof_native(d)[0] == 'o'; /* only "object" starts with 'o' */
}

/* ── JS own-key order over a checked-dynamic object ───────────────────
 *
 * OrdinaryOwnPropertyKeys (ECMA-262 10.1.11.1) is not insertion order.
 * The ARRAY-INDEX keys come first, ascending by numeric value; every
 * other string key follows in insertion order. The entry table stores
 * pure insertion order, so JS's order is a PROJECTION of it, computed
 * here — once, in one helper, so that every own-key enumeration in this
 * runtime answers the same order.
 *
 * It did not used to be one helper. `Object.keys` carried a private copy
 * of this walk and `JSON.stringify`, `util.format`'s `%j` and
 * `util.inspect` carried none, so three of them disagreed with the
 * fourth about the same object inside the same process — silently, on
 * exactly the shape protobufjs builds its enum tables out of
 * (`{0:"E2EE",1:"HOSTED"}`).
 *
 * The array-index test is the spec's, not "looks numeric": a canonical
 * decimal string with no leading zero, strictly BELOW 2^32-1. So "0" and
 * "4294967294" sort ahead; "4294967295" (the boundary itself), "01",
 * "-1", "1.5" and "4294967296" are ordinary string keys and hold their
 * insertion slot. Verified against Node v25.9.0.
 *
 * Answers NULL when the stored order ALREADY IS the JS order — no index
 * keys, or they lead the table and ascend. That is the overwhelmingly
 * common case and it costs one scan and no allocation. Otherwise the
 * result is a malloc'd permutation of `len` entry indices that the
 * caller frees. */
bool scr_dyn_key_is_index(const char *key, size_t len, double *out);

typedef struct {
  double idx;
  size_t pos;
  bool is_index;
} ScrKeyOrd;

/* A total order: index keys before string keys, index keys by value,
 * string keys by insertion slot. Both index values and slots are
 * distinct by construction (an entry table cannot hold a duplicate key),
 * so no two elements compare equal and qsort needs no stability. */
static int scr_key_ord_cmp(const void *a, const void *b) {
  const ScrKeyOrd *x = (const ScrKeyOrd *)a;
  const ScrKeyOrd *y = (const ScrKeyOrd *)b;
  if (x->is_index != y->is_index) return x->is_index ? -1 : 1;
  if (x->is_index) return x->idx < y->idx ? -1 : 1;
  return x->pos < y->pos ? -1 : 1;
}

size_t *scr_dyn_obj_key_order(const ScrDyn *v) {
  if (v->kind != SCR_DYN_OBJ) return NULL;
  size_t n = v->v.obj.len;
  if (n < 2) return NULL;
  /* Pass 1 — allocation-free: does the stored order need reordering at
   * all? It does exactly when an index key follows a string key, or when
   * two index keys are out of ascending order. */
  bool seen_string = false, need = false;
  double last = -1, idx = 0;
  for (size_t i = 0; i < n; i++) {
    const ScrDynEntry *e = &v->v.obj.entries[i];
    if (!scr_dyn_key_is_index(e->key, e->key_len, &idx)) {
      seen_string = true;
      continue;
    }
    if (seen_string || idx < last) need = true;
    last = idx;
  }
  if (!need) return NULL;
  ScrKeyOrd *k = (ScrKeyOrd *)malloc(n * sizeof *k);
  if (!k) scr_json_oom();
  for (size_t i = 0; i < n; i++) {
    const ScrDynEntry *e = &v->v.obj.entries[i];
    k[i].pos = i;
    k[i].idx = 0;
    k[i].is_index = scr_dyn_key_is_index(e->key, e->key_len, &k[i].idx);
  }
  qsort(k, n, sizeof *k, scr_key_ord_cmp);
  size_t *order = (size_t *)malloc(n * sizeof *order);
  if (!order) scr_json_oom();
  for (size_t i = 0; i < n; i++) order[i] = k[i].pos;
  free(k);
  return order;
}

/* ── the toJSON protocol over a dyn value ─────────────────────────────
 * SerializeJSONProperty's FIRST step, before anything else looks at the
 * value: an OBJECT whose [[Get]] of "toJSON" answers a CALLABLE runs it
 * with the value as the receiver and the property key as its one
 * argument, and the RESULT is what serializes from there on.
 *
 * Three spec details this encodes, each observable:
 *  - the lookup is a [[Get]], so an inherited toJSON counts (the
 *    `F.prototype.toJSON = ...` pre-class shape scr_dyn_invoke already
 *    dispatches);
 *  - a toJSON that is NOT callable is an ordinary member and serializes
 *    as one (`{a:1, toJSON:5}` is `{"a":1,"toJSON":5}`, not `5`);
 *  - the hook runs ONCE per position. The result is serialized RAW — its
 *    own toJSON is not consulted again — while its MEMBERS get their own
 *    hook, exactly the spec's recursion.
 * The key is JS's: a property name, an array index as a decimal string,
 * and the EMPTY string at the root.
 *
 * Only SCR_DYN_OBJ can carry the member; every other kind answers NULL
 * after one comparison, so the walk pays nothing for scalars and arrays.
 * Buffer's toJSON is not this — SCR_DYN_BYTES spells Node's
 * {"type":"Buffer","data":[...]} shape directly below.
 *
 * Returns the hook's result (+1, the CALLER releases) or NULL. NULL is
 * two answers — "no hook ran, serialize `d` itself" and "the hook THREW"
 * — which scr_exc_pending() separates; every caller already runs a
 * pending check, so a throwing toJSON propagates instead of being
 * swallowed into a `{}`.
 *
 * ── SCR_JSON_REENTRANCY ───────────────────────────────────────────────
 * This is the first thing in either dyn walker that runs USER CODE mid-
 * walk, so both walks now have to survive their own callee mutating the
 * tree they are standing on (a hook closed over an ancestor doing
 * `delete parent.k` or `arr.pop()`). Every member/slot loop therefore:
 *  - COPIES the key bytes into a ScrStr and RETAINS the value BEFORE
 *    calling, and never touches the ScrDynEntry again — a delete frees
 *    both, and the entry table itself reallocates;
 *  - re-bounds against the CURRENT entry count each iteration, because
 *    the key-order array was sized to the old one.
 * ARRAYS are exact under this: the length is read ONCE and a slot past
 * the shrunk end reads undefined, which is `null` — V8's
 * SerializeJSONArray to the letter. OBJECTS are not: V8 snapshots the
 * key list and re-[[Get]]s each key, so a member added mid-walk is
 * absent and one deleted drops, while this walk stops at the resize.
 * Matching that costs a key snapshot plus an O(n) lookup per key —
 * O(n^2) on a walk that is otherwise linear — to buy a case that needs a
 * toJSON closed over an ancestor. Declared, not silent. MEMORY safety is
 * claimed in both. */
static ScrDyn *scr_dyn_json_tojson(const ScrDyn *d, const char *key, size_t key_len) {
  static const char name[] = "toJSON";
  const size_t name_len = sizeof name - 1;
  /* A boxed class INSTANCE declaring toJSON: the hook is the whole reason
   * a class writes one, and skipping it here would serialize the FIELDS
   * of a class whose author said in so many words what its JSON is --
   * confidently, and at exit 0. The table's `call` is a plain function
   * pointer, so answering it here costs this always-linked unit no edge
   * to scr_dyn_invoke.c, which is the constraint the OBJ walk below is
   * open-coded to respect.
   *
   * A DATA member named toJSON is not a hook, exactly as below: the row
   * carries `get` and not `call`, and an object with a numeric toJSON
   * serializes it as an ordinary member. */
  if (d->kind == SCR_DYN_OBJINST) {
    const ScrDynClassMember *cm = scr_dyn_objinst_member(d, name, name_len);
    if (cm == NULL || cm->call == NULL) return NULL;
    ScrStr *iks = scr_str_new(key, key_len); /* +1 */
    ScrDyn *ikarg = scr_dyn_new_str(iks);    /* +1; RETAINS iks */
    scr_str_release(iks);
    ScrDyn *ir = cm->call(d->v.inst.o, &ikarg, 1, "toJSON");
    scr_dyn_release(ikarg);
    return ir;
  }
  if (d->kind == SCR_DYN_HANDLE && (d->v.handle.tag == SCR_DYNH_URL || d->v.handle.tag == SCR_DYNH_BLOCKLIST)) {
    const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
    return ops->invoke(d->v.handle.ptr, (ScrDyn *)d, "toJSON", NULL, 0, "toJSON");
  }
  if (d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_DATE) {
    /* Date.prototype.toJSON: the ISO string, or null for an invalid Date.
     * The one handle with a hook; asked through its ops like regex's
     * toString, so this always-linked unit names no Date entry point. */
    const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
    return ops->invoke(d->v.handle.ptr, (ScrDyn *)d, "toJSON", NULL, 0, "toJSON");
  }
  if (d->kind != SCR_DYN_OBJ) return NULL;
  /* BORROWED both — own member first, then the prototype chain: JS's
   * [[Get]], and scr_dyn_invoke's OBJ dispatch order. Open-coded rather
   * than delegated to scr_dyn_invoke so that (a) a missing or
   * non-callable toJSON stays an ordinary member instead of taking
   * invoke's "is not a function" throw, and (b) scr_json.c — which every
   * binary links — does not acquire an edge to scr_dyn_invoke.c and drag
   * the whole prototype-dispatch module into programs that never call a
   * dyn method. Everything used below already lives in this file. */
  const ScrDyn *m = scr_dyn_obj_get(d, name, name_len);
  if (m == NULL) m = scr_dyn_proto_get(d, name, name_len);
  if (m == NULL) return NULL;
  if (m->kind != SCR_DYN_FUNC &&
      !(m->kind == SCR_DYN_JSVAL && scr_dyn_isl_typeof_is(m, "function"))) {
    return NULL; /* a non-callable toJSON is data, like JS */
  }
  /* The key argument is built only now that the hook is known to run —
   * scalars and hookless objects allocate nothing. */
  ScrStr *ks = scr_str_new(key, key_len); /* +1 */
  ScrDyn *karg = scr_dyn_new_str(ks);     /* +1; RETAINS ks */
  scr_str_release(ks);                    /* karg holds the only reference now */
  /* JS binds the receiver for `v.toJSON(key)` — the ambient-receiver
   * window, exactly scr_dyn_invoke's OBJ arm. args are BORROWED by the
   * call; the result is +1, or NULL with the exception pending. */
  scr_dyn_this_push_dyn(d);
  ScrDyn *r = scr_dyn_call(m, &karg, 1, "toJSON");
  scr_dyn_this_pop();
  scr_dyn_release(karg);
  return r;
}

/* Is this dyn value ABSENT under stringify — the undefined/function rule
 * that drops an object member and prints null in an array slot? Decided
 * from the KIND alone, so the answer is available BEFORE anything is
 * written and the two walkers below need no speculative buffer. */
bool scr_dyn_is_symbol(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_SYMBOL;
}

/* String(sym): SymbolDescriptiveString, "Symbol(desc)". Asked of the tag's own
 * ops (scr_symbol.c answers; this always-linked unit names no symbol entry
 * point). +1; the receiver must satisfy scr_dyn_is_symbol. */
ScrStr *scr_dyn_symbol_descriptive(const ScrDyn *d) {
  const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
  ScrDyn *r = ops->invoke(d->v.handle.ptr, (ScrDyn *)d, "toString", NULL, 0, "toString");
  if (r == NULL) return scr_str_new("", 0);
  ScrStr *s = r->kind == SCR_DYN_STR ? scr_str_retain(r->v.str) : scr_str_new("", 0);
  scr_dyn_release(r);
  return s;
}

/* String(unknown): a Symbol answers its descriptive string (the one ToString
 * spelling that does not throw for it), everything else is `walker`'s answer. */
ScrStr *scr_dyn_string_explicit(const ScrDyn *d, ScrStr *(*walker)(const ScrDyn *)) {
  SCR_VIEW_FRESH(d);
  if (scr_dyn_is_symbol(d)) return scr_dyn_symbol_descriptive(d);
  /* A number prints as scr_f64_to_scrstr does; the walker would build the same bytes through a JSON buffer and copy them again. */
  if (d->kind == SCR_DYN_NUM) return scr_f64_to_scrstr(d->v.num);
  return walker(d);
}

/* A template literal's ToString of an unknown span: a Symbol throws, everything
 * else is the per-program String(unknown) walker's answer. */
ScrStr *scr_dyn_template_to_string(const ScrDyn *d, ScrStr *(*walker)(const ScrDyn *)) {
  SCR_VIEW_FRESH(d);
  if (scr_dyn_is_symbol(d)) {
    static const char msg[] = "Cannot convert a Symbol value to a string";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return scr_str_new("", 0);
  }
  if (d->kind == SCR_DYN_NUM) return scr_f64_to_scrstr(d->v.num);
  return walker(d);
}

/* Is this dyn value ABSENT under stringify — the undefined/function/symbol rule
 * that drops an object member and prints null in an array slot? A Symbol
 * serializes like undefined (JSON.stringify(Symbol()) is undefined, an object
 * member holding one is dropped, an array slot prints null). */
static bool scr_dyn_json_absent(const ScrDyn *d) {
  return d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_FUNC || scr_dyn_is_symbol(d) ||
         (d->kind == SCR_DYN_JSVAL && scr_dyn_isl_typeof_is(d, "function"));
}

/* ── JSON.stringify over a dyn value (util.format's %j) ───────────────
 * The RUNTIME walk the type-directed serializers deliberately avoid for
 * static values — a dyn value has no static type, so the checked-dynamic tree's own kinds
 * drive it, JS-exactly: objects in JS OWN-KEY order (scr_dyn_obj_key_order —
 * index keys first, not insertion order) with undefined/function
 * members OMITTED, arrays rendering those as null, Buffer's toJSON shape
 * ({"type":"Buffer","data":[...]}), shortest-roundtrip numbers, escaped
 * strings. HANDLE values fence loudly (Node walks own enumerable props
 * this runtime does not model). Returns false when the VALUE ITSELF is
 * absent under stringify (root undefined/function — %j prints
 * "undefined" there, Node's tryStringify tail).
 *
 * `_raw` is the walk with the toJSON protocol ALREADY applied at this
 * position (so a hook's result is not re-hooked); scr_dyn_json_write is
 * the keyed entry every recursion goes through. */
static bool scr_dyn_json_write(ScrJsonBuf *b, const ScrDyn *d, const char *key, size_t key_len);

static ScrDyn *scr_handle_own_props(const ScrDyn *d);
static bool scr_dyn_json_write_raw(ScrJsonBuf *b, const ScrDyn *d) {
  switch (d->kind) {
  case SCR_DYN_UNDEF:
  case SCR_DYN_FUNC:
    return false;
  case SCR_DYN_NULL: scr_jb_puts(b, "null"); return true;
  case SCR_DYN_BOOL: scr_jb_puts(b, d->v.b ? "true" : "false"); return true;
  case SCR_DYN_NUM: scr_jb_put_f64(b, d->v.num); return true;
  case SCR_DYN_STR: scr_jb_put_json_str(b, d->v.str); return true;
  case SCR_DYN_ARR: {
    SCR_VIEW_FRESH(d);
    /* SCR_JSON_REENTRANCY: the length is read ONCE, like V8's
     * SerializeJSONArray — a hook that shrinks the array mid-walk leaves
     * the remaining slots reading undefined, which is `null`. */
    const size_t alen = d->v.arr.len;
    scr_jb_putc(b, '[');
    for (size_t i = 0; i < alen; i++) {
      if (i > 0) scr_jb_putc(b, ',');
      if (i >= d->v.arr.len) { /* the walk's own user code shrank it */
        scr_jb_puts(b, "null");
        continue;
      }
      /* The slot's toJSON key is its INDEX as a decimal string. */
      char ik[24];
      int ikn = snprintf(ik, sizeof ik, "%zu", i);
      /* PINNED across the hook: the hook is user code and can reach this
       * array through a closure, and a splice/pop would release the slot
       * out from under the walk. */
      ScrDyn *el = scr_dyn_retain(d->v.arr.items[i]);
      bool present = scr_dyn_json_write(b, el, ik, (size_t)ikn);
      scr_dyn_release(el);
      if (!present) scr_jb_puts(b, "null");
      if (scr_exc_pending()) return true; /* a slot threw; the caller unwinds */
    }
    scr_jb_putc(b, ']');
    return true;
  }
  case SCR_DYN_OBJ: {
    {
      const ScrDyn *wp = scr_dyn_wrapper_prim(d); /* JSON.stringify(Object("s")) is the primitive's text */
      if (wp != NULL) return scr_dyn_json_write_raw(b, wp);
    }
    /* enter/leave bracket, as the instance writer does: a member may reach
     * this object again (a self-issued certificate's issuerCertificate), and
     * an unguarded walk is an infinite recursion. Guarded, a cycle is V8's
     * "Converting circular structure to JSON". */
    if (!scr_jb_enter(b, d, false)) return true; /* cyclic; pending */
    scr_jb_putc(b, '{');
    bool first = true;
    size_t *ord = scr_dyn_obj_key_order(d); /* JS own-key order, NULL when stored order is it */
    const size_t n = d->v.obj.len;          /* SCR_JSON_REENTRANCY: `ord` is sized to this */
    for (size_t oi = 0; oi < n; oi++) {
      if (d->v.obj.len != n) break; /* the walk's own user code resized the table */
      const ScrDynEntry *ent = &d->v.obj.entries[ord ? ord[oi] : oi];
      /* SNAPSHOT before any user code runs: the hook below can reach this
       * object through a closure, and a `delete` of this key frees both
       * the key bytes and the value. `ent` is not read again after this
       * pair. */
      ScrStr *k = scr_str_new(ent->key, ent->key_len); /* +1 */
      /* An ENUMERABLE ACCESSOR is read by RUNNING its getter, here, in
       * this position — SerializeJSONProperty is a [[Get]], and Node
       * calls the getter once per stringify. A tombstone is not an own
       * enumerable key and is stepped over. */
      bool sl_skip = false;
      ScrDyn *mv = scr_dyn_obj_entry_read((ScrDyn *)d, ent, &sl_skip); /* +1 or NULL */
      if (mv == NULL) {
        scr_str_release(k);
        if (sl_skip) continue;
        free(ord);
        scr_jb_leave(b);
        return true; /* the getter threw; the caller checks the pending exception */
      }
      /* The toJSON protocol runs BEFORE the drop test — an omitted member
       * is decided by what toJSON ANSWERED, not by the raw member (a hook
       * returning undefined drops the key; a hook on an undefined-looking
       * member cannot exist, since only objects carry one). */
      ScrDyn *sub = scr_dyn_json_tojson(mv, k->data, k->len); /* +1 or NULL */
      if (scr_exc_pending()) { /* the hook threw: propagate, do not swallow */
        if (sub) scr_dyn_release(sub);
        scr_dyn_release(mv);
        scr_str_release(k);
        free(ord);
        scr_jb_leave(b);
        return true; /* pending exception; caller checks */
      }
      const ScrDyn *val = sub ? sub : mv;
      if (scr_dyn_json_absent(val)) {
        if (sub) scr_dyn_release(sub);
        scr_dyn_release(mv);
        scr_str_release(k);
        continue; /* undefined/function members drop, like Node */
      }
      if (!first) scr_jb_putc(b, ',');
      first = false;
      scr_jb_put_json_str(b, k);
      scr_jb_putc(b, ':');
      scr_jb_edge_key(b, k); /* names the edge for a circular-structure message */
      scr_dyn_json_write_raw(b, val); /* absence already decided above */
      if (sub) scr_dyn_release(sub);
      scr_dyn_release(mv);
      scr_str_release(k);
      if (scr_exc_pending()) { /* a nested member threw */
        free(ord);
        scr_jb_leave(b);
        return true;
      }
    }
    free(ord);
    scr_jb_putc(b, '}');
    scr_jb_leave(b);
    return true;
  }
  case SCR_DYN_BYTES: {
    /* Buffer/typed-array toJSON — Node's {"type":"Buffer","data":[...]}
     * for the Buffer flavor; a plain Uint8Array stringifies index-keyed
     * ({"0":1,...}), also Node. */
    const ScrBytes *bytes = d->v.bytes;
    if (d->buffer) scr_jb_puts(b, "{\"type\":\"Buffer\",\"data\":[");
    else scr_jb_putc(b, '{');
    for (size_t i = 0; i < bytes->len; i++) {
      if (i > 0) scr_jb_putc(b, ',');
      if (!d->buffer) {
        char idx[32];
        int n = snprintf(idx, sizeof idx, "\"%zu\":", i);
        scr_jb_write(b, idx, (size_t)n);
      }
      scr_jb_put_f64(b, scr_bytes_get(bytes, (double)i));
    }
    scr_jb_puts(b, d->buffer ? "]}" : "}");
    return true;
  }
  case SCR_DYN_PROMISE:
    /* No own enumerable properties — Node stringifies a promise as {}. */
    scr_jb_puts(b, "{}");
    return true;
  case SCR_DYN_JSVAL: {
    /* The ENGINE's own JSON.stringify text splices in (toJSON protocols,
     * cycle TypeErrors — the engine's, bridged catchably). An engine
     * FUNCTION is absent under stringify, like the checked-dynamic tree's FUNC kind. */
    if (scr_dyn_isl_typeof_is(d, "function")) return false;
    ScrStr *j = scr_dyn_jsval_ops()->to_json(d->v.jsval.cell);
    if (!j) return true; /* pending exception; caller checks */
    scr_jb_write(b, j->data, j->len);
    scr_str_release(j);
    return true;
  }
  case SCR_DYN_ARRBUF:
    /* An ArrayBuffer has no own enumerable properties, so Node writes
     * {} — a real answer, not an approximation, and NOT the typed
     * array's index-keyed form. */
    scr_jb_puts(b, "{}");
    return true;
  case SCR_DYN_MAP:
    /* A Map's and a Set's entries live in internal slots, not in own
     * enumerable properties, so Node writes {} here as well —
     * JSON.stringify(new Map([["a",1]])) really is "{}". A real answer,
     * measured against v25.9.0, and the ONE place the "husk" shape that
     * keeps a Map out of isJsonSafeType is exactly what JS asks for. */
    scr_jb_puts(b, "{}");
    return true;
  case SCR_DYN_PROXY: {
    /* JSON.stringify reads a proxy through its traps (ownKeys, the
     * descriptor, get); the snapshot those reads produce is what is written. */
    ScrDyn *form = SCR_PX->json_form((ScrDyn *)d);
    if (form == NULL) return true; /* pending exception; caller checks */
    bool r = scr_dyn_json_write_raw(b, form);
    scr_dyn_release(form);
    return r;
  }
  case SCR_DYN_BIG:
    /* Node THROWS here, and the throw IS the answer rather than a fence
     * standing in for one: JSON has no bigint and JSON.stringify(5n) is
     * a TypeError in V8. This is also why bigint is absent from
     * isJsonSafeType and must stay absent. */
    scr_dyn_big_json_throw();
    return true; /* pending exception; caller checks */
  case SCR_DYN_OBJINST: {
    /* Node serializes an instance's OWN ENUMERABLE properties, which the
     * member table now names -- so this answers where it used to fence.
     * A class with NO table keeps the fence: a fabricated {} there would
     * be the silent wrong shape the fence exists to refuse.
     *
     * The enter/leave bracket is not decoration. A class field may hold
     * another instance, including this one (`this.self = this`), and a
     * cycle down an unguarded writer is an infinite recursion -- which is
     * worse than the fence this replaces, not better. Guarded, a cycle is
     * V8's own "Converting circular structure to JSON". */
    if (scr_dyn_objinst_has_props(d) || scr_dyn_objinst_error_rooted(d)) {
      bool unsup = false;
      ScrDyn *sn = scr_dyn_objinst_error_rooted(d) ? scr_dyn_objinst_error_snapshot(d, &unsup) : scr_dyn_objinst_snapshot(d, &unsup);
      if (sn != NULL) {
        if (!scr_jb_enter_named(b, d->v.inst.o, scr_dyn_objinst_ctor_name(d))) { scr_dyn_release(sn); return true; } /* cyclic; pending */
        scr_jb_putc(b, '{');
        bool pfirst = true;
        size_t *ord = scr_dyn_obj_key_order(sn);
        for (size_t oi = 0; oi < sn->v.obj.len; oi++) {
          const ScrDynEntry *e = &sn->v.obj.entries[ord != NULL ? ord[oi] : oi];
          ScrDyn *mv = scr_dyn_retain(e->value);
          if (scr_dyn_json_absent(mv)) { scr_dyn_release(mv); continue; }
          ScrStr *mk = scr_str_new(e->key, e->key_len);
          if (!pfirst) scr_jb_putc(b, ',');
          pfirst = false;
          scr_jb_put_json_str(b, mk);
          scr_jb_putc(b, ':');
          scr_jb_edge_key(b, mk);
          scr_dyn_json_write_raw(b, mv);
          scr_str_release(mk);
          scr_dyn_release(mv);
          if (scr_exc_pending()) break;
        }
        free(ord);
        scr_dyn_release(sn);
        scr_jb_putc(b, '}');
        scr_jb_leave(b);
        return true;
      }
      if (!unsup) return true; /* a read threw; pending */
    }
    if (!scr_dyn_objinst_enumerable(d)) {
      scr_dyn_objinst_fence(d, "JSON.stringify");
      return true; /* pending exception; caller checks */
    }
    if (!scr_jb_enter_named(b, d->v.inst.o, scr_dyn_objinst_ctor_name(d))) return true; /* cyclic; pending */
    scr_jb_putc(b, '{');
    bool ifirst = true;
    const size_t inm = scr_dyn_objinst_member_count(d);
    for (size_t i = 0; i < inm; i++) {
      const ScrDynClassMember *m = scr_dyn_objinst_member_at(d, i);
      if (!m->enumerable || m->get == NULL) continue;
      ScrDyn *mv = m->get(d->v.inst.o); /* +1 */
      if (mv == NULL) { scr_jb_leave(b); return true; } /* threw; pending */
      if (scr_dyn_json_absent(mv)) { /* undefined/function members drop, like Node */
        scr_dyn_release(mv);
        continue;
      }
      ScrStr *mk = scr_str_new(m->name, m->len); /* +1, alive across the nested write */
      if (!ifirst) scr_jb_putc(b, ',');
      ifirst = false;
      scr_jb_put_json_str(b, mk);
      scr_jb_putc(b, ':');
      scr_jb_edge_key(b, mk);
      scr_dyn_json_write_raw(b, mv);
      scr_str_release(mk);
      scr_dyn_release(mv);
      if (scr_exc_pending()) { scr_jb_leave(b); return true; }
    }
    scr_jb_putc(b, '}');
    scr_jb_leave(b);
    return true;
  }
  case SCR_DYN_HANDLE:
    if (scr_dyn_is_symbol(d)) return false; /* absent, like undefined */
    if (d->v.handle.tag == SCR_DYNH_TEXTCODEC) {
      /* A TextEncoder/TextDecoder has no own enumerable property: {} */
      scr_jb_puts(b, "{}");
      return true;
    }
    if (d->v.handle.tag == SCR_DYNH_STATS) {
      /* A Stats box serializes its own enumerable members: the members object
       * holds exactly Node's (the fourteen fields, then expandos); the cached
       * Dates are non-enumerable and are not in it. */
      ScrDyn *own = scr_handle_own_props(d);
      if (own != NULL) {
        scr_dyn_json_write_raw(b, own);
        return true;
      }
    }
    /* fall through */
  default: {
    const char *msg = "JSON.stringify of a runtime handle is not supported yet";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, strlen(msg));
    return true; /* pending exception; caller checks */
  }
  }
}

/* The keyed entry: apply the position's toJSON hook, then serialize what
 * it answered. A hook that answers undefined (or a function) makes THIS
 * POSITION absent — the object member drops, the array slot prints null,
 * and the root spells "undefined" — which is the whole point of running
 * the drop test on the hook's RESULT rather than on the raw value. */
static bool scr_dyn_json_write(ScrJsonBuf *b, const ScrDyn *d, const char *key, size_t key_len) {
  ScrDyn *sub = scr_dyn_json_tojson(d, key, key_len); /* +1 or NULL */
  if (sub == NULL) {
    if (scr_exc_pending()) return true; /* the hook threw; caller checks */
    return scr_dyn_json_write_raw(b, d);
  }
  bool present = !scr_dyn_json_absent(sub) && scr_dyn_json_write_raw(b, sub);
  scr_dyn_release(sub);
  return present;
}

/* util.format's %j argument (+1): the stringify text, "undefined" for a
 * root the stringify drops, or NULL with a pending exception (a handle
 * inside the tree, or a throwing toJSON). */
ScrStr *scr_dyn_format_j(const ScrDyn *d) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  /* JSON's root key is the empty string — what a root toJSON receives. */
  bool present = scr_dyn_json_write(&b, d, "", 0);
  if (scr_exc_pending()) {
    scr_jb_dispose(&b);
    return NULL;
  }
  if (!present) {
    scr_jb_dispose(&b);
    return scr_str_new("undefined", 9);
  }
  return scr_jb_finish(&b);
}

/* An %Error instance as a dyn object ({name, message[, code]}) — the
 * checked-dynamic boundary's error shape (the exception-snapshot
 * convention emit-walkers uses). Borrows e; +1 result.
 *
 * IDENTITY: one error instance has ONE dyn node while either side is held (Node passes the error OBJECT through, so
 * `found.error === thrown` and re-crossings compare reference-equal). The pair holds each other and nothing else does: the error's
 * bag (`props`) is the node and the node's ext holds the error. That is an ordinary ring, walked by the cycle collector. A user
 * Error subclass needs no record: its box holds the instance and === compares instances. */
/* The per-KIND prototype (%TypeError.prototype% and friends) — declared
 * here because the error encoding below is built before the singletons
 * are defined. */
static ScrDyn *scr_dyn_error_kind_prototype(int kind);

/* Install one own NON-ENUMERABLE data property, taking the caller's +1 on
 * the value (define_hidden_data borrows, and every caller here has a fresh
 * node to hand over). */
static void scr_err_hide(ScrDyn *d, const char *key, size_t key_len, ScrDyn *v) {
  scr_dyn_obj_define_hidden_data(d, key, key_len, v, true, true);
  scr_dyn_release(v);
}

static void scr_error_props_drop_impl(void *obj);
static void scr_error_bag_install(void);

/* The error `d` is the dyn side of, borrowed, or NULL. */
static inline ScrError *scr_dyn_paired_error(const ScrDyn *d) {
  return d->kind == SCR_DYN_OBJ ? scr_dyn_ext(d)->err : NULL;
}

/* Pair a fresh or caller-owned node with `e`: the node holds the error, the error's bag is the node. */
static void scr_dyn_pair_error(ScrDyn *d, ScrError *e) {
  if (d->kind != SCR_DYN_OBJ || scr_dyn_ext(d)->err != NULL || !scr_error_has_header()) return;
  scr_dyn_ext_w(d)->err = scr_error_retain(e);
  if (e->props == NULL) {
    scr_error_bag_install();
    e->props = scr_dyn_retain(d);
  }
}

/* A runtime error's count fell and stayed above zero (no header-wide candidacy): if only the pair holds the pair, free it now;
 * otherwise it is a candidate only when the node holds something a ring could run through. */
static void scr_error_ring_release_impl(ScrError *e) {
  ScrDyn *d = e->props;
  if (d->kind != SCR_DYN_OBJ) return;
  ScrDynObjExt *x = d->v.obj.ext;
  if (x == NULL || x->err != e) return;
  if (e->rc == 1 && d->rc == 1) {
    x->err = NULL;
    scr_error_release(e);
    return;
  }
  if (d->v.obj.len != 0 || (x->hidden != NULL && (scr_dyn_obj_has_own_prop(d, "cause", 5) || scr_dyn_obj_has_own_prop(d, "errors", 6)))) scr_cyc_on_release(e);
}

/* Stamped by main() in a program that has a dynamic value (both emitters), before any error exists. Not a constructor: that would link
 * the pairing into every program. */
void scr_error_pairing_init(void) { scr_error_install_ring(&scr_error_ring_release_impl); }

static bool scr_error_props_code_impl(ScrError *e, ScrStr **out);
static size_t scr_error_props_count_impl(void *obj);
static void scr_error_spill_set_impl(void *obj, int which, size_t pos);
static size_t scr_error_spill_get_impl(const void *obj, int which);
static void scr_error_props_sync_impl(void *obj, int which);
/* Both hooks the error unit consults once a property bag exists. */
#define scr_error_install_props_drop(fn) (scr_error_install_props_drop((fn)), scr_error_install_props_code(&scr_error_props_code_impl), scr_error_install_props_count(&scr_error_props_count_impl), scr_error_install_props_spill(&scr_error_spill_set_impl, &scr_error_spill_get_impl, &scr_error_props_sync_impl))

/* The registry descriptor of the USER class whose EXACT instance `e` is
 * (`class DB extends Error`), or NULL when `e` is a runtime error kind or
 * the class was never registered. The preorder position is the instance's
 * own class (the fact instanceof reads), and the emitter registers every
 * Error-rooted user class so a caught one reaches here. */
static const ScrDynClass *scr_dyn_error_user_class(const ScrError *e) {
  if (scr_cls_reg == NULL || e->vt == NULL) return NULL;
  for (size_t i = 0; i < scr_cls_reg_n; i++) {
    const ScrDynClass *c = scr_cls_reg[i];
    if (c->errorRooted && c->pre == e->vt->pre) return c;
  }
  return NULL;
}

/* A NON-Error value carried through the Error-typed 'error' slot (Node's
 * destroy(x) with a truthy non-Error x emits x itself). The wrapper is a
 * ScrError whose name is the immortal marker below and whose props bag
 * holds the payload under one key; every dyn crossing (scr_dyn_from_error)
 * answers the payload itself, so dyn listeners and callbacks see x
 * unchanged. Typed Error reads of the wrapper see an empty Error. */
/* The marker is a compile-time constant name, so it is an immortal literal
 * (the layout every program's string literals use), not a heap string built
 * on first use. A heap copy kept in a static is one live string at exit to
 * the RC audit, and the audit fired on every program that stringified any
 * Error through a dyn slot. */
static const SCR_STR_LIT(8) scr_nonerr_marker_lit = {SCR_STR_IMMORTAL, 7, 7, "%nonerr"};
static ScrStr *scr_nonerr_marker(void) { return (ScrStr *)&scr_nonerr_marker_lit; }

ScrError *scr_error_wrap_nonerr(const ScrDyn *payload /*borrowed*/) {
  ScrStr *empty = scr_str_new("", 0);
  ScrError *w = scr_error_new(SCR_ERR_ERROR, empty);
  scr_str_release(empty);
  if (w->name) scr_str_release(w->name);
  w->name = scr_str_retain(scr_nonerr_marker());
  /* The bag is props on the wrapper, so the wrapper's teardown must reach it:
   * install the props drop before any bag exists (scr_error_prop_set's rule).
   * Without it the bag and the payload it holds leak, two dyn values per
   * non-Error destroy. */
  scr_error_install_props_drop(&scr_error_props_drop_impl);
  ScrDyn *bag = scr_dyn_new_obj();
  scr_dyn_obj_set(bag, "%nonerr", 7, scr_dyn_retain((ScrDyn *)payload)); /* moves in */
  w->props = bag;
  return w;
}

/* Node's ERR_UNHANDLED_ERROR text for a non-Error payload, installed by the
 * dyn-destroy unit (scr_stream_dyn.c) when a non-Error wrapper is first made;
 * NULL until then. The emitter reads it. */
ScrError *(*scr_nonerr_unhandled_fn)(const ScrDyn *payload) = NULL;

bool scr_error_is_nonerr(const ScrError *e) {
  return e != NULL && e->name == scr_nonerr_marker();
}

/* The payload a wrapper carries (BORROWED from its bag), or NULL. */
ScrDyn *scr_error_nonerr_payload(const ScrError *e) {
  if (!scr_error_is_nonerr(e) || e->props == NULL) return NULL;
  return scr_dyn_obj_get(e->props, "%nonerr", 7);
}

ScrDyn *scr_caught_to_dyn_reg(const ScrCaught *c) {
  ScrDyn *(*fn)(void *) = (ScrDyn * (*)(void *)) scr_exc_todyn_find(c->retain_fn);
  return fn != NULL ? fn(c->payload) : NULL;
}

ScrDyn *scr_dyn_from_error(const ScrError *e) {
  if (scr_error_is_nonerr(e)) {
    ScrDyn *pl = scr_error_nonerr_payload(e);
    return pl != NULL ? scr_dyn_retain(pl) : scr_dyn_retain(scr_dyn_undefined());
  }
  if (e->props != NULL && scr_dyn_paired_error(e->props) == e) return scr_dyn_retain(e->props);
  /* A USER Error subclass keeps its class: the box is the instance itself
   * (SCR_DYN_OBJINST), the representation a directly boxed `new DB()` already
   * gets, so instanceof, prototype members and identity agree with Node. The
   * encoding below would answer Error.prototype for it. */
  {
    const ScrDynClass *uc = scr_dyn_error_user_class(e);
    if (uc != NULL) {
      return scr_dyn_new_objinst((void *)e, uc);
    }
  }
  /* NODE'S SHAPE, built out of machinery that was already here and that
   * this encoding did not use: the %Error.prototype% chain, and the
   * `hidden` table of own NON-ENUMERABLE properties.
   *
   * What it replaces is three ENUMERABLE members — a reserved "%error"
   * marker plus `name` and `message` — sitting in `entries`, which is the
   * one table Object.keys / getOwnPropertyNames / for-in / spread /
   * Object.assign / Object.entries / JSON.stringify / structuredClone and
   * the index-signature capture all read. `Object.keys(caught)` answered
   * ["%error","name","message"] where Node answers [], `JSON.stringify`
   * answered the marker, `"%error" in e` answered true, and the capture
   * threw `expected string at $.%error, got boolean`. One encoding, ten
   * wrong surfaces, all of them the same fact: a COMPILER-RESERVED key
   * was an own enumerable property of a value the program can enumerate.
   *
   * Node's own shape is the fix, member for member:
   *   [[Prototype]]  %<Kind>.prototype% -> %Error.prototype%
   *   message        own, NON-ENUMERABLE (Node: own, non-enumerable)
   *   name           on the PROTOTYPE unless it was ASSIGNED (below)
   *   code           own ENUMERABLE — Node's system errors set it by
   *                  assignment, so Object.keys(fsErr) DOES list it
   *   stack          absent; compiled binaries carry no stack, which is
   *                  the documented divergence Object.getOwnPropertyNames
   *                  already fences on (scr_dyn_own_names_fence)
   * and there is no marker at all: `instanceof Error`, the dynCheck and
   * every other consumer ask scr_dyn_is_error_encoding, which reads the
   * [[Prototype]] chain. That is also what makes a USER'S OWN "%error"
   * key an ordinary property again — it used to be read as the compiler's
   * marker, so `JSON.parse('{"%error":true}') instanceof Error` answered
   * true and `String(...)` answered "Error: ...". */
  ScrDyn *d = scr_dyn_new_obj();
  const int kind = scr_error_kind_of(e);
  ScrDyn *proto = scr_dyn_error_kind_prototype(kind); /* +1 */
  scr_dyn_obj_set_proto(d, proto);
  scr_dyn_release(proto);
  /* `new Error()` has NO own `message` (the prototype's "" answers a read), and an assignment over it creates an own ENUMERABLE one. */
  if (e->own_message || e->msg_at != 0 || (e->message != NULL && e->message->len != 0)) {
    if (e->msg_at == 0) scr_err_hide(d, "message", 7, scr_dyn_new_str(e->message));
  }
  /* `name`, and WHERE it goes is the whole question. The kind's own name
   * ("TypeError") is TypeError.prototype.name in Node — non-enumerable,
   * inherited, invisible to Object.keys — and the per-kind prototype above
   * already carries it. Anything ELSE was assigned (`e.name = "Custom"`),
   * and an assignment in JS makes an own ENUMERABLE property that
   * Object.keys DOES list. DOMException is the one exception: its name is
   * a prototype GETTER in Node however far it is from the default, so
   * `Object.keys(new DOMException(m, "NotFoundError"))` is still []. */
  /* The cells assigned over the kind's defaults are merged with the expando bag below, in CREATION order (scr_error_mark_own). */
  bool put_name = false;
  {
    const char *canon = scr_error_kind_name(kind < 0 ? SCR_ERR_ERROR : kind);
    const size_t cl = strlen(canon);
    const bool assigned = e->own_name || e->name->len != cl || memcmp(e->name->data, canon, cl) != 0;
    if (assigned) {
      if (kind == SCR_ERR_DOMEX) scr_err_hide(d, "name", 4, scr_dyn_new_str(e->name));
      else put_name = true;
    }
  }
  /* An fs/uv error's own properties, in Node's order: errno, code, syscall,
   * path, dest (the side table scr_error_set_ext fills). */
  double ext_errno = 0;
  const ScrStr *ext_syscall = NULL, *ext_path = NULL, *ext_dest = NULL;
  bool has_ext = scr_error_ext_get((const ScrError *)e, &ext_errno, &ext_syscall, &ext_path, &ext_dest);
  if (has_ext) scr_dyn_obj_set(d, "errno", 5, scr_dyn_new_num(ext_errno));
  const bool code_stamped = e->code != NULL && e->code_at == 0; /* an ASSIGNED code (code_at != 0) is merged below */
  if (code_stamped) scr_dyn_obj_set(d, "code", 4, scr_dyn_new_str(e->code));
  if (has_ext) {
    const ScrStr *ext_vals[3] = {ext_syscall, ext_path, ext_dest};
    static const char *const ext_keys[3] = {"syscall", "path", "dest"};
    for (int i = 0; i < 3; i++) {
      if (ext_vals[i]) scr_dyn_obj_set(d, ext_keys[i], strlen(ext_keys[i]), scr_dyn_new_str((ScrStr *)ext_vals[i]));
    }
  }
  /* A net system error's peer, after the fs/uv set (Node's uvException order:
   * errno, code, syscall, address, port). */
  {
    const ScrStr *ext_addr = scr_error_ext_address((const ScrError *)e);
    if (ext_addr) scr_dyn_obj_set(d, "address", 7, scr_dyn_new_str((ScrStr *)ext_addr));
    const ScrStr *ext_host = scr_error_ext_hostname((const ScrError *)e);
    if (ext_host) scr_dyn_obj_set(d, "hostname", 8, scr_dyn_new_str((ScrStr *)ext_host));
    double ext_port = 0;
    if (scr_error_ext_port((const ScrError *)e, &ext_port)) scr_dyn_obj_set(d, "port", 4, scr_dyn_new_num(ext_port));
  }
  /* DOMException: `code` is the WebIDL legacy NUMBER (never the errno
   * string slot), and the options form's cause crosses as itself. Both are
   * NON-ENUMERABLE in Node — `code` is a prototype getter and `cause` is
   * what `new Error(m, { cause })` installs — so Object.keys is []. */
  if (e->vt == &scr_error_vts[SCR_ERR_DOMEX]) {
    scr_err_hide(d, "code", 4, scr_dyn_new_num(scr_domex_code((ScrError *)e)));
    if (scr_domex_has_cause((ScrError *)e)) {
      scr_err_hide(d, "cause", 5, scr_domex_cause((ScrError *)e));
    }
  }
  /* Own expandos the typed side attached (`err.fatal = true`, error.propSet)
   * move into the encoding, and from here on the encoding IS the error's
   * bag: a write through either spelling is one write, so a property set on
   * the dyn value (`e.retry = 3` in a handler that took the error as
   * `unknown`) is what a later typed read of the same error sees, exactly
   * the one object Node has. The encoding holds no reference back to the
   * error, so the bag adds no cycle; the cache below keeps both alive until
   * exit, as it always did. */
  {
    ScrError *me = (ScrError *)e;
    scr_error_install_props_drop(&scr_error_props_drop_impl);
    ScrDyn *old = me->props != NULL && me->props != d && me->props->kind == SCR_DYN_OBJ ? me->props : NULL;
    {
      /* The cells the program assigned and the expandos, MERGED in creation order: `name`, an assigned `code` and a `message` an
       * assignment created each carry the position they were created at (scr_error_mark_own), counted in the merged list that a
       * throw-site-stamped `code` (already placed above) opens. */
      {
        struct { const char *key; size_t len; const ScrStr *cell; size_t pos; } mk[3];
        size_t nmk = 0;
        if (put_name) {
          mk[nmk].key = "name"; mk[nmk].len = 4; mk[nmk].cell = e->name;
          mk[nmk++].pos = e->own_name ? scr_error_own_pos(e, 0) : 0;
        }
        if (e->code != NULL && e->code_at != 0) {
          mk[nmk].key = "code"; mk[nmk].len = 4; mk[nmk].cell = e->code;
          mk[nmk++].pos = scr_error_own_pos(e, 1);
        }
        if (e->msg_at != 0 && e->message != NULL) {
          mk[nmk].key = "message"; mk[nmk].len = 7; mk[nmk].cell = e->message;
          mk[nmk++].pos = scr_error_own_pos(e, 2);
        }
        for (size_t i = 1; i < nmk; i++) {
          __typeof__(mk[0]) t = mk[i];
          size_t j = i;
          while (j > 0 && mk[j - 1].pos > t.pos) { mk[j] = mk[j - 1]; j--; }
          mk[j] = t;
        }
        size_t k = code_stamped ? 1 : 0, mi = 0, bi = 0;
        const size_t nb = old != NULL ? old->v.obj.len : 0;
        for (;;) {
          while (bi < nb && old->v.obj.entries[bi].value == scr_dyn_acc_slot()) bi++;
          if (bi >= nb && mi >= nmk) break;
          if (mi < nmk && (mk[mi].pos <= k || bi >= nb)) {
            scr_dyn_obj_set(d, mk[mi].key, mk[mi].len, scr_dyn_new_str((ScrStr *)mk[mi].cell));
            mi++;
          } else {
            const ScrDynEntry *ent = &old->v.obj.entries[bi++];
            scr_dyn_obj_set(d, ent->key, ent->key_len, scr_dyn_retain(ent->value));
          }
          k++;
        }
      }
    }
    if (old != NULL) {
      /* The constructor's own NON-ENUMERABLE `cause` lives in the bag's hidden
       * table, which the entry walk above does not see. */
      /* PRESENCE, not the value, decides it: `cause: undefined` (an own
       * property Node keeps) reads the undefined singleton just like an absent
       * key does, so the value test dropped it. */
      if (scr_dyn_obj_has_own_prop(old, "cause", 5)) {
        ScrDyn *oc = scr_dyn_obj_key_get(old, "cause", 5); /* +1; NULL only with a pending throw */
        if (oc != NULL) scr_err_hide(d, "cause", 5, oc);
      }
      /* AggregateError's non-enumerable `errors`, the same way */
      {
        ScrDyn *oe = scr_dyn_obj_key_get(old, "errors", 6); /* +1; the undefined singleton when absent */
        if (oe != NULL && oe->kind != SCR_DYN_UNDEF) scr_err_hide(d, "errors", 6, oe);
        else scr_dyn_release(oe);
      }
      scr_dyn_release(old);
      me->props = NULL;
    }
    if (me->props == NULL || me->props->kind != SCR_DYN_OBJ) {
      scr_dyn_release(me->props);
      me->props = scr_dyn_retain(d);
    }
  }
  scr_dyn_pair_error(d, (ScrError *)e);
  return d;
}

/* The %Error EXTRACTION (dynCheck of `u as Error` / an instanceof-Error
 * narrow, and the dyn-boxed thunk's Error-typed parameters): the REVERSE
 * of scr_dyn_from_error, riding the same identity cache — a dyn error
 * that came from a runtime ScrError answers THAT instance (+1), so an
 * error crossing out and back compares reference-equal (the tracing
 * suite's shape); an alien error-shaped object rebuilds a runtime error
 * from its name/message/code (the vtable kind resolves from the name so a
 * later `instanceof TypeError` still answers) and ENTERS the cache, so
 * its next boxing answers the same dyn node. The dyn node is borrowed. */
/* One own-or-inherited DATA read over an error-encoded dyn object, BORROW
 * only (NULL when absent). The full [[Get]] would be +1 and could throw a
 * getter's exception; every caller here is a diagnostic or a rebuild that
 * holds no exception path, which is the same trade scr_dyn_obj_own_data
 * and scr_dyn_proto_get already document. */
const ScrDyn *scr_dyn_err_read(const ScrDyn *d, const char *key, size_t key_len) {
  if (d == NULL || d->kind != SCR_DYN_OBJ) return NULL;
  const ScrDyn *v = scr_dyn_obj_own_data(d, key, key_len);
  return v != NULL ? v : scr_dyn_proto_get(d, key, key_len);
}

ScrError *scr_error_from_dyn(const ScrDyn *d) {
  /* A boxed instance of an Error-rooted class IS the error: same object. */
  if (scr_dyn_objinst_error_rooted(d)) return scr_error_retain((ScrError *)d->v.inst.o);
  ScrError *hit = scr_errdyn_err_of(d);
  if (hit) return hit;
  /* name/message/code live wherever the encoding put them: an ASSIGNED
   * name is an own enumerable member, the kind's name is on the
   * prototype, and `message` is an own hidden one. own_data covers the
   * first two tables and proto_get the chain — both borrow-only, which
   * is what this function's contract can pay for. */
  const ScrDyn *en = scr_dyn_err_read(d, "name", 4);
  const ScrDyn *em = scr_dyn_err_read(d, "message", 7);
  const ScrDyn *ec = scr_dyn_err_read(d, "code", 4);
  int k = SCR_ERR_ERROR;
  if (en && en->kind == SCR_DYN_STR) {
    const ScrStr *n = en->v.str;
    if (n->len == 9 && memcmp(n->data, "TypeError", 9) == 0) k = SCR_ERR_TYPE;
    else if (n->len == 10 && memcmp(n->data, "RangeError", 10) == 0) k = SCR_ERR_RANGE;
    else if (n->len == 11 && memcmp(n->data, "SyntaxError", 11) == 0) k = SCR_ERR_SYNTAX;
  }
  ScrError *e = scr_error_new(k, (em && em->kind == SCR_DYN_STR) ? em->v.str : NULL);
  if (en && en->kind == SCR_DYN_STR) {
    scr_str_release(e->name);
    e->name = scr_str_retain(en->v.str);
  }
  if (ec && ec->kind == SCR_DYN_STR) e->code = scr_str_retain(ec->v.str);
  scr_errdyn_put(e, (ScrDyn *)d);
  return e;
}

/* The pairing for the tracing/dc surfaces. Reverse lookup answers +1 or NULL; put pairs the two (both retained). */
ScrError *scr_errdyn_err_of(const ScrDyn *d) {
  if (scr_dyn_objinst_error_rooted(d)) return scr_error_retain((ScrError *)d->v.inst.o);
  ScrError *e = scr_dyn_paired_error(d);
  return e != NULL ? scr_error_retain(e) : NULL;
}

/* ── %Error.prototype% ─────────────────────────────────────────────────
 *
 * The one prototype object this tier holds by NAME. `Error.prototype` is
 * the FIRST argument of protobufjs's `util.newError`
 * (`CustomError.prototype = Object.create(Error.prototype, { … })`), and
 * a prototype argument has to be a real dyn OBJ for the link to exist —
 * the own-copy stand-in the frontend refuses would answer `Object.keys`,
 * delegation and `instanceof` wrong.
 *
 * A PROCESS SINGLETON, because JS has exactly one: two expressions that
 * both say `Error.prototype` must answer the SAME node, or `===`, the
 * chain walk and `Object.getPrototypeOf` would all disagree with Node.
 *
 * Its shape is Node's, minus one member, and the difference is LOUD:
 *
 *   name      "Error"   own, non-enumerable, writable, configurable
 *   message   ""        own, non-enumerable, writable, configurable
 *   toString  <native>  own, non-enumerable, writable, configurable
 *   constructor         ABSENT — scr_dyn_error_ctor_fence, never undefined
 *
 * `Object.keys(Error.prototype)` is `[]` in Node, and all three live in
 * the `hidden` table, so it is `[]` here for the same REASON rather than
 * by luck. `cname` is deliberately left NULL: Node's
 * `util.inspect(Error.prototype)` is `{}`, and a constructor name would
 * make it print `Error {}` and infect every descendant.
 *
 * REFCOUNTS, by hand (ASan does not link on the Windows/zig lane):
 *   - `scr_error_proto` holds one reference for the process; the atexit
 *     teardown drops it, and re-entry after teardown rebuilds.
 *   - Each call hands out +1; the emitted code releases it like any
 *     other dyn temporary.
 *   - The three members are owned by the singleton's hidden table and
 *     die with it. The `toString` closure captures NOTHING (0 caps), so
 *     it holds no reference back to the prototype.
 *   - A descendant (`Object.create(Error.prototype, …)`) retains the
 *     singleton through its [[Prototype]] link; the singleton holds no
 *     reference to any descendant. The graph is a TREE rooted at one
 *     immortal node — there is no cycle to break, which is exactly why
 *     `constructor` (the one edge that WOULD close one, and which has no
 *     value to point at in this tier anyway) is a fence instead.
 */
static ScrDyn *scr_error_proto;

static void scr_error_proto_teardown(void) {
  scr_dyn_release(scr_error_proto);
  scr_error_proto = NULL;
}

/* %TypeError.prototype% / %RangeError.prototype% / %SyntaxError.prototype%
 * - one object per kind, each carrying its own NON-ENUMERABLE `name` and
 * linked to %Error.prototype%. They exist for one reason: in Node the
 * constructor's name is a property of the CONSTRUCTOR'S prototype, so
 * `Object.hasOwn(new TypeError("x"), "name")` is FALSE and `e.name` is
 * still "TypeError". Hanging the name on the instance would answer the
 * second question right and the first one wrong.
 *
 * The other three kinds need none. SCR_ERR_ERROR's name IS
 * %Error.prototype%'s; DOMException's DEFAULT name is "Error" too (WebIDL)
 * and its resolved name is per-INSTANCE, so it rides an own hidden
 * property; and a compiled `extends Error` subclass (kind -1) has no
 * builtin name at all.
 *
 * Refcounts follow %Error.prototype%'s: one process reference each,
 * dropped by an atexit registered ONCE, and each holds a reference to the
 * base through its [[Prototype]] link - a tree, no cycle. The base is
 * created first (this function asks for it), so its teardown is registered
 * first and runs LAST. */
static ScrDyn *scr_error_kind_proto[SCR_ERR_KINDS];
static bool scr_error_kind_proto_registered;

static void scr_error_kind_proto_teardown(void) {
  for (int i = 0; i < SCR_ERR_KINDS; i++) {
    scr_dyn_release(scr_error_kind_proto[i]);
    scr_error_kind_proto[i] = NULL;
  }
  scr_error_kind_proto_registered = false;
}

/* Which kinds get a prototype of their OWN, and why it is a membership
 * test rather than a range. Every kind whose canonical name is not
 * "Error" needs one, because the builder above HIDES a name that equals
 * the canonical one -- it is a prototype property in Node, invisible to
 * Object.keys -- and something has to carry it. A kind with no prototype
 * of its own inherits %Error.prototype%'s name, so hiding "ReferenceError"
 * against a missing prototype loses it and `e.name` reads "Error".
 *
 * That is exactly what the range `SCR_ERR_TYPE .. SCR_ERR_SYNTAX` did the
 * moment ReferenceError became kind 5: corpus 2861 renders `e.name` off a
 * TDZ throw and read "Error" where Node reads "ReferenceError". The range
 * was correct only while the kinds needing a prototype happened to be
 * contiguous, and it stopped being contiguous when a kind was appended
 * past DOMException.
 *
 * SCR_ERR_ERROR is out because its name IS the base's. SCR_ERR_DOMEX is
 * out because its name is never canonical in the hiding sense -- WebIDL
 * defaults it to "Error" and the builder always writes it explicitly. */
static bool scr_error_kind_has_proto(int kind) {
  return kind == SCR_ERR_TYPE || kind == SCR_ERR_RANGE ||
         kind == SCR_ERR_SYNTAX || kind == SCR_ERR_REFERENCE || kind == SCR_ERR_AGGREGATE;
}

static ScrDyn *scr_dyn_error_kind_prototype(int kind) {
  if (!scr_error_kind_has_proto(kind)) return scr_dyn_error_prototype();
  if (scr_error_kind_proto[kind] == NULL) {
    ScrDyn *p = scr_dyn_new_obj(); /* +1, the process's */
    ScrDyn *base = scr_dyn_error_prototype(); /* +1 */
    scr_dyn_obj_set_proto(p, base);
    scr_dyn_release(base);
    const char *nm = scr_error_kind_name(kind);
    ScrStr *ns = scr_str_new(nm, strlen(nm));
    ScrDyn *n = scr_dyn_new_str(ns); /* retains ns */
    scr_str_release(ns);
    scr_dyn_obj_define_hidden_data(p, "name", 4, n, true, true);
    scr_dyn_release(n);
    scr_error_kind_proto[kind] = p;
    if (!scr_error_kind_proto_registered) {
      scr_error_kind_proto_registered = true;
      scr_atexit(scr_error_kind_proto_teardown);
    }
  }
  return scr_dyn_retain(scr_error_kind_proto[kind]);
}

/* ── builtin error CLASS values: `e.constructor` of an error ──────────────
 *
 * One immortal FUNC per kind, minted on first use and kept for the process:
 * `e.constructor === e2.constructor` is box identity, and the box's `name`
 * is the kind's. Callable with or without `new` (an Error constructs either
 * way). Lives in this always-linked unit, not in the gated class unit
 * (scr_dyn_class.c): an error encoding exists in every program that catches
 * a runtime error, and a gated install left its constructor answer unreachable
 * in a program with no class (the `reading 'constructor' through Error.prototype`
 * fence). The statics are modeled for `prototype` only (the kind's prototype, the
 * one the encoding links to); every other static stays a loud ladder, and
 * DOMException (kind SCR_ERR_DOMEX) has no box. */
static void *err_cls_noop_v(void *p) { return p; }
static void err_cls_noop_rel_v(void *p) { (void)p; }

static ScrDyn *err_cls_boxes[SCR_ERR_KINDS];
static bool err_cls_teardown_set = false;

static void err_cls_teardown(void) {
  for (int i = 0; i < SCR_ERR_KINDS; i++) {
    scr_dyn_release(err_cls_boxes[i]);
    err_cls_boxes[i] = NULL;
  }
  err_cls_teardown_set = false;
}

static int err_cls_kind_of_clo(ScrClosure *clo) {
  return (int)(intptr_t)scr_box_get_ref((ScrBox *)clo->caps[0]);
}

static ScrDyn *err_cls_make(int kind, const ScrDyn *msg) {
  ScrStr *m = NULL;
  if (msg != NULL && msg->kind != SCR_DYN_UNDEF) {
    m = scr_dyn_string_coerce(msg);
    if (scr_exc_pending()) {
      scr_str_release(m);
      return NULL;
    }
  }
  ScrError *e = scr_error_new(kind, m);
  scr_str_release(m);
  ScrDyn *r = scr_dyn_from_error(e);
  scr_error_release(e);
  return r;
}

static ScrDyn *err_cls_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  return err_cls_make(err_cls_kind_of_clo(clo), argc > 0 ? args[0] : NULL);
}

static bool err_cls_is(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_FUNC && scr_dyn_fn_thunk(d) == err_cls_thunk;
}

ScrDyn *scr_dyn_error_class_box(int kind) {
  if (kind < 0 || kind >= SCR_ERR_KINDS || kind == SCR_ERR_DOMEX) return NULL;
  if (err_cls_boxes[kind] == NULL) {
    ScrClosure *clo = scr_closure_new((void *)err_cls_thunk, 1);
    clo->caps[0] = scr_box_new_obj(err_cls_noop_v, err_cls_noop_rel_v, NULL);
    scr_box_set_ref((ScrBox *)clo->caps[0], (void *)(intptr_t)kind);
    err_cls_boxes[kind] = scr_dyn_new_func(clo, err_cls_thunk, 1, "(string)", scr_error_kind_name(kind));
    if (!err_cls_teardown_set) {
      err_cls_teardown_set = true;
      scr_atexit(err_cls_teardown);
    }
  }
  return scr_dyn_retain(err_cls_boxes[kind]);
}

/* A builtin error class taken as a VALUE in a JavaScript source (`TypeError`,
 * `Error`, ...): the kind's box, +1. The lowering passes the kind as a double
 * (the libCall ABI). */
ScrDyn *scr_dyn_error_class_value(double kind) { return scr_dyn_error_class_box((int)kind); }

/* The constructor an OBJECT reaches through the error prototype chain when no
 * `constructor` is stored on it (the encoding, or an alien object made with
 * Object.create): walk from the receiver. A kind's own prototype answers that
 * kind's box (TypeError.prototype.constructor is TypeError); %Error.prototype%
 * answers Error. NULL when the chain reaches neither (the caller's fence). */
static ScrDyn *scr_dyn_error_ctor_by_chain(const ScrDyn *recv) {
  const ScrDyn *p = recv;
  for (size_t steps = 0; p != NULL && p->kind == SCR_DYN_OBJ && steps <= SCR_PROTO_MAX_DEPTH; steps++) {
    for (int k = 0; k < SCR_ERR_KINDS; k++) {
      if (scr_error_kind_has_proto(k) && scr_error_kind_proto[k] == p) return scr_dyn_error_class_box(k);
    }
    if (p == scr_error_proto) return scr_dyn_error_class_box(SCR_ERR_ERROR);
    p = scr_dyn_ext(p)->proto;
  }
  return NULL;
}

/* A read on a builtin error class value. `name` is answered by the function
 * built-ins below; `prototype` is the kind's prototype; any other key is the
 * loud ladder (Error.captureStackTrace and the rest are real members this box
 * does not model, and undefined would be the silent wrong answer). */
static ScrDyn *err_cls_fn_get(const ScrDyn *d, const char *key, size_t key_len) {
  if (key_len == 4 && memcmp(key, "name", 4) == 0) return NULL;
  if (key_len == 9 && memcmp(key, "prototype", 9) == 0) {
    return scr_dyn_error_kind_prototype(err_cls_kind_of_clo(scr_dyn_fn_clo(d)));
  }
  ScrJsonBuf fb;
  scr_jb_init(&fb);
  scr_jb_puts(&fb, "reading '");
  scr_jb_write(&fb, key, key_len);
  scr_jb_puts(&fb, "' on the class value ");
  scr_jb_puts(&fb, scr_dyn_fn_name(d));
  scr_jb_puts(&fb, " is not supported yet");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&fb));
  return NULL;
}

/* `Error.prototype.toString()` — ES's Error.prototype.toString, whole:
 * ToString(this.name, defaulting to "Error"), ToString(this.message,
 * defaulting to ""), joined with ": " unless one side is empty. Reads
 * through the FULL [[Get]] (scr_dyn_obj_key_get) because a descendant's
 * `name` is routinely an ACCESSOR — that is exactly how protobufjs
 * spells it — and a borrow-only read would miss it and answer "Error"
 * for every custom error type. Both reads and both coercions can throw
 * (a getter's own exception); each is checked and propagated with the
 * exception left pending. */
static ScrDyn *scr_error_proto_to_string_thunk(ScrClosure *clo, ScrDyn *const *args,
                                               size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrStr *name = NULL;
  ScrStr *message = NULL;
  ScrDyn *self = scr_dyn_this_get(); /* +1; the undefined singleton with no binding */
  if (self->kind != SCR_DYN_OBJ) {
    scr_dyn_release(self);
    static const char msg[] = "Error.prototype.toString called on non-object";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }
  ScrDyn *nv = scr_dyn_obj_key_get(self, "name", 4); /* +1, or NULL pending */
  if (nv == NULL) goto fail;
  name = nv->kind == SCR_DYN_UNDEF ? scr_str_new("Error", 5) : scr_dyn_string_coerce_js(nv);
  scr_dyn_release(nv);
  if (name == NULL) goto fail;
  ScrDyn *mv = scr_dyn_obj_key_get(self, "message", 7); /* +1, or NULL pending */
  if (mv == NULL) goto fail;
  message = mv->kind == SCR_DYN_UNDEF ? scr_str_new("", 0) : scr_dyn_string_coerce_js(mv);
  scr_dyn_release(mv);
  if (message == NULL) goto fail;
  scr_dyn_release(self);
  /* scr_dyn_new_str RETAINS its argument, so every string built here is
   * released after the box is made — the box holds the reference it
   * needs and these locals hold their own. */
  ScrStr *out;
  if (name->len == 0) {
    out = scr_str_retain(message);
  } else if (message->len == 0) {
    out = scr_str_retain(name);
  } else {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_write(&b, name->data, name->len);
    scr_jb_puts(&b, ": ");
    scr_jb_write(&b, message->data, message->len);
    out = scr_jb_finish(&b); /* +1 */
  }
  scr_str_release(name);
  scr_str_release(message);
  ScrDyn *r = scr_dyn_new_str(out);
  scr_str_release(out);
  return r;
fail:
  scr_str_release(name);
  scr_str_release(message);
  scr_dyn_release(self);
  return NULL; /* the getter's / the coercion's own exception is pending */
}

ScrDyn *scr_dyn_error_prototype(void) {
  if (scr_error_proto == NULL) {
    ScrDyn *p = scr_dyn_new_obj(); /* +1, the process's */
    ScrStr *ns = scr_str_new("Error", 5);
    ScrDyn *n = scr_dyn_new_str(ns); /* retains ns */
    scr_str_release(ns);
    scr_dyn_obj_define_hidden_data(p, "name", 4, n, true, true);
    scr_dyn_release(n);
    ScrStr *ms = scr_str_new("", 0);
    ScrDyn *m = scr_dyn_new_str(ms);
    scr_str_release(ms);
    scr_dyn_obj_define_hidden_data(p, "message", 7, m, true, true);
    scr_dyn_release(m);
    ScrDyn *ts = scr_dyn_new_func(scr_closure_new((void *)scr_error_proto_to_string_thunk, 0),
                                  scr_error_proto_to_string_thunk, 0, "()", "toString");
    scr_dyn_obj_define_hidden_data(p, "toString", 8, ts, true, true);
    scr_dyn_release(ts);
    scr_error_proto = p;
    scr_atexit(scr_error_proto_teardown);
  }
  return scr_dyn_retain(scr_error_proto);
}

/* Is %Error.prototype% this value, or anywhere above it? IDENTITY, not
 * shape — the singleton is the only node that can answer true, so a
 * hand-built `{ name: "Error" }` never does. Bounded like every other
 * chain walk here, so a hand-made cycle cannot hang the program. */
bool scr_dyn_error_proto_in_chain(const ScrDyn *d) {
  if (scr_error_proto == NULL) return false;
  for (size_t steps = 0; d != NULL && steps <= SCR_PROTO_MAX_DEPTH; steps++) {
    if (d == scr_error_proto) return true;
    if (d->kind != SCR_DYN_OBJ) return false;
    d = scr_dyn_ext(d)->proto;
  }
  return false;
}

/* Is this dyn value the runtime's ERROR ENCODING? The one question every
 * consumer used to open-code as `scr_dyn_obj_get(d, "%error", 6) != NULL`
 * — in three runtime units and in emitted C and emitted LLVM from both
 * backends.
 *
 * A reserved KEY could never answer it, and that is the defect rather
 * than a detail of it: "%" is a legal first character of a JavaScript
 * property name, so `JSON.parse('{"%error":true,"name":"Error"}')`
 * satisfied the test and became an Error — `instanceof Error` true,
 * `String(...)` "Error: ...", both silently wrong — while the marker
 * itself was an own enumerable property of every real error the program
 * could enumerate. The two halves are one fact seen from two sides.
 *
 * The [[Prototype]] chain answers it and cannot be spelled by accident:
 * %Error.prototype% is a process SINGLETON compared by IDENTITY, so a
 * hand-built `{ name: "Error" }` never reaches it however it is spelled.
 * The walk starts at the PROTOTYPE, so %Error.prototype% itself answers
 * false — Node's answer, since it is an ordinary object. */
bool scr_dyn_is_error_encoding(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_OBJ &&
         scr_dyn_error_proto_in_chain(scr_dyn_ext(d)->proto);
}

/* `v instanceof Error` over a checked-dynamic value — the ONE predicate
 * both backends call, so the C and LLVM lanes cannot answer differently
 * (the split estado-protochain.md §2e found the hard way).
 *
 * Two ways to be an Error here:
 *   - the encoding above, which is %Error.prototype% on the [[Prototype]]
 *     chain — the same thing a custom error type built by
 *     `Object.create(Error.prototype, …)` is, so scr_dyn_from_error's
 *     product and a user's custom error answer through ONE test;
 *   - the engine's own answer for an island-held value. */
bool scr_dyn_is_error_value(const ScrDyn *d) {
  return scr_dyn_is_error_encoding(d) || scr_dyn_objinst_error_rooted(d);
}

bool scr_dyn_instanceof_error(const ScrDyn *d) {
  if (scr_dyn_is_error_value(d)) return true;
  return scr_dyn_isl_is_error(d);
}

/* The `Error.prototype.constructor` fence. Node's answers the `Error`
 * CONSTRUCTOR; this tier has no such value at all — `Error` in a value
 * position is itself the SC2020 lib fence, and `new Error(...)` compiles
 * to a static runtime error rather than a call through a function
 * object. So the back-link has nothing to point at, and answering
 * `undefined` would be the silent kind of wrong. Loud instead, like the
 * function-prototype fence beside it. */
void scr_dyn_error_ctor_fence(void) {
  static const char msg[] =
      "reading 'constructor' through Error.prototype is not supported yet"
      " (the Error CONSTRUCTOR is not a value in a static build — `new Error(...)` compiles"
      " to a runtime error object, not a call through a function object — so the back-link"
      " has nothing to point at; define it yourself, Object.create(Error.prototype,"
      " { constructor: { value: MyError } }), and the read answers exactly)";
  scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
}

void scr_errdyn_put(ScrError *e, ScrDyn *d) { scr_dyn_pair_error(d, e); }


/* Receiver-kind-dispatched toString() on a checked-dynamic value (the
 * dyn method surface — a stream's 'data'/for-await chunk is the common
 * receiver): bytes decode per the encoding (Node's Buffer.toString,
 * utf8 default), strings answer themselves, numbers/booleans format
 * JS-exactly, arrays join their dyn elements with ',' (recursively via
 * JS's Array.prototype.toString), plain objects answer
 * "[object Object]", and undefined/null throw Node's TypeError. Borrows
 * both; +1 result. */
/* caps[0] = the SOURCE object the record was materialized from.  Its
 * ToString is scr_dyn_to_string's OBJ arm exactly -- the own-or-inherited
 * `toString` protocol (Error.prototype's included, reached through the
 * encoding's chain), the constant -- so the record
 * answers what the object it was copied from answers.
 *
 * The copy is what makes this necessary and also what bounds it: a record
 * field written AFTER the materialization is not visible to the source
 * object's toString, because there are two objects where JS has one.  That
 * divergence is the materialization's, not this slot's, and it predates
 * it; before the slot the answer was "[object Object]" whether or not
 * anything had been written. */
static ScrStr *scr_rec_tostr_dyn_fn(ScrClosure *clo) {
  ScrDyn *d = scr_box_get_ref(clo->caps[0]); /* +1 */
  ScrStr *s = scr_dyn_to_string(d, NULL);
  scr_dyn_release(d);
  return s;
}

ScrClosure *scr_dyn_tostr_closure(const ScrDyn *d) {
  if (d != NULL && d->kind == SCR_DYN_OBJINST) {
    /* A class instance crossed into a record keeps the instance's own ToString: its
     * `toString` method, or the Error.prototype form of an Error-rooted class. A
     * valueOf member splits the hints, as below, and declines. */
    if (scr_dyn_objinst_member(d, "valueOf", 7) != NULL) return NULL;
    if (scr_dyn_objinst_member(d, "toString", 8) == NULL && !scr_dyn_objinst_error_rooted(d)) return NULL;
    ScrClosure *iclo = scr_closure_new((void *)scr_rec_tostr_dyn_fn, 1);
    iclo->caps[0] = scr_box_new_dyn();
    scr_box_set_ref(iclo->caps[0], scr_dyn_retain((ScrDyn *)d));
    return iclo;
  }
  if (d == NULL || d->kind != SCR_DYN_OBJ) return NULL;
  /* An own-or-inherited valueOf means the DEFAULT hint (`r + ""`) and the
   * STRING hint (String(r)) disagree, and one slot cannot answer both --
   * see the header.  Decline rather than answer one spelling wrong. */
  if (scr_dyn_obj_own_data(d, "valueOf", 7) != NULL) return NULL;
  if (scr_dyn_proto_get(d, "valueOf", 7) != NULL) return NULL;
  ScrDyn *m = scr_dyn_obj_own_data(d, "toString", 8);
  if (m == NULL) m = scr_dyn_proto_get(d, "toString", 8);
  if (m == NULL || m->kind != SCR_DYN_FUNC) return NULL;
  ScrClosure *clo = scr_closure_new((void *)scr_rec_tostr_dyn_fn, 1);
  /* A TRACED capture.  The box holds a dyn, dyn values are collector nodes
   * with headers of their own, and the object can reach the record holding
   * this closure (its members are arbitrary) -- an untraced edge here is
   * exactly the ring trial deletion calls externally referenced, which is
   * how the dyn func adapter leaked before it took the same three-argument
   * box. */
  clo->caps[0] = scr_box_new_dyn();
  scr_box_set_ref(clo->caps[0], scr_dyn_retain((ScrDyn *)d));
  return clo;
}

ScrStr *scr_rec_tostr(ScrClosure *slot) {
  /* NULL = nothing carried a toString into this record, which is exactly
   * when Object.prototype.toString's constant IS Node's answer. */
  if (slot == NULL) return scr_str_new("[object Object]", 15);
  ScrStr *s = ((ScrStr * (*)(ScrClosure *))slot->fn)(slot);
  /* The call is user code; a throw leaves the exception pending and the
   * emitted call site checks it.  Never hand back NULL -- every caller of
   * a ToString treats the result as an owned string. */
  return s != NULL ? s : scr_str_new("", 0);
}

/* The WebCrypto unit's toStringTag reader (scr_webcrypto.c). Set when that
 * unit's singleton is built; NULL in every program that never reads WebCrypto. */
ScrStr *(*scr_dyn_obj_tag_hook)(const ScrDyn *d) = NULL;

ScrStr *scr_dyn_to_string(const ScrDyn *d, const ScrStr *enc) {
  switch (d->kind) {
  case SCR_DYN_BYTES:
    /* A DataView has no toString of its own: Object.prototype's, with the
     * "DataView" tag. It rides this kind, so without the test it joined
     * its bytes like a Uint8Array and String(dv) answered "1,2,3,...". */
    if (d->v.bytes->flavor == SCR_BF_DATAVIEW) return scr_str_new("[object DataView]", 17);
    if (d->buffer) return scr_bytes_to_str(d->v.bytes, enc);
    /* Uint8Array.prototype.toString is Array's: elements joined */
    {
      ScrStr *out = scr_str_new("", 0);
      for (size_t i = 0; i < d->v.bytes->len; i++) {
        char n[16];
        int w = snprintf(n, sizeof n, i > 0 ? ",%u" : "%u", (unsigned)d->v.bytes->data[i]);
        ScrStr *piece = scr_str_new(n, (size_t)w);
        ScrStr *joined = scr_str_concat(out, piece);
        scr_str_release(out);
        scr_str_release(piece);
        out = joined;
      }
      return out;
    }
  case SCR_DYN_STR:
    return scr_str_retain(d->v.str);
  case SCR_DYN_NUM:
    return scr_f64_to_scrstr(d->v.num);
  case SCR_DYN_BOOL:
    return d->v.b ? scr_str_new("true", 4) : scr_str_new("false", 5);
  case SCR_DYN_OBJ: {
    {
      const ScrDyn *wp = scr_dyn_wrapper_prim(d); /* String(Object(x)) is the primitive's string */
#ifdef SCR_DYN_PROTO
      if (wp != NULL && wp->kind == SCR_DYN_STR && scr_dyn_wrapper_user_member(d, "toString", 8)) {
        /* `class C extends String { toString() {..} }`: ToString runs the subclass's own toString. */
        ScrDyn *um = scr_dyn_obj_own_data(d, "toString", 8);
        for (const ScrDyn *pp = scr_dyn_ext(d)->proto; um == NULL && pp != NULL && pp->kind == SCR_DYN_OBJ && pp->rc != SIZE_MAX; pp = scr_dyn_ext(pp)->proto) {
          um = scr_dyn_obj_own_data(pp, "toString", 8);
        }
        if (um != NULL && um->kind == SCR_DYN_FUNC) {
          scr_dyn_this_push_dyn(d);
          ScrDyn *r = scr_dyn_call(um, NULL, 0, "toString");
          scr_dyn_this_pop();
          if (r == NULL) return scr_str_new("", 0); /* threw: pending */
          ScrStr *rs = scr_dyn_string_coerce(r);
          scr_dyn_release(r);
          return rs;
        }
      }
#endif
      if (wp != NULL) return scr_dyn_to_string(wp, enc);
    }
    if (d->rc == SIZE_MAX && scr_dyn_is_intrinsic_proto(d)) return scr_str_new("[object Object]", 15); /* Object.prototype.toString over an intrinsic prototype */
    /* An OWN or INHERITED `toString` shadows Object.prototype's — the
     * whole point of writing `K.prototype.toString = fn`. Only a
     * callable one counts, and only a PRIMITIVE answer (a toString
     * returning an object is a TypeError in JS, which the ToPrimitive
     * path spells; here the constant stands rather than guessing). */
    ScrDyn *m = scr_dyn_obj_own_data(d, "toString", 8);
    if (m == NULL) m = scr_dyn_proto_get(d, "toString", 8);
    if (m != NULL && m->kind == SCR_DYN_FUNC) {
      scr_dyn_this_push_dyn(d);
      ScrDyn *r = scr_dyn_call(m, NULL, 0, "toString");
      scr_dyn_this_pop();
      if (r == NULL) return scr_str_new("", 0); /* threw — pending */
      if (r->kind == SCR_DYN_STR || r->kind == SCR_DYN_NUM ||
          r->kind == SCR_DYN_BOOL || r->kind == SCR_DYN_NULL ||
          r->kind == SCR_DYN_UNDEF) {
        ScrStr *s = scr_dyn_string_coerce(r);
        scr_dyn_release(r);
        return s;
      }
      scr_dyn_release(r);
    }
    /* No callable toString and no error encoding: "[object Object]".
     *
     * The special case that used to stand here — a reserved "%error"
     * marker whose presence meant "render name: message" — is GONE, and
     * the reason is that the protocol above now finds Error.prototype's
     * OWN toString through the encoding's [[Prototype]] link, which is
     * how JS reaches it too. A hand-built object carrying a "%error" key
     * therefore renders "[object Object]" again, which is Node's answer;
     * it used to render "Error: <its own name field>". */
    if (scr_dyn_obj_tag_hook != NULL) {
      ScrStr *tag = scr_dyn_obj_tag_hook(d);
      if (tag != NULL) return tag;
    }
    return scr_str_new("[object Object]", 15);
  }
  case SCR_DYN_HANDLE:
    /* IncomingMessage/ServerResponse/Socket inherit
     * Object.prototype.toString — Node's String() answer exactly.
     *
     * RegExp does NOT: it owns RegExp.prototype.toString, whose answer is
     * `/source/flags`. Admitting the kind into the tree without saying so
     * here would make `String(u)` answer "[object Object]" for a value
     * whose static twin answers "/x/" — the same value, two answers,
     * decided by whether it crossed the boundary. Only the tag that
     * differs asks its ops: routing the whole set through invoke would
     * change the I/O tags, whose invoke has no toString arm to answer
     * with, into a "not a function" throw. */
    if (d->v.handle.tag == SCR_DYNH_SYMBOL) {
      /* ToString of a Symbol is a TypeError: `"" + sym`, a template literal,
       * an array join all land here. Only the EXPLICIT String(sym) answers
       * "Symbol(desc)", and it goes through scr_dyn_symbol_descriptive. */
      static const char msg[] = "Cannot convert a Symbol value to a string";
      scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
      return scr_str_new("", 0);
    }
    if (d->v.handle.tag == SCR_DYNH_REGEX || d->v.handle.tag == SCR_DYNH_DATE ||
        d->v.handle.tag == SCR_DYNH_TEXTCODEC || d->v.handle.tag == SCR_DYNH_URL ||
        d->v.handle.tag == SCR_DYNH_SEARCHPARAMS) {
      const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
      ScrDyn *r = ops->invoke(d->v.handle.ptr, (ScrDyn *)d, "toString", NULL, 0, "toString");
      if (r == NULL) return scr_str_new("", 0); /* threw — pending */
      ScrStr *s = r->kind == SCR_DYN_STR ? scr_str_retain(r->v.str) : scr_str_new("", 0);
      scr_dyn_release(r);
      return s;
    }
    return scr_str_new("[object Object]", 15);
  case SCR_DYN_OBJINST: {
    /* ToString(object): the user toString/valueOf protocol is the class unit's
     * (scr_dyn_class.c). Without that unit no class has a user method, and the
     * built-in table answers (Error.prototype's form, or "[object Object]"). */
    if (scr_dyn_class_ops != NULL) return scr_dyn_class_ops->objinst_to_string(d);
    return scr_dyn_objinst_builtin_string(d);
  }
  case SCR_DYN_BIG:
    /* The DIGITS, with no suffix: String(5n) is "5" and only
     * util.inspect prints 5n. A bigint has a real BigInt.prototype
     * .toString, so unlike the OBJINST arm above this is an ANSWER
     * rather than a fence standing in for one. */
    return scr_dyn_big_ops()->to_str(d->v.big, 10);
  case SCR_DYN_ARRBUF:
    /* Object.prototype.toString with the ArrayBuffer @@toStringTag —
     * measured, not assumed: ArrayBuffer has no own toString, so
     * String(buf) really is "[object ArrayBuffer]" and NOT the element
     * join a typed array gives. */
    return scr_str_new("[object ArrayBuffer]", 20);
  case SCR_DYN_MAP:
    /* Object.prototype.toString with the Map / Set @@toStringTag —
     * measured against v25.9.0: neither has an own toString, so
     * String(new Map()) is "[object Map]" and String(new Set()) is
     * "[object Set]". An ANSWER, like the ArrayBuffer arm above and
     * unlike the OBJINST arm, because the shape is known and constant. */
    {
      const char *cls = scr_dyn_map_cls(d);
      char tagbuf[32];
      int tn = snprintf(tagbuf, sizeof tagbuf, "[object %s]", cls);
      return scr_str_new(tagbuf, (size_t)tn);
    }
  case SCR_DYN_PROMISE:
    /* Object.prototype.toString with the Promise @@toStringTag. */
    return scr_str_new("[object Promise]", 16);
  case SCR_DYN_PROXY: {
    /* ToPrimitive reads the proxy through its get trap (Symbol.toPrimitive,
     * toString, valueOf), which this runtime has no symbol keys to ask. With
     * no get trap the answer is the target's own. */
    bool threw;
    ScrDyn *gt = SCR_PX->trap(d, "get", &threw);
    if (threw) return scr_str_new("", 0);
    if (gt != NULL) {
      scr_dyn_release(gt);
      SCR_PX->refuse(d->v.proxy.target, "converting a Proxy with a get trap to a string");
      return scr_str_new("", 0);
    }
    return scr_dyn_to_string(d->v.proxy.target, NULL);
  }
  case SCR_DYN_ARR: {
    SCR_VIEW_FRESH(d);
    ScrStr *out = scr_str_new("", 0);
    for (size_t i = 0; i < d->v.arr.len; i++) {
      if (i > 0) {
        ScrStr *comma = scr_str_new(",", 1);
        ScrStr *joined = scr_str_concat(out, comma);
        scr_str_release(out);
        scr_str_release(comma);
        out = joined;
      }
      const ScrDyn *e = d->v.arr.items[i];
      if (e->kind == SCR_DYN_UNDEF || e->kind == SCR_DYN_NULL) continue; /* JS join: empty */
      ScrStr *piece = scr_dyn_to_string(e, enc);
      ScrStr *joined = scr_str_concat(out, piece);
      scr_str_release(out);
      scr_str_release(piece);
      out = joined;
      /* An element's own toString threw: JS's join stops there, so the
       * REMAINING elements' toStrings — user code with side effects Node
       * never runs — must not run either. The caller's pending check
       * turns the dummy below into the real unwind. */
      if (scr_exc_pending()) return out;
    }
    return out;
  }
  case SCR_DYN_FUNC: {
    /* ToString calls the function's `toString`: an OWN one (`line.toString = ...`, generate-function's builder) wins over
     * Function.prototype.toString, through the ONE renderer — this arm used to print a nameless native stub while the
     * emitted display walker printed a NAMED one, so a single value answered two ways depending on which spelling
     * reached it. */
    return scr_fn_to_string(d);
  }
  case SCR_DYN_JSVAL: {
    /* The engine's own ToString (row 2 of the jsval→dyn op table): the
     * real prototype chain runs — user toString included, its throw
     * bridging. A bridged failure follows this function's existing
     * throw shape (pending exception + the empty-string dummy). */
    ScrStr *s = scr_dyn_jsval_ops()->to_str(d->v.jsval.cell);
    return s ? s : scr_str_new("", 0);
  }
  case SCR_DYN_UNDEF:
  case SCR_DYN_NULL:
  default: {
    static const char msg[] = "Cannot read properties of undefined (reading 'toString')";
    static const char msgn[] = "Cannot read properties of null (reading 'toString')";
    if (d->kind == SCR_DYN_NULL) scr_throw_error_msg(SCR_ERR_TYPE, msgn, sizeof msgn - 1);
    else scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return scr_str_new("", 0);
  }
  }
}

/* The METHOD-CALL spelling `d.toString(enc?)` — scr_dyn_to_string with
 * the one receiver whose prototype LACKS the method carved out: a
 * null-prototype dictionary (Object.create(null)) has no toString at
 * all, so Node throws "<spelling> is not a function" where every other
 * OBJ answers "[object Object]". `what` carries the source spelling. */
ScrStr *scr_dyn_to_string_method(const ScrDyn *d, const ScrStr *enc, const ScrStr *what) {
  {
    const ScrDyn *wsym = scr_dyn_wrapper_prim(d);
    if (wsym != NULL && scr_dyn_is_symbol(wsym)) return scr_dyn_symbol_descriptive(wsym); /* Symbol.prototype.toString.call(wrapper) */
  }
  if (d->kind == SCR_DYN_OBJ && d->rc == SIZE_MAX && scr_dyn_is_intrinsic_proto(d)) return scr_dyn_to_string(d, enc); /* an intrinsic prototype carries toString */
  if (d->kind == SCR_DYN_OBJ && d->null_proto) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    for (size_t i = 0; i < what->len; i++) scr_jb_putc(&b, what->data[i]);
    scr_jb_puts(&b, " is not a function");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return scr_str_new("", 0);
  }
  /* `sym.toString()` is Symbol.prototype.toString ("Symbol(desc)"); only the implicit conversion refuses a symbol */
  if (scr_dyn_is_symbol(d)) return scr_dyn_symbol_descriptive(d);
  return scr_dyn_to_string(d, enc);
}

/* The RANGE spelling `d.toString(enc, start[, end])` — Buffer's
 * decode-a-window form, and the one protobufjs's BufferReader reads every
 * string field through (`this.buf.utf8Slice ? … : this.buf.toString(
 * "utf-8", start, end)`).
 *
 * The extra arguments belong to exactly ONE receiver kind. Measured
 * against Node v25.9.0 rather than assumed:
 *
 *   Buffer            decodes the clamped [start, end) window;
 *   plain Uint8Array  toString is ARRAY's — the element join, arguments
 *                     ignored ((new Uint8Array([104,105])).toString(
 *                     "utf8", 0, 1) is "104,105", not "h");
 *   string/boolean/   the arguments are ignored ("abc".toString("utf8",
 *   array/object/…    1, 2) is "abc", [1,2,3].toString(…) is "1,2,3");
 *   NUMBER            argument 0 is a RADIX, not an encoding. Every
 *                     spelling that reaches here is one of the nine
 *                     literal Buffer encodings (the frontend's
 *                     bufEncoding fences the rest), and ToIntegerOrInfinity
 *                     of any of them is 0 — so a number receiver in this
 *                     form is always V8's RangeError, never a digit
 *                     string.
 *
 * start/end stay DYN and take ToIntegerOrInfinity here (JS coerces them;
 * a static f64 conversion would throw where Node converts). */
ScrStr *scr_dyn_to_string_range(const ScrDyn *d, const ScrStr *enc, ScrDyn *start,
                                ScrDyn *end, const ScrStr *what) {
  if (d->kind == SCR_DYN_BYTES && d->buffer) {
    ScrDyn *a[2] = { start, end };
    double s = scr_dyn_index_arg(a, 2, 0, 0, "toString");
    if (scr_exc_pending()) return scr_str_new("", 0);
    double e = scr_dyn_index_arg(a, 2, 1, (double)d->v.bytes->len, "toString");
    if (scr_exc_pending()) return scr_str_new("", 0);
    return scr_bytes_to_str_range(d->v.bytes, enc, s, e);
  }
  if (d->kind == SCR_DYN_NUM) {
    static const char msg[] = "toString() radix argument must be between 2 and 36";
    scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
    return scr_str_new("", 0);
  }
  /* Every remaining kind ignores the extra arguments — and ignores the
   * ENCODING with them, which is why NULL goes down rather than `enc`:
   * [buf].toString("hex", 0, 1) is the array join of String(buf), not a
   * hex render of the element. */
  return scr_dyn_to_string_method(d, NULL, what);
}

/* JS String() over the dyn kind — the WebIDL ToString the web globals
 * (atob/btoa, DOMException's name resolution) run on their arguments:
 * the unit kinds RENDER ("null"/"undefined") where the .toString() twin
 * above throws Node's property-read TypeError; every other kind matches
 * scr_dyn_to_string. Borrows d; returns +1. */
ScrStr *scr_dyn_string_coerce(const ScrDyn *d) {
  if (d->kind == SCR_DYN_NULL) return scr_str_new("null", 4);
  if (d->kind == SCR_DYN_UNDEF) return scr_str_new("undefined", 9);
  return scr_dyn_to_string(d, NULL);
}

/* JS ToString over a dyn value WITH the object protocol (the WHATWG
 * USVString conversions — URLSearchParams names/values): an OBJ whose
 * own 'toString' member is callable is invoked with zero arguments (its
 * throw propagates, catchably); a non-primitive answer falls through to
 * 'valueOf' (ToPrimitive's string hint); exhaustion is the spec's
 * "Cannot convert object to primitive value" TypeError. Every other
 * kind matches scr_dyn_string_coerce (units RENDER — ToString(null) is
 * "null"). Borrows; +1, or NULL with the exception pending. */
ScrStr *scr_dyn_string_coerce_js(const ScrDyn *d) {
  if (d->kind == SCR_DYN_OBJ) {
    static const char *const hint[2] = { "toString", "valueOf" };
    for (int i = 0; i < 2; i++) {
      /* ToPrimitive is a [[Get]], so it walks the PROTOTYPE CHAIN — a
       * `K.prototype.toString = fn` is exactly where JS programs put
       * one, and reading own-only would answer the spec's "cannot
       * convert" TypeError for an object that HAS the method. */
      ScrDyn *m = scr_dyn_obj_own_data(d, hint[i], strlen(hint[i])); /* borrowed */
      if (!m) m = scr_dyn_proto_get(d, hint[i], strlen(hint[i]));
      if (!m || m->kind != SCR_DYN_FUNC) continue;
      /* JS calls it with the OBJECT as the receiver — a toString that
       * reads `this` is the only interesting kind. */
      scr_dyn_this_push_dyn(d);
      ScrDyn *r = scr_dyn_call(m, NULL, 0, hint[i]);
      scr_dyn_this_pop();
      if (!r) return NULL; /* the method threw — pending */
      if (r->kind == SCR_DYN_OBJ || r->kind == SCR_DYN_ARR ||
          r->kind == SCR_DYN_FUNC || r->kind == SCR_DYN_HANDLE ||
          r->kind == SCR_DYN_ARRBUF || r->kind == SCR_DYN_MAP ||
          r->kind == SCR_DYN_OBJINST || r->kind == SCR_DYN_PROMISE) {
        scr_dyn_release(r); /* non-primitive answer: try the next method */
        continue;
      }
      ScrStr *s = scr_dyn_string_coerce(r);
      scr_dyn_release(r);
      return s;
    }
    static const char msg[] = "Cannot convert object to primitive value";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }
  return scr_dyn_string_coerce(d);
}

/* ToPrimitive with the DEFAULT hint, then ToString — which is what `+`
 * does to an untyped operand when the other side is a string, and it is
 * the OPPOSITE ORDER from String(v).
 *
 * OrdinaryToPrimitive runs "valueOf" then "toString" for hints `number`
 * and `default`, and "toString" then "valueOf" for hint `string`; `+`
 * (ApplyStringOrNumericBinaryOperator) passes no hint, which IS default.
 * So one object answers two different strings depending on which
 * conversion reached it, and that is not a bug to be smoothed over — it
 * is the language. Measured, Node v25.9.0:
 *
 *   var o = {valueOf(){return 42}, toString(){return "TS"}};
 *   "" + o    ->  "42"        String(o)  ->  "TS"      `${o}` -> "TS"
 *
 * A template literal is ToString, hint string — the same order as
 * String(v) — so only `+` takes this entry point.
 *
 * Only a USER valueOf is modelled, and that is not an approximation: JS's
 * Object.prototype.valueOf answers the OBJECT, which is not a primitive,
 * so ToPrimitive falls through it every time. Its absence here means the
 * same thing. The toString half is then exactly scr_dyn_to_string's OBJ
 * arm — the user toString, Error.prototype's encoded form, and the
 * "[object Object]" constant, in that order — so this DELEGATES rather
 * than growing another copy of the ToString table. Measured: `"" + {a:1}`
 * is "[object Object]" and `"" + caughtError` is "TypeError: kaboom",
 * both of which an "exhausted the protocol" TypeError would have broken.
 *
 * Borrows; +1, or NULL with the exception pending (a method's throw
 * propagates, and a null-prototype object — which really does have no
 * toString to fall back to — raises the spec's TypeError). */
/* ToPrimitive (ECMA-262 7.1.1) over a dyn value, returning a PRIMITIVE
 * dyn rather than a string. This is the conversion every one of the JS
 * operators below performs on an untyped operand BEFORE it decides what
 * kind of operation it is, and the reason it cannot be spelled as
 * scr_dyn_to_primitive_string is that the primitive's own KIND is
 * load-bearing: `0 == {valueOf(){return false}}` is TRUE in JS, because
 * ToPrimitive answers the BOOLEAN false and ToNumber(false) is 0, while
 * String(false) is "false", whose ToNumber is NaN. Stringifying first
 * answers the wrong boolean.
 *
 * OrdinaryToPrimitive runs "valueOf" then "toString" for hints `number`
 * and `default`, and "toString" then "valueOf" for hint `string`. Only a
 * USER method participates: JS's Object.prototype.valueOf answers the
 * OBJECT, which is not a primitive, so ToPrimitive falls through it every
 * time, and its absence from the member table means the same thing. That
 * fall-through is not a corner - protobufjs's `Long` (the live consumer
 * in zapo's bundle) defines toString and NO valueOf, so `long == 0` is
 * decided entirely by the second method. A valueOf-only implementation
 * would refuse it.
 *
 * The toString HALF, when no user method answered, is the built-in table
 * scr_dyn_to_string already owns (Array#toString's comma join,
 * Error.prototype's encoded form, the "[object Object]" constant), so
 * this DELEGATES instead of growing a third copy. The one arm where JS
 * really throws is a null-prototype object, which inherits neither
 * method: measured on Node v25.9.0, `0 == Object.create(null)` is a
 * TypeError, not false.
 *
 * Symbol.toPrimitive is not consulted: the dyn model has no symbol kind,
 * so no dyn value can carry one.
 *
 * hint: SCR_TOPRIM_DEFAULT / _NUMBER / _STRING. A primitive (and a
 * bigint, whose ToPrimitive is the identity) answers itself. Borrows;
 * +1, or NULL with the exception pending. */
static ScrDyn *scr_toprim_try(const ScrDyn *d, const char *name, size_t len) {
  ScrDyn *m = scr_dyn_obj_own_data(d, name, len); /* borrowed */
  if (!m) m = scr_dyn_proto_get(d, name, len);
  if (m == NULL || m->kind != SCR_DYN_FUNC) return NULL;
  /* JS calls it with the OBJECT as the receiver. */
  scr_dyn_this_push_dyn(d);
  ScrDyn *r = scr_dyn_call(m, NULL, 0, name);
  scr_dyn_this_pop();
  if (!r) return NULL; /* threw - pending, and the caller must not continue */
  if (scr_dyn_is_prim(r) || r->kind == SCR_DYN_BIG) return r; /* +1 */
  scr_dyn_release(r); /* non-primitive answer: try the next method */
  return NULL;
}

/* One user method of a COMPILED class instance, by name, called with the
 * instance as the receiver (ECMA-262 OrdinaryToPrimitive step 2.a-2.c). The
 * member table is the one a dyn method call reads (scr_dyn_objinst_member_get),
 * so a valueOf/toString the class declares answers here exactly as it answers
 * `x.valueOf()` on a dyn receiver. *found is false when the table has no row
 * of that name (the caller then keeps the rest of the protocol). Borrows the
 * instance; +1 primitive, or NULL with *found true and no exception (the
 * method answered an object), or NULL with the exception pending (it threw). */
/* The built-in ToPrimitive answer for a class instance with no user method:
 * Error.prototype's form for an Error-rooted instance, "[object Object]" for a
 * class with a member table, and the fence (a TypeError) for a class with none.
 * Borrows d; +1, or NULL with the exception pending. */
ScrDyn *scr_dyn_objinst_builtin_prim(const ScrDyn *d) {
  if (!scr_dyn_objinst_has_members(d) && !scr_dyn_objinst_error_rooted(d)) {
    scr_dyn_check_fail(NULL, "a primitive value", d);
    return NULL;
  }
  ScrStr *s = scr_dyn_objinst_error_rooted(d) ? scr_error_to_string((ScrError *)d->v.inst.o)
                                              : scr_str_new("[object Object]", 15);
  ScrDyn *out = scr_dyn_new_str(s); /* retains s into the node */
  scr_str_release(s);
  return out;
}

/* The built-in ToString answer for a class instance with no user method: the
 * same table as scr_dyn_objinst_builtin_prim with String()'s fence wording.
 * +1; a class with no member table and no Error root fences and answers "". */
ScrStr *scr_dyn_objinst_builtin_string(const ScrDyn *d) {
  if (!scr_dyn_objinst_has_members(d) && !scr_dyn_objinst_error_rooted(d)) {
    scr_dyn_objinst_fence(d, "String()");
    return scr_str_new("", 0); /* the pending throw wins */
  }
  if (scr_dyn_objinst_error_rooted(d)) return scr_error_to_string((ScrError *)d->v.inst.o);
  return scr_str_new("[object Object]", 15);
}

ScrDyn *scr_dyn_to_primitive(const ScrDyn *d, int hint) {
  if (d == NULL) {
    scr_dyn_check_fail(NULL, "a primitive value", d);
    return NULL;
  }
  if (scr_dyn_is_prim(d) || d->kind == SCR_DYN_BIG) return scr_dyn_retain((ScrDyn *)d);
  /* A class instance: the user valueOf/toString protocol is in the class unit
   * (scr_dyn_class.c, linked exactly when the program declares a class a dyn box
   * can hold). A program with no such class has no class instance with a user
   * method, so the built-in table answers. */
  if (d->kind == SCR_DYN_OBJINST) {
    if (scr_dyn_class_ops != NULL) return scr_dyn_class_ops->objinst_to_primitive(d, hint);
    return scr_dyn_objinst_builtin_prim(d);
  }
  /* Only SCR_DYN_OBJ carries a member table a user valueOf/toString can
   * live in; every other reference kind takes the built-in table below. */
  if (d->kind == SCR_DYN_OBJ) {
    const ScrDyn *wrapped = scr_dyn_wrapper_prim(d);
    if (wrapped != NULL) return scr_dyn_retain((ScrDyn *)wrapped); /* a primitive wrapper's valueOf/toString answer the primitive */
    ScrDyn *r;
    if (hint == SCR_TOPRIM_STRING) {
      r = scr_toprim_try(d, "toString", 8);
      if (r) return r;
      if (scr_exc_pending()) return NULL;
      r = scr_toprim_try(d, "valueOf", 7);
      if (r) return r;
      if (scr_exc_pending()) return NULL;
    } else {
      r = scr_toprim_try(d, "valueOf", 7);
      if (r) return r;
      if (scr_exc_pending()) return NULL;
      r = scr_toprim_try(d, "toString", 8);
      if (r) return r;
      if (scr_exc_pending()) return NULL;
    }
    if (d->null_proto && scr_dyn_obj_get(d, "toString", 8) == NULL) {
      /* Object.create(null) inherits neither method, so the protocol
       * really is exhausted - this is the one arm where JS throws. */
      static const char msg[] = "Cannot convert object to primitive value";
      scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
      return NULL;
    }
  }
  /* A Date handle under the NUMBER hint answers its time value: the built-in
   * @@toPrimitive picks valueOf for "number" and toString otherwise (ES
   * 21.4.4.45). Falling through to the string below made `d < e` over two
   * Dates compare NaN and answer false, where Node compares the times.
   * Through the handle's own invoke, so an own valueOf member still wins. */
  if (d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_DATE && hint == SCR_TOPRIM_NUMBER) {
    const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
    return ops->invoke(d->v.handle.ptr, (ScrDyn *)d, "valueOf", NULL, 0, "valueOf");
  }
  {
    /* A class instance reaches here with NO user valueOf/toString answering
     * a primitive. scr_dyn_to_string's OBJINST arm is the protocol itself
     * (it calls back into this function), so the built-in table is spelled
     * out here instead: Error.prototype's form, or the "[object Object]"
     * constant that Object.prototype.toString gives a class with members. */
    ScrStr *s = scr_dyn_to_string(d, NULL);
    if (!s) return NULL; /* pending (an OBJINST fence, a throwing member) */
    ScrDyn *out = scr_dyn_new_str(s); /* retains s into the node */
    scr_str_release(s);
    return out;
  }
}

/* IsLooselyEqual (ECMA-262 7.2.14) with a NUMBER on one side and an
 * untyped value on the other - the operand pair `n == v` lowers to, and
 * the one the census's two SC1040 traps are.
 *
 * The spec compares TYPES before it converts, and that ordering is the
 * whole content of this function:
 *
 *   null / undefined   FALSE, and it must be answered BEFORE any
 *                      conversion: Number(null) is 0, but `0 == null` is
 *                      false. Measured on Node v25.9.0.
 *   an object          ToPrimitive with NO hint (which is `default`),
 *                      then the comparison runs again on the result -
 *                      including the null/undefined answer above, since
 *                      `0 == {valueOf(){return null}}` is false too.
 *   anything else      ToNumber, and NaN makes every comparison false.
 *
 * Borrowed; never allocates for the number side. Answers false with the
 * exception pending when a user method throws or the operand is a kind
 * ToNumber refuses (a bigint keeps the documented refusal). */
bool scr_dyn_loose_eq_num(double n, const ScrDyn *d) {
  if (d == NULL) return false;
  if (d->kind == SCR_DYN_NULL || d->kind == SCR_DYN_UNDEF) return false;
  ScrDyn *p = scr_dyn_to_primitive(d, SCR_TOPRIM_DEFAULT);
  if (!p) return false; /* pending */
  bool eq = false;
  if (p->kind == SCR_DYN_BIG) {
    /* 1n == 1: exact by value (IsLooselyEqual 7.2.14 step 12); a BigInt
     * is never ToNumber'd here, so no conversion throws. */
    eq = scr_dyn_big_ops()->eq_f64(p->v.big, n);
  } else if (p->kind != SCR_DYN_NULL && p->kind != SCR_DYN_UNDEF) {
    double m = scr_dyn_to_number(p);
    eq = !scr_exc_pending() && n == m; /* NaN compares false, as JS does */
  }
  scr_dyn_release(p);
  return eq;
}

ScrStr *scr_dyn_to_primitive_string(const ScrDyn *d) {
  if (d->kind == SCR_DYN_OBJINST) {
    /* `+` on a class instance: ToPrimitive with the DEFAULT hint (a user
     * valueOf before toString), then ToString of that primitive. The member
     * table carries both methods, so scr_dyn_to_primitive answers the
     * whole protocol; this only stringifies its answer. */
    ScrDyn *p = scr_dyn_to_primitive(d, SCR_TOPRIM_DEFAULT);
    if (p == NULL) return NULL; /* pending */
    ScrStr *ps = scr_dyn_string_coerce(p);
    scr_dyn_release(p);
    return ps;
  }
  if (d->kind != SCR_DYN_OBJ) return scr_dyn_string_coerce(d);
  {
    /* A primitive wrapper with no valueOf of its own before the intrinsic prototype: String.prototype.valueOf answers the
     * primitive, so a subclass's toString is NOT consulted by `+` (`l + ""` is the raw text). */
#ifdef SCR_DYN_PROTO
    const ScrDyn *wp = scr_dyn_wrapper_prim(d);
    if (wp != NULL && !scr_dyn_wrapper_user_member(d, "valueOf", 7)) return scr_dyn_string_coerce(wp);
#endif
  }
  ScrDyn *m = scr_dyn_obj_own_data(d, "valueOf", 7); /* borrowed */
  if (!m) m = scr_dyn_proto_get(d, "valueOf", 7);
  if (m != NULL && m->kind == SCR_DYN_FUNC) {
    /* JS calls it with the OBJECT as the receiver. */
    scr_dyn_this_push_dyn(d);
    ScrDyn *r = scr_dyn_call(m, NULL, 0, "valueOf");
    scr_dyn_this_pop();
    if (!r) return NULL; /* threw — pending */
    if (r->kind != SCR_DYN_OBJ && r->kind != SCR_DYN_ARR && r->kind != SCR_DYN_FUNC &&
        r->kind != SCR_DYN_HANDLE && r->kind != SCR_DYN_OBJINST &&
        r->kind != SCR_DYN_ARRBUF && r->kind != SCR_DYN_MAP &&
        r->kind != SCR_DYN_PROMISE) {
      ScrStr *s = scr_dyn_string_coerce(r);
      scr_dyn_release(r);
      return s;
    }
    scr_dyn_release(r); /* non-primitive answer: OrdinaryToPrimitive tries toString */
  }
  if (d->null_proto && scr_dyn_obj_get(d, "toString", 8) == NULL) {
    /* Object.create(null) inherits neither method, so the protocol
     * really is exhausted — this is the one arm where JS throws. */
    static const char msg[] = "Cannot convert object to primitive value";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }
  return scr_dyn_to_string(d, NULL);
}

/* ── NON-ENUMERABLE OWN PROPERTIES ─────────────────────────────────────
 *
 * `Object.defineProperty(o, k, { get, set })` and its DATA twin
 * `Object.defineProperty(o, k, { value })` — which means non-enumerable
 * too, because defineProperty defaults every flag to FALSE. Both live in
 * the OBJ node's SEPARATE `hidden` table (scr_runtime.h says why), which
 * is what keeps them off Object.keys / JSON / assign / structuredClone /
 * deepStrictEqual by construction: every one of those reads `entries`,
 * and a hidden property is never in `entries`.
 *
 * One table, one walk, two families, told apart by the entry's first
 * element:
 *
 *     [false, getter, setter,   configurable]
 *     [true,  value,  writable, configurable]
 *
 * Only four operations consult it, and they are exactly JS's four:
 * [[Get]], [[Set]], [[Delete]] and `in` (plus Object.hasOwn, which is
 * own-presence and therefore the same question `in` asks minus the
 * chain). The getter runs with `this` bound to the RECEIVER the read
 * started from, not to the object the accessor was found on — which is
 * the whole reason the idiom works: pbjs defines the `_field` oneof
 * accessor ONCE on `Message.prototype`, and each instance's read has to
 * run it against its own members. */

typedef enum {
  SCR_PROP_ABSENT,
  SCR_PROP_DATA,        /* an own ENUMERABLE member, in `entries` */
  SCR_PROP_ACCESSOR,    /* a hidden [false, get, set, cfg] entry */
  SCR_PROP_HIDDEN_DATA, /* a hidden [true, value, writable, cfg] entry */
} ScrPropKind;

/* The four accessors over a hidden entry. `configurable` is the last
 * element in BOTH families, so the delete/redefine gate can ask without
 * knowing which one it holds. */
static bool scr_hid_is_data(const ScrDyn *q) { return scr_dyn_truthy(q->v.arr.items[0]); }
static ScrDyn *scr_hid_getter(const ScrDyn *q) { return q->v.arr.items[1]; }
static ScrDyn *scr_hid_setter(const ScrDyn *q) { return q->v.arr.items[2]; }
static ScrDyn *scr_hid_value(const ScrDyn *q) { return q->v.arr.items[1]; }
static bool scr_hid_writable(const ScrDyn *q) { return scr_dyn_truthy(q->v.arr.items[2]); }
static bool scr_hid_configurable(const ScrDyn *q) { return scr_dyn_truthy(q->v.arr.items[3]); }
/* The FIFTH element, and the one this table could not hold. It is read
 * defensively rather than by index alone because the class instance's
 * run-time property table (scr_cls_props_*) shares these readers and
 * already carries five, and because a four-element entry written before
 * this element existed means exactly what a `false` here means. */
static bool scr_hid_enumerable(const ScrDyn *q) {
  return q->v.arr.len >= 5 && scr_dyn_truthy(q->v.arr.items[4]);
}
/* The SIXTH element, written only by scr_dyn_obj_put_hidden: this non-enumerable property was created while the object had
 * no member-table entry at all and every hidden property before it was likewise, so it stands BEFORE every enumerable key
 * in JS's creation order. The lead entries are a prefix of the hidden table, which is what lets Object.getOwnPropertyNames
 * place them without a creation counter (see scr_dyn_own_names_fence). */
static bool scr_hid_lead(const ScrDyn *q) {
  return q->v.arr.len >= 6 && scr_dyn_truthy(q->v.arr.items[5]);
}
/* The EIGHTH element, written only by scr_dyn_key_set_lazy: this enumerable accessor is a LAZY MEMBER. Its getter is a compiled thunk that builds
 * the member's value; the first operation that is not a bare listing of the key runs it ONCE, stores the value in the member table where the slot stood
 * (the position is kept) and drops this row, so the property is from then on exactly the plain data property an eager `o.k = v` would have made. */
static bool scr_hid_lazy(const ScrDyn *q) {
  return q->v.arr.len >= 8 && scr_dyn_truthy(q->v.arr.items[7]);
}
bool scr_dyn_lazy_force(ScrDyn *o, const char *key, size_t key_len);

/* Is this key's member-table entry an accessor SLOT rather than a value?
 * Pointer identity against the one immortal node, and nothing else — no
 * kind test, no sentinel value a program could forge. */
bool scr_dyn_obj_entry_is_slot(const ScrDyn *d, const char *key, size_t key_len) {
  if (d == NULL || d->kind != SCR_DYN_OBJ) return false;
  const ScrDynEntry *e = d->v.obj.entries;
  for (size_t n = d->v.obj.len; n != 0; n--, e++) {
    __asm__("" : "+r"(n)); /* keep the counter: see scr_dyn_obj_get */
    if (SCR_DYN_KEY_EQ(e, key, key_len)) {
      return e->value == scr_dyn_acc_slot();
    }
  }
  return false;
}

/* Does this object carry an own property that is BOTH an accessor and
 * currently ENUMERABLE? The question every entries-walking surface has
 * to be able to ask, and the reason it is cheap: an object with no
 * hidden table at all — which is nearly every object in a program —
 * answers on one NULL test and never touches the member table. */
void scr_dyn_obj_force_lazy_all(const ScrDyn *d);
bool scr_dyn_obj_has_enum_acc(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJ || scr_dyn_ext(d)->hidden == NULL) return false;
  /* a surface that asks this question is about to walk the object as a whole (or has not been taught the slot): every LAZY member is materialized first, so
   * to it a lazy member is the plain data property it would have been, and only a REAL enumerable accessor refuses */
  scr_dyn_obj_force_lazy_all(d);
  if (scr_dyn_ext(d)->hidden == NULL) return false;
  const ScrDyn *h = scr_dyn_ext(d)->hidden;
  for (size_t i = 0; i < h->v.obj.len; i++) {
    const ScrDyn *ent = h->v.obj.entries[i].value;
    if (ent->kind == SCR_DYN_ARR && !scr_hid_is_data(ent) && scr_hid_enumerable(ent)) return true;
  }
  return false;
}

/* The fence for an entries-walking surface that has NOT been taught the
 * slot. Reading a slot as a value answers `undefined` — a key silently
 * missing from a JSON document, a header quietly unset, a marshalled
 * value short by a field — and this project ranks a silent wrong answer
 * below a refusal every time. `surface` is the JS spelling the message
 * names, so the refusal says which call to change. */
void scr_dyn_obj_acc_fence(const ScrDyn *d, const char *surface) {
  if (!scr_dyn_obj_has_enum_acc(d)) return;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, surface);
  scr_jb_puts(&b, " over a dynamic object carrying an ENUMERABLE ACCESSOR property is not"
                  " supported yet (");
  size_t shown = 0;
  const ScrDyn *h = scr_dyn_ext(d)->hidden;
  for (size_t i = 0; i < h->v.obj.len; i++) {
    const ScrDyn *ent = h->v.obj.entries[i].value;
    if (ent->kind != SCR_DYN_ARR || scr_hid_is_data(ent) || !scr_hid_enumerable(ent)) continue;
    if (shown++ > 0) scr_jb_puts(&b, ", ");
    scr_jb_putc(&b, '\'');
    scr_jb_write(&b, h->v.obj.entries[i].key, h->v.obj.entries[i].key_len);
    scr_jb_putc(&b, '\'');
  }
  scr_jb_puts(&b, " — this walk reads the member table directly, where such a property"
                  " keeps only its POSITION, so the value it would carry across is the"
                  " getter's, uncalled. Object.keys, Object.values, Object.entries,"
                  " JSON.stringify, Object.assign, structuredClone, util.inspect and"
                  " assert.deepStrictEqual all call the getter and are exact)");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
}

/* ONE own entry, resolved for an ENUMERATION surface. Three outcomes,
 * and a caller that collapses two of them is a wrong answer waiting:
 *
 *   +1 value, *skip = false     an ordinary member (retained), or an
 *                               enumerable accessor whose getter has
 *                               just RUN — with `this` bound to `recv`,
 *                               once per read and never cached, which is
 *                               what JS promises and what a snapshot
 *                               would break
 *   NULL, *skip = true          a TOMBSTONE: the entry holds a position
 *                               for a property that is not currently
 *                               enumerable, so it is not an own
 *                               enumerable key and the surface steps
 *                               over it
 *   NULL, *skip = false         the getter threw; the exception is
 *                               pending and the surface unwinds
 *
 * `e` must be an entry of `recv`. Borrowed in, +1 out. */
ScrDyn *scr_dyn_obj_entry_read(ScrDyn *recv, const ScrDynEntry *e, bool *skip) {
  *skip = false;
  if (e->value != scr_dyn_acc_slot()) return scr_dyn_retain(e->value);
  ScrDyn *ent = scr_dyn_ext(recv)->hidden != NULL
                    ? scr_dyn_obj_get(scr_dyn_ext(recv)->hidden, e->key, e->key_len)
                    : NULL;
  if (ent == NULL || ent->kind != SCR_DYN_ARR || !scr_hid_enumerable(ent)) {
    /* A tombstone, or — the case that cannot happen but must not answer
     * `undefined` if it does — a slot whose descriptor is gone. */
    *skip = true;
    return NULL;
  }
  if (scr_hid_lazy(ent) && !scr_hid_is_data(ent)) {
    if (scr_dyn_lazy_force(recv, e->key, e->key_len)) {
      /* the entry now holds the value (the table may have been reallocated by the thunk's own work: look it up again) */
      ScrDyn *v = scr_dyn_obj_get(recv, e->key, e->key_len);
      if (v != NULL) return scr_dyn_retain(v);
    } else {
      return NULL; /* the thunk's own exception is pending */
    }
  }
  ScrDyn *getter = scr_hid_getter(ent);
  /* A set-only accessor READS as undefined in JS. It is still an own
   * enumerable key, so it is NOT skipped: Object.keys lists it and
   * JSON.stringify drops it for being undefined, both of which Node
   * does. */
  if (getter->kind != SCR_DYN_FUNC) return scr_dyn_retain(scr_dyn_undefined());
  scr_dyn_this_push_dyn(recv);
  ScrDyn *r = scr_dyn_call(getter, NULL, 0, "getter");
  scr_dyn_this_pop();
  return r; /* +1, or NULL with the getter's own exception pending */
}

/* The same question WITHOUT running anything: is this entry an own
 * enumerable KEY? Object.keys and `for…in` ask only this — Node lists
 * an accessor's name without calling its getter, and calling one here
 * would be an observable side effect JS does not have. */
bool scr_dyn_obj_entry_listed(const ScrDyn *recv, const ScrDynEntry *e) {
  if (e->value != scr_dyn_acc_slot()) return true;
  if (scr_dyn_ext(recv)->hidden == NULL) return false;
  const ScrDyn *ent = scr_dyn_obj_get(scr_dyn_ext(recv)->hidden, e->key, e->key_len);
  return ent != NULL && ent->kind == SCR_DYN_ARR && scr_hid_enumerable(ent);
}

/* How many own ENUMERABLE string keys the object has — `entries` length
 * MINUS its tombstones. Anything that compares two objects by key count
 * has to ask this rather than read `len`, or an object that once had an
 * enumerable getter compares unequal to one that never did. Costs a scan
 * only for an object that has a hidden table at all. */
size_t scr_dyn_obj_enum_key_count(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJ) return 0;
  if (scr_dyn_ext(d)->hidden == NULL) return d->v.obj.len; /* no slots are possible */
  size_t n = 0;
  for (size_t i = 0; i < d->v.obj.len; i++) {
    if (scr_dyn_obj_entry_listed(d, &d->v.obj.entries[i])) n++;
  }
  return n;
}

/* The own ENUMERABLE property named `key`, READ — the getter runs for an
 * accessor. NULL when there is no such own enumerable property (a
 * tombstone, a non-enumerable one, or nothing), and NULL with a pending
 * exception when the getter threw; a caller that has to tell those apart
 * asks scr_exc_pending. +1 on success. Deliberately own-only and
 * enumerable-only: it is the other half of an own-key WALK, not a
 * [[Get]] (scr_dyn_obj_key_get is that, and it walks the chain). */
ScrDyn *scr_dyn_obj_own_enum_read(ScrDyn *recv, const char *key, size_t key_len) {
  if (recv == NULL || recv->kind != SCR_DYN_OBJ) return NULL;
  for (size_t i = 0; i < recv->v.obj.len; i++) {
    const ScrDynEntry *e = &recv->v.obj.entries[i];
    if (e->key_len != key_len || memcmp(e->key, key, key_len) != 0) continue;
    bool skip = false;
    ScrDyn *v = scr_dyn_obj_entry_read(recv, e, &skip);
    return v; /* NULL for a tombstone, or with the getter's throw pending */
  }
  return NULL;
}

/* One property lookup over the receiver and its [[Prototype]] chain,
 * shared by [[Get]], [[Set]], [[Delete]] and `in` so they can never
 * disagree about where a property lives. At any ONE level a key is in
 * `entries` or in `hidden` and never both — every definer drops the
 * entry of the other kind it replaces, and scr_dyn_key_set updates a
 * hidden data slot in place instead of writing a shadowing member — so
 * the per-level order below is a fast path, not a tie-break.
 *
 * `*out` is BORROWED: the enumerable member, or the hidden entry's
 * four-element ARR. `*holder`, when asked for, is the object the
 * property was found ON — [[Set]] needs it, because JS treats an
 * INHERITED writable data property differently from an own one (the
 * write creates a fresh ordinary own property instead of updating). */
/* The out-of-line, cold half of the lazy-member force in scr_dyn_obj_resolve: keeping it out of the resolver keeps the resolver as small as it was
 * before lazy members, so the compiler still inlines it into the hot readers. True: the member is forced, look again. False: the thunk failed. */
static __attribute__((noinline, cold)) bool scr_dyn_resolve_force(ScrDyn *o, const char *key, size_t key_len) {
  if (scr_dyn_lazy_force(o, key, key_len)) return true;
  scr_exc_clear();
  return false;
}
static inline __attribute__((always_inline)) ScrPropKind scr_dyn_obj_resolve(const ScrDyn *d, const char *key, size_t key_len,
                                       ScrDyn **out, const ScrDyn **holder) {
  const ScrDyn *o = d;
  for (size_t steps = 0; o != NULL && steps <= SCR_PROTO_MAX_DEPTH; steps++) {
    if (o->kind != SCR_DYN_OBJ) break;
    bool forced = false;
  again:;
    ScrDyn *m = scr_dyn_obj_get(o, key, key_len);
    if (m != NULL) {
      *out = m;
      if (holder != NULL) *holder = o;
      return SCR_PROP_DATA;
    }
    if (scr_dyn_ext(o)->hidden != NULL) {
      ScrDyn *ent = scr_dyn_obj_get(scr_dyn_ext(o)->hidden, key, key_len);
      /* A LAZY member is forced here, so [[Get]], [[Set]], [[Delete]] and `in` all meet an ordinary data property. A thunk that cannot be run to the end
       * (stack exhaustion) leaves the row an ordinary accessor whose getter is that thunk: the caller's own getter call then raises the same error. */
      if (__builtin_expect(ent != NULL && !forced && ent->kind == SCR_DYN_ARR && ent->v.arr.len >= 8 && scr_hid_lazy(ent) && !scr_hid_is_data(ent), 0)) {
        forced = true;
        if (scr_dyn_resolve_force((ScrDyn *)o, key, key_len)) goto again;
        ent = scr_dyn_obj_get(scr_dyn_ext(o)->hidden, key, key_len);
      }
      if (ent != NULL) {
        *out = ent;
        if (holder != NULL) *holder = o;
        return scr_hid_is_data(ent) ? SCR_PROP_HIDDEN_DATA : SCR_PROP_ACCESSOR;
      }
    }
    o = scr_dyn_ext(o)->proto;
  }
  *out = NULL;
  if (holder != NULL) *holder = NULL;
  return SCR_PROP_ABSENT;
}

/* JS's [[Get]] on an OBJ receiver, whole: own member, own accessor, the
 * prototype chain, then the `constructor` fence. ALWAYS +1 on success;
 * NULL only with a pending exception (a throwing getter, or the fence).
 *
 * BOTH backends' keyed-read walkers call exactly this rather than
 * reimplementing the walk, so neither can answer a property the other
 * cannot — the split estado-protochain.md §2e found the hard way. */
/* The whole read, for every receiver the fast path of scr_dyn_obj_key_get (below) does not answer. */
/* Export objects of CommonJS modules that are still loading inside a require cycle. Node gives each a prototype that
 * warns when a property it lacks is read; here only the miss path of a read looks, and only while one is open. */
static const ScrDyn **scr_cyc_loading = NULL;
static size_t scr_cyc_loading_n = 0, scr_cyc_loading_cap = 0;

void scr_dyn_cycle_loading(ScrDyn *exports) {
  if (scr_cyc_loading_n == scr_cyc_loading_cap) {
    scr_cyc_loading_cap = scr_cyc_loading_cap != 0 ? scr_cyc_loading_cap * 2 : 8;
    scr_cyc_loading = realloc(scr_cyc_loading, scr_cyc_loading_cap * sizeof *scr_cyc_loading);
    if (scr_cyc_loading == NULL) scr_json_oom();
  }
  scr_cyc_loading[scr_cyc_loading_n++] = exports;
}

void scr_dyn_cycle_loaded(ScrDyn *exports) {
  for (size_t i = scr_cyc_loading_n; i-- > 0;) {
    if (scr_cyc_loading[i] != exports) continue;
    scr_cyc_loading[i] = scr_cyc_loading[--scr_cyc_loading_n];
    break;
  }
  if (scr_cyc_loading_n != 0) return;
  free(scr_cyc_loading);
  scr_cyc_loading = NULL;
  scr_cyc_loading_cap = 0;
}

/* Filled by the process unit's scr_proc_cycle_loading. A library build has no process to warn (and no process unit): the
 * mark is kept, the hook stays empty and a miss reads undefined with nothing printed. */
void (*scr_dyn_cycle_warn_hook)(const char *name, const char *msg, size_t len);

static __attribute__((noinline)) void scr_dyn_cycle_miss(const ScrDyn *recv, const char *key, size_t key_len) {
  static const char *const inherited[] = {"__esModule", "__proto__", "__defineGetter__", "__defineSetter__",
                                          "__lookupGetter__", "__lookupSetter__", "constructor", "hasOwnProperty",
                                          "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "toString", "valueOf"};
  size_t i = 0;
  while (i < scr_cyc_loading_n && scr_cyc_loading[i] != recv) i++;
  if (scr_dyn_cycle_warn_hook == NULL || i == scr_cyc_loading_n || scr_dyn_obj_has_own_prop(recv, key, key_len)) return;
  for (size_t k = 0; k < sizeof inherited / sizeof *inherited; k++) {
    if (strlen(inherited[k]) == key_len && memcmp(inherited[k], key, key_len) == 0) return;
  }
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Accessing non-existent property '");
  scr_jb_write(&b, key, key_len);
  scr_jb_puts(&b, "' of module exports inside circular dependency");
  ScrStr *text = scr_jb_finish(&b);
  scr_dyn_cycle_warn_hook("Warning", text->data, text->len);
  scr_str_release(text);
}

static __attribute__((noinline)) ScrDyn *scr_dyn_obj_key_get_full(ScrDyn *recv, const char *key, size_t key_len) {
  if (__builtin_expect(scr_cyc_loading_n != 0, 0)) scr_dyn_cycle_miss(recv, key, key_len);
  /* The two special-surface probes below (an intrinsic prototype or primitive wrapper in scr_dyn_proto.c, a StringDecoder here) both answer
   * nothing for an ordinary OBJECT with no ext, or an ext with neither slots nor cname (a large table's member index lives there): a wrapper keeps
   * its primitive in ext->slots, a decoder its name in ext->cname, and an intrinsic prototype is the immortal (rc == SIZE_MAX) sentinel. Such an
   * object -- nearly every dyn object a program reads -- goes straight
   * to the resolver instead of paying an indirect call, a slot lookup and a name test to learn that. -DSCR_OBJ_NOIDX keeps the probes. */
#ifndef SCR_OBJ_NOIDX
  const bool plain0 = recv->kind == SCR_DYN_OBJ && recv->rc != SIZE_MAX &&
                     (recv->v.obj.ext == NULL || (recv->v.obj.ext->slots == NULL && recv->v.obj.ext->cname == NULL));
#ifdef SCR_OBJ_PLANT_BUG
  /* the planted defect: every non-immortal OBJECT is "plain", so a wrapper's primitive surface and a StringDecoder's are never probed */
  const bool plain = SCR_OBJ_PLANT_BUG == 6 ? (recv->kind == SCR_DYN_OBJ && recv->rc != SIZE_MAX) : plain0;
#else
  const bool plain = plain0;
#endif
#else
  const bool plain = false;
#endif
  if (!plain && scr_dyn_proto_ops != NULL) {
    /* An intrinsic prototype's builtin member, or a primitive wrapper's own surface (scr_dyn_proto.c). */
    ScrDyn *pr = scr_dyn_proto_ops->key_get(recv, key, key_len);
    if (pr != NULL) return pr;
  }
  if (!plain && scr_dyn_obj_is_strdec(recv) && (strcmp(key, "lastNeed") == 0 || strcmp(key, "lastTotal") == 0 ||
                                                strcmp(key, "lastChar") == 0))
    return scr_strdec_obj_last(recv, key);
  ScrDyn *found = NULL;
  ScrPropKind k = scr_dyn_obj_resolve(recv, key, key_len, &found, NULL);
  if (k == SCR_PROP_DATA) return scr_dyn_retain(found);
  /* A non-enumerable DATA property reads exactly like an enumerable one
   * — `enumerable` is about ENUMERATION, never about [[Get]]. */
  if (k == SCR_PROP_HIDDEN_DATA) return scr_dyn_retain(scr_hid_value(found));
  if (k == SCR_PROP_ACCESSOR) {
    /* A set-only accessor READS as undefined in JS — absence of a getter
     * is not an error, and answering one here would be a wrong throw. */
    ScrDyn *getter = scr_hid_getter(found);
    if (getter->kind != SCR_DYN_FUNC) return scr_dyn_retain(scr_dyn_undefined());
    scr_dyn_this_push_dyn(recv);
    ScrDyn *r = scr_dyn_call(getter, NULL, 0, "getter");
    scr_dyn_this_pop();
    return r; /* +1, or NULL with the getter's own exception pending */
  }
  /* `e.stack` of an error ENCODING: the stack is an own property of every
   * real error and the encoding stores none, so the read asks the error the
   * identity cache holds for this value (the memoised header, the same
   * answer the static `e.stack` gives). An alien error-shaped object the
   * cache never saw has no stack, as in Node. */
  if (key_len == 5 && memcmp(key, "stack", 5) == 0 && scr_dyn_is_error_encoding(recv)) {
    ScrError *ce = scr_errdyn_err_of(recv); /* +1 or NULL */
    if (ce != NULL) {
      ScrStr *s = scr_error_stack(ce);
      ScrDyn *r = scr_dyn_new_str(s);
      scr_str_release(s);
      scr_error_release(ce);
      return r;
    }
  }
  if (key_len == 11 && memcmp(key, "constructor", 11) == 0) {
    /* A primitive wrapper with no prototype link of its own inherits String / Number / Boolean.prototype, whose `constructor` is that builtin
     * (the read missed the wrapper's own members above). A wrapper of a subclass (a prototype link) keeps the chain's answer below. */
#ifdef SCR_OBJ_PLANT_BUG
    if (SCR_OBJ_PLANT_BUG != 8) /* the planted defect (8): a wrapper's constructor takes the old fence again */
#endif
    if (scr_builtin_ctor_provider != NULL && scr_dyn_ext(recv)->proto == NULL) {
      const ScrDyn *wp = scr_dyn_wrapper_prim(recv);
      if (wp != NULL && (wp->kind == SCR_DYN_STR || wp->kind == SCR_DYN_NUM || wp->kind == SCR_DYN_BOOL))
        return scr_builtin_ctor_provider(wp->kind == SCR_DYN_STR ? 3.0 : wp->kind == SCR_DYN_NUM ? 4.0 : 5.0);
    }
    /* %Error.prototype% first: it is REACHED from the receiver (or IS
     * it), and its reason is its own — there is no `Error` function
     * value in a static build for the back-link to name, where the
     * function-prototype case has one and refuses the cycle. Both are
     * loud; neither is a silent undefined. */
    /* A class's OWN minted prototype answers its own constructor even when its chain reaches Error.prototype. */
    if (scr_dyn_is_minted_proto(recv) && scr_dyn_minted_proto_has_ctor(recv)) {
      ScrDyn *own = scr_dyn_proto_chain_ctor(recv);
      if (own != NULL) return own;
    }
    if (scr_dyn_error_proto_in_chain(recv)) {
      /* An error ENCODING the identity cache knows is a real runtime error:
       * its constructor is its builtin kind's class value. Error.prototype
       * itself (and an alien error-shaped object) has no such back-link. */
      ScrError *ce = scr_errdyn_err_of(recv); /* +1 or NULL */
      if (ce != NULL) {
        const int k = scr_error_kind_of(ce);
        scr_error_release(ce);
        ScrDyn *cb = scr_dyn_error_class_box(k);
        if (cb != NULL) return cb;
      } else {
        /* Not an encoding the cache knows: an error PROTOTYPE (a kind's, or
         * %Error.prototype%'s own chain) or an alien object linked to one.
         * Node answers the constructor the chain links to (no own
         * `constructor` was found above, so the chain answers it). */
        ScrDyn *cb = scr_dyn_error_ctor_by_chain(recv);
        if (cb != NULL) return cb;
      }
      scr_dyn_error_ctor_fence();
      return NULL;
    }
    /* The one member Node's implicit prototype has and this one does not
     * STORE (the stored back-link would be an uncollectable cycle): the
     * registry answers it from a borrowed closure pointer instead, and
     * mints the box on the spot. */
    ScrDyn *ctor = scr_dyn_proto_chain_ctor(recv);
    if (ctor != NULL) return ctor;
    /* Reached only when the minting closure is already gone: loud, never
     * a silent undefined. */
    if (scr_dyn_proto_chain_is_fn_pub(recv)) {
      scr_dyn_proto_ctor_fence();
      return NULL;
    }
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The read a program makes most: an own data member of an ordinary object. It answers here, with no frame for the cold arms of the full read.
 * "Ordinary" is every object the two special-surface probes of the full read answer nothing for: not an intrinsic prototype (immortal), no slot (a
 * primitive wrapper keeps its primitive in one) and not a StringDecoder (its class name). A named class instance is ordinary. Everything else, and
 * every miss, takes the full read from the start. */
ScrDyn *scr_dyn_obj_key_get(ScrDyn *recv, const char *key, size_t key_len) {
  if (__builtin_expect(recv->kind == SCR_DYN_OBJ && recv->rc != SIZE_MAX, 1)) {
    const ScrDynObjExt *ext = recv->v.obj.ext;
    if (ext == NULL || (ext->slots == NULL && (ext->cname == NULL || ext->cname[0] != 'S' || strcmp(ext->cname, "StringDecoder") != 0))) {
      ScrDyn *v = scr_dyn_obj_get_own(recv, key, key_len);
      if (v != NULL) return scr_dyn_retain(v);
    }
  }
  return scr_dyn_obj_key_get_full(recv, key, key_len);
}

/* The ACCESSOR half of JS's [[Get]] on an OBJ receiver, and only that
 * half.  scr_dyn_obj_data_get answers own/inherited DATA and stops there
 * on purpose (it is borrow-only, and a getter needs +1 and an exception
 * path); this is the other half, so the dynCheck record BUILDER -- which
 * does hold both -- can ask for it on the MISS path and stop refusing a
 * field JavaScript answers.  A required field provided by a getter read
 * as absent and threw `expected string at $.a, got undefined` where Node
 * answers the getter's value; an OPTIONAL one built the undefined arm,
 * silently.
 *
 * +1 on success; NULL and NOTHING pending when the chain holds no
 * accessor for the key (a genuine absence, which is what the caller then
 * reports); NULL with the getter's exception pending when it threw.
 * Deliberately NOT the whole [[Get]]: the DATA half already ran, and
 * asking for it again would double an observable read. */
ScrDyn *scr_dyn_obj_accessor_get(const ScrDyn *d, const char *key, size_t key_len) {
  if (d == NULL || d->kind != SCR_DYN_OBJ) return NULL;
  ScrDyn *found = NULL;
  if (scr_dyn_obj_resolve(d, key, key_len, &found, NULL) != SCR_PROP_ACCESSOR) return NULL;
  /* A set-only accessor READS as undefined in JS -- the absence of a
   * getter is not an error, and it is not an absence of the property. */
  ScrDyn *getter = scr_hid_getter(found);
  if (getter->kind != SCR_DYN_FUNC) return scr_dyn_retain(scr_dyn_undefined());
  scr_dyn_this_push_dyn(d);
  ScrDyn *r = scr_dyn_call(getter, NULL, 0, "getter");
  scr_dyn_this_pop();
  return r; /* +1, or NULL with the getter's own exception pending */
}

/* `key in obj` over an OBJ receiver: own member, own hidden property,
 * then the chain — a non-enumerable property IS a property, so `in` sees
 * it even though Object.keys does not. Never throws (no getter runs). */
/* The expando object a handle carries (borrowed), or NULL: a Date's own data members (scr_date_dyn.c). */
static ScrDyn *scr_handle_own_props(const ScrDyn *d) {
  if (d->kind != SCR_DYN_HANDLE) return NULL;
  const ScrDynHandleOps *hops = scr_dyn_handle_ops_of(d);
  return hops->own_props != NULL ? hops->own_props(d->v.handle.ptr) : NULL;
}

bool scr_dyn_handle_has_expando(const ScrDyn *d, const char *key, size_t key_len) {
  const ScrDyn *own = scr_handle_own_props(d);
  return own != NULL && scr_dyn_obj_has_own_prop(own, key, key_len);
}

/* A native handle's inherited members (a Stats box's prototype accessors and
 * predicates) for `in` and the for-in presence guard: set by the handle unit. */
bool (*scr_handle_inherited_has_hook)(const ScrDyn *v, const char *key, size_t key_len) = NULL;

/* ── socket and stream methods read as values ──────────────────────────
 * `s.cork && s.cork()`, `socket.once('finish', socket.destroy)`: Node answers the prototype's function, one per
 * method, and takes the receiver from `this` at the call. A call written as `s.cork()` never comes here. */
static const char *const scr_dynm_names[] = {
    "on", "once", "removeListener", "removeAllListeners", "prependListener", "prependOnceListener", "emit",
    "listenerCount", "listeners", "rawListeners", "eventNames", "setMaxListeners", "getMaxListeners", "write", "end",
    "destroy", "destroySoon", "pause", "resume", "isPaused", "read", "push", "unshift", "setEncoding", "pipe", "unpipe", "cork",
    "uncork", "setDefaultEncoding", "setNoDelay", "setKeepAlive", "setTimeout", "ref", "unref", "connect", "address",
    "resetAndDestroy", "getPeerCertificate", "isSessionReused", "getSession", "flush", "close", "reset", "params",
    "next", "entries", "keys", "values"};
#define SCR_DYNM_N (sizeof scr_dynm_names / sizeof *scr_dynm_names)
static struct {
  ScrClosure clo;
  const char *name;
} scr_dynm_fns[SCR_DYNM_N];

static ScrDyn *scr_dynm_thunk(ScrClosure *c, ScrDyn *const *args, size_t argc) {
  const char *name = ((const __typeof__(scr_dynm_fns[0]) *)c)->name;
  ScrDyn *recv = scr_dyn_this_get(); /* +1 */
  ScrDyn *r = NULL;
  bool handled = false;
  if (recv->kind == SCR_DYN_HANDLE && scr_dyn_handle_ops_of(recv)->builtin != NULL) {
    r = scr_dyn_handle_ops_of(recv)->builtin(recv->v.handle.ptr, recv, name, args, argc, name);
    handled = true;
  } else if (recv->kind == SCR_DYN_OBJINST && scr_dyn_stream_hooks != NULL && scr_dyn_objinst_emitter(recv) != NULL) {
    r = scr_dyn_stream_hooks->builtin(scr_dyn_objinst_emitter(recv), recv, name, args, argc, &handled);
  }
  if (!handled) {
    char msg[128];
    int n = snprintf(msg, sizeof msg, "%s called on an incompatible receiver", name);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  }
  scr_dyn_release(recv);
  return r;
}

ScrDyn *scr_dyn_method_value(const char *name) {
  if (strcmp(name, "addListener") == 0) name = "on"; /* Node: one function under both names */
  if (strcmp(name, "off") == 0) name = "removeListener";
  for (size_t i = 0; i < SCR_DYNM_N; i++) {
    if (strcmp(name, scr_dynm_names[i]) != 0) continue;
    if (scr_dynm_fns[i].name == NULL) {
      scr_closure_init_static(&scr_dynm_fns[i].clo, (void *)scr_dynm_thunk);
      scr_dynm_fns[i].name = scr_dynm_names[i];
    }
    return scr_dyn_new_func(&scr_dynm_fns[i].clo, scr_dynm_thunk, 0, "()", scr_dynm_names[i]);
  }
  return NULL;
}

typedef struct {
  size_t rc;
  void *owner;
  void (*release)(void *);
  ScrDyn *(*read)(void *, bool, const char *);
  bool writable;
} ScrStateView;

static void *scr_stateview_retain(void *p) {
  ((ScrStateView *)p)->rc++;
  return p;
}
static void scr_stateview_release(void *p) {
  ScrStateView *v = (ScrStateView *)p;
  if (--v->rc == 0) {
    v->release(v->owner);
    free(v);
  }
}
static ScrDyn *scr_stateview_get(void *p, const char *key, size_t len) {
  ScrStateView *v = (ScrStateView *)p;
  (void)len;
  ScrDyn *r = v->read(v->owner, v->writable, key);
  if (r == NULL && !scr_exc_pending()) {
    char msg[160];
    int n = snprintf(msg, sizeof msg, "reading '%.60s' of %s on a dynamic value is not supported yet", key,
                     v->writable ? "_writableState" : "_readableState");
    scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
  }
  return r;
}
static ScrDyn *scr_stateview_invoke(void *p, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                                    const char *what) {
  (void)p; (void)self; (void)method; (void)args; (void)argc;
  char msg[160];
  int n = snprintf(msg, sizeof msg, "calling %s on a stream's state object is not supported yet", what);
  scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
  return NULL;
}
static bool scr_stateview_set(void *p, const char *key, size_t len, const ScrDyn *value) {
  (void)p; (void)key; (void)len; (void)value;
  return false;
}
static const ScrDynHandleOps scr_stateview_ops = {
    .cls = "Object", .retain = &scr_stateview_retain, .release = &scr_stateview_release, .invoke = &scr_stateview_invoke, .get = &scr_stateview_get, .set = &scr_stateview_set,
    .pipe_from = NULL, .own_props = NULL, .sym_bag = NULL, .builtin = NULL, .has = NULL,
};

ScrDyn *scr_dyn_state_view(void *owner, void (*release)(void *), ScrDyn *(*read)(void *, bool, const char *), bool writable) {
  ScrStateView *v = calloc(1, sizeof *v);
  if (!v) scr_trap("scriptc: out of memory\n");
  v->owner = owner;
  v->release = release;
  v->read = read;
  v->writable = writable;
  scr_dyn_handle_install(SCR_DYNH_STATEVIEW, &scr_stateview_ops);
  ScrDyn *d = scr_dyn_new_handle(v, SCR_DYNH_STATEVIEW); /* retains */
  return d;
}

/* `key in v` for the members of a native socket or a runtime stream. */
bool scr_dyn_native_has(const ScrDyn *d, const char *key, size_t key_len) {
  if (d->kind == SCR_DYN_HANDLE) {
    const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
    return ops->has != NULL && ops->has(d->v.handle.ptr, key, key_len);
  }
  if (d->kind == SCR_DYN_OBJINST && scr_dyn_stream_hooks != NULL) {
    ScrEmitter *em = scr_dyn_objinst_emitter(d);
    return em != NULL && scr_dyn_stream_hooks->has(em, key, key_len);
  }
  return false;
}

bool scr_dyn_obj_key_present(const ScrDyn *d, const char *key, size_t key_len) {
  ScrDyn *own = scr_handle_own_props(d);
  if (own != NULL && scr_dyn_obj_has_own_prop(own, key, key_len)) return true;
  if (d->kind == SCR_DYN_HANDLE && scr_handle_inherited_has_hook != NULL &&
      scr_handle_inherited_has_hook(d, key, key_len)) {
    return true;
  }
  ScrDyn *found = NULL;
  if (scr_dyn_obj_resolve(d, key, key_len, &found, NULL) != SCR_PROP_ABSENT) return true;
  /* %Error.prototype% HAS a `constructor` in Node, and the fact that
   * this tier cannot produce its VALUE (scr_dyn_error_ctor_fence) is no
   * reason to claim the property does not exist: `in` asks about
   * existence, and answering false would be a silent wrong answer where
   * the read is a loud refusal. A function's minted prototype has one
   * too — computed rather than stored, but `in` asks about existence and
   * the read now answers. Own-or-inherited, like the rest of the walk. */
  if (key_len != 11 || memcmp(key, "constructor", 11) != 0) return false;
  if (scr_dyn_error_proto_in_chain(d)) return true;
  if (d->kind != SCR_DYN_OBJ) return false;
  if (scr_dyn_is_minted_proto(d)) return true;
  const ScrDyn *p = scr_dyn_ext(d)->proto;
  for (size_t steps = 0; p != NULL && steps < SCR_PROTO_MAX_DEPTH; steps++) {
    if (p->kind != SCR_DYN_OBJ) return false;
    if (scr_dyn_is_minted_proto(p)) return true;
    p = scr_dyn_ext(p)->proto;
  }
  return false;
}

/* OWN presence, hidden table included — Object.hasOwn's question. Node
 * answers TRUE for an own non-enumerable property (that is the whole
 * difference between hasOwn and Object.keys), so this must too. */
bool scr_dyn_obj_has_own_prop(const ScrDyn *d, const char *key, size_t key_len) {
  if (d->kind == SCR_DYN_HANDLE) {
    const ScrDyn *own = scr_handle_own_props(d);
    return own != NULL && scr_dyn_obj_has_own_prop(own, key, key_len);
  }
  if (d->kind != SCR_DYN_OBJ) return false;
  if (scr_dyn_obj_get(d, key, key_len) != NULL) return true;
  if (scr_dyn_ext(d)->hidden != NULL && scr_dyn_obj_get(scr_dyn_ext(d)->hidden, key, key_len) != NULL) {
    return true;
  }
  /* `constructor` is an OWN property of %Error.prototype% in Node — of
   * that object and of no descendant — and of a function's minted
   * prototype OBJECT, again of that object and of no instance below it.
   * The Error one's value is a loud refusal and the function one's is
   * computed; both EXIST (scr_dyn_obj_key_present's note). */
  return key_len == 11 && memcmp(key, "constructor", 11) == 0 &&
         (d == scr_error_proto || scr_dyn_minted_proto_has_ctor(d));
}

/* A hidden property in the LEAD (scr_hid_lead): its creation position is known, before every member. */
static bool scr_dyn_own_names_lead(const ScrDynEntry *e) {
  return e->value != NULL && e->value->kind == SCR_DYN_ARR && scr_hid_lead(e->value);
}

/* The one hidden property whose CREATION POSITION this walk does know:
 * a minted prototype is BORN carrying `constructor`, before any member a
 * program can add, so it is own-key index 0 and every enumerable member
 * follows in insertion order. Both halves of the fence's argument fail
 * for it — the name is not missing (scr_dyn_own_names_ctor puts it back)
 * and its order is not unrecorded — so it is not a reason to refuse.
 * Every OTHER hidden property still is. */
static bool scr_dyn_own_names_skip(const ScrDyn *d, const char *key, size_t key_len) {
  if (key_len == 11 && memcmp(key, "constructor", 11) == 0 &&
      scr_dyn_minted_proto_has_ctor(d)) {
    return true;
  }
  /* An ENUMERABLE ACCESSOR is the second property both halves of the
   * fence's argument fail for, and for the same two reasons: the name is
   * not missing — the keys walk finds its SLOT in the member table and
   * lists it — and its order is not unrecorded, because the slot is
   * exactly the record. It is not a reason to refuse.
   *
   * A TOMBSTONE still is. Its position is known but it is not an own
   * enumerable key, so the keys walk skips it and the list this fence
   * guards would be short by it. Loud, as before. */
  if (!scr_dyn_obj_entry_is_slot(d, key, key_len)) return false;
  const ScrDyn *ent = scr_dyn_ext(d)->hidden != NULL
                          ? scr_dyn_obj_get(scr_dyn_ext(d)->hidden, key, key_len)
                          : NULL;
  return ent != NULL && ent->kind == SCR_DYN_ARR && scr_hid_enumerable(ent);
}

/* `Object.getOwnPropertyNames`'s other half: put back the own name the
 * keys walk cannot see because it is not stored as a member at all. A
 * minted prototype's `constructor` is an OWN property in Node
 * (Object.hasOwn already says so) and the FIRST one in creation order,
 * so it goes at index 0 of the list the keys walk produced. Borrowed
 * both ways; a no-op for every other receiver. */
static ScrDyn *scr_dyn_objwalk_key(const char *key, size_t key_len);
void scr_dyn_own_names_ctor(ScrDyn *names, const ScrDyn *o) {
  if (names == NULL || names->kind != SCR_DYN_ARR) return;
  if (!scr_dyn_minted_proto_has_ctor(o)) {
    /* The non-enumerable properties created before any member (a module's `__esModule` stamp is the usual one) come first,
     * in creation order = the hidden table's order; the keys walk produced everything after them. */
    if (o == NULL || o->kind != SCR_DYN_OBJ || scr_dyn_ext(o)->hidden == NULL) return;
    const ScrDyn *h = scr_dyn_ext(o)->hidden;
    size_t lead = 0;
    while (lead < h->v.obj.len && scr_dyn_own_names_lead(&h->v.obj.entries[lead])) lead++;
    if (lead == 0) return;
    size_t base = names->v.arr.len;
    for (size_t i = 0; i < lead; i++) scr_dyn_arr_push(names, scr_dyn_objwalk_key(h->v.obj.entries[i].key, h->v.obj.entries[i].key_len));
    ScrDyn **items = names->v.arr.items;
    ScrDyn **tmp = (ScrDyn **)malloc(lead * sizeof *tmp);
    if (tmp == NULL) scr_json_oom();
    for (size_t i = 0; i < lead; i++) tmp[i] = items[base + i];
    for (size_t i = base; i > 0; i--) items[i - 1 + lead] = items[i - 1];
    for (size_t i = 0; i < lead; i++) items[i] = tmp[i];
    free(tmp);
    return;
  }
  ScrStr *s = scr_str_new("constructor", 11);
  ScrDyn *v = scr_dyn_new_str(s); /* retains */
  scr_str_release(s);
  scr_dyn_arr_push(names, v); /* ownership moves in; grows the vector */
  /* …then rotate it to the front. The push is what guarantees capacity;
   * own-key order is creation order and this name was created first. */
  for (size_t i = names->v.arr.len - 1; i > 0; i--) {
    names->v.arr.items[i] = names->v.arr.items[i - 1];
  }
  names->v.arr.items[0] = v;
  /* A CLASS's prototype (hidden own methods, no enumerable member at all): creation order is then unambiguous, the hidden
   * table's insertion order, right after `constructor`. */
  if (o->kind == SCR_DYN_OBJ && o->v.obj.len == 0 && scr_dyn_ext(o)->hidden != NULL) {
    const ScrDyn *h = scr_dyn_ext(o)->hidden;
    for (size_t i = 0; i < h->v.obj.len; i++) {
      /* `constructor` was put at index 0 above: a hidden row of the same name (an assignment kept its attributes) is that property. */
      if (h->v.obj.entries[i].key_len == 11 && memcmp(h->v.obj.entries[i].key, "constructor", 11) == 0) continue;
      scr_dyn_arr_push(names, scr_dyn_objwalk_key(h->v.obj.entries[i].key, h->v.obj.entries[i].key_len));
    }
  }
}

/* `Object.getOwnPropertyNames`'s guard. The emitted own-names walk is
 * `Object.keys` plus `length` for the two kinds that carry it, which is
 * exact for a receiver whose own properties are ALL enumerable — and
 * wrong for one that carries non-enumerable ones, because those are
 * exactly the names the two functions disagree about and exactly what
 * the keys walk cannot see.
 *
 * Membership alone would not be enough to fix it either: JS lists own
 * string keys in PROPERTY CREATION order, and the two tables here record
 * their own insertion orders separately, not a shared one. So a receiver
 * with a hidden property refuses by name rather than answering a list
 * Node disagrees with — the answer would be silently SHORT, which is the
 * shape of a bug that surfaces somewhere else. Every other receiver pays
 * one NULL test.
 *
 * ONE hidden property is exempt, and only because BOTH halves of that
 * argument fail for it: scr_dyn_own_names_skip. */
void scr_dyn_own_names_fence(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJ || scr_dyn_ext(d)->hidden == NULL) return;
  scr_dyn_obj_force_lazy_all(d); /* a lazy member is a data property here, not a creation-order-less accessor */
  if (scr_dyn_ext(d)->hidden == NULL) return;
  if (d->v.obj.len == 0 && scr_dyn_minted_proto_has_ctor(d)) return; /* a class prototype: scr_dyn_own_names_ctor lists it */
  if (scr_dyn_ext(d)->hidden->v.obj.len == 0) return;
  size_t refusing = 0;
  for (size_t i = 0; i < scr_dyn_ext(d)->hidden->v.obj.len; i++) {
    const ScrDynEntry *e = &scr_dyn_ext(d)->hidden->v.obj.entries[i];
    if (!scr_dyn_own_names_skip(d, e->key, e->key_len) && !scr_dyn_own_names_lead(e)) refusing++;
  }
  if (refusing == 0) return;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Object.getOwnPropertyNames over a dynamic object carrying NON-ENUMERABLE"
                  " own properties is not supported yet (");
  size_t shown = 0;
  for (size_t i = 0; i < scr_dyn_ext(d)->hidden->v.obj.len; i++) {
    const ScrDynEntry *e = &scr_dyn_ext(d)->hidden->v.obj.entries[i];
    if (scr_dyn_own_names_skip(d, e->key, e->key_len) || scr_dyn_own_names_lead(e)) continue;
    if (shown++ > 0) scr_jb_puts(&b, ", ");
    scr_jb_putc(&b, '\'');
    scr_jb_write(&b, e->key, e->key_len);
    scr_jb_putc(&b, '\'');
  }
  scr_jb_puts(&b, " — the walk behind this answers Object.keys plus 'length', so those"
                  " names would be MISSING from the list, and JS orders own keys by"
                  " creation, which the separate table does not record. Object.keys is"
                  " exact; so is a read, a write, `in` and Object.hasOwn)");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
}

/* Drop one OWN data member, preserving the insertion order of the rest
 * (JS own-key order is insertion order, and defineProperty replacing a
 * data property with an accessor must not reshuffle its neighbours). */
static void scr_dyn_obj_unset(ScrDyn *obj, const char *key, size_t key_len) {
  for (size_t i = 0; i < obj->v.obj.len; i++) {
    ScrDynEntry *e = &obj->v.obj.entries[i];
    if (SCR_DYN_KEY_EQ(e, key, key_len)) {
      scr_dyn_obj_idx_drop(obj); /* positions after i shift */
      /* unlink before release: the entry must be out of the table before
       * the value's release can trigger a collection */
      ScrDyn *old = e->value;
      bool old_owned = !e->value_borrowed;
      if (__builtin_expect(SCR_DYN_IS_PROPS_TABLE(obj), 0)) SCR_PROPS_GHOST_SUB(e->plain_prop);
      if (!e->key_static) scr_json_key_free(e->key, e->key_len);
      memmove(&obj->v.obj.entries[i], &obj->v.obj.entries[i + 1],
              (obj->v.obj.len - i - 1) * sizeof *obj->v.obj.entries);
      obj->v.obj.len--;
      /* every hidden property that stood after the removed member now follows one entry fewer (see scr_dyn_obj_put_hidden's position) */
      if (scr_dyn_ext(obj)->hidden != NULL) {
        ScrDyn *hid = scr_dyn_ext_w(obj)->hidden;
        for (size_t hi = 0; hi < hid->v.obj.len; hi++) {
          ScrDyn *hq = hid->v.obj.entries[hi].value;
          if (hq != NULL && hq->kind == SCR_DYN_ARR && hq->v.arr.len >= 7 && hq->v.arr.items[6]->kind == SCR_DYN_NUM && hq->v.arr.items[6]->v.num > (double)i) {
            /* REPLACE the position node, never edit it in place: a small integer is a shared immortal box */
            ScrDyn *np = scr_dyn_new_num(hq->v.arr.items[6]->v.num - 1);
            ScrDyn *old_pos = hq->v.arr.items[6];
            hq->v.arr.items[6] = np;
            scr_dyn_release(old_pos);
          }
        }
      }
#ifdef SCR_WRAP_WATCH
      scr_wrap_epoch++;
#endif
      if (old_owned) scr_dyn_release(old);
      return;
    }
  }
}

/* The one allocator for a hidden entry, so the two families cannot end
 * up with different shapes. `a`/`b` are BORROWED (the entry retains
 * them). Any own ENUMERABLE member of the same name is dropped — a
 * define CONVERTS a property, it does not layer one over the other. */
static void scr_dyn_obj_put_hidden(ScrDyn *recv, const char *key, size_t key_len,
                                   bool is_data, ScrDyn *a, ScrDyn *b, bool configurable,
                                   bool enumerable) {
  if (recv->kind != SCR_DYN_OBJ) return;
#ifdef SCR_DYNCEN_ON
  scr_dyncen_note_korigin(SCR_DYNCEN_KO_HIDDEN);
#endif
  if (scr_dyn_ext(recv)->hidden == NULL) scr_dyn_ext_w(recv)->hidden = scr_dyn_new_obj();
  /* RETAIN BEFORE DROP, and the order is not cosmetic. `a` may BE the
   * member table's current value for this key — that is what a
   * redefinition which names only attributes means, `{ writable: false }`
   * over `o.k = 1`, where ES keeps the value — so unsetting the member
   * first would release the last reference to the very node about to be
   * stored, and the freelist would hand the recycled node straight back
   * as one of the bools below. (Measured: `o.k` answered `true`, the
   * `writable` flag, read out of a node that had been a 1.) Building the
   * entry first makes both halves +1 before anything is given up. */
  ScrDyn *ent = scr_dyn_new_arr();
  scr_dyn_arr_push(ent, scr_dyn_new_bool(is_data));
  scr_dyn_arr_push(ent, scr_dyn_retain(a));
  scr_dyn_arr_push(ent, scr_dyn_retain(b));
  scr_dyn_arr_push(ent, scr_dyn_new_bool(configurable));
  scr_dyn_arr_push(ent, scr_dyn_new_bool(enumerable));
  /* A SLOT already standing for this key keeps its place. ES redefines a
   * property where it is — `Object.keys` does not move a name because
   * its `enumerable` flipped — and the slot IS the recorded position, so
   * dropping and re-adding it would put the key back at the END of the
   * order. Anything else of this name in the member table is a real
   * member, and a define CONVERTS a property rather than layering one
   * over the other, so that one goes. */
  bool slot_held = scr_dyn_obj_entry_is_slot(recv, key, key_len);
  /* The member-table position the property stands at (the count of entries before it): a converted member keeps the place it had, a new
   * property is created at the end. util.inspect's showHidden reads it to interleave the non-enumerable keys with the members in JS's
   * creation order. */
  double hpos = (double)recv->v.obj.len;
  if (!slot_held) {
    for (size_t pi = 0; pi < recv->v.obj.len; pi++) {
      if (SCR_DYN_KEY_EQ(&recv->v.obj.entries[pi], key, key_len)) {
        hpos = (double)pi;
        break;
      }
    }
    scr_dyn_obj_unset(recv, key, key_len);
  }
  {
    /* Is this property in the LEAD (see scr_hid_lead)? A redefinition keeps the position it had. A new one is in the lead
     * when no member-table entry exists (not even a slot) and the hidden property created last was in it too. */
    const ScrDyn *hid = scr_dyn_ext(recv)->hidden;
    const ScrDyn *old = scr_dyn_obj_get(hid, key, key_len);
    bool lead = false;
    if (!enumerable) {
      if (old != NULL) {
        lead = old->kind == SCR_DYN_ARR && scr_hid_lead(old);
      } else if (recv->module_ns && key_len == 10 && memcmp(key, "__esModule", 10) == 0) {
        /* A compiled module's require() snapshot is built from the module's exports AFTER its first statement, the interop
         * stamp, defined this property: it is the first own property by construction. */
        lead = hid->v.obj.len == 0;
      } else if (recv->v.obj.len == 0) {
        lead = hid->v.obj.len == 0 ||
               (hid->v.obj.entries[hid->v.obj.len - 1].value->kind == SCR_DYN_ARR &&
                scr_hid_lead(hid->v.obj.entries[hid->v.obj.len - 1].value));
      }
    }
    scr_dyn_arr_push(ent, scr_dyn_new_bool(lead));
    /* a redefinition of a hidden property keeps the position it had */
    if (old != NULL && old->kind == SCR_DYN_ARR && old->v.arr.len >= 7 && old->v.arr.items[6]->kind == SCR_DYN_NUM) hpos = old->v.arr.items[6]->v.num;
    scr_dyn_arr_push(ent, scr_dyn_new_num(hpos));
  }
  scr_dyn_obj_set(scr_dyn_ext(recv)->hidden, key, key_len, ent); /* ownership moves in */
  /* …and CLAIM a position for a property that is enumerable and has none
   * yet. The claim is made at the end of the member table, which is
   * where a property created now belongs. A slot is never withdrawn when
   * `enumerable` goes false: it becomes a tombstone, so a later
   * redefinition back to true restores the key to the position it had
   * rather than to a new one. */
  if (enumerable && !slot_held) {
    scr_dyn_obj_set(recv, key, key_len, scr_dyn_retain(scr_dyn_acc_slot()));
  }
}

/* Install `key` as an accessor property of `recv`. Both halves are
 * BORROWED; either may be the undefined singleton for a one-sided
 * accessor. `configurable` rides in the entry so a second define can
 * answer JS's "Cannot redefine property" instead of silently replacing a
 * sealed getter. */
void scr_dyn_obj_define_accessor(ScrDyn *recv, const char *key, size_t key_len,
                                 ScrDyn *getter, ScrDyn *setter, bool configurable,
                                 bool enumerable) {
  scr_dyn_obj_put_hidden(recv, key, key_len, false, getter, setter, configurable, enumerable);
}

/* Install `key` as a NON-ENUMERABLE data property — what
 * `Object.defineProperty(o, k, { value })` means, since defineProperty
 * defaults every flag to false, and what `Object.create(p, descs)`
 * installs for every `{ value }` descriptor in its map. `writable` is
 * real here: [[Set]] refuses a write to a non-writable slot with V8's
 * text rather than quietly accepting one JS rejects. */
void scr_dyn_obj_define_hidden_data(ScrDyn *recv, const char *key, size_t key_len,
                                    ScrDyn *value, bool writable, bool configurable) {
  ScrDyn *w = scr_dyn_new_bool(writable); /* +1 */
  /* Always NON-enumerable: an enumerable data property is an ordinary
   * member and is stored as one, so this family never needs the slot.
   * The element is written anyway so that both families in this table
   * have the same five, which is what lets the scr_hid_* readers stay
   * one set. */
  scr_dyn_obj_put_hidden(recv, key, key_len, true, value, w, configurable, false);
  scr_dyn_release(w);
}

/* ── LAZY MEMBERS ───────────────────────────────────────────────────────
 *
 * `scr_dyn_key_set_lazy(recv, key, thunk)` is `recv[key] = thunk()` with the call DEFERRED to the first operation that needs the value. The compiler proves
 * the call has no effect Node could see, cannot throw, and that every read it makes was already performed (hoisted into the thunk) at this very position
 * (ir/lazy-init.ts), so running it later is unobservable; what remains is the property's own shape, which this keeps exact:
 *
 *   - the property is an ENUMERABLE ACCESSOR (slot in the member table, row in `hidden`, the 8th element of the row marks it lazy) until it is forced;
 *     Object.keys, for-in and the key ORDER never need the value, and see the slot where the key stands (scr_dyn_obj_entry_listed);
 *   - every operation that is not that listing meets an ordinary data property: [[Get]], [[Set]], [[Delete]] and `in` force it in scr_dyn_obj_resolve, a
 *     value read of an entry (scr_dyn_obj_entry_read) forces it, and every surface that asks scr_dyn_obj_has_enum_acc / scr_dyn_obj_acc_fence /
 *     scr_dyn_own_names_fence, getOwnPropertyDescriptor(s), defineProperty and defineProperties force them ALL first;
 *   - forcing runs the thunk once, writes the value into the member table where the slot stood (so the position is kept) and drops the row.
 *
 * A receiver the lazy form cannot represent exactly (a proxy, a static or minted prototype, a module namespace, a key that already exists anywhere on
 * the chain, a function value's built-in names) just takes the eager path: the thunk runs now and the value is stored by scr_dyn_key_set. */
bool scr_dyn_lazy_force(ScrDyn *o, const char *key, size_t key_len) {
  if (o == NULL || o->kind != SCR_DYN_OBJ || scr_dyn_ext(o)->hidden == NULL) return true;
  ScrDyn *hid = scr_dyn_ext_w(o)->hidden;
  ScrDyn *row = scr_dyn_obj_get(hid, key, key_len);
  if (row == NULL || row->kind != SCR_DYN_ARR || scr_hid_is_data(row) || !scr_hid_lazy(row)) return true;
  ScrDyn *getter = scr_dyn_retain(scr_hid_getter(row));
  scr_dyn_this_push_dyn(o);
  ScrDyn *r = scr_dyn_call(getter, NULL, 0, "getter");
  scr_dyn_this_pop();
  scr_dyn_release(getter);
  if (r == NULL) return false;
  /* the thunk ran compiled code: look everything up again */
  hid = scr_dyn_ext_w(o)->hidden;
  row = hid != NULL ? scr_dyn_obj_get(hid, key, key_len) : NULL;
  if (row == NULL || row->kind != SCR_DYN_ARR || scr_hid_is_data(row) || !scr_hid_lazy(row)) {
    scr_dyn_release(r);
    return true;
  }
  ScrDynEntry *slot = NULL;
  for (size_t i = 0; i < o->v.obj.len; i++) {
    if (SCR_DYN_KEY_EQ(&o->v.obj.entries[i], key, key_len)) {
      slot = &o->v.obj.entries[i];
      break;
    }
  }
  if (slot == NULL || slot->value != scr_dyn_acc_slot()) {
    scr_dyn_release(r);
    return true;
  }
  scr_dyn_obj_unset(hid, key, key_len); /* the row goes (a plain table: no position bookkeeping) */
  ScrDyn *old = slot->value;
  slot->value = r; /* ownership of the +1 moves in */
  scr_dyn_release(old);
  return true;
}

void scr_dyn_obj_force_lazy_all(const ScrDyn *d0) {
  if (d0 == NULL || d0->kind != SCR_DYN_OBJ) return;
  ScrDyn *d = (ScrDyn *)d0;
  for (size_t i = 0; scr_dyn_ext(d)->hidden != NULL && i < scr_dyn_ext(d)->hidden->v.obj.len;) {
    ScrDyn *h = scr_dyn_ext_w(d)->hidden;
    ScrDyn *row = h->v.obj.entries[i].value;
    if (row != NULL && row->kind == SCR_DYN_ARR && !scr_hid_is_data(row) && scr_hid_lazy(row)) {
      /* the key is copied: forcing drops the row that owns it */
      size_t kl = h->v.obj.entries[i].key_len;
      char *kc = (char *)malloc(kl + 1);
      if (kc == NULL) return;
      memcpy(kc, h->v.obj.entries[i].key, kl);
      kc[kl] = 0;
      const bool ok = scr_dyn_lazy_force(d, kc, kl);
      free(kc);
      if (!ok) {
        scr_exc_clear(); /* the row stays an accessor: the surface's own read of it raises the thunk's error */
        i++;
      }
      continue; /* a forced row left the table: the next one stands at the same index */
    }
    i++;
  }
}

/* The lazy members of an object OR of a function value's own-property table, forced; the entry points of the surfaces that expose a property's SHAPE
 * (descriptors, defineProperty, inspect) call these so that what they see is the data property an eager definition would have made. */
void scr_dyn_lazy_force_all_any(ScrDyn *t) {
  if (t == NULL) return;
  if (t->kind == SCR_DYN_OBJ) {
    scr_dyn_obj_force_lazy_all(t);
  } else if (t->kind == SCR_DYN_FUNC && scr_closure_props(scr_dyn_fn_clo(t))) {
    ScrDyn *table = (ScrDyn *)scr_box_get_ref(scr_closure_props(scr_dyn_fn_clo(t))); /* +1 */
    if (table != NULL) {
      scr_dyn_obj_force_lazy_all(table);
      scr_dyn_release(table);
    }
  }
}
void scr_dyn_lazy_force_key_any(ScrDyn *t, const char *key, size_t key_len) {
  if (t == NULL) return;
  if (t->kind == SCR_DYN_OBJ) {
    if (scr_dyn_lazy_force(t, key, key_len) == false) scr_exc_clear();
  } else if (t->kind == SCR_DYN_FUNC && scr_closure_props(scr_dyn_fn_clo(t))) {
    ScrDyn *table = (ScrDyn *)scr_box_get_ref(scr_closure_props(scr_dyn_fn_clo(t))); /* +1 */
    if (table != NULL) {
      if (scr_dyn_lazy_force(table, key, key_len) == false) scr_exc_clear();
      scr_dyn_release(table);
    }
  }
}

void scr_dyn_key_set_lazy(ScrDyn *recv, ScrStr *key, ScrDyn *thunk, bool guard) {
  ScrDyn *target = NULL; /* +1 when the receiver is a function value's own-property table */
  ScrDyn *tbl = recv;
  bool lazy_ok = false;
  if (!guard) {
    /* the compiler's install-time guard failed: run the thunk now, exactly as the eager statement would */
  } else if (recv->kind == SCR_DYN_OBJ) {
    lazy_ok = !recv->static_copy && !recv->module_ns && !scr_dyn_is_minted_proto(recv) && !scr_dyn_obj_is_strdec(recv);
  } else if (recv->kind == SCR_DYN_FUNC && !err_cls_is(recv) && (scr_dyn_class_ops == NULL || scr_dyn_class_ops->class_of_value(recv) == NULL)) {
    /* a function value's own properties: the table behind scr_dyn_fn_get. The built-in names and a program that links classes take the eager path. */
    const bool builtin = (key->len == 4 && memcmp(key->data, "name", 4) == 0) || (key->len == 6 && memcmp(key->data, "length", 6) == 0) ||
                         (key->len == 9 && memcmp(key->data, "prototype", 9) == 0);
    if (!builtin) {
      target = scr_dyn_fn_props(recv);
      tbl = target;
      lazy_ok = target != NULL && target->kind == SCR_DYN_OBJ;
    }
  }
  if (lazy_ok) {
    ScrDyn *found = NULL;
    lazy_ok = scr_dyn_obj_resolve(tbl, key->data, key->len, &found, NULL) == SCR_PROP_ABSENT;
  }
  if (lazy_ok && thunk->kind == SCR_DYN_FUNC) {
    scr_dyn_obj_put_hidden(tbl, key->data, key->len, false, thunk, scr_dyn_undefined(), true, true);
    ScrDyn *row = scr_dyn_obj_get(scr_dyn_ext(tbl)->hidden, key->data, key->len);
    scr_dyn_arr_push(row, scr_dyn_new_bool(true)); /* the 8th element: lazy */
    if (target != NULL) scr_dyn_release(target);
    return;
  }
  if (target != NULL) scr_dyn_release(target);
  scr_dyn_this_push_dyn(recv);
  ScrDyn *v = scr_dyn_call(thunk, NULL, 0, "getter");
  scr_dyn_this_pop();
  if (v == NULL) return; /* the thunk's exception is pending */
  scr_dyn_key_set(recv, key, v);
  scr_dyn_release(v);
}

/* Is `v` a function value whose source text is exactly `text`? The install-time GUARD of a lazy member: a callee the compiler proved pure (no free variable
 * it reads or writes, no call, writes only to objects it made) behaves as a function of its source text alone, so a value read at the original position that
 * carries that text may be called later. A function value without source text is never a match. */
bool scr_dyn_fn_src_is(const ScrDyn *v, const ScrStr *text) {
  if (v == NULL || v->kind != SCR_DYN_FUNC) return false;
  const char *src = scr_dyn_fn_src(v);
  return src != NULL && strlen(src) == text->len && memcmp(src, text->data, text->len) == 0;
}

/* Is `key` an own plain DATA member of the ordinary object `o`? Then a keyed read of it runs no code and cannot throw, so the compiler may read it once and
 * share the value (ir/lazy-init.ts). False for anything else: a non-object, a proxy, a function, an accessor, a lazy slot, a hidden member. */
bool scr_dyn_is_plain_data(const ScrDyn *o, const ScrStr *key) {
  if (o == NULL || o->kind != SCR_DYN_OBJ || scr_dyn_obj_is_strdec(o)) return false;
  return scr_dyn_obj_get(o, key->data, key->len) != NULL;
}

/* A SYMBOL-KEYED member of a record crossing into the tree (the mapper spells
 * `[Symbol.asyncDispose]` as `__@asyncDispose@13`). The tree has string keys
 * only and a symbol key is never an own enumerable string key — Object.keys,
 * JSON, for-in and Object.assign skip it — so the member rides the hidden
 * non-enumerable table, where [[Get]] (the record builder) still finds it and
 * enumeration cannot. Takes ownership of `v`; an absent optional member
 * (`absent_ok` and an undefined value) is simply not defined. */
void scr_dyn_obj_set_symkey(ScrDyn *d, const char *key, size_t key_len, ScrDyn *v, bool absent_ok) {
  if (absent_ok && v->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(v);
    return;
  }
  scr_dyn_obj_define_hidden_data(d, key, key_len, v, true, true);
  scr_dyn_release(v);
}

/* The record-to-dyn overflow walk's store: a key the mapper spelled for a
 * symbol rides scr_dyn_obj_set_symkey, every other key is an ordinary member. */
void scr_dyn_obj_set_member(ScrDyn *d, const char *key, size_t key_len, ScrDyn *v) {
  if (key_len > 3 && key[0] == '_' && key[1] == '_' && key[2] == '@') {
    if (key_len >= 7 && memcmp(key, "__@ord@", 7) == 0) { /* an order marker: not a member */
      scr_dyn_release(v);
      return;
    }
    scr_dyn_obj_set_symkey(d, key, key_len, v, false);
    return;
  }
  scr_dyn_obj_set(d, key, key_len, v);
}

/* Replays a SOURCE object's key order on a freshly converted record. `ks` is
 * the record's overflow key list INCLUDING the `__@ord@<name>` markers the
 * capture helper left at each declared member's source position
 * (scr_map_keys_js_order_all). The desired order is that list with every marker
 * replaced by the declared name it stands for and every symbol-spelled key
 * dropped; the object's own entries are permuted to follow it (keys the list
 * does not name keep their relative order after the named ones). A record that
 * carries no marker is left exactly as built. */
void scr_dyn_obj_apply_key_order(ScrDyn *d, ScrArr *ks) {
  if (d->kind != SCR_DYN_OBJ || ks->len == 0) return;
  bool any = false;
  for (size_t i = 0; i < ks->len && !any; i++) {
    ScrStr *k = (ScrStr *)scr_arr_get_ref(ks, (double)i);
    any = k->len >= 7 && memcmp(k->data, "__@ord@", 7) == 0;
    scr_str_release(k);
  }
  if (!any) return;
  const uint32_t n = d->v.obj.len;
  ScrDynEntry *old = d->v.obj.entries;
  ScrDynEntry *neu = (ScrDynEntry *)malloc((n ? n : 1) * sizeof *neu);
  bool *placed = (bool *)calloc(n ? n : 1, sizeof *placed);
  if (neu == NULL || placed == NULL) scr_json_oom();
  uint32_t w = 0;
  for (size_t i = 0; i < ks->len; i++) {
    ScrStr *k = (ScrStr *)scr_arr_get_ref(ks, (double)i);
    const char *name = k->data;
    size_t nlen = k->len;
    bool skip = false;
    if (nlen >= 7 && memcmp(name, "__@ord@", 7) == 0) {
      name += 7;
      nlen -= 7;
    } else if (nlen > 3 && name[0] == '_' && name[1] == '_' && name[2] == '@') {
      skip = true;
    }
    for (uint32_t j = 0; !skip && j < n; j++) {
      if (!placed[j] && old[j].key_len == nlen && memcmp(old[j].key, name, nlen) == 0) {
        neu[w++] = old[j];
        placed[j] = true;
        break;
      }
    }
    scr_str_release(k);
  }
  for (uint32_t j = 0; j < n; j++) {
    if (!placed[j]) neu[w++] = old[j];
  }
  memcpy(old, neu, (size_t)n * sizeof *neu);
  free(neu);
  free(placed);
}

/* The attributes of an OWN hidden property, for the redefinition rule
 * (ES keeps every field a descriptor OMITS). False when there is none.
 * Any out-pointer may be NULL. */
bool scr_dyn_obj_hidden_attrs(const ScrDyn *recv, const char *key, size_t key_len,
                              bool *is_data, bool *writable, bool *configurable,
                              bool *enumerable) {
  if (recv->kind != SCR_DYN_OBJ || scr_dyn_ext(recv)->hidden == NULL) return false;
  ScrDyn *ent = scr_dyn_obj_get(scr_dyn_ext(recv)->hidden, key, key_len);
  if (ent == NULL || ent->v.arr.len < 4) return false;
  if (is_data) *is_data = scr_hid_is_data(ent);
  /* An accessor has no `writable` at all; false is the answer a data
   * redefinition over one should inherit (ES's conversion defaults it). */
  if (writable) *writable = scr_hid_is_data(ent) && scr_hid_writable(ent);
  if (configurable) *configurable = scr_hid_configurable(ent);
  /* And the element this table could not hold until the slot existed.
   * It is what makes a bare `{ get }` REDEFINITION over an enumerable
   * accessor keep the flag ES says it keeps, instead of quietly
   * demoting the key out of Object.keys. */
  if (enumerable) *enumerable = scr_hid_enumerable(ent);
  return true;
}

/* True when `recv` already carries an OWN hidden property for `key` that
 * was NOT declared configurable — the case a second define is a
 * TypeError in JS, whichever family it is. OWN only: shadowing an
 * inherited one with a define is legal. */
bool scr_dyn_obj_hidden_sealed(const ScrDyn *recv, const char *key, size_t key_len) {
  if (recv->kind != SCR_DYN_OBJ || scr_dyn_ext(recv)->hidden == NULL) return false;
  ScrDyn *ent = scr_dyn_obj_get(scr_dyn_ext(recv)->hidden, key, key_len);
  if (ent == NULL || ent->v.arr.len < 4) return false;
  return !scr_hid_configurable(ent);
}

/* The other direction: redefining a hidden property as an ordinary
 * enumerable member drops the entry, so the two tables never both claim
 * one key and any getter/setter closures are released at the
 * redefinition rather than at the object's death. */
void scr_dyn_obj_drop_hidden(ScrDyn *recv, const char *key, size_t key_len) {
  if (recv->kind != SCR_DYN_OBJ || scr_dyn_ext(recv)->hidden == NULL) return;
  scr_dyn_obj_unset(scr_dyn_ext(recv)->hidden, key, key_len);
  /* The SLOT is deliberately LEFT STANDING. Every caller of this
   * function is converting the property into an ordinary enumerable
   * MEMBER and writes one immediately after, and scr_dyn_obj_put
   * replaces an existing entry's value IN PLACE — so the member inherits
   * the accessor's position, which is what ES says (a redefinition does
   * not move a property) and what Node answers: after
   * `Object.defineProperty(o, "g", {get})` between `o.a` and `o.z`, a
   * redefinition of `g` to a data property keeps `["a","g","z"]`.
   * Unsetting the slot here moved it to `["a","z","g"]`. */
}

/* The spec's array-index test, public because util.inspect has to
 * interleave two key sources on a compiled class instance and
 * OrdinaryOwnPropertyKeys puts every index key ahead of every string key
 * across the WHOLE object. The predicate itself is the one the entry
 * table's own ordering uses (scr_dyn_obj_key_order), so there is one
 * definition of "array index" in the runtime and not two. */
bool scr_dyn_obj_key_is_index(const char *key, size_t len) {
  double ignored = 0;
  return scr_dyn_key_is_index(key, len, &ignored);
}

/* scriptc's INTERNAL-SLOT table — contract in scr_runtime.h. Note what is
 * NOT here: no accessor family, no prototype walk, no `in`/hasOwn/delete
 * arm, and no reader anywhere else in this file. That absence IS the
 * mechanism — a table nothing else consults cannot leak into an answer,
 * and a key nothing else writes cannot be forged by spelling it. */
void scr_dyn_obj_set_slot(ScrDyn *recv, const char *key, size_t key_len, ScrDyn *v) {
  if (recv == NULL || (recv->kind != SCR_DYN_OBJ && recv->kind != SCR_DYN_ARR)) {
    scr_dyn_release(v);
    return;
  }
  if (scr_dyn_ext(recv)->slots == NULL) scr_dyn_ext_w(recv)->slots = scr_dyn_new_obj();
  scr_dyn_obj_set(scr_dyn_ext(recv)->slots, key, key_len, v); /* ownership moves in */
}

ScrDyn *scr_dyn_obj_slot_get(const ScrDyn *d, const char *key, size_t key_len) {
  if (d == NULL || (d->kind != SCR_DYN_OBJ && d->kind != SCR_DYN_ARR) || scr_dyn_ext(d)->slots == NULL) return NULL;
  return scr_dyn_obj_get(scr_dyn_ext(d)->slots, key, key_len);
}

/* The CONSTRUCTOR NAME a converted BUILTIN record shows under. `name` is
 * a static literal the emitter spells (no ownership, like the one a
 * minted prototype carries), so this is a pointer store and nothing
 * else.
 *
 * It is the same field `new F()` fills, deliberately: util.inspect
 * already prints it as the `F { ... }` prefix and the property-refusal
 * texts already spell it as `#<F>`, which is what Node does for a Dirent
 * too. Those two are the whole of what it changes, MEASURED rather than
 * assumed: `Object.defineProperty` has no lowering, so the `#<F>` texts
 * are unreachable from a compiled program at all, and the third reader
 * (scr_dyn_proto_chain_is_fn_pub, behind the `constructor` read) is not
 * reachable with one either -- every keyed read on an `unknown` receiver
 * dynChecks into a fresh record first, and the name does not survive
 * that. The comment on that predicate carries the four spellings. */
void scr_dyn_obj_set_ctor_name(ScrDyn *d, const char *name) {
  if (d == NULL || d->kind != SCR_DYN_OBJ) return;
  /* A NULL name is what every object already answers without an ext, so
   * storing one would buy a 32-byte block to hold the default. */
  if (name != NULL) scr_dyn_ext_w(d)->cname = name;
  else if (d->v.obj.ext != NULL) d->v.obj.ext->cname = NULL;
}

/* Node spells the offending RECEIVER into the three V8 property-refusal
 * texts below, and it spells it from the receiver's CONSTRUCTOR, not from
 * a fixed word. Measured against v25.9.0, with
 * `Object.defineProperty(x, "p", { value: 1 })` and then a write, a
 * delete, or a write against a getter-only accessor:
 *
 *     {}                   Cannot delete property 'p' of #<Object>
 *     new F()              Cannot delete property 'p' of #<F>
 *     new Weird$Name()     Cannot delete property 'p' of #<Weird$Name>
 *     class Klass          Cannot delete property 'p' of #<Klass>
 *     Object.create(null)  Cannot delete property 'p' of [object Object]
 *
 * `cname` is exactly that constructor name -- the field util.inspect
 * already prints as the `F { x: 1 }` prefix, so an object that inspects
 * as `F { ... }` and refuses as `#<Object>` was disagreeing with itself
 * about what it is. A null-prototype dictionary has NO constructor to
 * name and V8 falls back to the ToString form; `null_proto` is that
 * object exactly.
 *
 * One case stays as it stands, and cannot be reached: an object whose
 * prototype was REPLACED after construction (Object.setPrototypeOf(o,
 * null)) reads `[object Object]` in Node while this representation still
 * remembers cname. setPrototypeOf has no lowering, so no compiled program
 * can spell it. */
static void scr_jb_put_recv_ctor(ScrJsonBuf *b, const ScrDyn *recv) {
  if (recv->kind == SCR_DYN_OBJ && recv->null_proto) {
    scr_jb_puts(b, "[object Object]");
    return;
  }
  const char *cname = recv->kind == SCR_DYN_OBJ ? scr_dyn_ext(recv)->cname : NULL;
  scr_jb_puts(b, "#<");
  scr_jb_puts(b, cname != NULL ? cname : "Object");
  scr_jb_puts(b, ">");
}

/* `delete recv[key]` over a dyn receiver — JS's [[Delete]], which is an
 * OWN-property operation and an ANSWER, not a void statement.
 *
 * The three outcomes, in the spec's order:
 *   - no own property of that name (the chain is irrelevant — deleting
 *     through an object never touches its prototype) → true, nothing
 *     removed. `delete {}.x` is true in JS.
 *   - an own DATA member → removed, true. Order-preserving, because own
 *     key order is insertion order and the survivors keep theirs.
 *   - an own HIDDEN property, accessor or non-enumerable data → removed
 *     if it was defined CONFIGURABLE, else V8's strict-mode TypeError,
 *     verbatim. The properties Object.defineProperty installs here
 *     default to non-configurable, so this path is reachable; sloppy
 *     mode would answer a quiet `false` instead, and this runtime does
 *     not do quiet (the stance scr_dyn_key_set already takes for the
 *     setter-less write).
 *
 * The two tables are consulted separately on purpose: `entries` and
 * `hidden` never both hold one key (define converts, and this drops
 * from whichever holds it), so "delete from the right one" is a lookup,
 * not a policy.
 *
 * ARR: a canonical index becomes a HOLE, which this representation has
 * no way to spell — it would have to shorten the array and renumber
 * every later element, which is not what JS does. Refused loudly rather
 * than answered wrongly. Other kinds carry no own properties a delete
 * could remove, so they answer true like JS. Both borrowed. */
static void scr_dyn_module_ns_throw(const char *a, const ScrStr *key, const char *b);
ScrDyn *scr_dyn_handle_stored(const ScrDyn *d) {
  const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
  /* a request kept by the program's own agent keeps its properties on its state object */
  ScrDyn *own = ops->own_props != NULL ? ops->own_props(d->v.handle.ptr) : NULL;
  if (own != NULL) return own;
  return ops->sym_bag != NULL ? ops->sym_bag(d->v.handle.ptr, false) : NULL;
}

/* The borrowed table of the string properties a program assigned onto a value that has method values (a socket, a
 * runtime stream), or NULL. */
static ScrDyn *scr_dyn_native_own(const ScrDyn *d) {
  if (d->kind == SCR_DYN_HANDLE) {
    const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
    return ops->builtin != NULL ? ops->sym_bag(d->v.handle.ptr, false) : NULL;
  }
  if (d->kind == SCR_DYN_OBJINST && scr_dyn_stream_hooks != NULL) {
    ScrEmitter *em = scr_dyn_objinst_emitter(d);
    return em != NULL ? scr_dyn_stream_hooks->sym_bag(em, false) : NULL;
  }
  return NULL;
}

bool scr_dyn_key_delete(ScrDyn *recv, ScrStr *key) {
  if (recv != NULL && recv->kind == SCR_DYN_PROXY) return SCR_PX->del(recv, key);
  if (recv != NULL && recv->kind == SCR_DYN_BYTES && !recv->static_copy && scr_bytes_own_of(recv->v.bytes) != NULL) {
    if (scr_bytes_own_ops->del(recv->v.bytes, key->data, key->len)) return true;
  }
  if (recv == NULL || recv->kind == SCR_DYN_UNDEF || recv->kind == SCR_DYN_NULL) {
    ScrJsonBuf sb;
    scr_jb_init(&sb);
    scr_jb_puts(&sb, "Cannot convert undefined or null to object");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&sb));
    return false;
  }
  { /* a property the program assigned onto a native socket or runtime stream */
    ScrDyn *bag = scr_dyn_native_own(recv);
    if (bag != NULL && scr_dyn_obj_get(bag, key->data, key->len) != NULL) {
      scr_dyn_obj_unset(bag, key->data, key->len);
      return true;
    }
  }
  if (recv->kind == SCR_DYN_JSVAL) {
    /* `delete o.k` removes the property from the REAL engine object (aliasing preserved, island-side readers see it). Before this arm the
     * delete fell through every kind test below to the final `return true` and left the property in place. */
#ifdef SCR_MUT_JSVAL_NODELETE /* planted defect for the corpus rows: the delete answers and removes nothing, as before the fix */
    return true;
#else
    return scr_dyn_jsval_ops()->key_delete(recv->v.jsval.cell, key) > 0;
#endif
  }
  if (recv->static_copy) {
    if (recv->module_ns) {
      if (!scr_dyn_obj_has_own_prop(recv, key->data, key->len)) return true;
      scr_dyn_module_ns_throw("Cannot delete property '", key, "' of [object Module]");
      return false;
    }
    scr_dyn_static_copy_refuse("deleting a property");
    return false;
  }
  if (recv->kind == SCR_DYN_OBJ) {
    /* The implicit own `constructor` of a function's minted prototype
     * (scr_dyn_fn_prototype) is CONFIGURABLE in Node, so this delete
     * succeeds — and it has to be RECORDED, because the property's
     * existence is answered by the registry rather than by either table.
     * Without the mark, Object.hasOwn and Object.getOwnPropertyNames
     * went on reporting a name the program had just removed. Marked
     * BEFORE the two table walks below, which then remove the stored
     * value if `F.prototype.constructor = F` ever put one there. */
    if (key->len == 11 && memcmp(key->data, "constructor", 11) == 0 &&
        scr_dyn_is_minted_proto(recv)) {
      scr_ctor_mark_gone(recv);
    }
    if (scr_dyn_obj_get(recv, key->data, key->len) != NULL) {
      scr_dyn_obj_unset(recv, key->data, key->len);
      return true;
    }
    if (scr_dyn_ext(recv)->hidden != NULL &&
        scr_dyn_obj_get(scr_dyn_ext(recv)->hidden, key->data, key->len) != NULL) {
      if (scr_dyn_obj_hidden_sealed(recv, key->data, key->len)) {
        ScrJsonBuf sb;
        scr_jb_init(&sb);
        scr_jb_puts(&sb, "Cannot delete property '");
        scr_jb_write(&sb, key->data, key->len);
        scr_jb_puts(&sb, "' of ");
        scr_jb_put_recv_ctor(&sb, recv);
        scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&sb));
        return false;
      }
      scr_dyn_obj_unset(scr_dyn_ext(recv)->hidden, key->data, key->len);
      /* An enumerable accessor is TWO table entries and a delete removes
       * the property, not one half of it. The slot has to go with the
       * descriptor or the key would stay in Object.keys with nothing
       * behind it. */
      if (scr_dyn_obj_entry_is_slot(recv, key->data, key->len)) {
        scr_dyn_obj_unset(recv, key->data, key->len);
      }
      return true;
    }
    return true;
  }
  if (recv->kind == SCR_DYN_ARR) {
    size_t idx = 0;
    int is_index = key->len > 0 && key->len < 16 && !(key->len > 1 && key->data[0] == '0');
    for (size_t i = 0; is_index && i < key->len; i++) {
      if (key->data[i] < '0' || key->data[i] > '9') is_index = 0;
      else idx = idx * 10 + (size_t)(key->data[i] - '0');
    }
    /* A FROZEN array refuses the delete (scr_array_frozen.c): sloppy code answers false, strict code throws V8's TypeError. */
    if (scr_dyn_arr_is_frozen(recv) && scr_dyn_frozen_ops->del(recv, key)) return false;
    if (is_index && idx < recv->v.arr.len) {
      /* `delete a[i]` leaves a HOLE: the slot becomes the absent node. */
      ScrDyn *old = recv->v.arr.items[idx];
      recv->v.arr.items[idx] = scr_dyn_retain(scr_dyn_absent());
      scr_dyn_release(old);
      return true;
    }
    /* A named property (an exec result's `groups`, an expando) is removed
     * like any own property; a name the array never had deletes nothing. */
    {
      ScrDyn *x = scr_dyn_arr_extras(recv);
      if (x != NULL) scr_dyn_obj_unset(x, key->data, key->len);
    }
    return true;
  }
  if (recv->kind == SCR_DYN_OBJINST) {
    /* A CLASS INSTANCE has a FIXED LAYOUT: its declared fields are struct
     * slots, and there is no representation for "this instance no longer
     * has `v`". Every kind above answers `true` because it has no own
     * property of that name to remove; an instance DOES, so the same
     * `true` was a claim it had removed one. Measured against node
     * v25.9.0, both lanes:
     *
     *     delete b.v; Object.keys(b)   ->  ["v","w"]   exit 0
     *     node                         ->  ["w"]
     *
     * A wrong array at exit 0 with no diagnostic -- and the surface that
     * reads it is the member table, the same table this arm consults, so
     * the two now agree about which names an instance has. It is the ARR
     * arm's situation one kind over: refused loudly rather than answered
     * wrongly.
     *
     * As NARROW as the fact behind it. Only an OWN key is refused:
     * `delete inst.get` names a method, which lives on the PROTOTYPE, and
     * `delete inst.nosuch` names nothing -- Node removes nothing for
     * either and answers true, so both keep JS's true. `enumerable` is
     * the same flag Object.hasOwn reads one function over, which is what
     * keeps "which names are own" one rule and not two.
     *
     * A MISS keeps the fence unless the class is enumerable-complete --
     * the hasOwn arm's condition, for its reason: on a class carrying the
     * run-time property table the missing name may be a key that table
     * holds, and `true` would be a claim that nothing was there. */
    if (scr_dyn_class_ops != NULL) {
      int dr = scr_dyn_class_ops->objinst_delete(recv, key);
      if (dr >= 0) return dr != 0;
    }
    const ScrDynClassMember *dm = scr_dyn_objinst_member(recv, key->data, key->len);
    if (dm != NULL && !dm->enumerable) return true; /* a method or an accessor: nothing own */
    if (dm == NULL) {
      if (scr_dyn_objinst_enumerable(recv)) return true;
      return scr_dyn_objinst_fence(recv, "'delete'");
    }
    ScrJsonBuf sb;
    scr_jb_init(&sb);
    scr_jb_puts(&sb, "'delete' of the field '");
    scr_jb_write(&sb, key->data, key->len);
    scr_jb_puts(&sb, "' on a dynamic ");
    scr_jb_puts(&sb, scr_dyn_objinst_cls(recv));
    scr_jb_puts(&sb, " is not supported yet: a class instance has a fixed layout and no"
                     " representation for a removed field");
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&sb));
    return false;
  }
  return true;
}

/* The checked-dynamic keyed WRITE (`h.k = v` on a dyn receiver): OBJ sets
 * the member (later writes win, insertion order — JS); undefined/null
 * throws Node's "Cannot set properties of ..."; every other kind throws
 * Node's strict-mode "Cannot create property ..." (sloppy mode would
 * ignore silently — the loud choice, SEMANTICS.md). Receiver, key, and
 * value are all BORROWED (the member retains the value in). */
/* Is this box the %Uint8Array% singleton? Defined with it, below. */
static bool scr_u8_is_ctor(const ScrDyn *d);
/* `Uint8Array.from` / `Uint8Array.of`, the two STATIC methods a keyed
 * read on the %Uint8Array% box must answer. +1, or NULL for every other
 * name. Defined with the singletons, below; declared here because
 * scr_dyn_fn_get is the one place the read arrives and it comes first in
 * the file. */
static ScrDyn *scr_u8_static_member(const char *key, size_t key_len);
/* Own-property presence on a FUNC node, for `in` and Object.hasOwn. It
 * asks scr_dyn_fn_get, so presence can never disagree with what the READ
 * answers: the property table first, then the name/length built-ins.
 *
 * Declared divergence: Node's `in` also walks Function.prototype, so
 * `"call" in f` is true there and false here. That is the missing
 * prototype chain, not this arm — it answered false before the table was
 * writable too. Object.hasOwn is exact. */
bool scr_dyn_fn_has(const ScrDyn *v, const char *key, size_t key_len) {
  /* An accessor property is PRESENT without running its getter (`k in F` has no side effect in JS). */
  if (scr_closure_props(scr_dyn_fn_clo(v)) != NULL) {
    ScrDyn *table = (ScrDyn *)scr_box_get_ref(scr_closure_props(scr_dyn_fn_clo(v))); /* +1 */
    ScrDyn *found = NULL;
    const bool acc = table != NULL && scr_dyn_obj_resolve(table, key, key_len, &found, NULL) == SCR_PROP_ACCESSOR;
    scr_dyn_release(table);
    if (acc) return true;
  }
  ScrDyn *m = scr_dyn_fn_get(v, key, key_len); /* +1 or NULL */
  if (m == NULL) return false;
  scr_dyn_release(m);
  return true;
}
/* The OWN half of the same question, which is NOT the same answer for
 * one receiver: `Uint8Array.from` and `Uint8Array.of` are INHERITED from
 * %TypedArray% in Node, so `Object.hasOwn(Uint8Array, "from")` is FALSE
 * there while `"from" in Uint8Array` stays true. It is the split
 * %Uint8Array.prototype% models with a real [[Prototype]] link, spelled
 * out here instead because a FUNC box walks no chain. `name`, `length`
 * and `BYTES_PER_ELEMENT` are all genuinely OWN in Node and keep
 * answering true through both. */
bool scr_dyn_fn_has_own(const ScrDyn *v, const char *key, size_t key_len) {
  if (scr_u8_is_ctor(v)) {
    ScrDyn *st = scr_u8_static_member(key, key_len); /* +1, or NULL */
    if (st != NULL) {
      scr_dyn_release(st);
      return false;
    }
  }
  return scr_dyn_fn_has(v, key, key_len);
}
/* A CANONICAL array-index key — the one question `in`, Object.hasOwn and
 * the index arms of every indexable dyn kind all ask, written ONCE. ES's
 * rule: the key must be the decimal spelling of the integer it names, so
 * "01", "1.0", "-1" and " 1" are ORDINARY string keys, not indices. The
 * digit cap keeps the accumulator inside size_t; a longer run of digits
 * cannot be a valid index of anything this runtime can hold. */
static bool dyn_canonical_index(const ScrStr *key, size_t *out) {
  if (key->len == 0 || key->len > 15) return false;
  if (key->len > 1 && key->data[0] == '0') return false;
  size_t idx = 0;
  for (size_t i = 0; i < key->len; i++) {
    char c = key->data[i];
    if (c < '0' || c > '9') return false;
    idx = idx * 10 + (size_t)(c - '0');
  }
  *out = idx;
  return true;
}

/* `key in v` with a RUNTIME key (the compile-time dynHasKey fold, per
 * value): OBJ answers own-member presence AND the prototype chain (`in`
 * is one of the two JS operators that walks it — `"m" in new F()` is
 * true where Object.hasOwn is false), ARR answers 'length' or a valid
 * dense index, every other kind false (tsc admits `in` only on
 * object-typed operands). Borrows both; never throws.
 *
 * Still false for the members no chain here HAS: `"toString" in {}` is
 * true in Node (Object.prototype) and false here, because this runtime
 * models no Object.prototype — the pre-existing divergence
 * estado-objmodel.md §4d named, unchanged. */
bool scr_dyn_bytes_in(const ScrDyn *d, const char *k, size_t kl) {
  /* `k in b`, stored half: the keyed READ answers the name (own table, index in range, length/byteLength/
   * byteOffset/buffer, BYTES_PER_ELEMENT). The prototype surface lives in scr_dyn_invoke.c, a gated unit this
   * file must not reference (scr_json.c is always linked), so callers OR that half in. */
  ScrStr *s = scr_str_new(k, kl);
  ScrDyn *v = scr_dyn_bytes_key_get(d, s);
  scr_str_release(s);
  if (v != NULL) {
    scr_dyn_release(v);
    return true;
  }
  return false; /* the prototype surface is the caller's (scr_dyn_has_key_full, scr_dyn_invoke.c) */
}

/* `idx in arr` for a dyn ARRAY with a literal index: in range and not a hole. */
bool scr_dyn_arr_has_index(const ScrDyn *v, size_t idx) {
  return idx < v->v.arr.len && !scr_dyn_is_hole(v->v.arr.items[idx]);
}

bool scr_dyn_has_key(const ScrDyn *v, const ScrStr *key) {
  SCR_VIEW_FRESH(v);
  if (v->kind == SCR_DYN_PROXY) return SCR_PX->has((ScrDyn *)v, key);
  if (v->kind == SCR_DYN_BYTES) return scr_dyn_bytes_in(v, key->data, key->len);
  if (v->kind == SCR_DYN_OBJ) {
    /* One walk, accessors included: an accessor IS a property, so `in`
     * answers true for it even though Object.keys skips it. */
    return scr_dyn_obj_key_present(v, key->data, key->len);
  }
  if (v->kind == SCR_DYN_HANDLE) {
    /* An expando a JS write put on the handle (a Date's own data member) is a property `in` sees. */
    const ScrDyn *own = scr_handle_own_props(v);
    if (own != NULL && scr_dyn_obj_has_own_prop(own, key->data, key->len)) return true;
    if (scr_handle_inherited_has_hook != NULL && scr_handle_inherited_has_hook(v, key->data, key->len)) return true;
  }
  if (v->kind == SCR_DYN_ARR) {
    if (key->len == 6 && memcmp(key->data, "length", 6) == 0) return true;
    size_t idx = 0;
    if (dyn_canonical_index(key, &idx)) return idx < v->v.arr.len && !scr_dyn_is_hole(v->v.arr.items[idx]);
    ScrDyn *x = scr_dyn_arr_extras(v);
    return x != NULL && scr_dyn_obj_get(x, key->data, key->len) != NULL;
  }
  /* A function value carries own properties (assignment and
   * defineProperties both land in one table), so `k in f` answers from
   * the same place the read does. */
  if (v->kind == SCR_DYN_FUNC) return scr_dyn_fn_has(v, key->data, key->len);
  /* A boxed class INSTANCE answers from its member table, and `in` walks
   * the prototype chain, so a METHOD is a member here as well as a field
   * -- Node says true to both. Before the table this fell to the `false`
   * tail: `'get' in x` answered false for a method the object has, at
   * exit 0, with no diagnostic. A wrong boolean is the worst shape a
   * wrong answer takes, and it is the shape this closes. A class with no
   * table still answers false, exactly as it did. */
  if (v->kind == SCR_DYN_OBJINST) {
    if (scr_dyn_objinst_error_rooted(v) && scr_dyn_error_member_has(v, key->data, key->len)) return true;
    const ScrDynClassMember *hm = scr_dyn_objinst_member(v, key->data, key->len);
    /* a field `delete` removed is not a property any more */
    if (hm != NULL) {
      /* (a field with prototype data under its name stays a member of the instance through the prototype) */
      if (hm->enumerable == 4 && hm->value == NULL && scr_dyn_member_hidden(hm, v->v.inst.o)) {
        /* a grafted emitter's key before EventEmitter.call(this) ran: still the prototype's, so `in` is true */
        return scr_dyn_ee_ops != NULL && scr_dyn_objinst_emitter(v) != NULL && scr_dyn_ee_ops->is_state(key->data, key->len);
      }
      return true;
    }
    /* a key of the run-time property table (Object.defineProperty with a run-time name) is a property too */
    if (scr_dyn_class_ops != NULL && scr_dyn_class_ops->objinst_props_has != NULL && scr_dyn_class_ops->objinst_props_has(v, key) == 1) return true;
    /* ... and so is a member of the class's prototype table (`in` walks the chain) */
    if (scr_dyn_class_ops != NULL && scr_dyn_class_ops->objinst_extra_get != NULL) {
      ScrDyn *ex = scr_dyn_class_ops->objinst_extra_get(v, key->data, key->len);
      if (ex != NULL) {
        scr_dyn_release(ex);
        return true;
      }
    }
    return false;
  }
  return false;
}

/* A module NAMESPACE snapshot (scr_dyn_mark_module_ns) is [[Set]]- and
 * [[Delete]]-proof in Node, and Node throws these TypeErrors in strict mode
 * (measured on v24.15.0 against `import * as ns`): an existing key is a
 * read-only property, a missing key cannot be added, and deleting an existing
 * key throws while deleting a missing one answers true. The snapshot holds
 * exactly the namespace's keys, so its own membership answers each question. */
static void scr_dyn_module_ns_throw(const char *a, const ScrStr *key, const char *b) {
  ScrJsonBuf jb;
  scr_jb_init(&jb);
  scr_jb_puts(&jb, a);
  for (size_t i = 0; i < key->len; i++) scr_jb_putc(&jb, key->data[i]);
  scr_jb_puts(&jb, b);
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&jb));
}

void scr_dyn_static_copy_refuse(const char *what) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, what);
  scr_jb_puts(&b, " through a value that crossed into an 'unknown' (dynamic) slot"
                  " is not supported yet for arrays and records: the crossing COPIES"
                  " them (their static and dynamic representations are different"
                  " memory), so this write would land on the copy and never reach the"
                  " object the caller still holds — where Node writes that object"
                  " itself. A Uint8Array or Buffer crosses by REFERENCE and its writes"
                  " do land; giving the parameter a static type keeps the write static");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
}

static int scr_dyn_sloppy_site = 0;
bool scr_dyn_sloppy_write(void) { return scr_dyn_sloppy_site > 0; }
void scr_dyn_key_set_sloppy(ScrDyn *recv, ScrStr *key, ScrDyn *value) {
  scr_dyn_sloppy_site++;
  scr_dyn_key_set(recv, key, value);
  scr_dyn_sloppy_site--;
}

bool scr_dyn_key_delete_sloppy(ScrDyn *recv, ScrStr *key) {
  scr_dyn_sloppy_site++;
  bool r = scr_dyn_key_delete(recv, key);
  scr_dyn_sloppy_site--;
  return r;
}

ScrDyn *scr_dyn_idx_get(ScrDyn *d, double i, bool opt, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool)) {
  if (d->kind == SCR_DYN_ARR && !d->static_copy && i >= 0.0 && i < (double)d->v.arr.len) {
    size_t idx = (size_t)i;
    if ((double)idx == i) {
      ScrDyn *e = d->v.arr.items[idx];
      if (__builtin_expect(scr_dyn_is_hole(e), 0)) return scr_dyn_undefined(); /* immortal */
      return scr_dyn_retain(e);
    }
  }
  /* A live view of a static array answers an integer index from its origin, without spelling the index as a key. */
  if (d->kind == SCR_DYN_ARR && d->static_copy && scr_dyn_view_ops != NULL && i >= 0.0 && i < 4294967295.0) {
    size_t idx = (size_t)i;
    if ((double)idx == i) {
      ScrDyn *r = scr_dyn_view_ops->at(d, idx);
      if (r != NULL) return r;
    }
  }
  /* A string answers its one-code-unit character, the same box the keyed read builds for a canonical index. */
  if (d->kind == SCR_DYN_STR && i >= 0.0 && i < scr_str_utf16_len(d->v.str)) {
    size_t idx = (size_t)i;
    if ((double)idx == i) {
      ScrStr *c = scr_str_char_at(d->v.str, i);
      ScrDyn *r = scr_dyn_new_str(c);
      scr_str_release(c);
      return r;
    }
  }
  /* A typed array (or Buffer) answers an in-range integer from its storage: the answer scr_dyn_bytes_key_get reaches by
   * parsing the key back. An own property would shadow it and a DataView has no elements, so both take the general read. */
  if (d->kind == SCR_DYN_BYTES && i >= 0.0) {
    const ScrBytes *b = d->v.bytes;
    if (scr_bytes_own_of(b) == NULL && b->flavor != SCR_BF_DATAVIEW && i < (double)b->len) {
      size_t idx = (size_t)i;
      if ((double)idx == i) return scr_dyn_bytes_elem(b, idx);
    }
  }
  ScrStr *k = scr_f64_to_scrstr(i);
  ScrDyn *r = slow(d, k, opt);
  scr_str_release(k);
  return r;
}

/* `d[key]` with a checked-dynamic key. A key that holds a number takes scr_dyn_idx_get, so an element read formats no
 * string (ToString of a number runs no user code); every other key is converted first, as before, then read. */
ScrDyn *scr_dyn_key_idx_get(ScrDyn *d, const ScrDyn *key, bool opt, ScrStr *(*walker)(const ScrDyn *),
                            ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool)) {
  if (key->kind == SCR_DYN_NUM) return scr_dyn_idx_get(d, key->v.num, opt, slow);
  ScrStr *k = scr_dyn_string_explicit(key, walker);
  if (scr_exc_pending()) {
    scr_str_release(k);
    return NULL;
  }
  ScrDyn *r = slow(d, k, opt);
  scr_str_release(k);
  return r;
}

void scr_dyn_key_set(ScrDyn *recv, ScrStr *key, ScrDyn *value) {
#ifdef SCR_DYNCEN_ON
  scr_dyncen_note_korigin(SCR_DYNCEN_KO_KEYSET);
#endif
  /* A write into a CLASS's prototype object that the compiler could not follow (the object reached this write by a path the
   * escape analysis cannot see: a computed `v[k]` read): an instance reaches its members through its class, so the write would
   * silently never be seen. Loud, never silent. */
  if (recv->kind == SCR_DYN_OBJ && scr_dyn_class_ops != NULL && scr_dyn_is_minted_proto(recv) && scr_dyn_class_ops->is_class_proto(recv)) {
    static const char msg[] = "writing into a class's prototype object through a dynamic value is not supported yet (an instance reaches its members through its class)";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
    return;
  }
  if (recv->kind == SCR_DYN_PROXY) {
    SCR_PX->set(recv, key, value);
    return;
  }
  if (recv->static_copy) {
    if (recv->module_ns) {
      if (scr_dyn_obj_has_own_prop(recv, key->data, key->len))
        scr_dyn_module_ns_throw("Cannot assign to read only property '", key, "' of object '[object Module]'");
      else
        scr_dyn_module_ns_throw("Cannot add property ", key, ", object is not extensible");
      return;
    }
    /* A live array view takes an index or `length` write through to its
     * origin (see "live array views"); any other key falls to the refusal. */
    if (recv->kind == SCR_DYN_ARR && scr_dyn_view_key_set(recv, key, value)) return;
    scr_dyn_static_copy_refuse("assigning a property");
    return;
  }
  if (recv->kind == SCR_DYN_BYTES) {
    /* A typed-array element write. The payload is SHARED with the static
     * source (scr_dyn_new_bytes_ref), so this lands where Node's does.
     *
     * JS's integer-indexed exotic objects: a canonical index inside the
     * bounds stores the value through the element's own coercion
     * (ToNumber, then the width's modular truncation — scr_bytes_set is
     * the same routine the static tier uses), and an index OUT of bounds
     * is a SILENT no-op that creates no property and throws even in
     * strict mode never. A non-index key would create an ordinary expando
     * property, which a dyn bytes value has no table for — that keeps the
     * loud "Cannot create property" fence below. */
    size_t idx = 0;
    int is_index = key->len > 0 && !(key->len > 1 && key->data[0] == '0');
    for (size_t i = 0; is_index && i < key->len; i++) {
      if (key->data[i] < '0' || key->data[i] > '9') is_index = 0;
      else idx = idx * 10 + (size_t)(key->data[i] - '0');
    }
    if (is_index && scr_dyn_bytes_is_big(recv->v.bytes)) {
      if (scr_dyn_bytes_big_store_fn == NULL) scr_trap_fmt("scriptc: internal error: a BigInt view written without its bigint unit\n");
      scr_dyn_bytes_big_store_fn(recv->v.bytes, idx, value);
      return;
    }
    if (is_index) {
      double num = scr_dyn_to_number(value);
      if (scr_exc_pending()) return; /* ToNumber of a Symbol, a throwing valueOf */
      if (idx < recv->v.bytes->len) scr_bytes_set(recv->v.bytes, (double)idx, num);
      return;
    }
    /* CanonicalNumericIndexString (ES2024 7.1.21): a name that is a canonical numeric string is an integer-indexed
     * exotic key, and JS ignores the write and creates nothing. */
    /* A non-index name is an ordinary own expando (mysql2's MockBuffer). */
    if (scr_bytes_own_ops == NULL) scr_trap("internal error: bytes own-table unit not installed\n");
    scr_bytes_own_ops->set(recv->v.bytes, key->data, key->len, value);
    return;
  }
  if (recv->kind == SCR_DYN_OBJ) {
    /* JS's OrdinarySet is not "write the own member": it walks the chain
     * looking for an ACCESSOR first, and a setter found anywhere on it
     * takes the write with `this` bound to the RECEIVER — no own data
     * property appears. That is the half of the oneof idiom that makes
     * `msg._field = "x"` run pbjs's setter instead of creating a member
     * `Object.keys(msg)` would then report. A data property found on the
     * chain still SHADOWS (an own member is created), which is what the
     * plain obj_set below does.
     *
     * A NON-ENUMERABLE data property is the other thing the walk can
     * find, and JS distinguishes two cases that look alike:
     *   - OWN and writable: [[Set]] updates the VALUE and keeps every
     *     attribute, so the key must stay non-enumerable. Falling
     *     through to obj_set would quietly promote it into Object.keys.
     *   - INHERITED and writable: JS creates a FRESH ordinary own
     *     property (all three flags true) and leaves the prototype's
     *     alone — which is what obj_set below already does.
     * Non-writable refuses either way, with V8's strict-mode text.
     *
     * Only reached when the receiver's chain carries hidden properties
     * at all — the common object pays one NULL test per write. */
    ScrDyn *found = NULL;
    const ScrDyn *holder = NULL;
    if (scr_dyn_ext(recv)->hidden != NULL || scr_dyn_ext(recv)->proto != NULL) {
      ScrPropKind pk = scr_dyn_obj_resolve(recv, key->data, key->len, &found, &holder);
      if (pk == SCR_PROP_HIDDEN_DATA) {
        if (!scr_hid_writable(found)) {
          ScrJsonBuf sb;
          scr_jb_init(&sb);
          scr_jb_puts(&sb, "Cannot assign to read only property '");
          scr_jb_write(&sb, key->data, key->len);
          scr_jb_puts(&sb, "' of object '");
          scr_jb_put_recv_ctor(&sb, recv);
          scr_jb_puts(&sb, "'");
          scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&sb));
          return;
        }
        if (holder == recv) {
          ScrDyn *old = found->v.arr.items[1];
          found->v.arr.items[1] = scr_dyn_retain(value);
          scr_dyn_release(old); /* after the retain: value may BE old */
          return;
        }
        /* inherited and writable — fall through to the shadowing write */
      } else if (pk == SCR_PROP_ACCESSOR) {
        ScrDyn *setter = scr_hid_setter(found);
        if (setter->kind != SCR_DYN_FUNC) {
          /* V8's strict-mode text. Sloppy mode ignores the write
           * silently; this runtime does not do silent. */
          ScrJsonBuf sb;
          scr_jb_init(&sb);
          scr_jb_puts(&sb, "Cannot set property ");
          scr_jb_write(&sb, key->data, key->len);
          scr_jb_puts(&sb, " of ");
          scr_jb_put_recv_ctor(&sb, recv);
          scr_jb_puts(&sb, " which has only a getter");
          scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&sb));
          return;
        }
        ScrDyn *argv[1] = { value };
        scr_dyn_this_push_dyn(recv);
        ScrDyn *r = scr_dyn_call(setter, argv, 1, "setter");
        scr_dyn_this_pop();
        scr_dyn_release(r); /* NULL-tolerant: a throwing setter leaves it pending */
        return;
      }
    }
    /* The ONE own property this representation knows Node has and does
     * not STORE: a function's minted prototype is born carrying
     * `constructor`, a data property { writable, NON-enumerable,
     * configurable } (scr_dyn_fn_prototype answers its value out of the
     * registry rather than holding it, so no cycle is created by the
     * mint). `F.prototype.constructor = F` is therefore a [[Set]] over
     * an EXISTING non-enumerable own property, and ES keeps every
     * attribute and changes only [[Value]] — exactly the rule the
     * SCR_PROP_HIDDEN_DATA arm above applies to the properties this
     * runtime does store. Falling through to obj_set instead promoted
     * the key into `entries`, which IS every enumeration surface at
     * once: Object.keys/values/entries, Object.assign, util.inspect and
     * deepStrictEqual all reported a `constructor` Node does not show.
     *
     * The narrowness is the point. On any OTHER receiver — a plain
     * literal, or the `Object.create(Parent.prototype)` object the ES5
     * inheritance idiom assigns through — Node has NO own
     * `constructor` to preserve, so the assignment creates an ordinary
     * enumerable one and `Object.keys` DOES list it. Both were measured
     * against v25.9.0 before this arm was written; widening it to every
     * receiver would trade one wrong answer for another. */
    /* `e.stack = "..."` on an error ENCODING: the stack is an own
     * NON-enumerable property of a real error (Object.keys never lists it),
     * and the encoding stores none, so the first write defines it hidden;
     * the hidden-data arm above then keeps it hidden for every later write. */
    if (key->len == 5 && memcmp(key->data, "stack", 5) == 0 && value->kind == SCR_DYN_STR &&
        scr_dyn_is_error_encoding(recv)) {
      scr_dyn_obj_define_hidden_data(recv, key->data, key->len, value, true, true);
      return;
    }
    if (key->len == 11 && memcmp(key->data, "constructor", 11) == 0 &&
        scr_dyn_minted_proto_has_ctor(recv)) {
      scr_dyn_obj_define_hidden_data(recv, key->data, key->len, value, true, true);
      return;
    }
    /* A key that is itself an immortal string (a compiler literal) outlives every object: store it by pointer, as the literal-member path does.
     * A stored small integer is the shared box (scr_dyn_keep) on either path. */
    if (key->rc == SCR_STR_IMMORTAL) scr_dyn_obj_set_lit(recv, key->data, key->len, scr_dyn_keep(scr_dyn_retain(value)));
    else scr_dyn_obj_set(recv, key->data, key->len, scr_dyn_keep(scr_dyn_retain(value)));
    return;
  }
  if (recv->kind == SCR_DYN_ARR) {
    /* A FROZEN array (scr_array_frozen.c): sloppy code ignores every write, strict code throws V8's TypeError for the first thing the write would do. */
    if (scr_dyn_arr_is_frozen(recv)) {
      scr_dyn_frozen_ops->set(recv, key);
      return;
    }
    /* An INDEX write on a dyn array (`args[i] = v` — the variadic-rest
     * rebuild): a canonical numeric key sets/extends the element, holes
     * padding with undefined exactly like JS length growth. Non-index
     * keys keep the throw below (dyn arrays carry no expando table). */
    size_t idx = 0;
    int is_index = key->len > 0 && !(key->len > 1 && key->data[0] == '0');
    for (size_t i = 0; is_index && i < key->len; i++) {
      if (key->data[i] < '0' || key->data[i] > '9') is_index = 0;
      else idx = idx * 10 + (size_t)(key->data[i] - '0');
    }
    if (is_index) {
      while (recv->v.arr.len <= idx) {
        scr_dyn_arr_push_slot(recv, scr_dyn_retain(scr_dyn_absent())); /* the skipped slots are holes */
      }
      /* unlink before release, and retain before either: `value` may BE
       * the element already stored here */
      ScrDyn *old = recv->v.arr.items[idx];
      recv->v.arr.items[idx] = scr_dyn_keep(scr_dyn_retain(scr_dyn_elem_val(value)));
      scr_dyn_release(old);
      return;
    }
    /* `a.length = n`: truncate (the dropped elements release) or grow with
     * undefined, after ToNumber and the uint32 validity check JS runs
     * (a bad length is the RangeError "Invalid array length"). */
    if (key->len == 6 && memcmp(key->data, "length", 6) == 0) {
      double nl = scr_dyn_to_number(value);
      if (scr_exc_pending()) return;
      if (!(nl >= 0) || nl > 4294967295.0 || nl != (double)(unsigned long long)nl) {
        static const char msg[] = "Invalid array length";
        scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
        return;
      }
      size_t want = (size_t)nl;
      while (recv->v.arr.len > want) {
        ScrDyn *gone = recv->v.arr.items[recv->v.arr.len - 1];
        recv->v.arr.len--;
        scr_dyn_release(gone);
      }
      while (recv->v.arr.len < want) {
        scr_dyn_arr_push_slot(recv, scr_dyn_retain(scr_dyn_absent())); /* length growth makes holes */
      }
      return;
    }
    /* Any other key is an ordinary own property (`m.index = 5`, `a.tag =
     * "x"`), which arrays take like every object — it used to throw "Cannot
     * create property" because a dyn array had no table to keep one in. */
    scr_dyn_arr_extra_set(recv, key->data, key->len, scr_dyn_retain(value));
    return;
  }
  if (recv->kind == SCR_DYN_HANDLE) {
    scr_dyn_handle_key_set(recv, key, value);
    return;
  }
  /* A boxed class instance, or a class VALUE: the class unit (scr_dyn_class.c)
   * runs the class's own checked write; without it (no program class) the
   * loud ladder. */
  if (scr_dyn_class_ops != NULL && scr_dyn_class_ops->set(recv, key, value)) return;
  if (recv->kind == SCR_DYN_OBJINST) {
    if (scr_dyn_stream_hooks != NULL) { /* `stream.write = wrapper`: an own property on a runtime stream */
      ScrEmitter *em = scr_dyn_objinst_emitter(recv);
      if (em != NULL && scr_dyn_stream_hooks->set(em, key->data, key->len, value)) return;
    }
    scr_dyn_objinst_fence(recv, "a property write");
    return;
  }
  if (recv->kind == SCR_DYN_BIG) {
    /* A primitive takes no properties at all: (5n).x = 1 is a silent
     * no-op in sloppy mode and a TypeError under strict. Neither of
     * those is "the write landed", so refuse loudly rather than let it
     * vanish — the static_copy stance. */
    scr_dyn_big_fence(recv, "a property write");
    return;
  }
  if (recv->kind == SCR_DYN_MAP) {
    /* Node takes an EXPANDO here too (a Map is an ordinary extensible
     * object), and this tier has nowhere to keep one. A write that goes
     * nowhere is the static_copy stance's forbidden answer, so refuse. */
    scr_dyn_map_fence(recv, "assigning a property");
    return;
  }
  if (recv->kind == SCR_DYN_ARRBUF) {
    /* Node takes an EXPANDO here (an ArrayBuffer is an ordinary
     * extensible object), and `buf[0] = 1` is a silent no-op because
     * there is no index signature to write through. This tier has
     * nowhere to keep an expando and no index to write, so both
     * spellings would go nowhere — the refusal the static_copy stance
     * asks for rather than a write that quietly vanished. */
    const char *msg = "assigning a property on a dynamic ArrayBuffer is not supported yet";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, strlen(msg));
    return;
  }
  if (recv->kind == SCR_DYN_JSVAL) {
    /* The write lands on the REAL engine object (aliasing preserved —
     * island-side readers see it); the value crosses through the uniform
     * from_dyn conversion, and engine refusals bridge catchably. */
    scr_dyn_jsval_ops()->key_set(recv->v.jsval.cell, key, value);
    return;
  }
  if (recv->kind == SCR_DYN_FUNC) {
    /* `f.k = v` on a function value — the namespace-object idiom
     * (`Codec.encode = fn`) untyped CommonJS is written in. It lands in
     * the SAME own-property table Object.defineProperties writes and
     * scr_dyn_fn_get / scr_dyn_invoke already read: the read side shipped
     * first, so before this the two disagreed — defineProperty(f,'x',…)
     * then `f.x` answered, but `f.x = 1` threw. The table hangs off the
     * closure, so a per-USE box is correct (see scr_dyn_fn_props).
     *
     * Which keys store is Node's own answer to "does plain assignment
     * create an own DATA property here":
     *   name/length  non-writable own properties — strict mode throws,
     *                sloppy silently ignores; either way no own data
     *                property appears, so storing would be a wrong read
     *                afterwards. LOUD fence.
     *   caller/args  poisoned accessors on a strict function — assignment
     *                throws TypeError. LOUD fence.
     *   prototype    a WRITABLE own data property on a function
     *                declaration; assignment succeeds in Node, so it
     *                stores. Nothing consumes it as a prototype CHAIN yet
     *                — `new`/`instanceof` over non-program values and
     *                Object.create(<proto>) all still refuse at compile
     *                time — so this is a plain own property and answers
     *                no differently than Node until that lands.
     *   everything   a fresh own data property. Stores. */
    if ((key->len == 4 && memcmp(key->data, "name", 4) == 0) ||
        (key->len == 6 && memcmp(key->data, "length", 6) == 0) ||
        (key->len == 6 && memcmp(key->data, "caller", 6) == 0) ||
        (key->len == 9 && memcmp(key->data, "arguments", 9) == 0)) {
      ScrJsonBuf fb;
      scr_jb_init(&fb);
      scr_jb_puts(&fb, "assigning the read-only function member '");
      for (size_t i = 0; i < key->len; i++) scr_jb_putc(&fb, key->data[i]);
      scr_jb_puts(&fb, "' on a dynamic function value is not supported yet"
                       " (JS creates no own data property there: strict mode throws,"
                       " sloppy mode ignores — Object.defineProperty is the spelling that lands)");
      scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&fb));
      return;
    }
    /* A LIFTED member (scr_dyn_expando_bind): the storage is the module
     * global the name-spelled read and write already use, so the write
     * goes THERE and not into the table beside it. Without this the two
     * spellings would each keep their own answer — which is exactly the
     * split this registry exists to close, and the worse half of it: a
     * write nothing static could ever see. */
    if (scr_dyn_expando_set(scr_dyn_fn_clo(recv), key->data, key->len, value)) return;
    ScrDyn *table = scr_dyn_fn_props(recv); /* +1 */
    /* [[Set]] over an ACCESSOR property of the function: the setter takes the write with `this` bound to the function; a getter-only one is
     * a strict-mode TypeError (this runtime does not do the sloppy silent ignore). */
    {
      ScrDyn *found = NULL;
      if (scr_dyn_ext(table)->hidden != NULL && scr_dyn_obj_resolve(table, key->data, key->len, &found, NULL) == SCR_PROP_ACCESSOR) {
        ScrDyn *setter = scr_hid_setter(found);
        if (setter->kind != SCR_DYN_FUNC) {
          scr_dyn_release(table);
          ScrJsonBuf sb;
          scr_jb_init(&sb);
          scr_jb_puts(&sb, "Cannot set property ");
          scr_jb_write(&sb, key->data, key->len);
          scr_jb_puts(&sb, " of function which has only a getter");
          scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&sb));
          return;
        }
        ScrDyn *argv[1] = { value };
        scr_dyn_this_push_dyn(recv);
        ScrDyn *r = scr_dyn_call(setter, argv, 1, "setter");
        scr_dyn_this_pop();
        scr_dyn_release(r);
        scr_dyn_release(table);
        return;
      }
    }
    scr_dyn_obj_set(table, key->data, key->len, scr_dyn_retain(value));
    scr_dyn_release(table);
    return;
  }
  ScrJsonBuf b;
  scr_jb_init(&b);
  if (recv->kind == SCR_DYN_UNDEF || recv->kind == SCR_DYN_NULL) {
    scr_jb_puts(&b, "Cannot set properties of ");
    scr_jb_puts(&b, recv->kind == SCR_DYN_UNDEF ? "undefined" : "null");
    scr_jb_puts(&b, " (setting '");
    for (size_t i = 0; i < key->len; i++) scr_jb_putc(&b, key->data[i]);
    scr_jb_puts(&b, "')");
  } else {
    scr_jb_puts(&b, "Cannot create property '");
    for (size_t i = 0; i < key->len; i++) scr_jb_putc(&b, key->data[i]);
    scr_jb_puts(&b, "' on ");
    scr_jb_puts(&b, scr_dyn_kind_name(recv));
    /* V8 quotes the primitive's own rendering after the kind — "on number
     * '5'", "on string 'abc'", "on boolean 'true'". Other kinds stop at
     * the kind word. */
    if (recv->kind == SCR_DYN_NUM) {
      char buf[32];
      size_t n = scr_f64_to_str(recv->v.num, buf);
      scr_jb_puts(&b, " '");
      scr_jb_write(&b, buf, n);
      scr_jb_putc(&b, '\'');
    } else if (recv->kind == SCR_DYN_STR) {
      scr_jb_puts(&b, " '");
      scr_jb_write(&b, recv->v.str->data, recv->v.str->len);
      scr_jb_putc(&b, '\'');
    } else if (recv->kind == SCR_DYN_BOOL) {
      scr_jb_puts(&b, recv->v.b ? " 'true'" : " 'false'");
    }
  }
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
}

/* Node's JSON.stringify over a dyn: object members holding undefined DROP,
 * array slots holding undefined print null. A bare undefined never arrives
 * (the record serializer drops the entry first); print null defensively.
 *
 * The nested twin of scr_dyn_json_write above — this one is reached only
 * from an emitted record serializer's OVERFLOW entries (an `unknown` index
 * signature), so it writes into an already-open object and answers void
 * instead of a presence flag. `_raw` is the walk with this position's
 * toJSON already applied; _keyed is the entry every recursion goes
 * through.
 *
 * DECLARED RESIDUAL: an overflow entry whose own toJSON answers undefined
 * prints `"k":null` where Node DROPS the key. The emitted walker writes
 * the key and colon before calling (its drop test is the raw entry's
 * SCR_DYN_UNDEF kind, which a hook's answer cannot reach from here), so
 * closing it means threading a presence flag back through two backends'
 * refcounted overflow loops. Nested positions INSIDE the entry are exact;
 * only the entry itself, only when it carries a toJSON, and only when that
 * toJSON answers undefined. */
static void scr_jb_put_dyn_raw(ScrJsonBuf *b, const ScrDyn *d);

static void scr_jb_put_dyn_keyed(ScrJsonBuf *b, const ScrDyn *d, const char *key, size_t key_len) {
  ScrDyn *sub = scr_dyn_json_tojson(d, key, key_len); /* +1 or NULL */
  if (sub == NULL) {
    if (scr_exc_pending()) return; /* the hook threw; the caller's check wins */
    scr_jb_put_dyn_raw(b, d);
    return;
  }
  /* Absent here is nested-position absent: null, the array-slot spelling
   * (see the DECLARED RESIDUAL above for the object-member spelling). */
  if (scr_dyn_json_absent(sub)) scr_jb_puts(b, "null");
  else scr_jb_put_dyn_raw(b, sub);
  scr_dyn_release(sub);
}

int scr_dyn_json_dropped(const ScrDyn *d) {
  return d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_FUNC;
}

void scr_jb_put_dyn(ScrJsonBuf *b, const ScrDyn *d) {
  scr_jb_put_dyn_keyed(b, d, "", 0); /* JSON's root key */
}

static void scr_jb_put_dyn_raw(ScrJsonBuf *b, const ScrDyn *d) {
  switch (d->kind) {
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF:
  case SCR_DYN_FUNC: /* JSON.stringify: functions serialize like undefined */
    scr_jb_puts(b, "null");
    return;
  case SCR_DYN_BOOL:
    scr_jb_puts(b, d->v.b ? "true" : "false");
    return;
  case SCR_DYN_NUM:
    scr_jb_put_f64(b, d->v.num);
    return;
  case SCR_DYN_STR:
    scr_jb_put_json_str(b, d->v.str);
    return;
  case SCR_DYN_BYTES: {
    /* Node's JSON.stringify over a typed array: the index-keyed object
     * form — {"0":1,"1":2}. u8 payloads only reach the checked-dynamic tree today. */
    scr_jb_putc(b, '{');
    for (size_t i = 0; i < d->v.bytes->len; i++) {
      if (i > 0) scr_jb_putc(b, ',');
      char idx[32];
      snprintf(idx, sizeof idx, "\"%zu\":%u", i, (unsigned)d->v.bytes->data[i]);
      scr_jb_puts(b, idx);
    }
    scr_jb_putc(b, '}');
    return;
  }
  case SCR_DYN_ARR: {
    SCR_VIEW_FRESH(d);
    /* SCR_JSON_REENTRANCY: length read once, like V8 — as above. */
    const size_t alen = d->v.arr.len;
    scr_jb_putc(b, '[');
    for (size_t i = 0; i < alen; i++) {
      if (i > 0) scr_jb_putc(b, ',');
      if (i >= d->v.arr.len) { /* the walk's own user code shrank it */
        scr_jb_puts(b, "null");
        continue;
      }
      /* The slot's toJSON key is its INDEX as a decimal string. */
      char ik[24];
      int ikn = snprintf(ik, sizeof ik, "%zu", i);
      /* PINNED across the hook — SCR_JSON_REENTRANCY, as above. */
      ScrDyn *el = scr_dyn_retain(d->v.arr.items[i]);
      scr_jb_put_dyn_keyed(b, el, ik, (size_t)ikn);
      scr_dyn_release(el);
      if (scr_exc_pending()) return; /* a slot threw; the caller unwinds */
    }
    scr_jb_putc(b, ']');
    return;
  }
  case SCR_DYN_PROMISE:
    /* No own enumerable properties — Node stringifies a promise as {}. */
    scr_jb_puts(b, "{}");
    return;
  case SCR_DYN_HANDLE: {
    if (scr_dyn_is_symbol(d)) { /* an array slot or a bare value: like undefined */
      scr_jb_puts(b, "null");
      return;
    }
    if (d->v.handle.tag == SCR_DYNH_TEXTCODEC) {
      scr_jb_puts(b, "{}"); /* no own enumerable property */
      return;
    }
    /* Node's JSON.stringify over these classes throws the circular-
     * structure TypeError with a V8 path dump we cannot reproduce —
     * fence loudly instead of a silent-wrong shape (SEMANTICS.md). */
    ScrJsonBuf m;
    scr_jb_init(&m);
    scr_jb_puts(&m, "JSON.stringify of a dynamic ");
    scr_jb_puts(&m, scr_dyn_handle_cls(d));
    scr_jb_puts(&m, " is not supported yet");
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&m));
    scr_jb_puts(b, "null"); /* the buffer never surfaces: the pending throw wins */
    return;
  }
  case SCR_DYN_ARRBUF:
    /* {} — an ArrayBuffer's own enumerable properties, of which there
     * are none. Unlike the OBJINST arm below this is not a fence
     * standing in for an unknown shape: the shape is known and empty. */
    scr_jb_puts(b, "{}");
    return;
  case SCR_DYN_MAP:
    /* {} — a Map's and a Set's own enumerable properties, of which there
     * are none either. The sibling writer's arm, same measurement. */
    scr_jb_puts(b, "{}");
    return;
  case SCR_DYN_PROXY: {
    ScrDyn *form = SCR_PX->json_form((ScrDyn *)d);
    if (form == NULL) {
      scr_jb_puts(b, "null"); /* the pending throw wins */
      return;
    }
    scr_jb_put_dyn_raw(b, form);
    scr_dyn_release(form);
    return;
  }
  case SCR_DYN_BIG:
    /* V8's own TypeError, not a scriptc fence — see the sibling writer. */
    scr_dyn_big_json_throw();
    scr_jb_puts(b, "null"); /* the buffer never surfaces: the throw wins */
    return;
  case SCR_DYN_OBJINST: {
    /* The sibling writer's arm, and the two must stay one answer: an
     * instance's own ENUMERABLE properties, the member table's rows.
     * Members ride scr_jb_put_dyn_keyed so a field's own toJSON hook runs
     * here exactly as it does for a plain object's member. A class with
     * NO table keeps the fence, and a cycle through a field is V8's
     * circular TypeError rather than an infinite recursion. */
    if (scr_dyn_objinst_has_props(d) || scr_dyn_objinst_error_rooted(d)) {
      bool unsup = false;
      ScrDyn *sn = scr_dyn_objinst_error_rooted(d) ? scr_dyn_objinst_error_snapshot(d, &unsup) : scr_dyn_objinst_snapshot(d, &unsup);
      if (sn != NULL) {
        if (!scr_jb_enter_named(b, d->v.inst.o, scr_dyn_objinst_ctor_name(d))) { scr_dyn_release(sn); scr_jb_puts(b, "null"); return; }
        scr_jb_putc(b, '{');
        bool pfirst = true;
        size_t *ord = scr_dyn_obj_key_order(sn);
        for (size_t oi = 0; oi < sn->v.obj.len; oi++) {
          const ScrDynEntry *e = &sn->v.obj.entries[ord != NULL ? ord[oi] : oi];
          ScrDyn *mv = scr_dyn_retain(e->value);
          if (scr_dyn_json_absent(mv)) { scr_dyn_release(mv); continue; }
          ScrStr *mk = scr_str_new(e->key, e->key_len);
          if (!pfirst) scr_jb_putc(b, ',');
          pfirst = false;
          scr_jb_put_json_str(b, mk);
          scr_jb_putc(b, ':');
          scr_jb_edge_key(b, mk);
          scr_jb_put_dyn_keyed(b, mv, mk->data, mk->len);
          scr_str_release(mk);
          scr_dyn_release(mv);
          if (scr_exc_pending()) break;
        }
        free(ord);
        scr_dyn_release(sn);
        scr_jb_putc(b, '}');
        scr_jb_leave(b);
        return;
      }
      if (!unsup) { scr_jb_puts(b, "null"); return; }
    }
    if (!scr_dyn_objinst_enumerable(d)) {
      scr_dyn_objinst_fence(d, "JSON.stringify");
      scr_jb_puts(b, "null"); /* the buffer never surfaces: the throw wins */
      return;
    }
    if (!scr_jb_enter_named(b, d->v.inst.o, scr_dyn_objinst_ctor_name(d))) { scr_jb_puts(b, "null"); return; }
    scr_jb_putc(b, '{');
    bool ifirst = true;
    const size_t inm = scr_dyn_objinst_member_count(d);
    for (size_t i = 0; i < inm; i++) {
      const ScrDynClassMember *m = scr_dyn_objinst_member_at(d, i);
      if (!m->enumerable || m->get == NULL) continue;
      ScrDyn *mv = m->get(d->v.inst.o); /* +1 */
      if (mv == NULL) { scr_jb_leave(b); return; } /* threw; pending */
      if (scr_dyn_json_absent(mv)) {
        scr_dyn_release(mv);
        continue;
      }
      ScrStr *mk = scr_str_new(m->name, m->len); /* +1, alive across the nested write */
      if (!ifirst) scr_jb_putc(b, ',');
      ifirst = false;
      scr_jb_put_json_str(b, mk);
      scr_jb_putc(b, ':');
      scr_jb_edge_key(b, mk);
      scr_jb_put_dyn_keyed(b, mv, mk->data, mk->len);
      scr_str_release(mk);
      scr_dyn_release(mv);
      if (scr_exc_pending()) { scr_jb_leave(b); return; }
    }
    scr_jb_putc(b, '}');
    scr_jb_leave(b);
    return;
  }
  case SCR_DYN_JSVAL: {
    /* The ENGINE's own JSON.stringify text splices in (toJSON protocols,
     * cycle TypeErrors — all the engine's, bridged catchably). An engine
     * FUNCTION serializes like the checked-dynamic tree's FUNC kind (dropped from objects
     * by the member loop below; null defensively elsewhere). */
    if (scr_dyn_isl_typeof_is(d, "function")) {
      scr_jb_puts(b, "null");
      return;
    }
    ScrStr *j = scr_dyn_jsval_ops()->to_json(d->v.jsval.cell);
    if (!j) return; /* bridged — the pending throw wins */
    for (size_t i = 0; i < j->len; i++) scr_jb_putc(b, j->data[i]);
    scr_str_release(j);
    return;
  }
  case SCR_DYN_OBJ: {
    {
      const ScrDyn *wp = scr_dyn_wrapper_prim(d);
      if (wp != NULL) {
        scr_jb_put_dyn_raw(b, wp);
        return;
      }
    }
    scr_jb_putc(b, '{');
    bool first = true;
    /* JS own-key order, not the entry table's insertion order: an enum
     * table's integer keys serialize first, ascending, exactly as Node
     * does (scr_dyn_obj_key_order). */
    size_t *ord = scr_dyn_obj_key_order(d);
    const size_t n = d->v.obj.len; /* SCR_JSON_REENTRANCY: `ord` is sized to this */
    for (size_t oi = 0; oi < n; oi++) {
      if (d->v.obj.len != n) break; /* the walk's own user code resized the table */
      const ScrDynEntry *e = &d->v.obj.entries[ord ? ord[oi] : oi];
      /* SNAPSHOT before any user code runs — `e` is not read again.
       * Keys escape exactly like string values (put_json_str quotes). */
      ScrStr *k = scr_str_new(e->key, e->key_len); /* +1 */
      /* The getter runs here too — util.format's `%j` is JSON.stringify
       * and cannot answer a different key set from it. */
      bool sl_skip = false;
      ScrDyn *mv = scr_dyn_obj_entry_read((ScrDyn *)d, e, &sl_skip); /* +1 or NULL */
      if (mv == NULL) {
        scr_str_release(k);
        if (sl_skip) continue;
        free(ord);
        return;
      }
      /* toJSON first, then the drop test on what it ANSWERED. */
      ScrDyn *sub = scr_dyn_json_tojson(mv, k->data, k->len); /* +1 or NULL */
      if (scr_exc_pending()) { /* the hook threw: propagate, do not swallow */
        if (sub) scr_dyn_release(sub);
        scr_dyn_release(mv);
        scr_str_release(k);
        free(ord);
        return;
      }
      const ScrDyn *val = sub ? sub : mv;
      if (scr_dyn_json_absent(val)) { /* undefined/function members drop, like Node */
        if (sub) scr_dyn_release(sub);
        scr_dyn_release(mv);
        scr_str_release(k);
        continue;
      }
      if (!first) scr_jb_putc(b, ',');
      first = false;
      scr_jb_put_json_str(b, k);
      scr_jb_putc(b, ':');
      scr_jb_put_dyn_raw(b, val); /* absence already decided above */
      if (sub) scr_dyn_release(sub);
      scr_dyn_release(mv);
      scr_str_release(k);
      if (scr_exc_pending()) { /* a nested member threw */
        free(ord);
        return;
      }
    }
    free(ord);
    scr_jb_putc(b, '}');
    return;
  }
  }
  scr_trap("scriptc: internal error: invalid dyn kind\n");
}

/* ── dynCheck failure path ─────────────────────────────────────────────── */

static void scr_dyn_path_render(ScrJsonBuf *b, const ScrDynPath *p) {
  if (!p) {
    scr_jb_putc(b, '$');
    return;
  }
  scr_dyn_path_render(b, p->parent);
  if (p->key) {
    scr_jb_putc(b, '.');
    scr_jb_puts(b, p->key + (p->key[0] == '\001')); /* \001 marks a connect option */
  } else {
    char idx[32];
    snprintf(idx, sizeof idx, "[%zu]", p->index);
    scr_jb_puts(b, idx);
  }
}

const char *scr_dyn_kind_name(const ScrDyn *d) {
  if (!d) return "undefined"; /* a missing object member */
  switch (d->kind) {
  case SCR_DYN_NULL: return "null";
  case SCR_DYN_BOOL: return "boolean";
  case SCR_DYN_NUM: return "number";
  case SCR_DYN_STR: return "string";
  case SCR_DYN_ARR: return "array";
  case SCR_DYN_OBJ: return "object";
  case SCR_DYN_UNDEF: return "undefined";
  case SCR_DYN_BYTES: return "Uint8Array";
  case SCR_DYN_FUNC: return "function";
  case SCR_DYN_ARRBUF: return "ArrayBuffer"; /* "got ArrayBuffer" */
  case SCR_DYN_BIG: return "bigint"; /* "got bigint" — the typeof word,
    * because a bigint is a primitive with no class to name */
  case SCR_DYN_HANDLE: return scr_dyn_handle_cls(d); /* "got IncomingMessage" */
  case SCR_DYN_OBJINST: return scr_dyn_objinst_cls(d); /* "got Readable" */
  case SCR_DYN_MAP: return scr_dyn_map_cls(d); /* "got Map" / "got Set" —
    * and this is the arm that makes the kind's whole point READABLE:
    * `u as Map<string,number>` over a boxed Set<string> fails with
    * "expected Map at $, got Set" instead of unwrapping into the wrong
    * slot. Two DIFFERENT map types still both say "Map", which is what
    * Node's own vocabulary has to offer; the path names the site. */
  case SCR_DYN_PROMISE: return "Promise"; /* "got Promise" */
  case SCR_DYN_PROXY: return "Proxy";
  case SCR_DYN_JSVAL: return "an island value"; /* "got an island value" — validated
    * extraction of engine-held values has no armed route yet (lane
    * dom-jsval-long-tail); the failure names the world honestly. */
  }
  return "unknown";
}

void scr_dyn_check_fail(const ScrDynPath *path, const char *want, const ScrDyn *got) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "expected ");
  scr_jb_puts(&b, want);
  scr_jb_puts(&b, " at ");
  scr_dyn_path_render(&b, path);
  scr_jb_puts(&b, ", got ");
  scr_jb_puts(&b, scr_dyn_kind_name(got));
  const ScrDynPath *root = path;
  while (root != NULL && root->parent != NULL) root = root->parent;
  if (root != NULL && root->key != NULL && root->key[0] == '\001')
    scr_jb_puts(&b, " (a net / tls connect option: Node does not check its declared type and goes on with the value)");
  /* A real TypeError instance: catch bindings narrow it with instanceof
   * and read the path off e.message; the uncaught line ("Uncaught
   * TypeError: expected ...") is byte-identical to the old string form. */
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
}

bool scr_dyn_fn_is_sig(const ScrDyn *d, const ScrStr *sig) {
  return d != NULL && d->kind == SCR_DYN_FUNC && strlen(scr_dyn_fn_sig(d)) == sig->len && memcmp(scr_dyn_fn_sig(d), sig->data, sig->len) == 0;
}

void scr_dyn_require_fn(const ScrDyn *member, const ScrStr *name, bool absent_ok) {
  if (absent_ok && (member == NULL || member->kind == SCR_DYN_UNDEF)) return;
  if (member != NULL && (member->kind == SCR_DYN_FUNC || scr_dyn_isl_typeof_is(member, "function"))) return;
  ScrDynPath p = {NULL, name->data, 0};
  scr_dyn_check_fail(&p, "function", member);
}

/* ── parser ────────────────────────────────────────────────────────────── */

#define SCR_JSON_MAX_DEPTH 1000

struct ScrJsonSrc;
typedef struct {
  const char *s;
  size_t len;
  size_t pos;
  int depth;
  /* Optional source recorder (JSON.parse with a reviver, whose third
   * argument carries the source text of every primitive). NULL on the
   * ordinary path. */
  struct ScrJsonSrc *rec;
} ScrJsonP;

static void scr_json_throw(const char *msg) {
  scr_throw_error_msg(SCR_ERR_SYNTAX, msg, strlen(msg));
}

/* Error texts follow V8's json-parser.cc. V8 counts positions, columns and
 * excerpts in UTF-16 code units, and a lone surrogate prints as U+FFFD; the
 * source here is UTF-8, so the error path rescans it into units. */
#define SCR_JSON_CTX 10
#define SCR_JSON_WIN 64

typedef struct {
  char *b;
  size_t n, cap;
} ScrJsonMsg;

static void scr_jm_c(ScrJsonMsg *m, int c) {
  if (m->n + 1 < m->cap) m->b[m->n++] = (char)c;
}

static void scr_jm_s(ScrJsonMsg *m, const char *s) {
  while (*s) scr_jm_c(m, *s++);
}

static void scr_jm_num(ScrJsonMsg *m, size_t v) {
  char t[24];
  snprintf(t, sizeof t, "%zu", v);
  scr_jm_s(m, t);
}

/* Units [0, n) as UTF-8; a surrogate pair inside the window is one code
 * point, any other surrogate unit (a cut pair, a lone half) is U+FFFD. */
static void scr_jm_units(ScrJsonMsg *m, const uint16_t *w, size_t n) {
  for (size_t i = 0; i < n; i++) {
    uint32_t cp = w[i];
    if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < n && w[i + 1] >= 0xDC00 && w[i + 1] <= 0xDFFF) {
      cp = 0x10000 + ((cp - 0xD800) << 10) + ((uint32_t)w[i + 1] - 0xDC00);
      i++;
    } else if (cp >= 0xD800 && cp <= 0xDFFF) {
      cp = 0xFFFD;
    }
    if (cp < 0x80) {
      scr_jm_c(m, (int)cp);
    } else if (cp < 0x800) {
      scr_jm_c(m, (int)(0xC0 | (cp >> 6)));
      scr_jm_c(m, (int)(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
      scr_jm_c(m, (int)(0xE0 | (cp >> 12)));
      scr_jm_c(m, (int)(0x80 | ((cp >> 6) & 0x3F)));
      scr_jm_c(m, (int)(0x80 | (cp & 0x3F)));
    } else {
      scr_jm_c(m, (int)(0xF0 | (cp >> 18)));
      scr_jm_c(m, (int)(0x80 | ((cp >> 12) & 0x3F)));
      scr_jm_c(m, (int)(0x80 | ((cp >> 6) & 0x3F)));
      scr_jm_c(m, (int)(0x80 | (cp & 0x3F)));
    }
  }
}

/* One pass over the UTF-8 source: *total is its length in UTF-16 units,
 * *upos the unit index of byte offset `at`, and the units with index in
 * [a, b) are copied to win[k - a]. */
static void scr_json_scan(const char *s, size_t len, size_t at, size_t a, size_t b,
                          uint16_t *win, size_t *total, size_t *upos) {
  size_t i = 0, u = 0;
  bool found = false;
  *upos = 0;
  while (i < len) {
    if (!found && i >= at) {
      *upos = u;
      found = true;
    }
    unsigned char c = (unsigned char)s[i];
    uint32_t cp;
    size_t adv;
    if (c < 0x80) {
      cp = c;
      adv = 1;
    } else if (c < 0xE0 && i + 1 < len) {
      cp = ((uint32_t)(c & 0x1F) << 6) | ((unsigned char)s[i + 1] & 0x3F);
      adv = 2;
    } else if (c < 0xF0 && i + 2 < len) {
      cp = ((uint32_t)(c & 0x0F) << 12) | (((unsigned char)s[i + 1] & 0x3F) << 6) |
           ((unsigned char)s[i + 2] & 0x3F);
      adv = 3;
    } else if (c >= 0xF0 && i + 3 < len) {
      cp = ((uint32_t)(c & 0x07) << 18) | (((unsigned char)s[i + 1] & 0x3F) << 12) |
           (((unsigned char)s[i + 2] & 0x3F) << 6) | ((unsigned char)s[i + 3] & 0x3F);
      adv = 4;
    } else {
      break;
    }
    if (cp >= 0x10000) {
      uint32_t hi = 0xD800 + ((cp - 0x10000) >> 10), lo = 0xDC00 + ((cp - 0x10000) & 0x3FF);
      if (u >= a && u < b) win[u - a] = (uint16_t)hi;
      if (u + 1 >= a && u + 1 < b) win[u + 1 - a] = (uint16_t)lo;
      u += 2;
    } else {
      if (u >= a && u < b) win[u - a] = (uint16_t)cp;
      u++;
    }
    i += adv;
  }
  if (!found) *upos = u;
  *total = u;
}

/* "<what> at position N (line L column C)": V8's line/column rule. CR LF is
 * one break, a lone CR or LF is one break; the column is 1 plus the units
 * since the last break. */
static void scr_json_throw_loc(const ScrJsonP *p, const char *what, size_t at) {
  size_t total, upos, line = 1, lb = 0, u = 0, i = 0;
  scr_json_scan(p->s, p->len, at, 0, 0, NULL, &total, &upos);
  while (i < at) {
    unsigned char c = (unsigned char)p->s[i];
    if (c == '\r' && i + 1 < at && p->s[i + 1] == '\n') {
      u += 2;
      i += 2;
      line++;
      lb = u;
      continue;
    }
    if (c == '\r' || c == '\n') {
      u++;
      i++;
      line++;
      lb = u;
      continue;
    }
    if (c >= 0xF0) u += 2;
    else if ((c & 0xC0) != 0x80) u += 1;
    i++;
  }
  char buf[256];
  ScrJsonMsg m = {buf, 0, sizeof buf};
  scr_jm_s(&m, what);
  scr_jm_s(&m, " at position ");
  scr_jm_num(&m, upos);
  scr_jm_s(&m, " (line ");
  scr_jm_num(&m, line);
  scr_jm_s(&m, " column ");
  scr_jm_num(&m, 1 + (u - lb));
  scr_jm_c(&m, ')');
  scr_throw_error_msg(SCR_ERR_SYNTAX, m.b, m.n);
}

/* "<what> in JSON at position N (line L column C)". */
static void scr_json_throw_pos(const ScrJsonP *p, const char *what, size_t at) {
  char buf[128];
  snprintf(buf, sizeof buf, "%s in JSON", what);
  scr_json_throw_loc(p, buf, at);
}

/* V8's ReportUnexpectedCharacter / ReportUnexpectedToken for the character at
 * byte offset `at`: a token class of its own for a string or a number, the
 * end-of-input text at the end, and otherwise the offending character with
 * an excerpt (the whole source when short, else 10 units either side). */
static void scr_json_unexpected(const ScrJsonP *p, size_t at) {
  if (at >= p->len) {
    scr_json_throw("Unexpected end of JSON input");
    return;
  }
  char c = p->s[at];
  if (c == '"') {
    scr_json_throw_pos(p, "Unexpected string", at);
    return;
  }
  if (c == '-' || (c >= '0' && c <= '9')) {
    scr_json_throw_pos(p, "Unexpected number", at);
    return;
  }
  size_t total, upos;
  scr_json_scan(p->s, p->len, at, 0, 0, NULL, &total, &upos);
  uint16_t win[SCR_JSON_WIN];
  char buf[320];
  ScrJsonMsg m = {buf, 0, sizeof buf};
  /* IsSpecialString: the whole source is one of these texts. */
  static const char *const special[] = {"[object Object]", "NaN", "Infinity", "undefined"};
  for (size_t k = 0; k < sizeof special / sizeof special[0]; k++) {
    if (p->len == strlen(special[k]) && memcmp(p->s, special[k], p->len) == 0) {
      size_t scratch2;
      scr_json_scan(p->s, p->len, 0, 0, total, win, &total, &scratch2);
      scr_jm_c(&m, '"');
      scr_jm_units(&m, win, total);
      scr_jm_s(&m, "\" is not valid JSON");
      scr_throw_error_msg(SCR_ERR_SYNTAX, m.b, m.n);
      return;
    }
  }
  size_t a, b;
  int form; /* 0 short, 1 start, 2 surround, 3 end */
  if (total < 2 * SCR_JSON_CTX + 1) {
    a = 0;
    b = total;
    form = 0;
  } else if (upos < SCR_JSON_CTX) {
    a = 0;
    b = upos + SCR_JSON_CTX;
    form = 1;
  } else if (upos < total - SCR_JSON_CTX) {
    a = upos - SCR_JSON_CTX;
    b = upos + SCR_JSON_CTX;
    form = 2;
  } else {
    a = upos - SCR_JSON_CTX;
    b = total;
    form = 3;
  }
  uint16_t tok[1];
  size_t scratch;
  scr_json_scan(p->s, p->len, 0, upos, upos + 1, tok, &total, &scratch);
  scr_jm_s(&m, "Unexpected token '");
  scr_jm_units(&m, tok, 1);
  scr_jm_s(&m, "', ");
  scr_json_scan(p->s, p->len, 0, a, b, win, &total, &scratch);
  if (form == 2 || form == 3) scr_jm_s(&m, "...");
  scr_jm_c(&m, '"');
  scr_jm_units(&m, win, b - a);
  scr_jm_c(&m, '"');
  if (form == 1 || form == 2) scr_jm_s(&m, "...");
  scr_jm_s(&m, " is not valid JSON");
  scr_throw_error_msg(SCR_ERR_SYNTAX, m.b, m.n);
}

static void scr_json_ws(ScrJsonP *p) {
  while (p->pos < p->len) {
    char c = p->s[p->pos];
    if (c == ' ' || c == '\t' || c == '\n' || c == '\r') p->pos++;
    else break;
  }
}

/* Append the UTF-8 encoding of cp (valid scalar values only — callers map
 * lone surrogates to U+FFFD first). */
static void scr_json_put_cp(ScrJsonBuf *b, uint32_t cp) {
  if (cp < 0x80) {
    scr_jb_putc(b, (char)cp);
  } else if (cp < 0x800) {
    scr_jb_putc(b, (char)(0xC0 | (cp >> 6)));
    scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
  } else if (cp < 0x10000) {
    scr_jb_putc(b, (char)(0xE0 | (cp >> 12)));
    scr_jb_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
    scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
  } else {
    scr_jb_putc(b, (char)(0xF0 | (cp >> 18)));
    scr_jb_putc(b, (char)(0x80 | ((cp >> 12) & 0x3F)));
    scr_jb_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
    scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
  }
}

/* Four hex digits at pos, or -1 (throws). */
static int32_t scr_json_hex4(ScrJsonP *p) {
  uint32_t v = 0;
  for (int i = 0; i < 4; i++) {
    if (p->pos + (size_t)i >= p->len) {
      scr_json_throw_pos(p, "Bad Unicode escape", p->len);
      return -1;
    }
    char c = p->s[p->pos + (size_t)i];
    uint32_t digit;
    if (c >= '0' && c <= '9') digit = (uint32_t)(c - '0');
    else if (c >= 'a' && c <= 'f') digit = (uint32_t)(c - 'a' + 10);
    else if (c >= 'A' && c <= 'F') digit = (uint32_t)(c - 'A' + 10);
    else {
      scr_json_throw_pos(p, "Bad Unicode escape", p->pos + (size_t)i);
      return -1;
    }
    v = v * 16 + digit;
  }
  p->pos += 4;
  return (int32_t)v;
}

/* Fast scan of the string literal at p->pos (the opening quote): when it
 * contains no escapes, sets *span and *span_len to the raw bytes inside the
 * quotes, consumes the literal and returns 1. An escape returns 0 with
 * p->pos still at the opening quote (the slow path re-parses). A control
 * character or missing close quote throws (same message and position the
 * slow path would produce) and returns -1. */
static int scr_json_string_span(ScrJsonP *p, const char **span,
                                 size_t *span_len) {
  size_t i = p->pos + 1;
  while (i < p->len) {
    unsigned char c = (unsigned char)p->s[i];
    if (c == '"') {
      *span = p->s + p->pos + 1;
      *span_len = i - (p->pos + 1);
      p->pos = i + 1;
      return 1;
    }
    if (c == '\\') return 0;
    if (c < 0x20) {
      scr_json_throw_pos(p, "Bad control character in string literal", i);
      return -1;
    }
    i++;
  }
  scr_json_throw_pos(p, "Unterminated string", p->len);
  return -1;
}

/* Slow path: parses the string literal at p->pos (the opening quote),
 * decoding escapes, into a +1 ScrStr. NULL on error (thrown). */
static ScrStr *scr_json_string_slow(ScrJsonP *p) {
  size_t open = p->pos;
  p->pos++; /* opening quote */
  ScrJsonBuf b;
  scr_jb_init(&b);
  for (;;) {
    if (p->pos >= p->len) {
      scr_jb_dispose(&b);
      scr_json_throw_pos(p, "Unterminated string", p->len);
      return NULL;
    }
    unsigned char c = (unsigned char)p->s[p->pos];
    if (c == '"') {
      p->pos++;
      return scr_jb_finish(&b);
    }
    if (c < 0x20) {
      scr_jb_dispose(&b);
      scr_json_throw_pos(p, "Bad control character in string literal", p->pos);
      return NULL;
    }
    if (c != '\\') {
      scr_jb_putc(&b, (char)c); /* raw UTF-8 passes through */
      p->pos++;
      continue;
    }
    p->pos++; /* backslash */
    if (p->pos >= p->len) {
      scr_jb_dispose(&b);
      scr_json_throw("Unexpected end of JSON input");
      return NULL;
    }
    char e = p->s[p->pos];
    switch (e) {
    case '"': scr_jb_putc(&b, '"'); p->pos++; break;
    case '\\': scr_jb_putc(&b, '\\'); p->pos++; break;
    case '/': scr_jb_putc(&b, '/'); p->pos++; break;
    case 'b': scr_jb_putc(&b, '\b'); p->pos++; break;
    case 'f': scr_jb_putc(&b, '\f'); p->pos++; break;
    case 'n': scr_jb_putc(&b, '\n'); p->pos++; break;
    case 'r': scr_jb_putc(&b, '\r'); p->pos++; break;
    case 't': scr_jb_putc(&b, '\t'); p->pos++; break;
    case 'u': {
      p->pos++;
      int32_t cp = scr_json_hex4(p);
      if (cp < 0) {
        scr_jb_dispose(&b);
        return NULL;
      }
      if (cp >= 0xD800 && cp <= 0xDBFF) {
        /* High surrogate: combine with a following \uDC00-\uDFFF; a lone
         * surrogate becomes U+FFFD (house policy: strings stay well-formed
         * UTF-8 — JS would keep the lone surrogate; see SEMANTICS.md). */
        if (p->len - p->pos >= 2 && p->s[p->pos] == '\\' && p->s[p->pos + 1] == 'u') {
          size_t save = p->pos;
          p->pos += 2;
          int32_t lo = scr_json_hex4(p);
          if (lo < 0) {
            scr_jb_dispose(&b);
            return NULL;
          }
          if (lo >= 0xDC00 && lo <= 0xDFFF) {
            uint32_t combined =
                0x10000 + (((uint32_t)cp - 0xD800) << 10) + ((uint32_t)lo - 0xDC00);
            scr_json_put_cp(&b, combined);
            break;
          }
          /* Not a low surrogate: emit U+FFFD, reparse the escape normally. */
          p->pos = save;
          scr_json_put_cp(&b, 0xFFFD);
          break;
        }
        scr_json_put_cp(&b, 0xFFFD);
        break;
      }
      if (cp >= 0xDC00 && cp <= 0xDFFF) {
        scr_json_put_cp(&b, 0xFFFD); /* lone low surrogate */
        break;
      }
      scr_json_put_cp(&b, (uint32_t)cp);
      break;
    }
    default:
      scr_jb_dispose(&b);
      scr_json_throw_pos(p, "Bad escaped character", p->pos);
      return NULL;
    }
  }
}

/* String literal at p->pos as a +1 ScrStr (span fast path, escapes via the
 * slow path). NULL on error (thrown). */
static ScrStr *scr_json_string_scr(ScrJsonP *p) {
  const char *span;
  size_t span_len;
  int r = scr_json_string_span(p, &span, &span_len);
  if (r < 0) return NULL;
  if (r > 0) return scr_str_new(span, span_len);
  return scr_json_string_slow(p);
}

static ScrDyn *scr_json_value(ScrJsonP *p);

/* Exact powers of ten: 10^k is an exact double for k <= 22. */
static const double scr_json_pow10[23] = {
    1e0,  1e1,  1e2,  1e3,  1e4,  1e5,  1e6,  1e7,  1e8,  1e9,  1e10, 1e11,
    1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22};

static ScrDyn *scr_json_number(ScrJsonP *p) {
  size_t start = p->pos;
  /* Grammar validation and value accumulation in one pass. Clinger's fast
   * path: with at most 15 significant digits the mantissa is exact in a
   * double, and scaling by an exact power of ten (|exp| <= 22) rounds
   * once — bit-identical to strtod. Everything else falls back. */
  uint64_t mant = 0;
  int ndig = 0;   /* significant digits folded into mant */
  int exp10 = 0;  /* decimal exponent (fraction shift + explicit exponent) */
  bool neg = false, precise = true;
  if (p->s[p->pos] == '-') {
    neg = true;
    p->pos++;
    if (p->pos >= p->len || p->s[p->pos] < '0' || p->s[p->pos] > '9') {
      scr_json_throw_pos(p, "No number after minus sign", p->pos);
      return NULL;
    }
  }
  if (p->s[p->pos] == '0') {
    p->pos++;
    if (p->pos < p->len && p->s[p->pos] >= '0' && p->s[p->pos] <= '9') {
      scr_json_unexpected(p, p->pos);
      return NULL;
    }
  } else {
    while (p->pos < p->len && p->s[p->pos] >= '0' && p->s[p->pos] <= '9') {
      if (ndig < 15) {
        mant = mant * 10 + (uint64_t)(p->s[p->pos] - '0');
        ndig++;
      } else {
        precise = false;
      }
      p->pos++;
    }
  }
  if (p->pos < p->len && p->s[p->pos] == '.') {
    p->pos++;
    if (p->pos >= p->len || p->s[p->pos] < '0' || p->s[p->pos] > '9') {
      scr_json_throw_pos(p, "Unterminated fractional number", p->pos);
      return NULL;
    }
    while (p->pos < p->len && p->s[p->pos] >= '0' && p->s[p->pos] <= '9') {
      unsigned digit = (unsigned)(p->s[p->pos] - '0');
      if (mant == 0 && digit == 0) {
        exp10--; /* leading fractional zeros scale without a digit */
      } else if (ndig < 15) {
        mant = mant * 10 + digit;
        ndig++;
        exp10--;
      } else {
        precise = false;
      }
      p->pos++;
    }
  }
  if (p->pos < p->len && (p->s[p->pos] == 'e' || p->s[p->pos] == 'E')) {
    p->pos++;
    bool eneg = false;
    if (p->pos < p->len && (p->s[p->pos] == '+' || p->s[p->pos] == '-')) {
      eneg = p->s[p->pos] == '-';
      p->pos++;
    }
    if (p->pos >= p->len || p->s[p->pos] < '0' || p->s[p->pos] > '9') {
      scr_json_throw_pos(p, "Exponent part is missing a number", p->pos);
      return NULL;
    }
    int ev = 0;
    while (p->pos < p->len && p->s[p->pos] >= '0' && p->s[p->pos] <= '9') {
      if (ev < 100000) ev = ev * 10 + (p->s[p->pos] - '0');
      p->pos++;
    }
    exp10 += eneg ? -ev : ev;
  }
  if (precise && exp10 >= -22 && exp10 <= 22) {
    double v = (double)mant; /* exact: mant < 10^15 < 2^53 */
    if (exp10 > 0) v *= scr_json_pow10[exp10];
    else if (exp10 < 0) v /= scr_json_pow10[-exp10];
    return scr_dyn_new_num_kept(neg ? -v : v); /* a small integer is the shared box; "-0" stays a fresh -0 */
  }
  /* The validated span re-parses with strtod (correctly rounded, and the
   * grammar above is a strict subset of what strtod accepts). The ScrStr
   * data is NUL-terminated, and strtod stops at the first non-number char,
   * so parsing from `start` reads exactly the validated token. */
  return scr_dyn_new_num_kept(strtod(p->s + start, NULL));
}

static bool scr_json_lit(ScrJsonP *p, const char *word, size_t n) {
  for (size_t i = 1; i < n; i++) {
    size_t at = p->pos + i;
    if (at >= p->len) {
      scr_json_throw("Unexpected end of JSON input");
      return false;
    }
    if (p->s[at] != word[i]) {
      scr_json_unexpected(p, at);
      return false;
    }
  }
  p->pos += n;
  return true;
}

static ScrDyn *scr_json_array(ScrJsonP *p) {
  p->pos++; /* '[' */
  ScrDyn *arr = scr_dyn_alloc(SCR_DYN_ARR);
  scr_json_ws(p);
  if (p->pos < p->len && p->s[p->pos] == ']') {
    p->pos++;
    return arr;
  }
  for (;;) {
    ScrDyn *item = scr_json_value(p);
    if (!item) {
      scr_dyn_release(arr);
      return NULL;
    }
    scr_dyn_arr_push(arr, item);
    scr_json_ws(p);
    if (p->s[p->pos] == ',') {
      p->pos++;
      continue;
    }
    if (p->s[p->pos] == ']') {
      p->pos++;
      return arr;
    }
    scr_dyn_release(arr);
    scr_json_throw_pos(p, "Expected ',' or ']' after array element", p->pos);
    return NULL;
  }
}

static ScrDyn *scr_json_object(ScrJsonP *p) {
  p->pos++; /* '{' */
  ScrDyn *obj = scr_dyn_alloc(SCR_DYN_OBJ);
  scr_json_ws(p);
  if (p->pos < p->len && p->s[p->pos] == '}') {
    p->pos++;
    return obj;
  }
  bool after_comma = false;
  for (;;) {
    scr_json_ws(p);
    if (p->pos >= p->len || p->s[p->pos] != '"') {
      scr_dyn_release(obj);
      if (after_comma) scr_json_throw_pos(p, "Expected double-quoted property name", p->pos);
      else scr_json_throw_pos(p, "Expected property name or '}'", p->pos);
      return NULL;
    }
    /* Key: fast span path (no escapes) copies straight into the malloc'd
     * key buffer; the slow path decodes into a ScrStr first. */
    size_t key_len = 0;
    char *key;
    {
      const char *span;
      size_t span_len;
      int r = scr_json_string_span(p, &span, &span_len);
      if (r < 0) {
        scr_dyn_release(obj);
        return NULL;
      }
      if (r > 0) {
#ifdef SCR_DYNCEN_ON
        scr_dyncen_note_korigin(SCR_DYNCEN_KO_PARSE);
#endif
        key = scr_json_key_alloc(span_len);
        memcpy(key, span, span_len);
        key[span_len] = '\0';
        key_len = span_len;
      } else {
        ScrStr *ks = scr_json_string_slow(p);
        if (!ks) {
          scr_dyn_release(obj);
          return NULL;
        }
#ifdef SCR_DYNCEN_ON
        scr_dyncen_note_korigin(SCR_DYNCEN_KO_PARSE);
#endif
        key = scr_json_key_alloc(ks->len);
        memcpy(key, ks->data, ks->len + 1);
        key_len = ks->len;
        scr_str_release(ks);
      }
    }
    scr_json_ws(p);
    if (p->pos >= p->len || p->s[p->pos] != ':') {
      free(key);
      scr_dyn_release(obj);
      scr_json_throw_pos(p, "Expected ':' after property name", p->pos);
      return NULL;
    }
    p->pos++; /* ':' */
    ScrDyn *value = scr_json_value(p);
    if (!value) {
      free(key);
      scr_dyn_release(obj);
      return NULL;
    }
    scr_dyn_obj_put(obj, key, key_len, value); /* later duplicate keys win */
    scr_json_ws(p);
    if (p->s[p->pos] == ',') {
      p->pos++;
      after_comma = true;
      continue;
    }
    if (p->s[p->pos] == '}') {
      p->pos++;
      return obj;
    }
    scr_dyn_release(obj);
    scr_json_throw_pos(p, "Expected ',' or '}' after property value", p->pos);
    return NULL;
  }
}

static ScrDyn *scr_json_value_inner(ScrJsonP *p);
static void scr_json_src_add(struct ScrJsonSrc *rec, const ScrDyn *node, size_t start, size_t len);

static ScrDyn *scr_json_value(ScrJsonP *p) {
  if (p->rec == NULL) return scr_json_value_inner(p);
  scr_json_ws(p);
  const size_t start = p->pos;
  ScrDyn *d = scr_json_value_inner(p);
  if (d != NULL && d->kind != SCR_DYN_OBJ && d->kind != SCR_DYN_ARR) {
    scr_json_src_add(p->rec, d, start, p->pos - start);
  }
  return d;
}

static ScrDyn *scr_json_value_inner(ScrJsonP *p) {
  scr_json_ws(p);
  if (p->pos >= p->len) {
    scr_json_throw("Unexpected end of JSON input");
    return NULL;
  }
  char c = p->s[p->pos];
  if (c == '{' || c == '[') {
    /* The depth cap below bounds the recursion by COUNT; this bounds it by
     * the stack the parse is actually running on. A fiber reserves 1 MiB
     * and an instrumented frame is several times a plain one, so 1000
     * levels can exhaust a stack well before the count does (a sanitized
     * Windows test binary on the 1 MiB main stack died with a hard
     * stack-overflow instead of reaching the cap). Same RangeError, same
     * catchable path; a no-op wherever SCR_STACK_LOW() has no floor. */
    if (SCR_STACK_LOW()) {
      scr_stack_exhausted();
      return NULL;
    }
    if (++p->depth > SCR_JSON_MAX_DEPTH) {
      /* JS overflows the engine stack here (RangeError); a native recursive
       * descent must cap instead. Same message and kind, catchable. */
      const char msg[] = "Maximum call stack size exceeded";
      scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
      return NULL;
    }
    ScrDyn *d = c == '{' ? scr_json_object(p) : scr_json_array(p);
    p->depth--;
    return d;
  }
  if (c == '"') {
    ScrStr *sv = scr_json_string_scr(p);
    if (!sv) return NULL;
    ScrDyn *d = scr_dyn_alloc(SCR_DYN_STR);
    d->v.str = sv;
    return d;
  }
  if (c == 't') {
    if (!scr_json_lit(p, "true", 4)) return NULL;
    return scr_dyn_new_bool(true);
  }
  if (c == 'f') {
    if (!scr_json_lit(p, "false", 5)) return NULL;
    return scr_dyn_new_bool(false);
  }
  if (c == 'n') {
    if (!scr_json_lit(p, "null", 4)) return NULL;
    return scr_dyn_new_null();
  }
  if (c == '-' || (c >= '0' && c <= '9')) return scr_json_number(p);
  scr_json_unexpected(p, p->pos);
  return NULL;
}

ScrDyn *scr_json_parse(ScrStr *text) {
  ScrJsonP p = { text->data, text->len, 0, 0 };
  scr_ph_arm();
  scr_json_ws(&p);
  if (p.pos >= p.len) {
    scr_json_throw("Unexpected end of JSON input");
    return NULL;
  }
  ScrDyn *d = scr_json_value(&p);
  if (!d) return NULL;
  scr_json_ws(&p);
  if (p.pos < p.len) {
    scr_dyn_release(d);
    scr_json_throw_loc(&p, "Unexpected non-whitespace character after JSON", p.pos);
    return NULL;
  }
  return d;
}

/* ── JSON.parse with a reviver ────────────────────────────────────────
 * ECMA-262 JSON.parse step 7 (InternalizeJSONProperty) plus the
 * source-text-access proposal V8 ships (Node >= 22): the reviver is called
 * (this = holder) with (key, value, context) bottom-up, and for a PRIMITIVE
 * that is still the value the parse produced, context.source is the exact
 * source text of the token ({} for arrays, objects and changed values). A
 * reviver result of undefined deletes the member; an array element has no
 * hole representation in the checked-dynamic tree (the project's
 * holes-are-undefined stance), so it becomes undefined. */
typedef struct ScrJsonSrcEnt {
  const ScrDyn *node;
  size_t start, len;
} ScrJsonSrcEnt;
typedef struct ScrJsonSrc {
  ScrJsonSrcEnt *ents;
  size_t n, cap;
  size_t *table; /* open addressing over ents indices + 1 (0 = empty) */
  size_t tcap;
} ScrJsonSrc;

static void scr_json_src_add(ScrJsonSrc *rec, const ScrDyn *node, size_t start, size_t len) {
  if (rec->n == rec->cap) {
    rec->cap = rec->cap ? rec->cap * 2 : 64;
    rec->ents = (ScrJsonSrcEnt *)realloc(rec->ents, rec->cap * sizeof *rec->ents);
    if (rec->ents == NULL) abort();
  }
  rec->ents[rec->n].node = node;
  rec->ents[rec->n].start = start;
  rec->ents[rec->n].len = len;
  rec->n++;
}

static size_t scr_json_src_hash(const ScrDyn *node, size_t mask) {
  return (size_t)(((uintptr_t)node >> 4) * 11400714819323198485ull >> 20) & mask;
}

static void scr_json_src_index(ScrJsonSrc *rec) {
  size_t cap = 16;
  while (cap < rec->n * 2) cap <<= 1;
  rec->table = (size_t *)calloc(cap, sizeof *rec->table);
  if (rec->table == NULL) abort();
  rec->tcap = cap;
  for (size_t i = 0; i < rec->n; i++) {
    size_t h = scr_json_src_hash(rec->ents[i].node, cap - 1);
    while (rec->table[h] != 0) h = (h + 1) & (cap - 1);
    rec->table[h] = i + 1;
  }
}

static const ScrJsonSrcEnt *scr_json_src_find(const ScrJsonSrc *rec, const ScrDyn *node) {
  if (rec->tcap == 0) return NULL;
  size_t h = scr_json_src_hash(node, rec->tcap - 1);
  while (rec->table[h] != 0) {
    const ScrJsonSrcEnt *e = &rec->ents[rec->table[h] - 1];
    if (e->node == node) return e;
    h = (h + 1) & (rec->tcap - 1);
  }
  return NULL;
}

typedef struct {
  ScrDyn *reviver;
  const ScrJsonSrc *src;
  const char *text;
} ScrJsonRevive;

/* InternalizeJSONProperty(holder, name): +1 result or NULL with the
 * exception pending. `name` is borrowed. */
static ScrDyn *scr_json_internalize(ScrJsonRevive *rv, ScrDyn *holder, ScrStr *name) {
  if (SCR_STACK_LOW()) {
    scr_stack_exhausted();
    return NULL;
  }
  ScrDyn *val;
  if (holder->kind == SCR_DYN_ARR) {
    val = scr_dyn_arr_at(holder, strtod(name->data, NULL));
  } else {
    ScrDyn *m = scr_dyn_obj_get(holder, name->data, name->len);
    val = scr_dyn_retain(m != NULL ? m : scr_dyn_undefined());
  }
  ScrDyn *ctx = scr_dyn_new_obj();
  if (val->kind == SCR_DYN_ARR) {
    const double n = scr_dyn_arr_len(val);
    for (double i = 0; i < n; i++) {
      char buf[32];
      int bl = snprintf(buf, sizeof buf, "%.0f", i);
      ScrStr *k = scr_str_new(buf, (size_t)bl);
      ScrDyn *ne = scr_json_internalize(rv, val, k);
      if (ne == NULL) {
        scr_str_release(k);
        scr_dyn_release(ctx);
        scr_dyn_release(val);
        return NULL;
      }
      scr_dyn_key_set(val, k, ne);
      scr_str_release(k);
      scr_dyn_release(ne);
      if (scr_exc_pending()) {
        scr_dyn_release(ctx);
        scr_dyn_release(val);
        return NULL;
      }
    }
  } else if (val->kind == SCR_DYN_OBJ) {
    ScrDyn *keys = scr_dyn_obj_keys(val);
    const double n = scr_dyn_arr_len(keys);
    for (double i = 0; i < n; i++) {
      ScrDyn *kd = scr_dyn_arr_at(keys, i);
      ScrStr *k = kd->v.str;
      ScrDyn *ne = scr_json_internalize(rv, val, k);
      if (ne == NULL) {
        scr_dyn_release(kd);
        scr_dyn_release(keys);
        scr_dyn_release(ctx);
        scr_dyn_release(val);
        return NULL;
      }
      if (ne->kind == SCR_DYN_UNDEF) scr_dyn_key_delete(val, k);
      else scr_dyn_key_set(val, k, ne);
      scr_dyn_release(ne);
      scr_dyn_release(kd);
      if (scr_exc_pending()) {
        scr_dyn_release(keys);
        scr_dyn_release(ctx);
        scr_dyn_release(val);
        return NULL;
      }
    }
    scr_dyn_release(keys);
  } else {
    const ScrJsonSrcEnt *e = scr_json_src_find(rv->src, val);
    if (e != NULL) {
      ScrStr *srcs = scr_str_new(rv->text + e->start, e->len);
      ScrDyn *sd = scr_dyn_new_str(srcs);
      scr_str_release(srcs);
      scr_dyn_obj_set(ctx, "source", 6, sd);
    }
  }
  ScrDyn *args[3];
  args[0] = scr_dyn_new_str(name);
  args[1] = val;
  args[2] = ctx;
  scr_dyn_this_push_dyn(holder);
  ScrDyn *r = scr_dyn_call(rv->reviver, args, 3, "JSON.parse reviver");
  scr_dyn_this_pop();
  scr_dyn_release(args[0]);
  scr_dyn_release(val);
  scr_dyn_release(ctx);
  return r;
}

/* JSON.parse(text, reviver). A reviver that is not a function is ignored
 * (the spec's IsCallable gate). Borrows both; +1 or NULL with the
 * exception pending (the parse's own SyntaxError, or the reviver's throw). */
ScrDyn *scr_json_parse_revive(ScrStr *text, ScrDyn *reviver) {
  if (reviver == NULL || reviver->kind != SCR_DYN_FUNC) return scr_json_parse(text);
  ScrJsonSrc rec = {0};
  ScrJsonP p = { text->data, text->len, 0, 0, &rec };
  scr_json_ws(&p);
  ScrDyn *root = NULL;
  if (p.pos >= p.len) {
    scr_json_throw("Unexpected end of JSON input");
  } else {
    root = scr_json_value(&p);
    if (root != NULL) {
      scr_json_ws(&p);
      if (p.pos < p.len) {
        scr_dyn_release(root);
        root = NULL;
        scr_json_throw_loc(&p, "Unexpected non-whitespace character after JSON", p.pos);
      }
    }
  }
  if (root == NULL) {
    free(rec.ents);
    return NULL;
  }
  scr_json_src_index(&rec);
  ScrDyn *holder = scr_dyn_new_obj();
  scr_dyn_obj_set(holder, "", 0, root);
  ScrStr *empty = scr_str_new("", 0);
  ScrJsonRevive rv = { reviver, &rec, text->data };
  ScrDyn *out = scr_json_internalize(&rv, holder, empty);
  scr_str_release(empty);
  scr_dyn_release(holder);
  free(rec.ents);
  free(rec.table);
  return out;
}

/* Untyped RC adapters (box/promise/exception-cell currency). */
void *scr_dyn_retain_v(void *d) { return scr_dyn_retain((ScrDyn *)d); }
void scr_dyn_release_v(void *d) { scr_dyn_release((ScrDyn *)d); }

/* Object.is over two dyn values (SameValue): the number arm is
 * scr_num_same_value, every other arm is the === answer, which already
 * coincides with SameValue for every kind other than NUMBER. */
/* SameValue over two doubles, spelled here rather than called: scr_json.c
 * is linked into harnesses that do not link scr_lib.c (where
 * scr_num_same_value lives), so a call would be an undefined symbol there. */
static bool dyn_num_same_value(double a, double c) {
  if (a != a) return c != c;
  if (a == 0 && c == 0) return signbit(a) == signbit(c);
  return a == c;
}

bool scr_dyn_same_value(const ScrDyn *a, const ScrDyn *b) {
  if (a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM) return dyn_num_same_value(a->v.num, b->v.num);
  /* Two RegExp boxes: plain object identity. Every evaluation of a regex
   * literal that is not an in-place receiver (lower-exprs fresh:true) makes a
   * new heap clone (scr_regex_clone), so the handle pointer is the object's
   * identity: two evaluations of one literal are two pointers, one object is
   * one pointer. The strict-equality refusal is NOT taken here. */
  if (a->kind == SCR_DYN_HANDLE && b->kind == SCR_DYN_HANDLE &&
      a->v.handle.tag == SCR_DYNH_REGEX && b->v.handle.tag == SCR_DYNH_REGEX)
    return a->v.handle.ptr == b->v.handle.ptr;
  return scr_dyn_strict_eq(a, b);
}

/* JS === over two dyn values: scalars by value (NaN false, ±0 equal via
 * C ==; strings bytewise), units by kind, everything reference-shaped by
 * node IDENTITY (the checked-dynamic tree's object identity). Never throws. */
ScrDyn *scr_dyn_proto_chain_ctor_pub(const ScrDyn *d) { return scr_dyn_proto_chain_ctor(d); }

size_t scr_dyn_classval_pre(const ScrDyn *d) {
  const ScrDynClass *c = scr_dyn_class_of_value(d);
  return c != NULL ? c->pre : (size_t)-1;
}

const void *scr_dyn_fn_ident(const ScrDyn *d) {
  const ScrDyn *in = scr_dyn_class_eval_inner(d);
  return in != NULL ? (const void *)in->v.inst.o : (const void *)scr_dyn_fn_clo(d);
}

bool scr_dyn_strict_eq(const ScrDyn *a, const ScrDyn *b) {
  if (a->kind != b->kind) {
    /* The runtime's EventEmitter class has two dynamic spellings: the class value an emitter instance's `constructor`
     * answers (a function box over its descriptor), and the identity token the static name `EventEmitter` boxes to
     * ("[builtin events.EventEmitter]"). They are one JS value. */
    const ScrDyn *fv = a->kind == SCR_DYN_FUNC ? a : b->kind == SCR_DYN_FUNC ? b : NULL;
    const ScrDyn *sv = a->kind == SCR_DYN_STR ? a : b->kind == SCR_DYN_STR ? b : NULL;
    if (fv != NULL && sv != NULL && sv->v.str->len == 29 && memcmp(sv->v.str->data, "[builtin events.EventEmitter]", 29) == 0) {
      const ScrDynClass *c = scr_dyn_class_of_value(fv);
      return c != NULL && c == scr_dyn_runtime_emitter_class();
    }
    return false;
  }
  switch (a->kind) {
  case SCR_DYN_PROXY: return a == b; /* a proxy is its own identity */
  case SCR_DYN_UNDEF:
  case SCR_DYN_NULL: return true;
  case SCR_DYN_BOOL: return a->v.b == b->v.b;
  case SCR_DYN_NUM: return a->v.num == b->v.num;
  case SCR_DYN_STR:
    return a->v.str->len == b->v.str->len &&
           memcmp(a->v.str->data, b->v.str->data, a->v.str->len) == 0;
  case SCR_DYN_FUNC:
    /* The ScrDyn box is a boundary artifact — one closure crossing the
     * dyn boundary twice is still ONE JS function value, so identity
     * lives in the boxed closure, not the box. */
    return a == b || scr_dyn_fn_ident(a) == scr_dyn_fn_ident(b);
  case SCR_DYN_HANDLE:
    /* Same story: identity is the HANDLE — one req boxed into two
     * listeners is still one JS object.
     *
     * REGEX is the exception, and the reason is the emitter, not the
     * tree: regex literals are INTERNED one static per (pattern, flags)
     * pair, so two distinct `/x/` literals arrive as one pointer where
     * JS has two objects. Pointer identity would answer true for them —
     * a wrong boolean, not an approximate one — and the frontend keeps
     * the matching `===` on two static regexes fenced (SC1043) for the
     * same reason. Refuse loudly here rather than let the dynamic
     * spelling answer what the static spelling refuses to. */
    if (a->v.handle.tag == SCR_DYNH_REGEX && b->v.handle.tag == SCR_DYNH_REGEX) {
      const char *msg =
          "'===' on two dynamic RegExp values is not supported yet (regex literals sharing a "
          "pattern and flags are interned, so reference identity cannot answer JS-exactly)";
      scr_throw_error_msg(SCR_ERR_ERROR, msg, strlen(msg));
      return false;
    }
    return a->v.handle.tag == b->v.handle.tag && a->v.handle.ptr == b->v.handle.ptr;
  case SCR_DYN_ARR: {
    /* Two crossings of ONE static array are two boxes of one JS value (a live
     * array view, "live array views"): same origin, same array. */
    if (a == b) return true;
    void *oa = scr_dyn_origin_peek(a, NULL);
    return oa != NULL && oa == scr_dyn_origin_peek(b, NULL);
  }
  case SCR_DYN_OBJ: {
    /* Two crossings of ONE static record are two boxes of one JS object
     * (the same rule as the array arm above): same origin, same record.
     * Only boundary copies carry an origin; a plain dynamic object is
     * its own box, so the pointer answer stays for it. A record origin is
     * the one released as a record (scr_arr_release_v names the array
     * case), so the is_array flag tells a record origin from an array's. */
    if (a == b) return true;
    if (!a->static_copy || !b->static_copy) return false;
    int ia = 0, ib = 0;
    void *oa = scr_dyn_origin_peek(a, &ia);
    void *ob = scr_dyn_origin_peek(b, &ib);
    return oa != NULL && oa == ob && ia == ib;
  }
  case SCR_DYN_PROMISE:
    /* And the PROMISE: one promise crossing twice is one JS value. */
    return a->v.promise == b->v.promise;
  case SCR_DYN_OBJINST:
    /* And the class INSTANCE: the box is a boundary artifact, the object
     * is the JS value. Two boxes of one instance compare ===-equal, and
     * `unbox(box(x)) == x` holds by the same pointer. */
    return a->v.inst.o == b->v.inst.o;
  case SCR_DYN_BYTES:
    /* And the typed-array VIEW: the ScrBytes payload is the JS value and
     * the box is a boundary artifact, exactly as for the ArrayBuffer
     * below. This arm was missing and the kind fell through to the
     * pointer tail, so one Buffer boxed twice compared FALSE against
     * itself: `xs.indexOf(b)` over an `unknown[]` holding `b` answered
     * -1 where Node answers 0, because the array element and the
     * searched-for argument are two boxes of one payload.
     *
     * Payload identity is sound here in a way it is not for REGEX above:
     * ScrBytes are never interned. scr_bytes_alloc mallocs a fresh
     * header per construction, so two distinct Buffers hold two
     * pointers however equal their contents, and a VIEW carries its own
     * header (with a `backing` link) rather than its parent's -- which
     * is what makes `whole !== whole.subarray(0, n)` still answer the
     * way Node does. */
    return a->v.bytes == b->v.bytes;
  case SCR_DYN_ARRBUF:
    /* And the ARRAYBUFFER: the payload is the JS value, so two boxes of
     * one buffer compare ===-equal — the same stance the shared
     * representation already forces on aliasing. */
    return a->v.bytes == b->v.bytes;
  case SCR_DYN_MAP:
    /* And the MAP: the ScrMap is the JS value, the box is a boundary
     * artifact, so two boxes of one map compare ===-equal and
     * `unbox(box(m)) === m` holds by the same pointer. The typeKey is
     * NOT compared: two boxes of the same map necessarily carry the same
     * key, and comparing it would only add a way to answer false for a
     * value that IS itself. */
    return a->v.map.m == b->v.map.m;
  case SCR_DYN_BIG:
    /* And NOT the bigint: it is a PRIMITIVE, so === compares the VALUE.
     * The four kinds above answer with a pointer and the default tail
     * below answers with a pointer too, so an unadded kind would make
     * box(1n) === box(1n) FALSE where Node says true — a wrong boolean,
     * not an approximate one. */
    return scr_dyn_big_ops()->eq(a->v.big, b->v.big);
  case SCR_DYN_JSVAL:
    /* Identity is the ENGINE VALUE, not the box or even the cell: two
     * wraps of one engine value compare ===-equal (the engine's own
     * strict equality answers). Mixed kinds already answered false above
     * — a dyn copy is a different object, which is Node's answer too. */
    return a == b || scr_dyn_jsval_ops()->strict_eq(a->v.jsval.cell, b->v.jsval.cell);
  default: return a == b;
  }
}

/* ── the LIFTED-member accessor registry (see scr_runtime.h) ──────────
 *
 * Open addressing over (closure, key), the ctor table's shape and for the
 * same reasons: the key is a BORROWED module-lifetime closure pointer, so
 * nothing here owns a function, and the only counted references are the
 * two accessor boxes — which wrap immortal accessor closures and can
 * therefore never take part in a cycle.
 *
 * Borrowing is safe by construction rather than by counting, in both
 * shapes the compiler binds: a top-level function declaration's closure
 * is the INTERNED IMMORTAL one (it can never be freed), and a
 * module-level callable const's lives in a global released only at exit.
 * The teardown below never dereferences a key, so the window between
 * global release and teardown holds nothing that could be read.
 *
 * One entry per lifted member that a box can reach; the bind calls are
 * emitted once each into the declaring module's %init, so the table is
 * sized by the program's expando members (tens), not by uses. */
typedef struct {
  ScrClosure *clo; /* NULL = empty bucket; BORROWED */
  char *key;       /* owned copy — the emitted key string is a literal, but
                    * the library lane resets between sessions */
  size_t key_len;
  ScrDyn *get; /* owned +1 */
  ScrDyn *set; /* owned +1 */
} ScrExpSlot;

static ScrExpSlot *scr_exp_tab = NULL;
static size_t scr_exp_cap = 0; /* power of two, 0 = unallocated */
static size_t scr_exp_len = 0;

static size_t scr_exp_hash(const ScrClosure *c, const char *key, size_t key_len) {
  /* The closure pointer through the ctor table's Fibonacci mix, then the
   * key bytes folded in: two members of ONE function must land in
   * different buckets or every read walks the whole probe run. */
  uint64_t h = (uint64_t)(uintptr_t)c;
  h *= 0x9e3779b97f4a7c15ULL;
  for (size_t i = 0; i < key_len; i++) {
    h ^= (unsigned char)key[i];
    h *= 0x100000001b3ULL;
  }
  return (size_t)(h >> 32);
}

static void scr_exp_place(ScrExpSlot *tab, size_t cap, ScrExpSlot s) {
  size_t i = scr_exp_hash(s.clo, s.key, s.key_len) & (cap - 1);
  while (tab[i].clo != NULL) i = (i + 1) & (cap - 1);
  tab[i] = s;
}

/* At exit: drop the two accessor boxes per entry (the closure key is
 * borrowed, the key string is ours) and free the bucket array. Registered
 * through scr_atexit, which is LIFO against scr_init's three — so this
 * runs BEFORE the cycle collection and the RC audit, and a bound program
 * audits exactly like an unbound one. */
static void scr_exp_teardown(void) {
  for (size_t i = 0; i < scr_exp_cap; i++) {
    if (scr_exp_tab[i].clo == NULL) continue;
    free(scr_exp_tab[i].key);
    scr_dyn_release(scr_exp_tab[i].get);
    scr_dyn_release(scr_exp_tab[i].set);
  }
  free(scr_exp_tab);
  scr_exp_tab = NULL;
  scr_exp_cap = 0;
  scr_exp_len = 0;
}

static void scr_exp_grow(void) {
  if (scr_exp_cap == 0) scr_atexit(scr_exp_teardown);
  size_t cap = scr_exp_cap ? scr_exp_cap * 2 : 16;
  ScrExpSlot *tab = calloc(cap, sizeof *tab);
  if (!tab) scr_json_oom();
  for (size_t i = 0; i < scr_exp_cap; i++) {
    if (scr_exp_tab[i].clo != NULL) scr_exp_place(tab, cap, scr_exp_tab[i]);
  }
  free(scr_exp_tab);
  scr_exp_tab = tab;
  scr_exp_cap = cap;
}

static ScrExpSlot *scr_exp_find(const ScrClosure *clo, const char *key, size_t key_len) {
  if (scr_exp_cap == 0) return NULL;
  size_t i = scr_exp_hash(clo, key, key_len) & (scr_exp_cap - 1);
  for (size_t steps = 0; steps < scr_exp_cap; steps++) {
    if (scr_exp_tab[i].clo == NULL) return NULL;
    if (scr_exp_tab[i].clo == clo && scr_exp_tab[i].key_len == key_len &&
        memcmp(scr_exp_tab[i].key, key, key_len) == 0) {
      return &scr_exp_tab[i];
    }
    i = (i + 1) & (scr_exp_cap - 1);
  }
  return NULL;
}

void scr_dyn_expando_bind(ScrDyn *fn, ScrStr *key, ScrDyn *get, ScrDyn *set) {
  if (fn->kind != SCR_DYN_FUNC) return; /* unreachable from the emitted call */
  const char *kd = key->data;
  size_t kl = key->len;
  ScrClosure *clo = scr_dyn_fn_clo(fn);
  ScrExpSlot *existing = scr_exp_find(clo, kd, kl);
  if (existing != NULL) {
    /* Re-binding one member is a module %init that ran twice; the run-once
     * guard makes that impossible, but keeping the FIRST pair costs a
     * branch and removes a leak from the answer. */
    return;
  }
  if ((scr_exp_len + 1) * 4 >= scr_exp_cap * 3) scr_exp_grow();
  char *copy = malloc(kl + 1);
  if (!copy) scr_json_oom();
  memcpy(copy, kd, kl);
  copy[kl] = '\0';
  ScrExpSlot s = {clo, copy, kl, scr_dyn_retain(get), scr_dyn_retain(set)};
  scr_exp_place(scr_exp_tab, scr_exp_cap, s);
  scr_exp_len++;
}

bool scr_dyn_expando_get(const ScrClosure *clo, const char *key, size_t key_len, ScrDyn **out) {
  ScrExpSlot *s = scr_exp_find(clo, key, key_len);
  if (s == NULL) return false;
  /* The answer is reported through `out` and the RETURN says only whether
   * an accessor existed. A bool "did the getter run" cannot be recovered
   * from the result: NULL-with-an-exception is what a throwing accessor
   * answers, and `scr_dyn_fn_get`'s caller may already have had one
   * pending — reading scr_exc_pending() to tell those apart would make an
   * unrelated in-flight throw silently swallow `name`/`length`. */
  *out = scr_dyn_call(s->get, NULL, 0, "expando getter"); /* +1, may throw */
  return true;
}

bool scr_dyn_expando_set(ScrClosure *clo, const char *key, size_t key_len, ScrDyn *value) {
  ScrExpSlot *s = scr_exp_find(clo, key, key_len);
  if (s == NULL) return false;
  ScrDyn *args[1] = {value};
  ScrDyn *r = scr_dyn_call(s->set, args, 1, "expando setter"); /* +1, may throw */
  scr_dyn_release(r);
  return true;
}

/* Keyed read on a FUNC node (see scr_runtime.h): own props first, then
 * the lifted-member accessors, then the function-instance built-ins
 * name/length. +1 or NULL. */
ScrDyn *scr_dyn_fn_get(const ScrDyn *d, const char *key, size_t key_len) {
  /* A builtin error class value answers its own (always linked) ladder. */
  if (err_cls_is(d)) {
    ScrDyn *es = err_cls_fn_get(d, key, key_len);
    if (es != NULL || scr_exc_pending()) return es;
  }
  /* A CLASS VALUE answers from the class unit. */
  if (scr_dyn_class_ops != NULL) {
    ScrDyn *cs = scr_dyn_class_ops->fn_get(d, key, key_len);
    if (cs != NULL || scr_exc_pending()) return cs;
  }
  if (scr_closure_props(scr_dyn_fn_clo(d))) {
    ScrDyn *table = (ScrDyn *)scr_box_get_ref(scr_closure_props(scr_dyn_fn_clo(d))); /* +1 */
    ScrDyn *m = table ? scr_dyn_obj_get(table, key, key_len) : NULL;
    ScrDyn *r = m ? scr_dyn_retain(m) : NULL;
    /* An ACCESSOR property of the function (Object.defineProperty(F, k, { get, set }) lands in this table's `hidden` half): the getter runs
     * with `this` bound to the FUNCTION, as in JS, once per read. A set-only accessor reads undefined. */
    if (r == NULL && table != NULL) {
      ScrDyn *found = NULL;
      const ScrPropKind pk = scr_dyn_obj_resolve(table, key, key_len, &found, NULL);
      /* a LAZY member of the table is forced by the resolve and is a plain data member now */
      if (pk == SCR_PROP_DATA && found != NULL) r = scr_dyn_retain(found);
      if (pk == SCR_PROP_ACCESSOR) {
        ScrDyn *getter = scr_hid_getter(found);
        if (getter->kind != SCR_DYN_FUNC) r = scr_dyn_retain(scr_dyn_undefined());
        else {
          scr_dyn_this_push_dyn(d);
          r = scr_dyn_call(getter, NULL, 0, "getter");
          scr_dyn_this_pop();
          scr_dyn_release(table);
          return r; /* +1, or NULL with the getter's own exception pending */
        }
      }
    }
    scr_dyn_release(table);
    if (r) return r;
  }
  /* The LIFTED members. After the table so a `defineProperty` write still
   * shadows (the table is where every OTHER member of a function value
   * lives), before name/length so a member spelled `name` cannot be eaten
   * by the built-in — the compiler fences that write anyway. */
  {
    ScrDyn *lifted = NULL; /* +1 when an accessor answered */
    if (scr_dyn_expando_get(scr_dyn_fn_clo(d), key, key_len, &lifted)) return lifted;
  }
  if (key_len == 4 && memcmp(key, "name", 4) == 0) {
    const char *n = scr_dyn_fn_name(d) ? scr_dyn_fn_name(d) : "";
    ScrStr *s = scr_str_new(n, strlen(n));
    ScrDyn *r = scr_dyn_new_str(s); /* retains */
    scr_str_release(s);
    return r;
  }
  if (key_len == 6 && memcmp(key, "length", 6) == 0) {
    return scr_dyn_new_num((double)scr_dyn_fn_len(d));
  }
  /* The Promise constructor value's statics. */
  if (scr_promise_ctor_box != NULL && d == scr_promise_ctor_box && scr_promise_static_hook != NULL) {
    ScrDyn *ps = scr_promise_static_hook(key, key_len);
    if (ps != NULL) return ps;
  }
  /* `Uint8Array.BYTES_PER_ELEMENT`. Answered off the BOX rather than out
   * of the property table because a FUNC box's table has no
   * non-enumerable half: a table entry would put the key into
   * `Object.keys(Uint8Array)`, where Node answers []. */
  if (key_len == 17 && memcmp(key, "BYTES_PER_ELEMENT", 17) == 0 && scr_u8_is_ctor(d)) {
    return scr_dyn_new_num(1);
  }
  /* `Uint8Array.from` and `Uint8Array.of`. Off the BOX for the same
   * reason BYTES_PER_ELEMENT is, and for a second one Node states
   * itself: both are INHERITED from %TypedArray%, so `Object.hasOwn(
   * Uint8Array, "from")` is FALSE there and a table entry would make it
   * true. One box each for the process, so `Uint8Array.from ===
   * Uint8Array.from` is JS identity. */
  if (scr_u8_is_ctor(d)) {
    ScrDyn *st = scr_u8_static_member(key, key_len); /* +1, or NULL */
    if (st != NULL) return st;
  }
  /* `f.constructor` of a plain function value is the Function constructor (and so is the builtin Function value's own: Function.constructor
   * === Function), reached through Function.prototype in JS. The provider is set by the prototype unit, which is linked whenever a program
   * can name such a value. */
  if (key_len == 11 && memcmp(key, "constructor", 11) == 0 && scr_builtin_ctor_provider != NULL) {
    return scr_builtin_ctor_provider(2.0);
  }
  /* `F.prototype` on a function that never assigned one: JS has ALREADY
   * created that object (a function declaration owns a writable
   * `prototype` own property from the moment it exists), so answering
   * undefined here would make `F.prototype.m = fn` — the whole pre-class
   * method idiom — a TypeError where Node succeeds. Mint it on demand
   * into the same table an explicit assignment writes to. */
  if (key_len == 9 && memcmp(key, "prototype", 9) == 0) {
    return scr_dyn_fn_prototype((ScrDyn *)d);
  }
  return NULL;
}

/* The FUNC node's own-property table, allocated on first write (see
 * scr_runtime.h). It hangs off the CLOSURE, so every box of one function
 * value shares it — which is what makes a per-USE box correct: JS has one
 * function object per closure, not one per boundary crossing. +1. */
void scr_dyn_fn_share_props(ScrClosure *adapter, const ScrDyn *fn) {
  if (fn->kind != SCR_DYN_FUNC || adapter == NULL || scr_closure_props(adapter) != NULL) return;
  /* The adapter ALIASES the wrapped closure's table (scr_closure_alias_root): the callers have just stored that closure in caps[0], and
   * no table is allocated here. It used to build the wrapped function's table and the adapter's ext on every crossing, ~270 Ir each, so a
   * callback crossing the boundary once per call paid for a property table nobody read. */
  if (scr_closure_ncaps(adapter) >= 1 && scr_closure_alias_origin(adapter) == scr_dyn_fn_clo(fn)) adapter->w |= SCR_CLO_W_ALIAS;
}

ScrDyn *scr_dyn_fn_props(ScrDyn *d) {
  if (!scr_closure_props(scr_dyn_fn_clo(d))) {
    scr_fn_own_tostring_hook = &scr_dyn_fn_own_tostring;
    /* TRACED: the table can hold a function value that captures the very
     * closure this table belongs to (`Foo.create = () => new Foo()`), which
     * is a ring, and scr_closure_trace visits this box for exactly that
     * reason. Safe because ScrDyn carries a header of its own. */
    ScrBox *box = scr_box_new_dyn();
    ScrDyn *table = scr_dyn_new_obj();
    scr_box_set_ref(box, table); /* the box owns the fresh table */
    scr_closure_set_props(scr_dyn_fn_clo(d), box);
  }
  return (ScrDyn *)scr_box_get_ref(scr_closure_props(scr_dyn_fn_clo(d))); /* +1 */
}

/* The FUNC node's `prototype` OBJECT, minted on first demand and stored
 * in the own-property table (see scr_runtime.h for why it carries no
 * `constructor`). One object per CLOSURE, like every other member. +1. */
ScrDyn *scr_dyn_fn_prototype(ScrDyn *fn) {
#ifdef SCR_DYN_PROTO
  if (scr_dyn_proto_ops != NULL && scr_dyn_proto_ops->builtin_fn_prototype != NULL) {
    ScrDyn *bp = scr_dyn_proto_ops->builtin_fn_prototype(fn);
    if (bp != NULL) return bp;
  }
#endif
  ScrDyn *table = scr_dyn_fn_props(fn); /* +1 */
  ScrDyn *existing = scr_dyn_obj_get(table, "prototype", 9); /* borrowed */
  if (existing != NULL) {
    ScrDyn *r = scr_dyn_retain(existing);
    scr_dyn_release(table);
    return r;
  }
  /* A NON-ENUMERABLE prototype (the Buffer constructor's, scr_buffer_val.c) is a hidden data property. */
  if (scr_dyn_obj_hidden_attrs(table, "prototype", 9, NULL, NULL, NULL, NULL)) {
    ScrDyn *r = scr_dyn_obj_key_get(table, "prototype", 9); /* +1 */
    scr_dyn_release(table);
    return r;
  }
  ScrDyn *proto = scr_dyn_new_obj(); /* +1 */
  /* The constructor NAME rides on the prototype object so instances can
   * copy it for util.inspect ("F { a: 1 }"). It is the FUNC box's static
   * literal — no ownership, so no cycle. */
  scr_dyn_ext_w(proto)->cname = scr_dyn_fn_name(fn);
  scr_dyn_obj_set(table, "prototype", 9, scr_dyn_retain(proto)); /* table owns one */
  scr_dyn_release(table);
  /* Register the `constructor` answer (see the registry's header). The
   * CLOSURE takes its own +1 on the prototype so the registry's key can
   * never be freed or its address recycled underneath the entry, and the
   * teardown hook that drops both is installed here — it can only be
   * reached by a closure that got this far. */
  ScrClosure *clo = scr_dyn_fn_clo(fn);
  if (scr_closure_proto(clo) == NULL) {
    if (scr_ctor_len * 2 >= scr_ctor_cap) scr_ctor_grow();
    ScrCtorDesc d = {clo, scr_dyn_fn_thunk(fn), scr_dyn_fn_sig(fn), scr_dyn_fn_name(fn), scr_dyn_fn_src(fn),
                     scr_dyn_fn_len(fn)};
    scr_ctor_insert(scr_ctor_tab, scr_ctor_cap, proto, d);
    scr_ctor_len++;
    scr_closure_set_proto(clo, scr_dyn_retain(proto));
    scr_closure_ctor_unlink = &scr_dyn_ctor_unlink;
  }
  return proto; /* the caller's +1 */
}

/* Is this dyn value an OBJECT to JavaScript? DERIVED from the typeof
 * table rather than spelled as a second list of scalar kinds, and the
 * derivation is the point: an Object is exactly a value whose typeof is
 * "object" or "function", minus JS's null wart. Written as its own list
 * this was the THIRD copy of "which kinds are primitive" in the file,
 * and the only one whose default answered TRUE — so a newly added scalar
 * kind did not merely miss an arm here, it was actively classified as an
 * Object. SCR_DYN_BIG is what proved it: `5n instanceof F` must be false
 * at step 3 of OrdinaryHasInstance BEFORE the step-4 throw for a
 * non-object prototype, and an Object-classified bigint reversed those
 * two and threw where Node answers false.
 *
 * `instanceof` asks the question three times, in three different places,
 * and gets a different wrong answer each time if it guesses. */
static bool scr_dyn_is_object_kind(const ScrDyn *d) {
  /* typeof null is "object" and Type(null) is Null — the one row where
   * the derivation cannot follow typeof. */
  if (d->kind == SCR_DYN_NULL) return false;
  /* An island value is an engine OBJECT by construction: the wrapping
   * constructor scalar-normalizes every primitive away, which is also
   * why JSVAL is absent from the typeof table below. */
  if (d->kind == SCR_DYN_JSVAL) return true;
  const char *t = scr_dyn_typeof_native(d);
  return t[0] == 'o' || t[0] == 'f'; /* "object" | "function" */
}

/* JS's OrdinaryHasInstance, `v instanceof f`: walk v's [[Prototype]]
 * chain looking for the SAME object f.prototype answers. Pointer
 * identity, not a name or shape match — two functions with identical
 * bodies are different constructors, exactly Node.
 *
 * The THREE throws are the operator's, not decoration, and their ORDER
 * is observable — the spec interleaves them with the answer:
 *
 *   1. a non-object right operand   → "…is not an object"
 *   2. an object that is not callable → "…is not callable"
 *   3. a non-object LEFT operand      → false, before anything else is
 *      asked (`7 instanceof F` is false even when F.prototype is 5)
 *   4. a right operand whose `prototype` is not an object
 *                                     → "Function has non-object
 *                                        prototype 'X' in instanceof
 *                                        check"
 *
 * Answering false for 1, 2 and 4 — which is what this did before — is a
 * silent wrong answer at exactly the sites a program writes the operator
 * to find out. Only step 3 is a false.
 *
 * The right operand's prototype object is DEMANDED (minted if this is
 * the first time anyone asked), because otherwise the answer would
 * depend on whether some earlier read happened to mint it. */
/* The %Buffer.prototype% singleton (scr_buffer_val.c sets it when it is built; NULL until then, and
 * then no Buffer instance can have been asked about it). Always linked, so this unit never names
 * the gated buffer-value unit. Borrowed. */
ScrDyn *scr_dyn_buffer_proto_ptr = NULL;

bool scr_dyn_prim_instanceof(const ScrDyn *v, double which) {
#ifdef SCR_DYN_PROTO
  if (scr_dyn_proto_ops == NULL || scr_dyn_proto_ops->prim_instanceof == NULL) return false;
  return scr_dyn_proto_ops->prim_instanceof(v, which);
#else
  (void)v; (void)which;
  return false; /* no wrapper object exists without the unit */
#endif
}

bool scr_dyn_instance_of(const ScrDyn *v, ScrDyn *fn) {
  /* An engine-held right operand IS callable to the engine — answering
   * false, or claiming it is not an object, would both be wrong. The
   * island route (lowerInstanceOf's jsOp arm) is where that operator
   * belongs; reaching here means it did not, so: loud. */
  if (fn->kind == SCR_DYN_JSVAL) {
    scr_dyn_isl_fence(fn, "'instanceof' against an engine value");
    return false;
  }
  if (!scr_dyn_is_object_kind(fn)) {
    static const char msg[] = "Right-hand side of 'instanceof' is not an object";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return false;
  }
  if (fn->kind != SCR_DYN_FUNC) {
    static const char msg[] = "Right-hand side of 'instanceof' is not callable";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return false;
  }
  /* A BUILTIN ERROR CLASS value (`Error`, `TypeError`, ...): the kind's interval in the error hierarchy, which a
   * user subclass instance and a caught runtime error both carry. A primitive left operand is false (step 3). */
  if (err_cls_is(fn)) {
    if (!scr_dyn_is_object_kind(v)) return false;
    return scr_dyn_err_instanceof(v, (double)err_cls_kind_of_clo(scr_dyn_fn_clo(fn)));
  }
  /* The Promise constructor value: its instances are the promise boxes. */
  if (scr_promise_ctor_box != NULL && fn == scr_promise_ctor_box) {
    return scr_dyn_is_object_kind(v) && v->kind == SCR_DYN_PROMISE;
  }
  /* A CLASS VALUE (declared, or minted per evaluation) answers from the class unit. */
  if (scr_dyn_class_ops != NULL) {
    bool handled = false;
    bool r = scr_dyn_class_ops->instance_of(v, fn, &handled);
    if (handled) return r;
  }
  /* Step 3: a primitive left operand is false and asks no further
   * question — the prototype check below never runs for it. */
  if (!scr_dyn_is_object_kind(v)) return false;
  ScrDyn *proto = scr_dyn_fn_prototype(fn); /* +1 */
  if (!scr_dyn_is_object_kind(proto)) {
    /* V8 renders the offending value with String() — 'null',
     * 'undefined', '5', 'NaN', 'true', the string itself. */
    ScrStr *shown = scr_dyn_string_coerce(proto); /* +1 */
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Function has non-object prototype '");
    if (shown != NULL) scr_jb_write(&b, shown->data, shown->len);
    scr_jb_puts(&b, "' in instanceof check");
    scr_str_release(shown);
    scr_dyn_release(proto);
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return false;
  }
  bool found = false;
  /* Only an OBJ carries a [[Prototype]] link here, so every other object
   * kind has an empty chain and answers false — which is the right
   * answer for the constructors this route can name (a user function),
   * since nothing links an array or a Buffer to one. */
  /* A Buffer's chain starts at %Buffer.prototype% (its own [[Prototype]]), then the Uint8Array chain. */
  const ScrDyn *p = NULL;
  if (v->kind == SCR_DYN_OBJ) {
    p = scr_dyn_ext(v)->proto;
#ifdef SCR_DYN_PROTO
    if (p == NULL && scr_dyn_proto_ops != NULL && scr_dyn_proto_ops->wrapper_default_proto != NULL) p = scr_dyn_proto_ops->wrapper_default_proto(v);
#endif
  } else if (v->kind == SCR_DYN_BYTES && v->v.bytes->flavor == SCR_BF_BUFFER) p = scr_dyn_buffer_proto_ptr;
  for (size_t steps = 0; p != NULL && steps < SCR_PROTO_MAX_DEPTH; steps++) {
    if (p == proto) { found = true; break; }
    if (p->kind != SCR_DYN_OBJ) break;
    p = scr_dyn_ext(p)->proto;
  }
  scr_dyn_release(proto);
  return found;
}

/* Object.create(<proto>): a fresh object whose [[Prototype]] is the
 * argument — the SAME link `new` installs, so everything already true of
 * a constructed instance is true of this one (reads delegate live,
 * writes shadow, own-key walks list nothing).
 *
 * The argument must be an Object or null; a primitive takes V8's
 * catchable "Object prototype may only be an Object or null: X", which
 * renders the offending value. null goes to the null-prototype
 * dictionary, which is where `Object.create(null)` has always landed —
 * a runtime-valued null reaches here too (the compile-time literal is
 * folded to objCreateNullProto at the call site).
 *
 * Only an OBJ can BE a link here (the field is on the OBJ arm), so the
 * other object kinds take the loud fence rather than a chain that
 * silently ends one step early. */
ScrDyn *scr_dyn_obj_create_proto(const ScrDyn *proto) {
  if (proto->kind == SCR_DYN_NULL) return scr_dyn_new_obj_null_proto();
  if (!scr_dyn_is_object_kind(proto)) {
    ScrStr *shown = scr_dyn_string_coerce(proto); /* +1 */
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Object prototype may only be an Object or null: ");
    if (shown != NULL) scr_jb_write(&b, shown->data, shown->len);
    scr_str_release(shown);
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return NULL;
  }
  if (proto->kind != SCR_DYN_OBJ) {
    ScrJsonBuf fb;
    scr_jb_init(&fb);
    scr_jb_puts(&fb, "Object.create over a '");
    scr_jb_puts(&fb, scr_dyn_kind_name(proto));
    scr_jb_puts(&fb, "' prototype is not supported yet"
                     " (the [[Prototype]] link holds a plain object here — pass a plain"
                     " object, or null)");
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&fb));
    return NULL;
  }
  ScrDyn *o = scr_dyn_new_obj(); /* +1 */
  scr_dyn_obj_set_proto(o, (ScrDyn *)proto);
  /* The created object shows under the constructor NAME its prototype
   * carries, exactly as an instance does — `Object.create(P.prototype)`
   * IS the object a `new P()` would have linked to. */
  scr_dyn_obj_set_ctor_name(o, scr_dyn_ext(proto)->cname);
  return o;
}

/* ToIntegerOrInfinity over an OPTIONAL index argument: missing or
 * undefined answers dflt; a NUM truncates toward zero (NaN -> 0, like
 * JS); any other kind throws the loud fence (Node would ToNumber-coerce
 * — a documented gap, never a silent misread).
 *
 * The ONE body, here rather than in scr_dyn_invoke.c, because the
 * typed-array dispatch below is shared with that unit and an OPTIONAL
 * unit cannot be called from this always-linked one. */
double scr_dyn_index_arg(ScrDyn *const *args, size_t argc, size_t i, double dflt,
                         const char *what) {
  (void)what;
  if (i >= argc || args[i]->kind == SCR_DYN_UNDEF) return dflt;
  if (args[i]->kind == SCR_DYN_NUM) {
    double n = args[i]->v.num;
    if (n != n) return 0;
    return trunc(n);
  }
  /* ToIntegerOrInfinity is ToNumber first: "2", true, null and an object
   * with a valueOf all convert, exactly as in Node. This used to refuse
   * every non-number with a loud TypeError, which made `b.slice("1")` and
   * `b.fill(0, null)` throw where Node answers. A value ToNumber cannot
   * convert (a bigint, a symbol) throws from scr_dyn_to_number. */
  double n = scr_dyn_to_number(args[i]);
  if (scr_exc_pending()) return 0;
  return n != n ? 0 : trunc(n);
}

/* Names Uint8Array.prototype and %TypedArray%.prototype declare BEYOND
 * what scr_dyn_bytes_method implements — these fence loudly instead of
 * mis-answering Node's is-not-a-function for a method Node HAS.
 *
 * Does NOT include toBase64/setFromBase64/toHex/setFromHex: those were
 * added to Uint8Array.prototype in V8 behind no flag starting somewhere
 * after Node v24.15.0 (absent there, present on v25.9.0 -- measured
 * directly, `typeof Uint8Array.prototype.toBase64`). .node-version pins
 * 24.15.0, which is also the Node setup-node installs as the live oracle
 * in CI, so "Node HAS" this method is false for the Node this runtime is
 * actually checked against. Listing it here would make a real BYTES
 * receiver's `.toBase64()` throw "not supported yet" -- implying Node
 * has it and scriptc doesn't -- when the true answer for this target is
 * Node doesn't have it either. See scr_u8_build's matching omission. */
static bool scr_dyn_bytes_proto_name(const char *m) {
  /* Every other %TypedArray%.prototype name is IMPLEMENTED in
   * scr_dyn_bytes_method now (the tbm_* block). What is left is the
   * iterator trio, which cannot be a plain value in this tier (a live
   * iterator has no representation; the compiler drains it where it is
   * made), and toLocaleString, which is locale-dependent. */
  static const char *names[] = { "keys", "values", "entries", "toLocaleString", NULL };
  for (size_t i = 0; names[i]; i++) if (strcmp(m, names[i]) == 0) return true;
  return false;
}

/* `new Uint8Array(v)` where v is a CHECKED-DYNAMIC value: the runtime tag
 * dispatch the constructor's own overload set is, and the one the frontend
 * cannot make because only the runtime knows the kind.
 *
 * protobufjs's util.newBuffer is the site that needs it:
 *
 *   return "number"==typeof e ? (t.Buffer?t._Buffer_allocUnsafe(e):new t.Array(e))
 *                             : (t.Buffer?t._Buffer_from(e):new Uint8Array(e))
 *
 * The `typeof e === "number"` test has already been taken the OTHER way on
 * the branch that reaches here, so `e` is array-like and Node COPIES it.
 * Coercing the operand to a LENGTH instead would make every protobuf
 * `bytes` field decode as an empty buffer, which is why this dispatches
 * rather than picking one overload.
 *
 * NUM is Node's length form (ToIndex, with Node's RangeError); BYTES is
 * the element copy -- CROSS-kind, unlike the static spelling, because a
 * runtime value carries no static elem to match against; ARR reads each
 * element through ToNumber, exactly scr_bytes_from_arr; and every other
 * kind is Node's ToObject-with-no-length, which is the EMPTY array. NULL
 * with the exception pending only on the length form's RangeError.
 * Borrows d; returns +1. */
ScrBytes *scr_bytes_from_dyn(ScrBytesElem elem, const ScrDyn *d) {
  if (d->kind == SCR_DYN_NUM) return scr_bytes_new(elem, d->v.num); /* may throw */
  /* An ArrayBuffer is not copied: `new Uint8Array(buf)` is a VIEW over its
   * storage (it used to be a loud cross-kind refusal). */
  if (d->kind == SCR_DYN_ARRBUF) return scr_typed_view_over(d->v.bytes, elem);
  if (d->kind == SCR_DYN_BYTES || d->kind == SCR_DYN_ARRBUF) {
    const ScrBytes *src = d->v.bytes;
    /* Same element kind: the byte-for-byte copy, which is what Node's
     * typed-array copy constructor is. The copy takes the CONSTRUCTOR's
     * flavor, not the source's (scr_bytes_copy keeps the source's, so the
     * plain mark rides at the call site exactly as the static spelling's
     * markFlavor does). */
    if (src->elem == elem) return scr_bytes_copy(src);
    /* Cross-kind, and the ONLY source width the checked-dynamic tree
     * carries is u8 (Buffer / Uint8Array): read each ELEMENT and store it
     * through the destination's own conversion, which is Node's
     * %TypedArray%(typedArray). Anything else is unmeasured and stays a
     * LOUD refusal rather than a guess. */
    if (src->elem != SCR_BYTES_U8) {
      scr_throw_error_msg(SCR_ERR_ERROR,
                          "cross-kind typed-array construction over a dynamic value is not supported yet",
                          strlen("cross-kind typed-array construction over a dynamic value is not supported yet"));
      return NULL;
    }
    ScrBytes *b = scr_bytes_new(elem, (double)src->len);
    if (b == NULL) return NULL;
    for (size_t i = 0; i < src->len; i++) scr_bytes_set(b, (double)i, (double)src->data[i]);
    return b;
  }
  if (d->kind == SCR_DYN_ARR) {
    size_t n = d->v.arr.len;
    ScrBytes *b = scr_bytes_new(elem, (double)n);
    if (b == NULL) return NULL;
    for (size_t i = 0; i < n; i++) {
      double v = scr_dyn_to_number(d->v.arr.items[i]);
      if (scr_exc_pending()) { scr_bytes_release(b); return NULL; }
      scr_bytes_set(b, (double)i, v);
    }
    return b;
  }
  /* PRIMITIVES are not objects, so Node's constructor never takes the
   * array-like path for them: it takes ToIndex(ToNumber(v)). MEASURED
   * against Node v25.9.0 rather than assumed, because the difference is
   * invisible for three of the four spellings and decides the fourth:
   *   new Uint8Array(undefined) -> length 0   (ToNumber NaN -> ToIndex 0)
   *   new Uint8Array(null)      -> length 0
   *   new Uint8Array("hi")      -> length 0   (NaN again)
   *   new Uint8Array("3")       -> length 3   <- and this one
   *   new Uint8Array(true)      -> length 1   <- and this one
   * An "everything else is empty" rule gets the first three right and
   * both of the last two wrong; the corpus fixture's `boolean` row is
   * what caught it. */
  if (d->kind == SCR_DYN_UNDEF || d->kind == SCR_DYN_NULL ||
      d->kind == SCR_DYN_BOOL || d->kind == SCR_DYN_STR) {
    double n = scr_dyn_to_number(d);
    if (scr_exc_pending()) return NULL;
    return scr_bytes_new(elem, n); /* may throw Node's RangeError */
  }
  /* Every remaining kind IS an object. Without a `length` property Node's
   * ToObject-with-no-length answers the EMPTY typed array; WITH one it is
   * an array-like whose indexed reads this tier has not measured, so that
   * shape keeps a loud refusal rather than a guess. */
  if (d->kind == SCR_DYN_OBJ && scr_dyn_obj_get(d, "length", 6) != NULL) {
    scr_throw_error_msg(SCR_ERR_ERROR,
                        "new Uint8Array over an array-LIKE object (a 'length' property with indexed reads) is not supported yet",
                        strlen("new Uint8Array over an array-LIKE object (a 'length' property with indexed reads) is not supported yet"));
    return NULL;
  }
  return scr_bytes_new(elem, 0);
}

/* The canonical encoding names as immortal strings (release is a no-op), so naming one costs no allocation. */
static ScrStr *scr_bo_enc_lit(const char *name) {
  static const SCR_STR_LIT(5) utf8 = {SCR_STR_IMMORTAL, 4, 4, "utf8"};
  static const SCR_STR_LIT(4) hex = {SCR_STR_IMMORTAL, 3, 3, "hex"};
  static const SCR_STR_LIT(7) base64 = {SCR_STR_IMMORTAL, 6, 6, "base64"};
  static const SCR_STR_LIT(10) base64url = {SCR_STR_IMMORTAL, 9, 9, "base64url"};
  static const SCR_STR_LIT(7) latin1 = {SCR_STR_IMMORTAL, 6, 6, "latin1"};
  static const SCR_STR_LIT(6) ascii = {SCR_STR_IMMORTAL, 5, 5, "ascii"};
  static const SCR_STR_LIT(8) utf16le = {SCR_STR_IMMORTAL, 7, 7, "utf16le"};
  switch (name[0]) {
    case 'u': return (ScrStr *)(name[3] == '8' ? (const void *)&utf8 : (const void *)&utf16le);
    case 'h': return (ScrStr *)&hex;
    case 'b': return (ScrStr *)(name[6] == 0 ? (const void *)&base64 : (const void *)&base64url);
    case 'l': return (ScrStr *)&latin1;
    default: return (ScrStr *)&ascii;
  }
}

/* The runtime twin of the frontend's literal-encoding fold
 * (BUF_ENCODINGS, lower-containers.ts) for a RUNTIME-valued encoding:
 * canonicalizes, or throws Node's ERR_UNKNOWN_ENCODING TypeError. The
 * same table scr_stream.c's scr_stream_dynopt_encoding carries — it is
 * static there and this unit is always linked while that one is not, so
 * the copy is deliberate; the two must stay in step with the frontend's
 * table, which is the single source both mirror. Returns +1, or NULL with
 * the exception pending. */
static ScrStr *scr_dyn_bytes_enc_canon(const ScrStr *raw) {
  static const struct { const char *from; const char *to; } map[] = {
    {"utf8", "utf8"}, {"utf-8", "utf8"}, {"hex", "hex"}, {"base64", "base64"},
    {"base64url", "base64url"}, {"latin1", "latin1"}, {"binary", "latin1"},
    {"ascii", "ascii"}, {"utf16le", "utf16le"}, {"utf-16le", "utf16le"},
    {"ucs2", "utf16le"}, {"ucs-2", "utf16le"},
  };
  for (size_t i = 0; i < sizeof map / sizeof map[0]; i++) {
    size_t n = strlen(map[i].from);
    if (raw->len == n && memcmp(raw->data, map[i].from, n) == 0) return scr_bo_enc_lit(map[i].to);
  }
  char msg[128];
  int len = snprintf(msg, sizeof msg, "Unknown encoding: %.*s",
                     (int)(raw->len < 64 ? raw->len : 64), raw->data);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)(len < 0 ? 0 : len), "ERR_UNKNOWN_ENCODING");
  return NULL;
}

/* ── the typed-array methods on a BYTES receiver (all of them) ─────────
 *
 * This block is the other half of scr_dyn_bytes_method below. That
 * function answered at / slice / subarray / set / toString and fenced the
 * rest of the typed-array surface by name — `Uint8Array.prototype.fill`
 * on a dynamic value threw "is not supported yet" where Node answers, and
 * so did join, indexOf, forEach, map, sort and a dozen more. They are
 * ordinary algorithms over a fixed-length run of unsigned bytes, so they
 * are written once, here, in the spec's order of coercions:
 *
 *   - every index argument is ToIntegerOrInfinity(ToNumber(x)), clamped
 *     the way the method's own relative-index rule says (the arguments
 *     used to be accepted only when they were already numbers);
 *   - a value stored into the array is ToNumber'd first and then wrapped
 *     by the element write (scr_bytes_set — the static tier's routine);
 *   - a callback is checked callable BEFORE any element is read, with
 *     V8's own CalledNonCallable text (scr_dyn_cb_check);
 *   - results are fresh typed arrays: the receiver's species for the
 *     methods that build through it (slice, map, filter — a Buffer stays a
 *     Buffer) and a plain Uint8Array for the three that build the SAME
 *     TYPE without consulting it (toReversed, toSorted, with — measured on
 *     Node v24.15.0: Buffer.from([1]).toReversed() is a Uint8Array).
 *
 * A Buffer is the one receiver whose fill / indexOf / lastIndexOf /
 * includes are NOT the typed-array methods: Buffer.prototype overrides
 * them with the encoding-aware, byteOffset-validating family the static
 * lowering already reaches (scr_bytes_fill_*, scr_bytes_index_of*), so a
 * Buffer receiver is routed there with Node's argument ladder spelled out
 * at run time. Everything else a Buffer inherits unchanged. */

/* The callable-callback gate, and V8's CalledNonCallable rendering — the
 * table scr_dyn_invoke.c's array callbacks use, moved here so the typed-
 * array callbacks (always linked) and the dispatch unit's (optional) share
 * ONE body. `[1].forEach(x)` does not name x by its string image; it names
 * x by its TYPE, and only the three primitive types that print short carry
 * their value. Measured, Node v25.9.0:
 *
 *   {} / [] / /x/ / new Date / Object.create(null)  ->  "object"
 *   null            -> "object null"      undefined -> "undefined"
 *   5 / NaN / -0    -> "number 5" / "number NaN" / "number 0"
 *   "hi" / 'a"b'    -> 'string "hi"' / 'string "a"b"'  (NOT re-escaped)
 *   true / false    -> "boolean true" / "boolean false"
 *   Symbol("s")     -> "symbol"           5n        -> "bigint"
 *
 * Every object renders as the bare word, so an object carrying a user
 * `toString` cannot be reached through this message at all — the
 * property that makes it safe to build while an exception is being
 * raised. The `o.m()` spelling is a DIFFERENT template (V8's CallPrinter
 * names the source text) and stays with dyn_throw_not_fn. */
static void scr_dyn_notfn_buf(ScrJsonBuf *b, const ScrDyn *cb) {
  switch (cb->kind) {
  case SCR_DYN_UNDEF: scr_jb_puts(b, "undefined"); return;
  case SCR_DYN_NULL: scr_jb_puts(b, "object null"); return;
  case SCR_DYN_BOOL:
    scr_jb_puts(b, cb->v.b ? "boolean true" : "boolean false");
    return;
  case SCR_DYN_NUM: {
    scr_jb_puts(b, "number ");
    ScrStr *s = scr_f64_to_scrstr(cb->v.num);
    for (size_t i = 0; i < s->len; i++) scr_jb_putc(b, s->data[i]);
    scr_str_release(s);
    return;
  }
  case SCR_DYN_STR:
    scr_jb_puts(b, "string \"");
    for (size_t i = 0; i < cb->v.str->len; i++) scr_jb_putc(b, cb->v.str->data[i]);
    scr_jb_putc(b, '"');
    return;
  case SCR_DYN_FUNC:
    /* Unreachable — a FUNC is callable and returned above. */
    scr_jb_puts(b, "function");
    return;
  case SCR_DYN_JSVAL:
    /* A wrapped value that is not a function. Primitives normalize to
     * the native kinds above when they cross, so what survives here is
     * an engine OBJECT; asking the engine for a value image would run
     * its ToString, which this message must not do. */
    scr_jb_puts(b, "object");
    return;
  case SCR_DYN_BIG:
    /* The bare type word — measured, and NOT the "number 5" shape the
     * NUM arm above uses. */
    scr_jb_puts(b, "bigint");
    return;
  case SCR_DYN_ARR:
  case SCR_DYN_OBJ:
  case SCR_DYN_BYTES:
  case SCR_DYN_ARRBUF:
  case SCR_DYN_HANDLE:
  case SCR_DYN_OBJINST:
  case SCR_DYN_MAP:
  case SCR_DYN_PROMISE: scr_jb_puts(b, "object"); return;
  /* The proxy's own `typeof` answer, through the ops table the dispatch
   * unit installs: a direct call would name scr_dyn_proxy_is_function, which
   * lives in the OPTIONAL dispatch unit — an undefined symbol in every
   * binary that does not link it (lld-link reports it, ELF's section GC hid
   * it). A PROXY node only exists once the table is installed. */
  case SCR_DYN_PROXY: scr_jb_puts(b, SCR_PX->is_function(cb) ? "function" : "object"); return;
  default: scr_jb_puts(b, "object"); return;
  }
}

/* The callable-callback gate: JS's "<type of cb> is not a function". */
bool scr_dyn_cb_check(const ScrDyn *cb) {
  if (cb->kind == SCR_DYN_FUNC) return true;
  /* An ENGINE function is callable — scr_dyn_call's JSVAL arm routes it. */
  if (cb->kind == SCR_DYN_JSVAL && scr_dyn_isl_typeof_is(cb, "function")) return true;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_dyn_notfn_buf(&b, cb);
  scr_jb_puts(&b, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
  return false;
}

/* The clamp every relative-index method applies after ToIntegerOrInfinity:
 * a negative counts from the end (floored at 0), a positive stops at len. */
static size_t tbm_rel(double rel, size_t len) {
  if (rel < 0) {
    double r = (double)len + rel;
    return r < 0 ? 0 : (size_t)r;
  }
  return rel > (double)len ? len : (size_t)rel;
}

static bool tbm_is_buffer(const ScrDyn *recv) {
  return recv->buffer || recv->v.bytes->flavor == SCR_BF_BUFFER;
}

/* A fresh u8 typed array (+1, MOVED in; NULL passes through) boxed as a
 * dyn value of the right flavor. The stamp goes on BEFORE the box is made,
 * because the box derives its Buffer-ness from it. */
static ScrDyn *tbm_box_new(ScrBytes *b, bool buffer) {
  if (b == NULL) return NULL;
  if (buffer) scr_bytes_stamp_buffer(b);
  else scr_bytes_stamp_plain(b);
  ScrDyn *d = scr_dyn_new_bytes_ref(b);
  scr_bytes_release(b);
  return d;
}

/* callback(...) with `this` bound to thisArg for the call's window. */
static ScrDyn *tbm_call(ScrDyn *cb, ScrDyn *thisArg, ScrDyn **av, size_t n, const char *what) {
  scr_dyn_this_push_dyn(thisArg);
  ScrDyn *r = scr_dyn_call(cb, av, n, what);
  scr_dyn_this_pop();
  return r;
}

/* ── fill ─────────────────────────────────────────────────────────────── */

/* Buffer.prototype.fill(value, offset, end, encoding) — Node's _fill. The
 * value picks the path (string -> encoded pattern, a Uint8Array -> byte
 * pattern, everything else -> ToNumber then the low byte), and the index
 * arguments are validated as NUMBERS by Node's own ladder. */
static ScrDyn *tbm_buffer_fill(ScrDyn *recv, ScrDyn *const *args, size_t argc) {
  ScrBytes *b = recv->v.bytes;
  ScrDyn *undef = scr_dyn_undefined();
  ScrDyn *value = argc > 0 ? args[0] : undef;
  ScrDyn *offA = argc > 1 ? args[1] : undef;
  ScrDyn *endA = argc > 2 ? args[2] : undef;
  ScrDyn *encA = argc > 3 ? args[3] : undef;
  if (value->kind == SCR_DYN_STR) {
    if (offA->kind == SCR_DYN_UNDEF || offA->kind == SCR_DYN_STR) {
      encA = offA;
      offA = undef;
      endA = undef;
    } else if (endA->kind == SCR_DYN_STR) {
      encA = endA;
      endA = undef;
    }
  } else {
    encA = undef;
  }
  double nidx = 0, off = 0, end = (double)b->len;
  if (offA->kind != SCR_DYN_UNDEF) {
    if (offA->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("offset", "of type number", offA);
      return NULL;
    }
    off = trunc(offA->v.num);
    nidx = 1;
    if (endA->kind != SCR_DYN_UNDEF) {
      if (endA->kind != SCR_DYN_NUM) {
        scr_dyn_arg_type_fail("end", "of type number", endA);
        return NULL;
      }
      end = trunc(endA->v.num);
      nidx = 2;
    }
  }
  ScrBytes *r = NULL;
  if (value->kind == SCR_DYN_STR) {
    ScrStr *enc;
    if (encA->kind == SCR_DYN_UNDEF) {
      enc = scr_str_new("utf8", 4);
    } else {
      ScrStr *raw = scr_dyn_to_string(encA, NULL);
      if (scr_exc_pending()) { if (raw) scr_str_release(raw); return NULL; }
      enc = scr_dyn_bytes_enc_canon(raw);
      scr_str_release(raw);
      if (enc == NULL) return NULL; /* ERR_UNKNOWN_ENCODING pending */
    }
    r = scr_bytes_fill_str(b, value->v.str, enc, nidx, off, end);
    scr_str_release(enc);
  } else if (value->kind == SCR_DYN_BYTES && value->v.bytes->flavor != SCR_BF_DATAVIEW) {
    if (value->v.bytes->len == 0 && !tbm_is_buffer(value)) {
      /* An EMPTY plain Uint8Array pattern: Node names it by its own
       * inspection ("Uint8Array(0) []"); the shared core's constant text is
       * the Buffer one ("<Buffer >"), which stays right for a Buffer. */
      static const char m[] = "The argument 'value' is invalid. Received Uint8Array(0) []";
      scr_throw_error_msg_code(SCR_ERR_TYPE, m, sizeof m - 1, "ERR_INVALID_ARG_VALUE");
      return NULL;
    }
    r = scr_bytes_fill(b, value->v.bytes, nidx, off, end);
  } else {
    double v = scr_dyn_to_number(value);
    if (scr_exc_pending()) return NULL;
    r = scr_bytes_fill_num(b, v, nidx, off, end);
  }
  if (r == NULL) return NULL;
  scr_bytes_release(r); /* the helper answers the receiver +1; we answer the box */
  return scr_dyn_retain(recv);
}

static ScrDyn *tbm_fill(ScrDyn *recv, ScrDyn *const *args, size_t argc, const char *what) {
  if (tbm_is_buffer(recv)) return tbm_buffer_fill(recv, args, argc);
  ScrBytes *b = recv->v.bytes;
  /* The value is converted FIRST, once (ToNumber), then start and end. */
  double v = scr_dyn_to_number(argc > 0 ? args[0] : scr_dyn_undefined());
  if (scr_exc_pending()) return NULL;
  double s = scr_dyn_index_arg(args, argc, 1, 0, what);
  if (scr_exc_pending()) return NULL;
  double e = scr_dyn_index_arg(args, argc, 2, (double)b->len, what);
  if (scr_exc_pending()) return NULL;
  size_t si = tbm_rel(s, b->len), ei = tbm_rel(e, b->len);
  for (size_t i = si; i < ei; i++) scr_bytes_set(b, (double)i, v);
  return scr_dyn_retain(recv);
}

/* ── indexOf / lastIndexOf / includes ─────────────────────────────────── */

/* Buffer.prototype.indexOf / lastIndexOf / includes — Node's
 * bidirectionalIndexOf: a string byteOffset is the encoding, the offset is
 * coerced with unary + (NaN means "search everything"), and the needle is a
 * number (its low byte), a string (encoded) or a Uint8Array. */
static ScrDyn *tbm_buffer_search(ScrDyn *recv, ScrDyn *const *args, size_t argc, int mode) {
  ScrBytes *b = recv->v.bytes;
  ScrDyn *undef = scr_dyn_undefined();
  ScrDyn *val = argc > 0 ? args[0] : undef;
  ScrDyn *offA = argc > 1 ? args[1] : undef;
  ScrDyn *encA = argc > 2 ? args[2] : undef;
  if (offA->kind == SCR_DYN_STR) {
    encA = offA;
    offA = undef;
  }
  double off;
  if (offA->kind == SCR_DYN_NUM) {
    off = offA->v.num;
    if (off > 2147483647.0) off = 2147483647.0;
    else if (off < -2147483648.0) off = -2147483648.0;
  } else {
    off = scr_dyn_to_number(offA);
    if (scr_exc_pending()) return NULL;
    if (off > 2147483647.0) off = 2147483647.0;
    else if (off < -2147483648.0) off = -2147483648.0;
  }
  /* NaN: forward searches start at 0, backward ones at the end — the core's
   * own NaN rule (scr_bytes_index_of). */
  const bool fwd = mode != 1;
  double r;
  if (val->kind == SCR_DYN_NUM) {
    r = scr_bytes_index_of_num(b, val->v.num, off, fwd);
  } else {
    if (val->kind == SCR_DYN_STR) {
      /* An unknown encoding is ERR_UNKNOWN_ENCODING for a STRING needle
       * only: a Uint8Array needle takes utf8 silently (Node: `ops ===
       * undefined ? encodingsMap.utf8`), a number needle ignores it. */
      ScrStr *e2;
      if (encA->kind == SCR_DYN_UNDEF) {
        e2 = scr_str_new("utf8", 4);
      } else {
        ScrStr *raw = scr_dyn_to_string(encA, NULL);
        if (scr_exc_pending()) { if (raw) scr_str_release(raw); return NULL; }
        e2 = scr_dyn_bytes_enc_canon(raw);
        scr_str_release(raw);
        if (e2 == NULL) return NULL; /* ERR_UNKNOWN_ENCODING pending */
      }
      ScrBytes *needle = scr_bytes_from_str(val->v.str, e2);
      const bool u16 = e2->len == 7 && memcmp(e2->data, "utf16le", 7) == 0;
      r = scr_bytes_index_of(b, needle, off, u16 ? 2 : 1, fwd);
      scr_bytes_release(needle);
      scr_str_release(e2);
    } else if (val->kind == SCR_DYN_BYTES && val->v.bytes->flavor != SCR_BF_DATAVIEW) {
      r = scr_bytes_index_of(b, val->v.bytes, off, 1, fwd);
    } else {
      scr_dyn_arg_type_fail("value", "one of type number or string or an instance of Buffer or Uint8Array", val);
      return NULL;
    }
  }
  return mode == 2 ? scr_dyn_new_bool(r != -1) : scr_dyn_new_num(r);
}

/* TypedArray.prototype.indexOf / lastIndexOf / includes: strict equality
 * (includes: SameValueZero, which differs only for NaN, and no element is
 * NaN). Only a Number needle can ever match a byte. */
static ScrDyn *tbm_search(ScrDyn *recv, ScrDyn *const *args, size_t argc, const char *what, int mode) {
  if (tbm_is_buffer(recv)) return tbm_buffer_search(recv, args, argc, mode);
  ScrBytes *b = recv->v.bytes;
  const size_t len = b->len;
  ScrDyn *search = argc > 0 ? args[0] : scr_dyn_undefined();
  if (len == 0) return mode == 2 ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
  const bool numeric = search->kind == SCR_DYN_NUM;
  const double want = numeric ? search->v.num : 0;
  if (mode == 1) {
    /* lastIndexOf: an ABSENT fromIndex is len-1; an explicit undefined is
     * ToIntegerOrInfinity(undefined) = 0. */
    double n = (double)len - 1;
    if (argc > 1) {
      ScrDyn *fa = args[1];
      double t = scr_dyn_to_number(fa);
      if (scr_exc_pending()) return NULL;
      n = (t != t) ? 0 : trunc(t);
    }
    (void)what;
    if (n == -INFINITY) return scr_dyn_new_num(-1);
    double k = n >= 0 ? (n < (double)len - 1 ? n : (double)len - 1) : (double)len + n;
    if (!numeric || k < 0) return scr_dyn_new_num(-1);
    for (size_t i = (size_t)k + 1; i-- > 0;) {
      if ((double)b->data[i] == want) return scr_dyn_new_num((double)i);
    }
    return scr_dyn_new_num(-1);
  }
  double n = scr_dyn_index_arg(args, argc, 1, 0, what);
  if (scr_exc_pending()) return NULL;
  if (n == INFINITY) return mode == 2 ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
  size_t k = n >= 0 ? (size_t)(n < (double)len ? n : (double)len) : tbm_rel(n, len);
  if (numeric) {
    for (size_t i = k; i < len; i++) {
      if ((double)b->data[i] == want) return mode == 2 ? scr_dyn_new_bool(true) : scr_dyn_new_num((double)i);
    }
  }
  return mode == 2 ? scr_dyn_new_bool(false) : scr_dyn_new_num(-1);
}

/* ── join ─────────────────────────────────────────────────────────────── */

static ScrDyn *tbm_join(ScrDyn *recv, ScrDyn *const *args, size_t argc) {
  ScrBytes *b = recv->v.bytes;
  ScrStr *sep;
  if (argc > 0 && args[0]->kind != SCR_DYN_UNDEF) {
    sep = scr_dyn_string_coerce_js(args[0]);
    if (sep == NULL) return NULL;
  } else {
    sep = scr_str_new(",", 1);
  }
  ScrJsonBuf jb;
  scr_jb_init(&jb);
  for (size_t i = 0; i < b->len; i++) {
    if (i > 0) scr_jb_write(&jb, sep->data, sep->len);
    char n[8];
    snprintf(n, sizeof n, "%u", (unsigned)b->data[i]);
    scr_jb_puts(&jb, n);
  }
  scr_str_release(sep);
  ScrStr *out = scr_jb_finish(&jb);
  ScrDyn *d = scr_dyn_new_str(out);
  scr_str_release(out);
  return d;
}

/* ── the callback family ──────────────────────────────────────────────── */

typedef enum {
  TBM_FOREACH, TBM_MAP, TBM_FILTER, TBM_SOME, TBM_EVERY, TBM_FIND, TBM_FINDINDEX,
  TBM_FINDLAST, TBM_FINDLASTINDEX
} TbmIter;

static ScrDyn *tbm_iterate(ScrDyn *recv, ScrDyn *const *args, size_t argc, TbmIter m) {
  ScrBytes *b = recv->v.bytes;
  ScrDyn *cb = argc > 0 ? args[0] : scr_dyn_undefined();
  if (!scr_dyn_cb_check(cb)) return NULL;
  ScrDyn *thisArg = argc > 1 ? args[1] : scr_dyn_undefined();
  const size_t len = b->len;
  const bool rev = m == TBM_FINDLAST || m == TBM_FINDLASTINDEX;
  ScrBytes *mapped = NULL;
  uint8_t *kept = NULL;
  size_t nkept = 0;
  if (m == TBM_MAP) {
    mapped = scr_bytes_new(SCR_BYTES_U8, (double)len);
    if (mapped == NULL) return NULL;
  } else if (m == TBM_FILTER && len > 0) {
    kept = (uint8_t *)malloc(len);
    if (kept == NULL) scr_json_oom();
  }
  ScrDyn *result = NULL;
  bool done = false;
  for (size_t step = 0; step < len && !done; step++) {
    const size_t i = rev ? len - 1 - step : step;
    ScrDyn *item = scr_dyn_new_num((double)b->data[i]);
    ScrDyn *idx = scr_dyn_new_num((double)i);
    ScrDyn *av[3] = { item, idx, recv };
    ScrDyn *r = tbm_call(cb, thisArg, av, 3, "callback");
    if (r == NULL) {
      scr_dyn_release(item);
      scr_dyn_release(idx);
      scr_bytes_release(mapped);
      free(kept);
      return NULL;
    }
    switch (m) {
    case TBM_FOREACH: break;
    case TBM_MAP: {
      double v = scr_dyn_to_number(r);
      if (scr_exc_pending()) {
        scr_dyn_release(r); scr_dyn_release(item); scr_dyn_release(idx);
        scr_bytes_release(mapped);
        return NULL;
      }
      scr_bytes_set(mapped, (double)i, v);
      break;
    }
    case TBM_FILTER:
      if (scr_dyn_truthy(r)) kept[nkept++] = b->data[i];
      break;
    case TBM_SOME:
      if (scr_dyn_truthy(r)) { result = scr_dyn_new_bool(true); done = true; }
      break;
    case TBM_EVERY:
      if (!scr_dyn_truthy(r)) { result = scr_dyn_new_bool(false); done = true; }
      break;
    case TBM_FIND:
    case TBM_FINDLAST:
      if (scr_dyn_truthy(r)) { result = scr_dyn_retain(item); done = true; }
      break;
    case TBM_FINDINDEX:
    case TBM_FINDLASTINDEX:
      if (scr_dyn_truthy(r)) { result = scr_dyn_new_num((double)i); done = true; }
      break;
    }
    scr_dyn_release(r);
    scr_dyn_release(item);
    scr_dyn_release(idx);
  }
  if (done) { scr_bytes_release(mapped); free(kept); return result; }
  switch (m) {
  case TBM_FOREACH: return scr_dyn_retain(scr_dyn_undefined());
  case TBM_MAP: return tbm_box_new(mapped, tbm_is_buffer(recv));
  case TBM_FILTER: {
    ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, (double)nkept);
    if (out != NULL && nkept > 0) memcpy(out->data, kept, nkept);
    free(kept);
    return tbm_box_new(out, tbm_is_buffer(recv));
  }
  case TBM_SOME: return scr_dyn_new_bool(false);
  case TBM_EVERY: return scr_dyn_new_bool(true);
  case TBM_FIND:
  case TBM_FINDLAST: return scr_dyn_retain(scr_dyn_undefined());
  case TBM_FINDINDEX:
  case TBM_FINDLASTINDEX: return scr_dyn_new_num(-1);
  }
  return NULL;
}

/* reduce / reduceRight(callback, initialValue): callback(acc, v, i, recv). */
static ScrDyn *tbm_reduce(ScrDyn *recv, ScrDyn *const *args, size_t argc, bool right) {
  ScrBytes *b = recv->v.bytes;
  ScrDyn *cb = argc > 0 ? args[0] : scr_dyn_undefined();
  if (!scr_dyn_cb_check(cb)) return NULL;
  const size_t len = b->len;
  size_t step = 0;
  ScrDyn *acc;
  if (argc > 1) {
    acc = scr_dyn_retain(args[1]);
  } else {
    if (len == 0) {
      static const char msg[] = "Reduce of empty array with no initial value";
      scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
      return NULL;
    }
    acc = scr_dyn_new_num((double)b->data[right ? len - 1 : 0]);
    step = 1;
  }
  for (; step < len; step++) {
    const size_t i = right ? len - 1 - step : step;
    ScrDyn *item = scr_dyn_new_num((double)b->data[i]);
    ScrDyn *idx = scr_dyn_new_num((double)i);
    ScrDyn *av[4] = { acc, item, idx, recv };
    ScrDyn *r = tbm_call(cb, scr_dyn_undefined(), av, 4, "callback");
    scr_dyn_release(item);
    scr_dyn_release(idx);
    scr_dyn_release(acc);
    if (r == NULL) return NULL;
    acc = r;
  }
  return acc;
}

/* ── reverse / sort / toReversed / toSorted / with / copyWithin ──────── */

typedef struct {
  ScrDyn *cmp; /* NULL: numeric ascending */
  bool failed;
} TbmSort;

static int tbm_sort_compare(TbmSort *c, uint8_t x, uint8_t y) {
  if (c->cmp == NULL) return x < y ? -1 : (x > y ? 1 : 0);
  ScrDyn *ax = scr_dyn_new_num((double)x);
  ScrDyn *ay = scr_dyn_new_num((double)y);
  ScrDyn *av[2] = { ax, ay };
  ScrDyn *r = tbm_call(c->cmp, scr_dyn_undefined(), av, 2, "comparefn");
  scr_dyn_release(ax);
  scr_dyn_release(ay);
  if (r == NULL) { c->failed = true; return 0; }
  double v = scr_dyn_to_number(r);
  scr_dyn_release(r);
  if (scr_exc_pending()) { c->failed = true; return 0; }
  return v < 0 ? -1 : (v > 0 ? 1 : 0); /* NaN counts as 0 */
}

/* Stable merge sort of work[0, n) through `aux`. False when the comparator
 * (or its ToNumber) threw: the spec sorts a COPY and writes it back only on
 * success, so a failure leaves the receiver untouched. */
static bool tbm_merge_sort(TbmSort *c, uint8_t *work, uint8_t *aux, size_t lo, size_t hi) {
  if (hi - lo < 2) return true;
  size_t mid = lo + (hi - lo) / 2;
  if (!tbm_merge_sort(c, work, aux, lo, mid)) return false;
  if (!tbm_merge_sort(c, work, aux, mid, hi)) return false;
  size_t i = lo, j = mid, k = lo;
  while (i < mid && j < hi) {
    int r = tbm_sort_compare(c, work[i], work[j]);
    if (c->failed) return false;
    aux[k++] = r <= 0 ? work[i++] : work[j++];
  }
  while (i < mid) aux[k++] = work[i++];
  while (j < hi) aux[k++] = work[j++];
  memcpy(work + lo, aux + lo, hi - lo);
  return true;
}

/* V8's NoSideEffectsToString for the one message below that quotes its
 * offender: primitives print their string image, an array and the other
 * builtin objects their [object Tag], a plain object `#<Object>`. Never
 * runs user code. */
static void tbm_diag(ScrJsonBuf *b, const ScrDyn *d) {
  switch (d->kind) {
  case SCR_DYN_NULL: scr_jb_puts(b, "null"); return;
  case SCR_DYN_UNDEF: scr_jb_puts(b, "undefined"); return;
  case SCR_DYN_BOOL: scr_jb_puts(b, d->v.b ? "true" : "false"); return;
  case SCR_DYN_NUM: {
    ScrStr *s = scr_f64_to_scrstr(d->v.num);
    scr_jb_write(b, s->data, s->len);
    scr_str_release(s);
    return;
  }
  case SCR_DYN_STR: scr_jb_write(b, d->v.str->data, d->v.str->len); return;
  case SCR_DYN_BIG: {
    ScrStr *s = scr_dyn_big_ops()->to_str(d->v.big, 10);
    scr_jb_write(b, s->data, s->len);
    scr_str_release(s);
    return;
  }
  case SCR_DYN_ARR: scr_jb_puts(b, "[object Array]"); return;
  case SCR_DYN_BYTES:
    scr_jb_puts(b, d->v.bytes->flavor == SCR_BF_DATAVIEW ? "[object DataView]" : "[object Uint8Array]");
    return;
  case SCR_DYN_ARRBUF: scr_jb_puts(b, "[object ArrayBuffer]"); return;
  case SCR_DYN_PROMISE: scr_jb_puts(b, "[object Promise]"); return;
  case SCR_DYN_MAP: scr_jb_puts(b, d->v.map.tkey[0] == 's' ? "[object Set]" : "[object Map]"); return;
  case SCR_DYN_OBJINST: {
    /* A class instance: `#<Class>` unless the class (or a base) declares a
     * callable toString, which turns it into the [object Object] constant. */
    const ScrDynClass *cls = scr_dyn_objinst_class_of(d);
    for (size_t i = 0; cls->members != NULL && i < cls->nmembers; i++) {
      if (cls->members[i].len == 8 && memcmp(cls->members[i].name, "toString", 8) == 0 &&
          cls->members[i].call != NULL) {
        scr_jb_puts(b, "[object Object]");
        return;
      }
    }
    scr_jb_puts(b, "#<");
    scr_jb_puts(b, cls->name != NULL && cls->name[0] ? cls->name : "Object");
    scr_jb_puts(b, ">");
    return;
  }
  case SCR_DYN_HANDLE:
    if (scr_dyn_is_symbol(d)) {
      ScrStr *s = scr_dyn_symbol_descriptive(d);
      scr_jb_write(b, s->data, s->len);
      scr_str_release(s);
      return;
    }
    scr_jb_puts(b, d->v.handle.tag == SCR_DYNH_REGEX ? "[object RegExp]"
                   : d->v.handle.tag == SCR_DYNH_DATE ? "[object Date]" : "#<Object>");
    return;
  case SCR_DYN_OBJ: {
    /* V8's NoSideEffectsToString on a plain object: `#<Ctor>`, UNLESS the
     * object (or its chain) carries a callable toString, which it does not
     * run but which turns the rendering into the [object Object] constant;
     * a prototype-less dictionary has no constructor name to print either. */
    ScrDyn *m = scr_dyn_obj_own_data(d, "toString", 8);
    if (m == NULL) m = scr_dyn_proto_get(d, "toString", 8);
    if ((m != NULL && m->kind == SCR_DYN_FUNC) || d->null_proto) {
      scr_jb_puts(b, "[object Object]");
      return;
    }
    const char *cn = scr_dyn_ext(d)->cname;
    scr_jb_puts(b, "#<");
    scr_jb_puts(b, cn != NULL && cn[0] ? cn : "Object");
    scr_jb_puts(b, ">");
    return;
  }
  default: scr_jb_puts(b, "#<Object>"); return;
  }
}

/* V8's TypeError for a sort/toSorted comparator that is neither undefined
 * nor a function: the message quotes the offender through
 * NoSideEffectsToString. ONE body for the array and typed-array forms. */
void scr_dyn_comparefn_throw(const ScrDyn *cmp) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "The comparison function must be either a function or undefined: ");
  tbm_diag(&b, cmp);
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
}

/* The comparator argument shared by sort and toSorted: undefined, or a
 * function; anything else is V8's TypeError, thrown before any work. */
static bool tbm_sort_arg(ScrDyn *const *args, size_t argc, ScrDyn **cmp) {
  *cmp = NULL;
  if (argc == 0 || args[0]->kind == SCR_DYN_UNDEF) return true;
  ScrDyn *c = args[0];
  if (c->kind == SCR_DYN_FUNC || (c->kind == SCR_DYN_JSVAL && scr_dyn_isl_typeof_is(c, "function"))) {
    *cmp = c;
    return true;
  }
  scr_dyn_comparefn_throw(c);
  return false;
}

/* Sorts a copy of recv's bytes into `out` (len bytes). False on a throw. */
static bool tbm_sorted_copy(ScrDyn *recv, ScrDyn *cmp, uint8_t *out) {
  ScrBytes *b = recv->v.bytes;
  if (b->len == 0) return true;
  uint8_t *aux = (uint8_t *)malloc(b->len);
  if (aux == NULL) scr_json_oom();
  memcpy(out, b->data, b->len);
  TbmSort c = { cmp, false };
  bool ok = tbm_merge_sort(&c, out, aux, 0, b->len);
  free(aux);
  return ok;
}

static ScrDyn *tbm_sort(ScrDyn *recv, ScrDyn *const *args, size_t argc, bool copy) {
  ScrDyn *cmp;
  if (!tbm_sort_arg(args, argc, &cmp)) return NULL;
  ScrBytes *b = recv->v.bytes;
  if (!copy) {
    uint8_t *tmp = b->len ? (uint8_t *)malloc(b->len) : NULL;
    if (b->len && tmp == NULL) scr_json_oom();
    bool ok = tbm_sorted_copy(recv, cmp, tmp);
    if (ok && b->len) memcpy(b->data, tmp, b->len);
    free(tmp);
    return ok ? scr_dyn_retain(recv) : NULL;
  }
  ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, (double)b->len);
  if (out == NULL) return NULL;
  if (!tbm_sorted_copy(recv, cmp, out->data)) {
    scr_bytes_release(out);
    return NULL;
  }
  return tbm_box_new(out, false);
}

static ScrDyn *tbm_reverse(ScrDyn *recv, bool copy) {
  ScrBytes *b = recv->v.bytes;
  if (copy) {
    ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, (double)b->len);
    if (out == NULL) return NULL;
    for (size_t i = 0; i < b->len; i++) out->data[i] = b->data[b->len - 1 - i];
    return tbm_box_new(out, false);
  }
  for (size_t i = 0, j = b->len; i + 1 < j; i++, j--) {
    uint8_t t = b->data[i];
    b->data[i] = b->data[j - 1];
    b->data[j - 1] = t;
  }
  return scr_dyn_retain(recv);
}

static ScrDyn *tbm_with(ScrDyn *recv, ScrDyn *const *args, size_t argc, const char *what) {
  ScrBytes *b = recv->v.bytes;
  double rel = scr_dyn_index_arg(args, argc, 0, 0, what);
  if (scr_exc_pending()) return NULL;
  double actual = rel >= 0 ? rel : (double)b->len + rel;
  /* The value converts BEFORE the range check (a throwing valueOf wins). */
  double v = scr_dyn_to_number(argc > 1 ? args[1] : scr_dyn_undefined());
  if (scr_exc_pending()) return NULL;
  if (!(actual >= 0 && actual < (double)b->len)) {
    static const char msg[] = "Invalid typed array index";
    scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
    return NULL;
  }
  ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, (double)b->len);
  if (out == NULL) return NULL;
  if (b->len > 0) memcpy(out->data, b->data, b->len);
  scr_bytes_set(out, actual, v);
  return tbm_box_new(out, false);
}

static ScrDyn *tbm_copy_within(ScrDyn *recv, ScrDyn *const *args, size_t argc, const char *what) {
  ScrBytes *b = recv->v.bytes;
  double t = scr_dyn_index_arg(args, argc, 0, 0, what);
  if (scr_exc_pending()) return NULL;
  double s = scr_dyn_index_arg(args, argc, 1, 0, what);
  if (scr_exc_pending()) return NULL;
  double e = scr_dyn_index_arg(args, argc, 2, (double)b->len, what);
  if (scr_exc_pending()) return NULL;
  ScrBytes *r = scr_bytes_copy_within(b, t, s, e); /* the receiver +1 */
  scr_bytes_release(r);
  return scr_dyn_retain(recv);
}

/* Every typed-array METHOD, over a BYTES receiver — the ONE body, and
 * the reason it lives in this unit rather than in scr_dyn_invoke.c: the
 * %TypedArray%.prototype thunks below are reachable from an
 * always-linked object, and an edge into an OPTIONAL unit would drag
 * scr_dyn_invoke.c into every binary that has a dyn keyed read.
 *
 * `b.m(...)` (scr_dyn_invoke's BYTES arm) and
 * `Uint8Array.prototype.m.call(b, ...)` both land here, so the two
 * spellings cannot answer differently. `*known` reports whether the name
 * is a method of this kind at ALL — false leaves the caller its own
 * is-not-a-function answer, which is JS's for a name no prototype
 * declares. */
/* ── the Buffer-only methods of a BYTES receiver of flavor BUFFER ─────────
 *
 * The methods Node defines on Buffer.prototype and not on %TypedArray%: the
 * seven fixed-encoding slices and writes, write, equals, compare, copy,
 * swap16/32/64, and slice (a VIEW, Node's Buffer.slice = subarray, where the
 * typed-array slice copies). Each one runs the body the static lowering runs
 * (scr_bytes_* / scr_dyn_to_string_range_dyn / scr_bytes_write_str), so the
 * dynamic route and the static spelling cannot answer differently.
 * *known is false when the name is none of these; the caller then falls
 * through to scr_dyn_bytes_method. +1 on success; NULL with an exception
 * pending on a throw. */
/* The first two bytes decide almost every compare of a name against this chain (a Buffer method call walks all of it); m[1] is read only when m[0] is not the terminator. */
#if defined(__GNUC__) || defined(__clang__)
__attribute__((always_inline))
#endif
static inline bool scr_bo_is(const char *m, const char *n) { return m[0] == n[0] && (m[0] == 0 || m[1] == n[1]) && strcmp(m, n) == 0; }
static const char *scr_bo_slice_enc(const char *m) {
  static const char *const names[7] = {"asciiSlice", "base64Slice", "base64urlSlice", "latin1Slice",
                                       "hexSlice", "ucs2Slice", "utf8Slice"};
  static const char *const encs[7] = {"ascii", "base64", "base64url", "latin1", "hex", "ucs2", "utf8"};
  for (size_t i = 0; i < 7; i++) if (scr_bo_is(m, names[i])) return encs[i];
  return NULL;
}
static const char *scr_bo_write_enc(const char *m) {
  static const char *const names[7] = {"asciiWrite", "base64Write", "base64urlWrite", "latin1Write",
                                       "hexWrite", "ucs2Write", "utf8Write"};
  static const char *const encs[7] = {"ascii", "base64", "base64url", "latin1", "hex", "ucs2", "utf8"};
  for (size_t i = 0; i < 7; i++) if (scr_bo_is(m, names[i])) return encs[i];
  return NULL;
}
static bool scr_bo_num_arg(ScrDyn *const *args, size_t argc, size_t i, double dflt, double *out, const char *what) {
  if (argc <= i || args[i]->kind == SCR_DYN_UNDEF) { *out = dflt; return true; }
  if (args[i]->kind != SCR_DYN_NUM) {
    char msg[160];
    int n = snprintf(msg, sizeof msg, "%s: a non-number argument is not supported by this runtime yet", what);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
    return false;
  }
  *out = args[i]->v.num;
  return true;
}
/* An index argument of an xWrite: Node converts null, a boolean and a string to a number. */
static bool scr_bo_index_arg(ScrDyn *const *args, size_t argc, size_t i, double *out, const char *what) {
  if (argc > i && (args[i]->kind == SCR_DYN_NULL || args[i]->kind == SCR_DYN_BOOL || args[i]->kind == SCR_DYN_STR)) {
    *out = scr_dyn_to_number(args[i]);
    return true;
  }
  return scr_bo_num_arg(args, argc, i, 0, out, what);
}
/* buf.<enc>Write(string, offset, length). */
static ScrDyn *scr_bo_x_write(ScrBytes *b, const char *enc, ScrDyn *const *args, size_t argc, const char *what) {
  const bool js = scr_bo_is(enc, "ascii") || scr_bo_is(enc, "latin1") || scr_bo_is(enc, "utf8");
  const bool str = argc >= 1 && args[0]->kind == SCR_DYN_STR;
  static const char str_msg[] = "argument must be a string";
  double off = 0, len = 0;
  size_t o = 0, n = 0;
  /* the native writers look at the string first, lib/buffer.js at the bounds first */
  if (str || js) {
    if (!scr_bo_index_arg(args, argc, 1, &off, what)) return NULL;
    const bool has_len = argc >= 3 && args[2]->kind != SCR_DYN_UNDEF;
    if (has_len && !scr_bo_index_arg(args, argc, 2, &len, what)) return NULL;
    if (!scr_bytes_x_range(b, js, off, len, has_len, &o, &n)) return NULL;
  }
  if (!str) {
    scr_throw_error_msg_code(SCR_ERR_TYPE, str_msg, sizeof str_msg - 1, "ERR_INVALID_ARG_TYPE");
    return NULL;
  }
  const char *canon = scr_bo_is(enc, "ucs2") ? "utf16le" : enc; /* the name the encoder knows */
  ScrStr *encs = scr_str_new(canon, strlen(canon)); /* +1 */
  double w = scr_bytes_put_str(b, args[0]->v.str, encs, o, n);
  scr_str_release(encs);
  return scr_dyn_new_num(w);
}
/* checkInt's RangeError of the eight byte writers. */
static void scr_bo_big_range(bool sgn, const char *shown) {
  char msg[400];
  int n = snprintf(msg, sizeof msg,
                   "The value of \"value\" is out of range. It must be >= %s and < %s. Received %s",
                   sgn ? "-(2n ** 63n)" : "0n", sgn ? "2n ** 63n" : "2n ** 64n", shown);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
}
static bool scr_bo_big_off(ScrDyn *const *args, size_t argc, double *off) {
  *off = 0;
  if (argc < 2 || args[1]->kind == SCR_DYN_UNDEF) return true;
  if (args[1]->kind != SCR_DYN_NUM) {
    scr_throw_error_msg(SCR_ERR_TYPE, "Buffer big write: a non-number offset is not supported by this runtime yet", sizeof("Buffer big write: a non-number offset is not supported by this runtime yet") - 1);
    return false;
  }
  *off = args[1]->v.num;
  return true;
}
ScrDyn *scr_dyn_buffer_only_method(ScrDyn *recv, const char *m, ScrDyn *const *args, size_t argc,
                                   const char *what, bool *known) {
  *known = true;
  const ScrBytes *b = recv->v.bytes;
  const char *enc = scr_bo_slice_enc(m);
  if (enc != NULL && recv->buffer) {
    /* xSlice(start, end) on a Buffer is toString(enc, start, end): the same two index conversions and the same decoder, without building the
     * encoding name as a string and a box and walking the method names a second time. */
    double st = scr_dyn_index_arg(args, argc, 0, 0, what);
    if (scr_exc_pending()) return NULL;
    double en = scr_dyn_index_arg(args, argc, 1, (double)b->len, what);
    if (scr_exc_pending()) return NULL;
    ScrStr *s = scr_bytes_to_str_range(b, scr_bo_enc_lit(strcmp(enc, "ucs2") == 0 ? "utf16le" : enc), st, en);
    if (scr_exc_pending()) { if (s) scr_str_release(s); return NULL; }
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (enc != NULL) {
    /* xSlice(start, end) is toString(enc, start, end) with Node's validation. */
    ScrStr *encs = scr_str_new(enc, strlen(enc)); /* +1; scr_dyn_new_str retains it, so release our ref below */
    ScrDyn *encv = scr_dyn_new_str(encs);
    scr_str_release(encs);
    ScrDyn *a[3];
    a[0] = encv;
    a[1] = argc >= 1 ? args[0] : scr_dyn_undefined();
    a[2] = argc >= 2 ? args[1] : scr_dyn_undefined();
    bool tk = false;
    ScrDyn *r = scr_dyn_bytes_method(recv, "toString", a, 3, what, &tk);
    scr_dyn_release(encv);
    return r;
  }
  enc = scr_bo_write_enc(m);
  if (enc != NULL) return scr_bo_x_write((ScrBytes *)b, enc, args, argc, what);
  if (scr_bo_is(m, "write")) {
    /* write(string, offset, length, encoding) and write(string, encoding). */
    if (argc < 1 || args[0]->kind != SCR_DYN_STR) {
      scr_throw_error_msg_code(SCR_ERR_TYPE, "argument must be a string", sizeof("argument must be a string") - 1, "ERR_INVALID_ARG_TYPE");
      return NULL;
    }
    const char *e = "utf8";
    double off = 0, len = 0;
    bool has_len = false;
    size_t next = 1;
    /* write(string, encoding) when offset is the encoding; write(string, offset, length, encoding) when
     * the third argument is the encoding. */
    if (argc >= 2 && args[1]->kind == SCR_DYN_STR) {
      double w = scr_bytes_write_str_dyn((ScrBytes *)b, args[0]->v.str, args[1]->v.str, 0, 0, false);
      if (scr_exc_pending()) return NULL;
      return scr_dyn_new_num(w);
    }
    if (argc >= 3 && args[2]->kind == SCR_DYN_STR) {
      if (!scr_bo_num_arg(args, argc, 1, 0, &off, what)) return NULL;
      double w = scr_bytes_write_str_dyn((ScrBytes *)b, args[0]->v.str, args[2]->v.str, off, 0, false);
      if (scr_exc_pending()) return NULL;
      return scr_dyn_new_num(w);
    }
    if (!scr_bo_num_arg(args, argc, 1, 0, &off, what)) return NULL;
    if (argc >= 3 && args[2]->kind != SCR_DYN_UNDEF) {
      if (!scr_bo_num_arg(args, argc, 2, 0, &len, what)) return NULL;
      has_len = true;
    }
    ScrStr *encs = scr_str_new(e, strlen(e)); /* +1 */
    /* write(string, offset, length, encoding): the fourth argument names the encoding. */
    double w = argc >= 4 && args[3]->kind == SCR_DYN_STR
                   ? scr_bytes_write_str_dyn((ScrBytes *)b, args[0]->v.str, args[3]->v.str, off, len, has_len)
                   : scr_bytes_write_str((ScrBytes *)b, args[0]->v.str, encs, off, len, has_len);
    scr_str_release(encs);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_num(w);
  }
  if (scr_bo_is(m, "equals")) {
    /* The checked other-argument (Node's ERR_INVALID_ARG_TYPE "otherBuffer") and the plain comparison. */
    ScrStr *onm = scr_str_new("otherBuffer", 11);
    ScrBytes *o = scr_bytes_arg_chk(argc >= 1 ? args[0] : scr_dyn_undefined(), onm);
    scr_str_release(onm);
    if (o == NULL) return NULL;
    bool eq = scr_bytes_equals(b, o);
    scr_bytes_release(o);
    return scr_dyn_new_bool(eq);
  }
  if (scr_bo_is(m, "compare")) {
    /* compare(target, targetStart, targetEnd, sourceStart, sourceEnd): the target is checked; the four
     * offsets default as Node's do; the comparison core is scr_bytes_compare with nargs 4. */
    ScrStr *tnm = scr_str_new("target", 6);
    ScrBytes *t = scr_bytes_arg_chk(argc >= 1 ? args[0] : scr_dyn_undefined(), tnm);
    scr_str_release(tnm);
    if (t == NULL) return NULL;
    double tsv = 0, tev = (double)t->len, ssv = 0, sev = (double)b->len;
    bool ok = scr_bo_num_arg(args, argc, 1, 0, &tsv, what) && scr_bo_num_arg(args, argc, 2, (double)t->len, &tev, what) &&
              scr_bo_num_arg(args, argc, 3, 0, &ssv, what) && scr_bo_num_arg(args, argc, 4, (double)b->len, &sev, what);
    if (!ok) { scr_bytes_release(t); return NULL; }
    double r = scr_bytes_compare(b, t, 4, tsv, tev, ssv, sev);
    scr_bytes_release(t);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_num(r);
  }
  if (scr_bo_is(m, "copy")) {
    if (argc < 1) {
      scr_throw_error_msg(SCR_ERR_TYPE, "argument must be a Buffer", sizeof("argument must be a Buffer") - 1);
      return NULL;
    }
    ScrStr *nm = scr_str_new("target", 6); /* +1 */
    ScrBytes *dst = scr_bytes_arg_chk(args[0], nm); /* +1 */
    scr_str_release(nm);
    if (dst == NULL) return NULL;
    double ts = 0, ss = 0, se = (double)b->len;
    bool ok = scr_bo_num_arg(args, argc, 1, 0, &ts, what) && scr_bo_num_arg(args, argc, 2, 0, &ss, what) &&
              scr_bo_num_arg(args, argc, 3, se, &se, what);
    if (!ok) { scr_bytes_release(dst); return NULL; }
    double n = scr_bytes_copy_into(b, dst, (double)argc, ts, ss, se);
    scr_bytes_release(dst);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_num(n);
  }
  if (scr_bo_is(m, "swap16") || scr_bo_is(m, "swap32") || scr_bo_is(m, "swap64")) {
    double width = m[4] == '1' ? 2 : m[4] == '3' ? 4 : 8;
    ScrBytes *sw = scr_bytes_swap((ScrBytes *)b, width); /* +1 on the same payload */
    if (sw == NULL) return NULL; /* exception pending */
    scr_bytes_release(sw);
    return scr_dyn_retain(recv); /* Node answers this */
  }
  if (scr_bo_is(m, "readBigInt64LE") || scr_bo_is(m, "readBigInt64BE") || scr_bo_is(m, "readBigUInt64LE") ||
      scr_bo_is(m, "readBigUInt64BE") || scr_bo_is(m, "readBigUint64LE") || scr_bo_is(m, "readBigUint64BE")) {
    /* readBigXX64Y(offset = 0): eight bytes, the bigint they spell (the dyn-route hook, scr_bigint.c). */
    bool le = m[strlen(m) - 2] == 'L';
    bool sgn = m[7] == 'I';
    double off = 0;
    if (argc >= 1 && args[0]->kind != SCR_DYN_UNDEF) {
      if (args[0]->kind != SCR_DYN_NUM) {
        scr_throw_error_msg(SCR_ERR_TYPE, "Buffer big read: a non-number offset is not supported by this runtime yet", sizeof("Buffer big read: a non-number offset is not supported by this runtime yet") - 1);
        return NULL;
      }
      off = args[0]->v.num;
    }
    if (!scr_bytes_rw_check_pub(b, off, 8)) return NULL;
    uint64_t u = 0;
    for (size_t i = 0; i < 8; i++) u |= (uint64_t)b->data[(size_t)off + (le ? i : 7 - i)] << (8 * i);
    if (scr_dyn_big_from_bits_fn == NULL) {
      scr_throw_error_msg(SCR_ERR_ERROR, "internal error: bigint hook not linked for a Buffer BigInt read", sizeof("internal error: bigint hook not linked for a Buffer BigInt read") - 1);
      return NULL;
    }
    return scr_dyn_big_from_bits_fn(u, sgn);
  }
  if (strncmp(m, "writeBig", 8) == 0) {
    /* writeBigXX64Y(value, offset = 0): range-checked as Node's checkBigInt, then the eight bytes. */
    bool le = m[strlen(m) - 2] == 'L';
    bool sgn = m[8] == 'I';
    if (argc < 1 || args[0]->kind != SCR_DYN_BIG) {
      if (argc >= 1 && args[0]->kind == SCR_DYN_NUM) {
        /* Node's order for a number: checkInt's value range, then the offset, and only then does the bigint arithmetic refuse it. */
        const double v = args[0]->v.num;
        if (sgn ? v < -0x1p63 || v >= 0x1p63 : v < 0 || v >= 0x1p64) {
          char shown[48];
          scr_num_received(v, shown);
          scr_bo_big_range(sgn, shown);
          return NULL;
        }
        double at = 0;
        if (!scr_bo_big_off(args, argc, &at) || !scr_bytes_rw_check_pub(b, at, 8)) return NULL;
        scr_throw_error_msg(SCR_ERR_TYPE, "Cannot mix BigInt and other types, use explicit conversions", sizeof("Cannot mix BigInt and other types, use explicit conversions") - 1);
        return NULL;
      }
      scr_throw_error_msg(SCR_ERR_TYPE, "Buffer big write: a non-bigint value is not supported by this runtime yet", sizeof("Buffer big write: a non-bigint value is not supported by this runtime yet") - 1);
      return NULL;
    }
    if (scr_dyn_big_store_fn == NULL) {
      scr_throw_error_msg(SCR_ERR_ERROR, "internal error: bigint hook not linked for a Buffer BigInt write", sizeof("internal error: bigint hook not linked for a Buffer BigInt write") - 1);
      return NULL;
    }
    uint64_t bits = 0;
    char shown[160];
    if (!scr_dyn_big_store_fn(args[0], sgn, &bits, shown, sizeof shown)) {
      /* shown: Node's Received rendering (digit groups and the n suffix), made by the bigint unit. */
      scr_bo_big_range(sgn, shown);
      return NULL;
    }
    double off = 0;
    if (!scr_bo_big_off(args, argc, &off) || !scr_bytes_rw_check_pub(b, off, 8)) return NULL;
    uint64_t u = bits;
    for (size_t i = 0; i < 8; i++) ((ScrBytes *)b)->data[(size_t)off + (le ? i : 7 - i)] = (uint8_t)(u >> (8 * i));
    return scr_dyn_new_num(off + 8);
  }
  if (scr_bo_is(m, "toJSON")) {
    /* { type: 'Buffer', data: [ ...bytes ] } */
    ScrDyn *o = scr_dyn_new_obj();
    ScrStr *tys = scr_str_new("Buffer", 6);
    scr_dyn_obj_set(o, "type", 4, scr_dyn_new_str(tys));
    scr_str_release(tys);
    ScrDyn *arr = scr_dyn_new_arr();
    for (size_t i = 0; i < b->len; i++) scr_dyn_arr_push(arr, scr_dyn_new_num((double)b->data[i]));
    scr_dyn_obj_set(o, "data", 4, arr);
    return o;
  }
  if (scr_bo_is(m, "inspect")) {
    /* <Buffer xx xx ... N more bytes>: the first 50 bytes in hex (INSPECT_MAX_BYTES), Node's text. */
    ScrJsonBuf jb;
    scr_jb_init(&jb);
    scr_jb_puts(&jb, "<Buffer ");
    size_t shown = b->len < 50 ? b->len : 50;
    for (size_t i = 0; i < shown; i++) {
      static const char hx[] = "0123456789abcdef";
      if (i > 0) scr_jb_puts(&jb, " ");
      char two[3] = {hx[b->data[i] >> 4], hx[b->data[i] & 15], '\0'};
      scr_jb_puts(&jb, two);
    }
    if (b->len > 50) {
      char more[64];
      int mn = snprintf(more, sizeof more, " ... %zu more bytes", b->len - 50);
      scr_jb_write(&jb, more, (size_t)mn);
    }
    scr_jb_puts(&jb, ">");
    ScrStr *inspected = scr_jb_finish(&jb);
    ScrDyn *insp = scr_dyn_new_str(inspected);
    scr_str_release(inspected);
    return insp;
  }
  if (scr_bo_is(m, "slice")) {
    /* Buffer.prototype.slice IS subarray (a view). */
    bool tk = false;
    ScrDyn *r = scr_dyn_bytes_method(recv, "subarray", args, argc, what, &tk);
    if (tk) return r;
  }
  *known = false;
  return NULL;
}

ScrDyn *scr_dyn_bytes_method(ScrDyn *recv, const char *method, ScrDyn *const *args,
                             size_t argc, const char *what, bool *known) {
  ScrBytes *bytes = recv->v.bytes;
  size_t blen = bytes->len;
  *known = true;
  if (scr_bo_is(method, "at")) {
    double iD = scr_dyn_index_arg(args, argc, 0, 0, what);
    if (scr_exc_pending()) return NULL;
    double idx = iD < 0 ? (double)blen + iD : iD;
    if (idx < 0 || idx >= (double)blen) return scr_dyn_retain(scr_dyn_undefined());
    return scr_dyn_new_num((double)bytes->data[(size_t)idx]);
  }
  /* The rest of the typed-array surface (the tbm_* block above). */
  if (scr_bo_is(method, "fill")) return tbm_fill(recv, args, argc, what);
  if (scr_bo_is(method, "indexOf")) return tbm_search(recv, args, argc, what, 0);
  if (scr_bo_is(method, "lastIndexOf")) return tbm_search(recv, args, argc, what, 1);
  if (scr_bo_is(method, "includes")) return tbm_search(recv, args, argc, what, 2);
  if (scr_bo_is(method, "join")) return tbm_join(recv, args, argc);
  if (scr_bo_is(method, "forEach")) return tbm_iterate(recv, args, argc, TBM_FOREACH);
  if (scr_bo_is(method, "map")) return tbm_iterate(recv, args, argc, TBM_MAP);
  if (scr_bo_is(method, "filter")) return tbm_iterate(recv, args, argc, TBM_FILTER);
  if (scr_bo_is(method, "some")) return tbm_iterate(recv, args, argc, TBM_SOME);
  if (scr_bo_is(method, "every")) return tbm_iterate(recv, args, argc, TBM_EVERY);
  if (scr_bo_is(method, "find")) return tbm_iterate(recv, args, argc, TBM_FIND);
  if (scr_bo_is(method, "findIndex")) return tbm_iterate(recv, args, argc, TBM_FINDINDEX);
  if (scr_bo_is(method, "findLast")) return tbm_iterate(recv, args, argc, TBM_FINDLAST);
  if (scr_bo_is(method, "findLastIndex")) return tbm_iterate(recv, args, argc, TBM_FINDLASTINDEX);
  if (scr_bo_is(method, "reduce")) return tbm_reduce(recv, args, argc, false);
  if (scr_bo_is(method, "reduceRight")) return tbm_reduce(recv, args, argc, true);
  if (scr_bo_is(method, "reverse")) return tbm_reverse(recv, false);
  if (scr_bo_is(method, "toReversed")) return tbm_reverse(recv, true);
  if (scr_bo_is(method, "sort")) return tbm_sort(recv, args, argc, false);
  if (scr_bo_is(method, "toSorted")) return tbm_sort(recv, args, argc, true);
  if (scr_bo_is(method, "with")) return tbm_with(recv, args, argc, what);
  if (scr_bo_is(method, "copyWithin")) return tbm_copy_within(recv, args, argc, what);
  if (scr_bo_is(method, "slice") || scr_bo_is(method, "subarray")) {
    /* slice COPIES and subarray is a VIEW — JS's own split, and the one
     * the STATIC spelling has always taken (scr_bytes_subarray, chain
     * depth 1). The dyn arm used to copy for BOTH, so
     * `q.v.subarray(2, 4)[0] = 77` was lost while `b.subarray(2, 4)[0] =
     * 77` landed: one silent wrong answer per spelling, from the same
     * source text. Both results keep the receiver's Buffer flavor
     * (Buffer sets no Symbol.species, so a Buffer's slice IS a Buffer,
     * verified against Node both ways). */
    double startD = scr_dyn_index_arg(args, argc, 0, 0, what);
    if (scr_exc_pending()) return NULL;
    double endD = scr_dyn_index_arg(args, argc, 1, (double)blen, what);
    if (scr_exc_pending()) return NULL;
    /* Buffer.prototype.slice is subarray's deprecated alias, not the typed
     * array's copying slice: `buf.slice(1, 3)[0] = 9` is visible in buf
     * (measured on Node v24.15.0). Copying here made one Buffer slice
     * answer a stale byte forever. */
    if ((method[0] == 's' && method[1] == 'u') || tbm_is_buffer(recv)) {
      ScrBytes *view = scr_bytes_subarray(bytes, startD, endD); /* +1, aliasing */
      ScrDyn *d = scr_dyn_new_bytes_ref(view);                  /* +1 on view */
      d->buffer = recv->buffer;
      scr_bytes_release(view);
      return d;
    }
    ScrBytes *out = scr_bytes_slice(bytes, startD, endD);
    ScrDyn *d = recv->buffer ? scr_dyn_new_buffer_copy(out) : scr_dyn_new_bytes_copy(out);
    scr_bytes_release(out);
    return d;
  }
  if (scr_bo_is(method, "set") && bytes->elem != SCR_BYTES_BUF) {
    /* %TypedArray%.prototype.set(source[, offset]) — the BULK WRITE, and
     * the one protobufjs's Writer cannot do without: its `writeBytes`
     * chunk is literally `function (val, buf, pos) { buf.set(val, pos); }`,
     * run once per bytes field, so every `encode` of a message carrying
     * bytes lands here. Nothing else in the typed-array surface copies a
     * whole run in.
     *
     * ES 23.2.3.26 in the two shapes that exist here: a TYPED-ARRAY
     * source, and an ARRAY-LIKE one (which for this tier means a dyn
     * array — the only other indexable dyn kind). Both take the same
     * bounds rule, and it is a RangeError BEFORE any element moves, so a
     * short target is never left half-written.
     *
     * An ArrayBuffer receiver is excluded above rather than handled: it
     * declares no `set` in Node either, so it keeps the loud refusal
     * below instead of silently gaining a method. */
    double offD = scr_dyn_index_arg(args, argc, 1, 0, what);
    if (scr_exc_pending()) return NULL;
    ScrDyn *src = argc > 0 ? args[0] : scr_dyn_undefined(); /* borrowed */
    bool srcIsBytes = src->kind == SCR_DYN_BYTES && src->v.bytes->elem != SCR_BYTES_BUF;
    bool srcIsArr = src->kind == SCR_DYN_ARR;
    if (srcIsBytes || srcIsArr) {
      double srcLen = srcIsBytes ? (double)src->v.bytes->len : scr_dyn_arr_len(src);
      /* Node checks the offset and the fit together, and reports both as
       * "offset is out of bounds" — a negative offset included. */
      if (offD < 0 || srcLen + offD > (double)blen) {
        scr_throw_error_msg(SCR_ERR_RANGE, "offset is out of bounds", sizeof("offset is out of bounds") - 1);
        return NULL;
      }
      size_t off = (size_t)offD;
      size_t n = (size_t)srcLen;
      if (srcIsBytes && src->v.bytes->elem == bytes->elem) {
        /* Same element type: a byte move, and memmove rather than memcpy
         * because ES clones an overlapping source first — `b.set(b.subarray(1))`
         * has to read what was there, not what this loop just wrote. */
        size_t esz = scr_bytes_elem_size(bytes->elem);
        if (n > 0) memmove(bytes->data + off * esz, src->v.bytes->data, n * esz);
      } else if (srcIsBytes) {
        /* Different element types over possibly the SAME buffer: read the
         * whole source out before writing anything, for the same reason. */
        double *tmp = n > 0 ? (double *)malloc(n * sizeof(double)) : NULL;
        if (n > 0 && tmp == NULL) scr_json_oom();
        for (size_t i = 0; i < n; i++) tmp[i] = scr_bytes_get(src->v.bytes, (double)i);
        for (size_t i = 0; i < n; i++) scr_bytes_set(bytes, (double)(off + i), tmp[i]);
        free(tmp);
      } else {
        /* An array source cannot alias the target's storage, so it reads
         * and writes in one pass. Each element takes ToNumber, which is
         * what makes `set(["1", null, undefined])` write 1, 0, 0. */
        for (size_t i = 0; i < n; i++) {
          ScrDyn *e = scr_dyn_arr_at(src, (double)i); /* +1 */
          double v = scr_dyn_to_number(e);
          scr_dyn_release(e);
          scr_bytes_set(bytes, (double)(off + i), v);
          if (scr_exc_pending()) return NULL;
        }
      }
      return scr_dyn_retain(scr_dyn_undefined());
    }
    /* Every other source is ToObject'd and read as an ARRAY-LIKE (ES
     * 23.2.3.26.2 SetTypedArrayFromArrayLike): its `length`, then each
     * index in turn through ToNumber. undefined and null cannot be
     * ToObject'd; a number, a boolean, a bigint and the other opaque kinds
     * have no `length` and so set nothing; a string has one code unit per
     * element; an object (or a function, whose `length` is its arity)
     * answers its own `length` and indexed members. A class instance, an
     * engine value or a proxy could carry either in ways this tier cannot
     * read, and keep the refusal below. */
    if (src->kind == SCR_DYN_UNDEF || src->kind == SCR_DYN_NULL) {
      static const char m[] = "Cannot convert undefined or null to object";
      scr_throw_error_msg(SCR_ERR_TYPE, m, sizeof m - 1);
      return NULL;
    }
    const bool alStr = src->kind == SCR_DYN_STR;
    const bool alObj = src->kind == SCR_DYN_OBJ;
    const bool alFn = src->kind == SCR_DYN_FUNC;
    const bool alNone = src->kind == SCR_DYN_NUM || src->kind == SCR_DYN_BOOL ||
                        src->kind == SCR_DYN_BIG || src->kind == SCR_DYN_ARRBUF ||
                        src->kind == SCR_DYN_MAP || src->kind == SCR_DYN_PROMISE ||
                        (src->kind == SCR_DYN_BYTES && src->v.bytes->elem == SCR_BYTES_BUF);
    if (alStr || alObj || alFn || alNone) {
      double srcLen = 0;
      if (alStr) {
        srcLen = scr_str_utf16_len(src->v.str);
      } else if (alObj || alFn) {
        ScrDyn *lv = alObj ? scr_dyn_obj_key_get(src, "length", 6) : scr_dyn_fn_get(src, "length", 6);
        if (lv == NULL && scr_exc_pending()) return NULL; /* a getter threw */
        if (lv != NULL) {
          double ln = scr_dyn_to_number(lv);
          scr_dyn_release(lv);
          if (scr_exc_pending()) return NULL;
          /* ToLength: NaN and negatives are 0, the rest truncate, capped at 2^53-1. */
          srcLen = (ln != ln || ln <= 0) ? 0 : (ln > 9007199254740991.0 ? 9007199254740991.0 : trunc(ln));
        }
      }
      if (offD < 0 || srcLen + offD > (double)blen) {
        scr_throw_error_msg(SCR_ERR_RANGE, "offset is out of bounds", sizeof("offset is out of bounds") - 1);
        return NULL;
      }
      size_t off = (size_t)offD;
      for (size_t i = 0; i < (size_t)srcLen; i++) {
        double v;
        if (alStr) {
          ScrStr *ch = scr_str_char_at(src->v.str, (double)i);
          v = scr_string_to_number(ch);
          scr_str_release(ch);
        } else {
          char key[32];
          int kl = snprintf(key, sizeof key, "%zu", i);
          ScrDyn *e = alObj ? scr_dyn_obj_key_get(src, key, (size_t)kl) : scr_dyn_fn_get(src, key, (size_t)kl);
          if (e == NULL) {
            if (scr_exc_pending()) return NULL;
            v = (double)NAN; /* an absent index reads undefined, ToNumber NaN */
          } else {
            v = scr_dyn_to_number(e);
            scr_dyn_release(e);
            if (scr_exc_pending()) return NULL;
          }
        }
        scr_bytes_set(bytes, (double)(off + i), v);
      }
      return scr_dyn_retain(scr_dyn_undefined());
    }
  }
  if (scr_bo_is(method, "toString")) {
    /* A dyn receiver reaching `toString(enc)` through the METHOD spelling
     * — the frontend routes here when the argument is not a literal
     * encoding, because the same call on a NUM or OBJ receiver is a radix
     * or a user toString and only the runtime knows which. Without this
     * arm the name fell into the proto_name fence below, which would have
     * relocated the frontend's compile-time refusal into a runtime one
     * rather than answering.
     *
     * Buffer decodes; a PLAIN Uint8Array inherits Array.prototype
     * .toString (the element join), which takes no encoding at all —
     * scr_dyn_to_string already spells that split and is reused so the
     * two cannot drift. */
    if (!recv->buffer) {
      ScrStr *s = scr_dyn_to_string(recv, NULL);
      if (scr_exc_pending()) { if (s) scr_str_release(s); return NULL; }
      ScrDyn *d = scr_dyn_new_str(s);
      scr_str_release(s);
      return d;
    }
    ScrStr *enc = NULL;
    if (argc >= 1 && args[0]->kind != SCR_DYN_UNDEF) {
      /* Node ToString's the argument and then validates it. */
      ScrStr *raw = scr_dyn_to_string(args[0], NULL);
      if (scr_exc_pending()) { if (raw) scr_str_release(raw); return NULL; }
      enc = scr_dyn_bytes_enc_canon(raw);
      scr_str_release(raw);
      if (enc == NULL) return NULL; /* ERR_UNKNOWN_ENCODING pending */
    }
    ScrStr *s;
    if (argc >= 2) {
      double st = scr_dyn_index_arg(args, argc, 1, 0, what);
      if (scr_exc_pending()) { if (enc) scr_str_release(enc); return NULL; }
      double en = scr_dyn_index_arg(args, argc, 2, (double)blen, what);
      if (scr_exc_pending()) { if (enc) scr_str_release(enc); return NULL; }
      s = scr_bytes_to_str_range(bytes, enc, st, en);
    } else {
      s = scr_bytes_to_str(bytes, enc);
    }
    if (enc) scr_str_release(enc);
    if (scr_exc_pending()) { if (s) scr_str_release(s); return NULL; }
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (scr_dyn_bytes_proto_name(method)) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "'Uint8Array.prototype.");
    scr_jb_puts(&b, method);
    scr_jb_puts(&b, "' on a dynamic value is not supported yet");
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
    return NULL;
  }
  *known = false;
  return NULL;
}

/* ── %Uint8Array%, %Uint8Array.prototype% and %TypedArray%.prototype ───
 *
 * `Uint8Array` in a VALUE position. It used to be the identifier
 * chokepoint's opaque IDENTITY TOKEN — the interned string "[builtin
 * Uint8Array]" — and a string has no `prototype`, so the read answered
 * `undefined` with no diagnostic at all. protobufjs stores the
 * constructor in a property and then reads THROUGH it, at module init,
 * in both halves of the codec:
 *
 *     util.Array = typeof Uint8Array !== "undefined" ? Uint8Array : Array;
 *     Writer.alloc = util.pool(Writer.alloc, util.Array.prototype.subarray);
 *     Reader.prototype._slice = util.Array.prototype.subarray
 *                            || util.Array.prototype.slice;
 *
 * By the time `.prototype` is asked for, `util.Array` is a RUNTIME dyn
 * value: no frontend lift can see the access, which is why this is a
 * value the runtime HOLDS rather than a lowered member like
 * `String.prototype.charCodeAt`.
 *
 * THREE process singletons, mirroring Node's own three objects, because
 * `===`, the [[Prototype]] chain and `Object.hasOwn` all read IDENTITY:
 *
 *   %Uint8Array%              a FUNC box — typeof "function", `name`
 *                             "Uint8Array", `length` 3, `prototype`
 *                             PINNED to the object below, and
 *                             Function.prototype.toString answering
 *                             Node's "function Uint8Array() { [native
 *                             code] }". Calling it WITHOUT `new` throws
 *                             Node's "Constructor Uint8Array requires
 *                             'new'"; `new` is routed by pointer
 *                             identity in scr_dyn_construct.
 *   %Uint8Array.prototype%    Node's OWN members and no others:
 *                             `constructor` and `BYTES_PER_ELEMENT` 1.
 *                             (v25 also added four base64/hex methods
 *                             here; omitted — see SCR_U8_PROTO_METHODS
 *                             below, this target is v24.15.0.)
 *   %TypedArray%.prototype    where every other METHOD actually lives,
 *                             reached by delegation.
 *
 * The split is not decoration. `Object.hasOwn(Uint8Array.prototype,
 * "subarray")` is FALSE in Node while `"subarray" in Uint8Array
 * .prototype` is true, and one flat object would have to answer one of
 * those two wrongly.
 *
 * Every method is ONE generic thunk: it takes its receiver from the
 * ambient-receiver window (which `f.call(recv, …)` opens — scr_dyn_invoke
 * .c's FUNC arm) and forwards to `scr_dyn_invoke`, the very dispatch the
 * ordinary `b.m(…)` spelling lands on. So `Uint8Array.prototype.subarray
 * .call(b, 1, 3)` and `b.subarray(1, 3)` cannot drift: the implemented
 * names do the same work, and the ones this runtime does not implement
 * raise the same loud "Uint8Array.<m> is not supported yet" they already
 * raise in call position — a member Node HAS answers a function here
 * too, and the refusal happens where the work would.
 *
 * REFCOUNTS, by hand. Unlike %Error.prototype%, this graph has a CYCLE:
 * `%Uint8Array.prototype%.constructor` points at the FUNC box and the
 * box's own-property table points back at the prototype. Both nodes are
 * immortal for the process, so the cycle costs nothing while running;
 * the teardown DROPS the back-link first so the two really die instead
 * of merely becoming unreachable. Each method and accessor box is a
 * ZERO-capture closure, so none of them holds a reference back to the
 * object it is defined on. */
static ScrDyn *scr_u8_ctor;    /* %Uint8Array% */
static ScrDyn *scr_u8_proto;   /* %Uint8Array.prototype% */
static ScrDyn *scr_ta_proto;   /* %TypedArray%.prototype */
static ScrDyn *scr_u8_from_fn; /* %TypedArray%.from — see below */
static ScrDyn *scr_u8_of_fn;   /* %TypedArray%.of   — see below */

static void scr_u8_teardown(void) {
  if (scr_u8_proto != NULL) scr_dyn_obj_drop_hidden(scr_u8_proto, "constructor", 11);
  /* The two statics hang off nothing but these two roots (they are
   * answered off the BOX, never stored in its property table), so
   * releasing them here is the whole of their teardown — no cycle to
   * break, unlike the prototype's `constructor` back-link above. */
  scr_dyn_release(scr_u8_from_fn);
  scr_u8_from_fn = NULL;
  scr_dyn_release(scr_u8_of_fn);
  scr_u8_of_fn = NULL;
  scr_dyn_release(scr_u8_ctor);
  scr_u8_ctor = NULL;
  scr_dyn_release(scr_u8_proto);
  scr_u8_proto = NULL;
  scr_dyn_release(scr_ta_proto);
  scr_ta_proto = NULL;
}

/* Node spells the offending receiver into the message. Two renderings,
 * both V8's and both verified against v25: the METHOD form says
 * `#<Object>` for a plain object, the ACCESSOR form says `[object
 * Object]`, and both spell the scalars with the plain string coercion
 * (`undefined`, `null`, `5`, `ab`, a function's source). Only the
 * coercions that CANNOT throw are taken — a receiver's own valueOf must
 * not run while an exception is being built. */
static void scr_u8_put_recv(ScrJsonBuf *b, const ScrDyn *self, bool accessor) {
  switch (self->kind) {
  case SCR_DYN_UNDEF:
    scr_jb_puts(b, "undefined");
    return;
  case SCR_DYN_NULL:
    scr_jb_puts(b, "null");
    return;
  case SCR_DYN_ARR:
    scr_jb_puts(b, "[object Array]");
    return;
  case SCR_DYN_NUM:
  case SCR_DYN_BOOL:
  case SCR_DYN_STR:
  case SCR_DYN_BIG: /* measured: "incompatible receiver 5", the digits */
  case SCR_DYN_FUNC: {
    ScrStr *s = scr_dyn_string_coerce_js(self); /* +1; never throws for these */
    if (s == NULL) break;
    scr_jb_write(b, s->data, s->len);
    scr_str_release(s);
    return;
  }
  case SCR_DYN_BYTES: /* only a DataView gets here: a typed array is a compatible receiver */
    scr_jb_puts(b, accessor ? "[object DataView]" : "#<DataView>");
    return;
  default:
    break;
  }
  scr_jb_puts(b, accessor ? "[object Object]" : "#<Object>");
}

/* The one method body. `this` comes from the ambient-receiver window,
 * resolved per call — a detached method remembers no receiver, exactly
 * as in Node, where `Uint8Array.prototype.subarray` and `b.subarray` are
 * the same function object and neither is bound. */
static ScrDyn *scr_u8_proto_forward(const char *method, ScrDyn *const *args, size_t argc) {
  ScrDyn *self = scr_dyn_this_get(); /* +1; the undefined singleton with no binding */
  /* A DataView rides SCR_DYN_BYTES but is no typed array: V8 refuses it as
   * an incompatible receiver, like any other non-typed-array. */
  if (self->kind != SCR_DYN_BYTES || self->v.bytes->flavor == SCR_BF_DATAVIEW) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Method %TypedArray%.prototype.");
    scr_jb_puts(&b, method);
    scr_jb_puts(&b, " called on incompatible receiver ");
    scr_u8_put_recv(&b, self, false);
    scr_dyn_release(self);
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return NULL;
  }
  bool known = false;
  ScrDyn *r = scr_dyn_bytes_method(self, method, args, argc, method, &known);
  scr_dyn_release(self);
  if (known) return r; /* +1, or NULL with the exception pending */
  /* A name %TypedArray%.prototype declares that scr_dyn_bytes_method
   * does not know at all cannot reach here — the two lists are the same
   * list. Kept as a real answer rather than an assert so a future member
   * added to one and not the other refuses loudly. */
  {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "'Uint8Array.prototype.");
    scr_jb_puts(&b, method);
    scr_jb_puts(&b, "' on a dynamic value is not supported yet");
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
  }
  return NULL;
}

/* The names %TypedArray%.prototype declares, with Node's arity for each
 * (`Uint8Array.prototype.subarray.length` is 2). Implemented-ness is NOT
 * this list's business — scr_dyn_invoke owns that, and owning it in one
 * place is what keeps the two spellings from disagreeing. */
#define SCR_TA_PROTO_METHODS(X)                                                             \
  X(entries, 0) X(keys, 0) X(values, 0) X(at, 1) X(copyWithin, 2) X(every, 1) X(fill, 1)    \
  X(filter, 1) X(find, 1) X(findIndex, 1) X(findLast, 1) X(findLastIndex, 1)                \
  X(forEach, 1) X(includes, 1) X(indexOf, 1) X(join, 1) X(lastIndexOf, 1) X(map, 1)         \
  X(reverse, 0) X(reduce, 1) X(reduceRight, 1) X(set, 1) X(slice, 2) X(some, 1) X(sort, 1)  \
  X(subarray, 2) X(toReversed, 0) X(toSorted, 1) X(with, 2) X(toLocaleString, 0)            \
  X(toString, 0)
/* The four base64/hex methods v25 added directly to Uint8Array.prototype
 * (not %TypedArray%.prototype) are DELIBERATELY absent here: they do not
 * exist on Node v24.15.0, the version .node-version pins and the version
 * setup-node installs as CI's live-oracle "node" in every job. Installing
 * them unconditionally (as a prior version of this file did, measuring
 * only against a locally available v25.9.0) made `typeof
 * Uint8Array.prototype.toBase64` answer "function" here and "undefined"
 * against the actual CI oracle -- a real divergence, not a platform one,
 * confirmed identically on Windows and reproduced with no sandbox. If
 * .node-version is ever bumped past the version V8 shipped these in,
 * reinstate X(toBase64, 0) X(setFromBase64, 1) X(toHex, 0)
 * X(setFromHex, 1) here, in scr_u8_build's prototype-install loop below,
 * and in scr_dyn_bytes_proto_name's name list above -- re-measure first,
 * don't just trust this comment. */
#define SCR_U8_PROTO_METHODS(X)

#define SCR_U8_THUNK(m, n)                                                         \
  static ScrDyn *scr_u8_m_##m(ScrClosure *clo, ScrDyn *const *args, size_t argc) { \
    (void)clo;                                                                     \
    return scr_u8_proto_forward(#m, args, argc);                                   \
  }
SCR_TA_PROTO_METHODS(SCR_U8_THUNK)
SCR_U8_PROTO_METHODS(SCR_U8_THUNK)
#undef SCR_U8_THUNK

/* The four ACCESSORS %TypedArray%.prototype declares. They matter for
 * the same reason the methods do: read off the PROTOTYPE — the only
 * receiver that can reach them here, since a typed array is a BYTES
 * value and walks no chain — Node THROWS, and a plain undefined would be
 * the silent kind of wrong. A BYTES receiver, which only an explicit
 * `.call` can supply, gets the real answer. */
static ScrDyn *scr_u8_accessor(const char *name, int which) {
  ScrDyn *self = scr_dyn_this_get(); /* +1 */
  if (self->kind != SCR_DYN_BYTES) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Method get TypedArray.prototype.");
    scr_jb_puts(&b, name);
    scr_jb_puts(&b, " called on incompatible receiver ");
    scr_u8_put_recv(&b, self, true);
    scr_dyn_release(self);
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return NULL;
  }
  ScrBytes *bytes = self->v.bytes;
  ScrDyn *r;
  switch (which) {
  case 0:
    r = scr_dyn_new_num((double)bytes->len);
    break;
  case 1:
    r = scr_dyn_new_num((double)(bytes->len * scr_bytes_elem_size(bytes->elem)));
    break;
  case 2:
    r = scr_dyn_new_num(scr_bytes_byte_offset(bytes));
    break;
  default:
    /* `.buffer`: there is no free-standing ArrayBuffer VALUE in a static
     * build — typed arrays own their storage — which is the refusal the
     * static spelling already gives, in the same words. */
    scr_dyn_release(self);
    {
      static const char msg[] =
          "reading 'buffer' off a typed array is not supported yet"
          " (no free-standing ArrayBuffer value exists here; typed arrays own their"
          " storage, and subarray() answers an aliasing view directly)";
      scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
    }
    return NULL;
  }
  scr_dyn_release(self);
  return r;
}

#define SCR_U8_ACCESSOR(m, w)                                                      \
  static ScrDyn *scr_u8_g_##m(ScrClosure *clo, ScrDyn *const *args, size_t argc) { \
    (void)clo;                                                                     \
    (void)args;                                                                    \
    (void)argc;                                                                    \
    return scr_u8_accessor(#m, w);                                                 \
  }
SCR_U8_ACCESSOR(length, 0)
SCR_U8_ACCESSOR(byteLength, 1)
SCR_U8_ACCESSOR(byteOffset, 2)
SCR_U8_ACCESSOR(buffer, 3)
#undef SCR_U8_ACCESSOR

/* ── %TypedArray%.from and %TypedArray%.of ─────────────────────────────
 * The two STATIC methods on the constructor. protobufjs reads the first
 * one as a VALUE and never calls it —
 *
 *   util._Buffer_from = Buffer.from !== Uint8Array.from && Buffer.from || …
 *
 * — but a value that cannot be called is not a function, so both are
 * real: Node's names, Node's arities, Node's algorithm.
 *
 * They live on %TypedArray%, the constructor Uint8Array INHERITS from,
 * which is why they are answered off the box instead of out of its
 * property table (scr_dyn_fn_get): `Object.hasOwn(Uint8Array, "from")`
 * is false in Node, and `Object.getOwnPropertyNames(Uint8Array)` lists
 * length/name/prototype/BYTES_PER_ELEMENT/fromBase64/fromHex — not
 * these. One box each for the process, so `===` is identity. The two
 * boxes are declared with the other three singletons above, because the
 * teardown that releases them comes first in the file. */

/* `C = this`. Node builds the result through the RECEIVER constructor,
 * so a receiver that is not one throws before the source is even looked
 * at. Two V8 renderings, both verified against v25: a NON-callable
 * receiver is "<recv> is not a constructor" (`5`, `undefined`, `null`,
 * `[object Array]`, `#<Object>` — scr_u8_put_recv's spellings, which are
 * V8's), and a callable one that is not a typed-array constructor gets
 * past IsConstructor and fails inside TypedArrayCreate with "Method
 * %TypedArray%.<name> called on incompatible receiver #<F>". */
static bool scr_u8_static_recv(const char *name) {
  ScrDyn *self = scr_dyn_this_get(); /* +1; the undefined singleton with no binding */
  if (self == scr_u8_ctor) {
    scr_dyn_release(self);
    return true;
  }
  ScrJsonBuf b;
  scr_jb_init(&b);
  if (self->kind == SCR_DYN_FUNC) {
    scr_jb_puts(&b, "Method %TypedArray%.");
    scr_jb_puts(&b, name);
    scr_jb_puts(&b, " called on incompatible receiver #<");
    scr_jb_puts(&b, scr_dyn_fn_name(self) != NULL ? scr_dyn_fn_name(self) : "Function");
    scr_jb_puts(&b, ">");
  } else {
    scr_u8_put_recv(&b, self, false);
    scr_jb_puts(&b, " is not a constructor");
  }
  scr_dyn_release(self);
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
  return false;
}

/* The mapfn that is present and not callable. V8 spells the value into
 * this one and spells it by TYPE: `number 5`, `string "x"`, `object
 * null`, and a bare `object` for everything else (it prints no value for
 * an ordinary object). */
static void scr_u8_throw_not_fn(const ScrDyn *f) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  switch (f->kind) {
  case SCR_DYN_NULL:
    scr_jb_puts(&b, "object null");
    break;
  case SCR_DYN_NUM:
  case SCR_DYN_BOOL:
  case SCR_DYN_STR: {
    scr_jb_puts(&b, f->kind == SCR_DYN_NUM      ? "number "
                    : f->kind == SCR_DYN_BOOL   ? "boolean "
                                                : "string ");
    ScrStr *s = scr_dyn_string_coerce_js(f); /* +1; never throws for these */
    if (f->kind == SCR_DYN_STR) scr_jb_puts(&b, "\"");
    if (s != NULL) {
      scr_jb_write(&b, s->data, s->len);
      scr_str_release(s);
    }
    if (f->kind == SCR_DYN_STR) scr_jb_puts(&b, "\"");
    break;
  }
  case SCR_DYN_BIG:
    /* Measured against Node v25.9.0: `Uint8Array.from([1], 5n)` says
     * "bigint is not a function" — the bare TYPE word, where a number
     * gets "number 5" and a string gets 'string "x"'. Guessing the
     * symmetric "bigint 5n" would have been wrong. */
    scr_jb_puts(&b, "bigint");
    break;
  default:
    scr_jb_puts(&b, "object");
    break;
  }
  scr_jb_puts(&b, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
}

/* ToLength: NaN and anything <= 0 are 0, a fraction truncates. The upper
 * clamp is scr_bytes_new's RangeError, which is the one a real
 * allocation of that size would hit anyway. */
static double scr_u8_to_length(double n) {
  if (n != n || n <= 0) return 0;
  return floor(n);
}

/* Is `d` a source %TypedArray%.from can read exactly here? The four
 * kinds with a real answer are ARR, BYTES, STR (iterated by CODE POINT,
 * like Node) and the array-like walk over OBJ/FUNC; NUM and BOOL have no
 * `length` at all and are Node's empty result. A handle, a promise or an
 * engine value could be iterable in Node and is not readable here, so it
 * refuses by name rather than answering an empty typed array. */
static bool scr_u8_from_source_ok(const ScrDyn *d) {
  switch (d->kind) {
  case SCR_DYN_ARR:
  case SCR_DYN_BYTES:
  case SCR_DYN_STR:
  case SCR_DYN_OBJ:
  case SCR_DYN_FUNC:
  case SCR_DYN_NUM:
  case SCR_DYN_BOOL:
  case SCR_DYN_BIG:
    /* Measured: Uint8Array.from(5n) is [], exactly Uint8Array.from(5).
     * A bigint has no `length`, so the length switch's zero default is
     * already Node's answer and the element loop never runs. */
    return true;
  default:
    return false;
  }
}

static ScrDyn *scr_u8_from_impl(ScrDyn *const *args, size_t argc) {
  if (!scr_u8_static_recv("from")) return NULL;
  const ScrDyn *src = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrDyn *mapfn = argc > 1 ? args[1] : scr_dyn_undefined();
  const ScrDyn *this_arg = argc > 2 ? args[2] : scr_dyn_undefined();
  /* The mapfn check comes BEFORE the source is touched (the spec's step
   * order — `Uint8Array.from(null, 5)` blames the 5, not the null). */
  bool mapping = mapfn->kind != SCR_DYN_UNDEF;
  if (mapping && mapfn->kind != SCR_DYN_FUNC) {
    scr_u8_throw_not_fn(mapfn);
    return NULL;
  }
  if (src->kind == SCR_DYN_UNDEF || src->kind == SCR_DYN_NULL) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, src->kind == SCR_DYN_NULL ? "object null" : "undefined");
    scr_jb_puts(&b, " is not iterable (cannot read property Symbol(Symbol.iterator))");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return NULL;
  }
  if (!scr_u8_from_source_ok(src)) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Uint8Array.from over a ");
    scr_jb_puts(&b, scr_dyn_kind_name(src));
    scr_jb_puts(&b, " is not supported yet"
                    " (an array, another typed array, a string, or an array-like object with a"
                    " 'length' — this tier cannot run a value's own iterator)");
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
    return NULL;
  }
  /* A STRING iterates by CODE POINT, so a surrogate pair is ONE element
   * (and, being a two-unit string, coerces to NaN → 0 — Node's answer).
   * The boundaries are computed once; `len` is the count. */
  size_t *cp = NULL;
  double len = 0;
  switch (src->kind) {
  case SCR_DYN_ARR:
    len = (double)src->v.arr.len;
    break;
  case SCR_DYN_BYTES:
    len = scr_bytes_len(src->v.bytes);
    break;
  case SCR_DYN_STR: {
    size_t units = (size_t)scr_str_utf16_len(src->v.str);
    cp = (size_t *)malloc((units + 1) * sizeof *cp);
    if (cp == NULL) return NULL;
    size_t n = 0;
    for (size_t i = 0; i < units;) {
      double u = scr_str_char_code_at(src->v.str, (double)i);
      size_t w = 1;
      if (u >= 0xD800 && u <= 0xDBFF && i + 1 < units) {
        double lo = scr_str_char_code_at(src->v.str, (double)(i + 1));
        if (lo >= 0xDC00 && lo <= 0xDFFF) w = 2;
      }
      cp[n++] = i;
      i += w;
    }
    cp[n] = units;
    len = (double)n;
    break;
  }
  case SCR_DYN_OBJ: {
    ScrDyn *lv = scr_dyn_obj_key_get((ScrDyn *)src, "length", 6); /* +1, or NULL */
    if (lv == NULL) return NULL;                                  /* a getter threw */
    double n = scr_dyn_to_number(lv);
    scr_dyn_release(lv);
    if (scr_exc_pending()) return NULL;
    len = scr_u8_to_length(n);
    break;
  }
  default: {
    /* FUNC (its arity IS its `length`), NUM and BOOL (no `length` at
     * all, so zero elements — Node's answer for `Uint8Array.from(5)`). */
    ScrDyn *lv = src->kind == SCR_DYN_FUNC ? scr_dyn_fn_get(src, "length", 6) : NULL;
    double n = lv != NULL ? scr_dyn_to_number(lv) : 0;
    scr_dyn_release(lv);
    if (scr_exc_pending()) return NULL;
    len = scr_u8_to_length(n);
    break;
  }
  }
  ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, len); /* +1, or NULL pending */
  if (out == NULL) {
    free(cp);
    return NULL;
  }
  scr_bytes_stamp_plain(out);
  for (double k = 0; k < len; k += 1) {
    ScrDyn *v = NULL; /* +1 */
    switch (src->kind) {
    case SCR_DYN_ARR:
      v = scr_dyn_retain(src->v.arr.items[(size_t)k]);
      break;
    case SCR_DYN_BYTES:
      v = scr_dyn_new_num(scr_bytes_get(src->v.bytes, k));
      break;
    case SCR_DYN_STR: {
      size_t i = (size_t)k;
      ScrStr *piece = scr_str_slice(src->v.str, (double)cp[i], (double)cp[i + 1]); /* +1 */
      v = scr_dyn_new_str(piece);                                                  /* retains */
      scr_str_release(piece);
      break;
    }
    default: {
      char key[32];
      int kl = snprintf(key, sizeof key, "%.0f", k);
      v = src->kind == SCR_DYN_OBJ ? scr_dyn_obj_key_get((ScrDyn *)src, key, (size_t)kl)
                                   : scr_dyn_fn_get(src, key, (size_t)kl);
      if (v == NULL && !scr_exc_pending()) v = scr_dyn_retain(scr_dyn_undefined());
      break;
    }
    }
    if (v == NULL) { /* a getter threw */
      free(cp);
      scr_bytes_release(out);
      return NULL;
    }
    if (mapping) {
      ScrDyn *kv = scr_dyn_new_num(k); /* +1 */
      ScrDyn *cargs[2] = {v, kv};
      scr_dyn_this_push_dyn(this_arg);
      ScrDyn *m = scr_dyn_call(mapfn, cargs, 2, "mapfn"); /* +1, or NULL pending */
      scr_dyn_this_pop();
      scr_dyn_release(kv);
      scr_dyn_release(v);
      v = m;
      if (v == NULL) {
        free(cp);
        scr_bytes_release(out);
        return NULL;
      }
    }
    double num = scr_dyn_to_number(v);
    scr_dyn_release(v);
    if (scr_exc_pending()) { /* a Symbol element, a BigInt, a throwing valueOf */
      free(cp);
      scr_bytes_release(out);
      return NULL;
    }
    scr_bytes_set(out, k, num); /* the ToUint8 wrap — 300 is 44, like Node */
  }
  free(cp);
  ScrDyn *d = scr_dyn_new_bytes_ref(out); /* +1 on out */
  scr_bytes_release(out);
  return d;
}

static ScrDyn *scr_u8_of_impl(ScrDyn *const *args, size_t argc) {
  if (!scr_u8_static_recv("of")) return NULL;
  ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, (double)argc); /* +1, or NULL pending */
  if (out == NULL) return NULL;
  scr_bytes_stamp_plain(out);
  for (size_t i = 0; i < argc; i++) {
    double v = scr_dyn_to_number(args[i]);
    if (scr_exc_pending()) {
      scr_bytes_release(out);
      return NULL;
    }
    scr_bytes_set(out, (double)i, v);
  }
  ScrDyn *d = scr_dyn_new_bytes_ref(out);
  scr_bytes_release(out);
  return d;
}

static ScrDyn *scr_u8_s_from(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  return scr_u8_from_impl(args, argc);
}

static ScrDyn *scr_u8_s_of(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  return scr_u8_of_impl(args, argc);
}

static ScrDyn *scr_u8_static_member(const char *key, size_t key_len) {
  if (key_len == 4 && memcmp(key, "from", 4) == 0 && scr_u8_from_fn != NULL) {
    return scr_dyn_retain(scr_u8_from_fn);
  }
  if (key_len == 2 && memcmp(key, "of", 2) == 0 && scr_u8_of_fn != NULL) {
    return scr_dyn_retain(scr_u8_of_fn);
  }
  return NULL;
}

/* Calling %Uint8Array% without `new`. `new` never reaches this thunk —
 * scr_dyn_construct routes on pointer identity — so the throw is the
 * body's whole job, and it is Node's. */
static ScrDyn *scr_u8_ctor_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  static const char msg[] = "Constructor Uint8Array requires 'new'";
  scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
  return NULL;
}

static ScrDyn *scr_u8_new_func(const char *name, ScrDynThunk thunk, uint32_t arity) {
  /* ZERO captures — the box holds no reference back to the object it is
   * about to be defined on. `name` is a static literal, which is what
   * scr_dyn_new_func's contract requires (the box never frees it). */
  return scr_dyn_new_func(scr_closure_new((void *)thunk, 0), thunk, arity, "()", name);
}

static void scr_u8_define_method(ScrDyn *target, const char *name, ScrDynThunk thunk,
                                 uint32_t arity) {
  ScrDyn *f = scr_u8_new_func(name, thunk, arity); /* +1 */
  /* Non-enumerable, writable, configurable — the attributes every one of
   * these has in Node, so `Object.keys(Uint8Array.prototype)` is `[]`
   * for the REASON Node's is rather than by luck. */
  scr_dyn_obj_define_hidden_data(target, name, strlen(name), f, true, true);
  scr_dyn_release(f);
}

static void scr_u8_define_getter(ScrDyn *target, const char *name, ScrDynThunk thunk) {
  ScrDyn *g = scr_u8_new_func(name, thunk, 0); /* +1 */
  /* NON-enumerable, like every accessor on a builtin prototype in Node —
   * `Object.keys(Uint8Array.prototype)` is `[]` there, and this getter
   * must not be the one thing that puts a name in it. */
  scr_dyn_obj_define_accessor(target, name, strlen(name), g, scr_dyn_undefined(), true, false);
  scr_dyn_release(g);
}

static void scr_u8_build(void) {
  if (scr_u8_ctor != NULL) return;
  ScrDyn *ta = scr_dyn_new_obj(); /* %TypedArray%.prototype */
#define X(m, n) scr_u8_define_method(ta, #m, scr_u8_m_##m, n);
  SCR_TA_PROTO_METHODS(X)
#undef X
  scr_u8_define_getter(ta, "buffer", scr_u8_g_buffer);
  scr_u8_define_getter(ta, "byteLength", scr_u8_g_byteLength);
  scr_u8_define_getter(ta, "byteOffset", scr_u8_g_byteOffset);
  scr_u8_define_getter(ta, "length", scr_u8_g_length);

  ScrDyn *p = scr_dyn_new_obj(); /* %Uint8Array.prototype% */
  scr_dyn_obj_set_proto(p, ta);
#define X(m, n) scr_u8_define_method(p, #m, scr_u8_m_##m, n);
  SCR_U8_PROTO_METHODS(X)
#undef X
  ScrDyn *bpe = scr_dyn_new_num(1);
  scr_dyn_obj_define_hidden_data(p, "BYTES_PER_ELEMENT", 17, bpe, false, false);
  scr_dyn_release(bpe);

  ScrDyn *c = scr_u8_new_func("Uint8Array", scr_u8_ctor_thunk, 3); /* +1 */
  /* PINNED before anything can read it, so scr_dyn_fn_prototype answers
   * this object instead of minting the anonymous one it makes for a user
   * function on first demand. `Uint8Array.prototype === Uint8Array
   * .prototype` and the chain `new` installs both depend on it. The key
   * is skipped by the own-keys walk (like `name` and `length`), so
   * `Object.keys(Uint8Array)` stays Node's `[]`. */
  ScrDyn *table = scr_dyn_fn_props(c); /* +1 */
  scr_dyn_obj_set(table, "prototype", 9, scr_dyn_retain(p));
  scr_dyn_release(table);
  scr_dyn_obj_define_hidden_data(p, "constructor", 11, c, true, true);

  /* The two statics. Built LAST because scr_u8_static_recv compares the
   * ambient receiver against `scr_u8_ctor`, and the assignment below is
   * what makes that pointer real. */
  scr_ta_proto = ta;
  scr_u8_proto = p;
  scr_u8_ctor = c;
  scr_u8_from_fn = scr_u8_new_func("from", scr_u8_s_from, 1); /* +1 */
  scr_u8_of_fn = scr_u8_new_func("of", scr_u8_s_of, 0);       /* +1 */
  scr_atexit(scr_u8_teardown);
}

ScrDyn *scr_dyn_uint8array_ctor(void) {
  scr_u8_build();
  return scr_dyn_retain(scr_u8_ctor);
}

static bool scr_u8_is_ctor(const ScrDyn *d) {
  return scr_u8_ctor != NULL && d == scr_u8_ctor;
}

ScrDyn *scr_dyn_uint8array_prototype(void) {
  scr_u8_build();
  return scr_dyn_retain(scr_u8_proto);
}

/* `Uint8Array.from` / `Uint8Array.of` written STATICALLY. The same two
 * boxes a keyed read off the constructor answers (scr_u8_static_member),
 * so the two spellings are one function object and `Uint8Array.from ===
 * Uint8Array.from` holds through either. */
ScrDyn *scr_dyn_uint8array_from(void) {
  scr_u8_build();
  return scr_dyn_retain(scr_u8_from_fn);
}

ScrDyn *scr_dyn_uint8array_of(void) {
  scr_u8_build();
  return scr_dyn_retain(scr_u8_of_fn);
}

/* `b.constructor` on a typed array. Node answers the constructor
 * FUNCTION, and protobufjs's `Reader.prototype.raw` builds through it
 * (`new this.buf.constructor(0)`); undefined would be the silent kind of
 * wrong. A BUFFER-flavored value's constructor is `Buffer`, a different
 * function this tier does not hold, so it refuses by name rather than
 * answering the Uint8Array one — the two disagree about `toString`,
 * `inspect` and their own `.constructor`. */
/* The Buffer class object, once the buffer-value unit is linked (it installs itself here): a Buffer's `.constructor`. */
ScrDyn *(*scr_dyn_buffer_ctor_hook)(void) = NULL;

ScrDyn *scr_dyn_bytes_constructor(const ScrDyn *d) {
  /* A DataView's constructor is DataView, which is no more a value in
   * this tier than Buffer is. It used to answer the Uint8Array one --
   * the wrong function, silently. Refuse by name instead. */
  if (d->v.bytes != NULL && d->v.bytes->flavor == SCR_BF_DATAVIEW) {
    static const char dvmsg[] =
        "reading 'constructor' off a DataView is not supported yet"
        " (the DataView constructor is not a value in a static build; answering the"
        " Uint8Array one would be wrong -- a DataView is not one of its instances)";
    scr_throw_error_msg(SCR_ERR_ERROR, dvmsg, sizeof dvmsg - 1);
    return NULL;
  }
  if (d->buffer || d->v.bytes->flavor == SCR_BF_BUFFER) {
    /* A Buffer's constructor is Buffer: the class object the buffer-value unit owns (`=== Buffer` true, `=== Uint8Array` false,
     * `.name` "Buffer"). A link without that unit holds no Buffer value to answer with and keeps the named refusal. */
    if (scr_dyn_buffer_ctor_hook != NULL) return scr_dyn_buffer_ctor_hook();
    static const char msg[] =
        "reading 'constructor' off a Buffer is not supported yet"
        " (the Buffer constructor is not a value in a static build; the Uint8Array one"
        " is, and a Buffer is not one of its instances — Buffer.alloc/Buffer.from build"
        " the flavored value this tier can make)";
    scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
    return NULL;
  }
  if (d->v.bytes->elem != SCR_BYTES_U8) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "reading 'constructor' off a ");
    scr_jb_puts(&b, scr_dyn_kind_name(d));
    scr_jb_puts(&b, " is not supported yet"
                    " (only the Uint8Array constructor is a value in this tier — the other"
                    " typed-array constructors have no object to point at)");
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
    return NULL;
  }
  return scr_dyn_uint8array_ctor();
}

/* Property READS off a BYTES box — the ONE body behind both backends'
 * keyed-read helpers (emit-walkers.ts's sc_dyn_key_get and llvm/dyn.ts's
 * keyGet), which used to spell `length`, `constructor` and the canonical
 * index inline and answered NOTHING else: `u8.byteLength`,
 * `u8.byteOffset`, `u8.BYTES_PER_ELEMENT` and every DataView property
 * read as `undefined` while Node answers a number — a clean build with a
 * wrong value, and `dv.length` / `dv[0]` answered 12 / 0 for a DataView,
 * which has neither.
 *
 * Returns +1 on a hit; NULL with the exception pending when the read
 * threw (`constructor` is a loud refusal); NULL with NOTHING pending when
 * the name is not a data property of this kind, which leaves the caller's
 * tail (the intrinsic-method read, then undefined) to answer. The caller
 * tests `r != NULL || scr_exc_pending()`.
 *
 * Two kinds share SCR_DYN_BYTES and their property sets differ, so the
 * flavor decides: a typed array (and a Buffer) answers length / byteLength
 * / byteOffset / BYTES_PER_ELEMENT / constructor and its indices; a
 * DataView answers byteLength and byteOffset ONLY — `length`, indices and
 * BYTES_PER_ELEMENT are undefined on it in Node, and answering them was
 * the divergence. `byteLength` and `byteOffset` are accessors on the
 * prototype in Node and data-like reads here: nothing observable differs
 * for a read. */
ScrDyn *scr_dyn_bytes_key_get(const ScrDyn *d, const ScrStr *k) {
  const ScrBytes *b = d->v.bytes;
  const bool dv = b->flavor == SCR_BF_DATAVIEW;
  const char *kd = k->data;
  const size_t kl = k->len;
  /* An OWN named property shadows everything below, the prototype included. */
  if (scr_bytes_own_of(b) != NULL) {
    ScrDyn *own = scr_bytes_own_ops->get(b, kd, kl);
    if (own != NULL) return scr_dyn_retain(own);
  }
  if (kl == 10 && memcmp(kd, "byteLength", 10) == 0) return scr_dyn_new_num(scr_bytes_byte_len(b));
  if (kl == 10 && memcmp(kd, "byteOffset", 10) == 0) return scr_dyn_new_num(scr_bytes_byte_offset(b));
  if (kl == 11 && memcmp(kd, "constructor", 11) == 0) return scr_dyn_bytes_constructor(d);
  if (kl == 6 && memcmp(kd, "buffer", 6) == 0) {
    /* the ArrayBuffer over this storage, minted once per owner and cached
     * there, so `x.buffer === x.buffer` and two views of one buffer agree */
    ScrBytes *ab = scr_bytes_array_buffer((ScrBytes *)(uintptr_t)b);
    ScrDyn *r = scr_dyn_new_arrbuf_ref(ab);
    scr_bytes_release(ab);
    return r;
  }
  if (dv) return NULL; /* nothing else is a data property of a DataView */
  if (kl == 6 && memcmp(kd, "length", 6) == 0) return scr_dyn_new_num((double)b->len);
  if (kl == 17 && memcmp(kd, "BYTES_PER_ELEMENT", 17) == 0) {
    return scr_dyn_new_num((double)scr_bytes_elem_size(b->elem));
  }
  if (kl > 0 && !(kl > 1 && kd[0] == '0')) {
    size_t idx = 0;
    for (size_t i = 0; i < kl; i++) {
      if (kd[i] < '0' || kd[i] > '9' || idx > (SIZE_MAX - 9) / 10) return NULL;
      idx = idx * 10 + (size_t)(kd[i] - '0');
    }
    if (idx < b->len) return scr_dyn_bytes_elem(b, idx);
  }
  return NULL;
}

/* `new DataView(buffer, byteOffset?, byteLength?)` over a CHECKED-DYNAMIC
 * buffer — the spelling `new DataView(x.buffer, x.byteOffset, x.byteLength)`
 * takes when `x` is untyped and `x.buffer` is therefore the ArrayBuffer box
 * the keyed read answers. The static spelling erases the buffer (it never
 * exists as a value); here it does, and the view is built over its storage
 * exactly as the static intrinsic builds it. Node's order: the first
 * argument must be an ArrayBuffer (TypeError), then ToIndex of the offset
 * and length with scr_dataview_new's own RangeErrors. +1, or NULL with the
 * exception pending. Borrows all three. */
ScrBytes *scr_dyn_dataview_new(const ScrDyn *buf, const ScrDyn *off, const ScrDyn *len) {
  if (buf->kind != SCR_DYN_ARRBUF) {
    static const char msg[] = "First argument to DataView constructor must be an ArrayBuffer";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }
  double o = scr_dyn_to_number(off);
  if (scr_exc_pending()) return NULL;
  const bool has_len = len->kind != SCR_DYN_UNDEF;
  double l = 0;
  if (has_len) {
    l = scr_dyn_to_number(len);
    if (scr_exc_pending()) return NULL;
  }
  return scr_dataview_new(buf->v.bytes, o, has_len, l);
}

/* `new Uint8Array(buffer, byteOffset?, length?)` over a checked-dynamic
 * first argument. An ArrayBuffer yields a VIEW (offset and length are
 * validated with the typed array's own RangeErrors: "Start offset N is
 * outside the bounds of the buffer", "Invalid typed array length: N"); any
 * other first argument is the one-argument constructor (the extra
 * arguments are ignored, as in Node). +1, or NULL with the exception
 * pending. Borrows all three. */
ScrBytes *scr_dyn_u8view_new(const ScrDyn *buf, const ScrDyn *off, const ScrDyn *len) {
  if (buf->kind != SCR_DYN_ARRBUF) return scr_bytes_from_dyn(SCR_BYTES_U8, buf);
  const double bytes = (double)buf->v.bytes->len;
  double o = scr_dyn_to_number(off);
  if (scr_exc_pending()) return NULL;
  const bool has_len = len->kind != SCR_DYN_UNDEF;
  double l = 0;
  if (has_len) {
    l = scr_dyn_to_number(len);
    if (scr_exc_pending()) return NULL;
    l = (l != l) ? 0 : trunc(l);
    const double oo = (o != o) ? 0 : trunc(o);
    if (l < 0 || l > 9007199254740991.0 || (oo >= 0 && oo <= bytes && oo + l > bytes)) {
      char num[32];
      size_t nl = scr_f64_to_str(l, num);
      char msg[96];
      int n = snprintf(msg, sizeof msg, "Invalid typed array length: %.*s", (int)nl, num);
      scr_throw_error_msg(SCR_ERR_RANGE, msg, (size_t)n);
      return NULL;
    }
  }
  return scr_dataview_new(buf->v.bytes, o, has_len, l);
}

/* `new Uint8Array(…)` through the singleton. scr_dyn_construct routes
 * here by POINTER IDENTITY instead of running the thunk, whose only job
 * is the requires-'new' throw. The argument forms are Node's, minus the
 * two with no representation here (an ArrayBuffer, and the (buffer,
 * byteOffset, length) triple), which refuse by name. */
static ScrDyn *scr_u8_construct(const ScrDyn *args) {
  size_t argc = (args != NULL && args->kind == SCR_DYN_ARR) ? args->v.arr.len : 0;
  const ScrDyn *a0 = argc > 0 ? args->v.arr.items[0] : NULL;
  if (a0 == NULL || a0->kind == SCR_DYN_UNDEF || a0->kind == SCR_DYN_NULL ||
      a0->kind == SCR_DYN_NUM || a0->kind == SCR_DYN_BOOL || a0->kind == SCR_DYN_STR) {
    /* ToIndex — NaN and a non-numeric string are 0, a negative or
     * oversized length throws Node's RangeError (scr_bytes_new's). */
    double n = a0 == NULL ? 0 : scr_dyn_to_number(a0);
    if (scr_exc_pending()) return NULL;
    ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, n != n ? 0 : n); /* +1, or NULL pending */
    if (b == NULL) return NULL;
    scr_bytes_stamp_plain(b);
    ScrDyn *d = scr_dyn_new_bytes_ref(b); /* +1 on b */
    scr_bytes_release(b);
    return d;
  }
  if (a0->kind == SCR_DYN_BYTES) {
    ScrBytes *b = scr_bytes_copy(a0->v.bytes); /* +1; a same-elem copy, like Node */
    scr_bytes_stamp_plain(b);
    ScrDyn *d = scr_dyn_new_bytes_ref(b);
    scr_bytes_release(b);
    return d;
  }
  if (a0->kind == SCR_DYN_ARR) {
    ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)a0->v.arr.len);
    if (b == NULL) return NULL;
    scr_bytes_stamp_plain(b);
    for (size_t i = 0; i < a0->v.arr.len; i++) {
      double v = scr_dyn_to_number(a0->v.arr.items[i]);
      if (scr_exc_pending()) { /* a Symbol element, a throwing valueOf */
        scr_bytes_release(b);
        return NULL;
      }
      scr_bytes_set(b, (double)i, v);
    }
    ScrDyn *d = scr_dyn_new_bytes_ref(b);
    scr_bytes_release(b);
    return d;
  }
  {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "new Uint8Array(<");
    scr_jb_puts(&b, scr_dyn_kind_name(a0));
    scr_jb_puts(&b, ">) is not supported yet"
                    " (a length, an array of numbers, or another typed array — there is no"
                    " free-standing ArrayBuffer value here to build a view over)");
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
  }
  return NULL;
}

/* Whether a FUNC box has [[Construct]]. The compiler proves each function's
 * kind code at its creation site (fnValueCodeOfNode: an arrow, a method, an
 * async function and a generator carry SCR_FNK_NOPROTO / ASYNC / GEN), and
 * the box inherits it from the closure's entry (scr_fn_code_of). Node: none
 * of those four is a constructor. A bound function (its target decides, and
 * the box does not record the target) keeps the ordinary construction path. */
/* A runtime-minted BOUND function (scr_dyn_invoke.c's dyn_bind_func): its box names
 * itself with the bound mark, and its closure holds the target (caps[0]), the bound
 * receiver (caps[1]), the name (caps[2]) and the bound arguments (caps[3..]). */
static bool dyn_fn_is_bound_box(const ScrDyn *fn) {
  return fn->kind == SCR_DYN_FUNC && scr_rva_str(scr_dyn_fn_desc(fn)->name) == scr_dyn_bound_name_mark;
}

/* The target of a bound box, +1 (the caller releases it). */
static ScrDyn *dyn_bound_target(const ScrDyn *fn) {
  return (ScrDyn *)scr_box_get_ref(scr_dyn_fn_clo(fn)->caps[0]);
}

bool scr_dyn_fn_is_ctor(const ScrDyn *fn) {
  if (dyn_fn_is_bound_box(fn)) {
    /* Node: a bound function constructs exactly when its target does. */
    ScrDyn *target = dyn_bound_target(fn);
    bool ok = true;
    if (target->kind == SCR_DYN_FUNC) ok = scr_dyn_fn_is_ctor(target);
    else if (target->kind == SCR_DYN_PROXY) ok = SCR_PX->is_function(target);
    scr_dyn_release(target);
    return ok;
  }
  /* Every other box, a static bind included (its text is the bound form and its
   * kind code is the bind's: the compiler refuses a static bind of a constructible
   * target at build time in a construct program), answers by its kind code. */
  return (scr_dyn_fn_code(fn) & (SCR_FNK_NOPROTO | SCR_FNK_ASYNC | SCR_FNK_GEN)) == 0;
}

ScrDyn *scr_promise_ctor_box;
ScrDyn *(*scr_promise_construct_hook)(const ScrDyn *args);
ScrDyn *(*scr_promise_static_hook)(const char *key, size_t key_len);
ScrDyn *(*scr_promise_ctor_provider)(void);

ScrDyn *scr_dyn_construct(const ScrDyn *fn, const ScrDyn *args, const ScrStr *what);

/* The descriptor thunk of a construct view below: the call a typed adapter makes, as [[Construct]] of the function it wraps. */
static ScrDyn *dyn_construct_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *pack = scr_dyn_new_arr();
  for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(pack, scr_dyn_retain(args[i]));
  ScrDyn *made = scr_dyn_construct((const ScrDyn *)clo, pack, NULL);
  scr_dyn_release(pack);
  return made;
}

/* The callee of `new v(...)` where `v` is a construct-signature slot. Such a slot holds a closure the call of which IS the
 * construction (a class value's thunk), except when it is the typed adapter over a function that crossed through `unknown`
 * (a class read off a module namespace): the adapter calls what it wraps, and a class called without `new` throws. Over a
 * constructible function this answers a twin of the adapter whose call constructs; anything else answers `c` itself. +1. */
ScrClosure *scr_dyn_construct_view(ScrClosure *c) {
  if ((c->w & SCR_CLO_W_ALIAS) == 0) return scr_closure_retain(c); /* no adapter: the walk below reads an adapter's capture */
  ScrClosure *root = scr_closure_alias_root(c);
  if (!root->isdyn) return scr_closure_retain(c);
  const ScrDyn *d = (const ScrDyn *)root;
  if (d->kind != SCR_DYN_FUNC) return scr_closure_retain(c);
  bool cls = scr_dyn_class_ops != NULL && (scr_dyn_class_ops->class_of_value(d) != NULL || scr_dyn_class_ops->eval_inner(d) != NULL);
  if (!cls && !scr_dyn_fn_is_ctor(d)) return scr_closure_retain(c);
  ScrClosure *view = scr_closure_new(c->fn, 2);
  view->caps[0] = scr_box_new(SCR_BOX_FUNC);
  scr_box_set_ref(view->caps[0], scr_closure_retain(root));
  view->caps[1] = scr_box_new(SCR_BOX_F64); /* the call descriptor: owns nothing */
  scr_box_set_thunk(view->caps[1], dyn_construct_thunk);
  scr_dyn_fn_share_props(view, d);
  return view;
}

ScrDyn *scr_dyn_construct(const ScrDyn *fn, const ScrDyn *args, const ScrStr *what) {
  if (fn->kind == SCR_DYN_PROXY) return SCR_PX->construct(fn, args, what);
  /* An engine-held function or class (a `new Function` result the compiler could not fold):
   * the engine's own [[Construct]]. */
  if (fn->kind == SCR_DYN_JSVAL && scr_dyn_isl_typeof_is(fn, "function")) {
    return scr_dyn_jsval_ops()->construct(fn->v.jsval.cell, args->kind == SCR_DYN_ARR ? args->v.arr.items : NULL,
                                          args->kind == SCR_DYN_ARR ? (size_t)args->v.arr.len : 0);
  }
  if (fn->kind != SCR_DYN_FUNC) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, what && what->len ? what->data : "value");
    scr_jb_puts(&b, " is not a constructor");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return NULL;
  }
  /* %Uint8Array%: routed by POINTER IDENTITY rather than through the
   * ordinary [[Construct]] below, because the value it must answer is a
   * BYTES payload rather than an OBJ linked to a prototype — and because
   * its thunk's only job is the requires-'new' throw the plain call form
   * needs. Every other function keeps the ordinary path. */
  if (fn == scr_u8_ctor) return scr_u8_construct(args);
  if (scr_promise_ctor_box != NULL && fn == scr_promise_ctor_box) return scr_promise_construct_hook(args);
  if (scr_dyn_proto_ops != NULL && scr_dyn_proto_ops->construct_builtin != NULL) {
    bool wrapped = false;
    ScrDyn *wr = scr_dyn_proto_ops->construct_builtin(fn, args, &wrapped);
    if (wrapped) return wr;
  }
  if (err_cls_is(fn)) {
    return err_cls_make(err_cls_kind_of_clo(scr_dyn_fn_clo(fn)),
                        args->kind == SCR_DYN_ARR && args->v.arr.len > 0 ? args->v.arr.items[0] : NULL);
  }
  if (scr_dyn_class_ops != NULL) {
    bool handled = false;
    ScrDyn *cr = scr_dyn_class_ops->construct(fn, args, &handled);
    if (handled) return cr;
  }
  if (!scr_dyn_fn_is_ctor(fn)) {
    /* an arrow, method, getter, async function or generator: no [[Construct]] */
    ScrJsonBuf nb;
    scr_jb_init(&nb);
    scr_jb_puts(&nb, what && what->len ? what->data : "value");
    scr_jb_puts(&nb, " is not a constructor");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&nb));
    return NULL;
  }
  if (dyn_fn_is_bound_box(fn)) {
    /* [[Construct]] of a bound function: the target constructs with the bound
     * arguments first; the bound receiver is ignored (the new instance is the
     * target's own). */
    ScrDyn *target = dyn_bound_target(fn);
    size_t nb = scr_closure_ncaps(scr_dyn_fn_clo(fn)) - 3;
    ScrDyn *all = scr_dyn_new_arr();
    for (size_t i = 0; i < nb; i++) scr_dyn_arr_push(all, (ScrDyn *)scr_box_get_ref(scr_dyn_fn_clo(fn)->caps[3 + i]));
    for (size_t j = 0; j < args->v.arr.len; j++) scr_dyn_arr_push(all, scr_dyn_retain(args->v.arr.items[j]));
    ScrDyn *made = scr_dyn_construct(target, all, what);
    scr_dyn_release(all);
    scr_dyn_release(target);
    return made;
  }
  ScrDyn *proto = scr_dyn_fn_prototype((ScrDyn *)fn); /* +1 */
  ScrDyn *inst = scr_dyn_new_obj();                   /* +1 */
  /* OrdinaryCreateFromConstructor: a `prototype` that is not an OBJECT
   * is IGNORED and the instance gets %Object.prototype% instead
   * (`F.prototype = 5; new F()` is a plain object in Node, and inspect
   * prints `{}` rather than `F {}` because the name rides the prototype
   * that was replaced). A plain literal's NULL link IS that object here
   * — own-only lookup is what %Object.prototype% contributes to this
   * tier — so the link and the name both simply stay unset.
   *
   * Reading `scr_dyn_ext(proto)->cname` unconditionally, as this did before,
   * read the `cname` slot out of a NUM/STR node's union: a stale pointer
   * left by whatever OBJ last occupied that freelist cell, handed
   * straight to util.inspect. */
  if (proto->kind == SCR_DYN_OBJ) {
    scr_dyn_obj_set_proto(inst, proto);
    scr_dyn_obj_set_ctor_name(inst, scr_dyn_ext(proto)->cname);
  } else if (scr_dyn_is_object_kind(proto)) {
    /* An OBJECT that is not a plain one — `F.prototype = []`, a Buffer,
     * another function. JS links the instance to it and inherited reads
     * walk into it; nothing here can hold such a link, and silently
     * falling back to %Object.prototype% would make `instanceof` answer
     * false where Node answers true. Loud. */
    ScrJsonBuf fb;
    scr_jb_init(&fb);
    scr_jb_puts(&fb, "constructing with a '");
    scr_jb_puts(&fb, scr_dyn_kind_name(proto));
    scr_jb_puts(&fb, "' as the function's 'prototype' is not supported yet"
                     " (the instance's [[Prototype]] link holds a plain object here;"
                     " assign a plain object, or Object.create(<proto>), to '.prototype')");
    scr_dyn_release(proto);
    scr_dyn_release(inst);
    scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&fb));
    return NULL;
  }
  scr_dyn_release(proto);

  /* JS binds the fresh object as the constructor's `this` — the body's
   * `this.x = v` writes are plain keyed writes onto it (the ambient
   * receiver window `this` in a plain JS function already reads). */
  scr_dyn_this_push_dyn(inst);
  ScrDyn *r = scr_dyn_call(fn, args->kind == SCR_DYN_ARR ? args->v.arr.items : NULL,
                           args->kind == SCR_DYN_ARR ? args->v.arr.len : 0,
                           what && what->len ? what->data : "value");
  scr_dyn_this_pop();
  if (scr_exc_pending()) {
    scr_dyn_release(r); /* NULL-tolerant */
    scr_dyn_release(inst);
    return NULL;
  }
  /* [[Construct]]'s return rule: an OBJECT result replaces the instance,
   * anything else (the overwhelmingly common `return;`) is discarded. */
  if (r != NULL && (r->kind == SCR_DYN_OBJ || r->kind == SCR_DYN_ARR ||
                    r->kind == SCR_DYN_FUNC || r->kind == SCR_DYN_BYTES ||
                    r->kind == SCR_DYN_ARRBUF || r->kind == SCR_DYN_MAP ||
                    r->kind == SCR_DYN_HANDLE || r->kind == SCR_DYN_PROMISE ||
                    r->kind == SCR_DYN_JSVAL || r->kind == SCR_DYN_OBJINST)) {
    scr_dyn_release(inst);
    return r;
  }
  scr_dyn_release(r);
  return inst;
}

/* ── structuredClone over the checked-dynamic tree ─────────────────────────────────────
 * The JSON-safe subset plus bytes, deep. Functions and handle kinds
 * throw the spec's catchable DataCloneError; cycles throw the scriptc
 * fence (the checked-dynamic tree cannot represent them — Node clones cycles; documented
 * divergence). Option validation throws Node's exact TypeErrors and is
 * shared with scr_domex_clone. */

void scr_sc_validate_options(const ScrDyn *options) {
  if (options == NULL || options->kind == SCR_DYN_UNDEF || options->kind == SCR_DYN_NULL) return;
  /* An engine-held options bag IS a dictionary to Node — the "cannot be
   * converted" TypeError would be a wrong claim. Loud fence. */
  if (options->kind == SCR_DYN_JSVAL) {
    scr_dyn_isl_fence(options, "structuredClone options");
    return;
  }
  if (options->kind != SCR_DYN_OBJ) {
    static const char msg[] =
        "Failed to execute 'structuredClone': Options cannot be converted to a dictionary";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_TYPE");
    return;
  }
  ScrDyn *tr = scr_dyn_obj_get(options, "transfer", 8); /* borrowed */
  if (tr == NULL || tr->kind == SCR_DYN_UNDEF) return;
  if (tr->kind != SCR_DYN_ARR) {
    static const char msg[] =
        "Failed to execute 'structuredClone': transfer in Options can not be converted to sequence.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_TYPE");
    return;
  }
  if (tr->v.arr.len > 0) {
    /* Nothing in the static world is transferable — Node's own error for
     * a non-transferable list member. */
    scr_throw_domex("DataCloneError", "Found invalid value in transferList.");
  }
}

/* The parent chain rides the C stack: a revisit is a cycle. */
typedef struct ScrScParent {
  const ScrDyn *node;
  const struct ScrScParent *up;
} ScrScParent;

static ScrDyn *scr_sc_clone(const ScrDyn *v, const ScrScParent *up) {
  switch (v->kind) {
  case SCR_DYN_UNDEF:
    return scr_dyn_retain(scr_dyn_undefined());
  case SCR_DYN_NULL:
    return scr_dyn_new_null();
  case SCR_DYN_BOOL:
    return scr_dyn_new_bool(v->v.b);
  case SCR_DYN_NUM:
    return scr_dyn_new_num(v->v.num);
  case SCR_DYN_STR:
    return scr_dyn_new_str(v->v.str);
  case SCR_DYN_BYTES:
    /* A fresh byte copy; the Buffer flavor drops (Node: structuredClone
     * of a Buffer answers a plain Uint8Array). */
    return scr_dyn_new_bytes_copy(v->v.bytes);
  case SCR_DYN_ARR:
  case SCR_DYN_OBJ: {
    for (const ScrScParent *p = up; p != NULL; p = p->up) {
      if (p->node == v) {
        static const char msg[] =
            "structuredClone of cyclic values (the checked-dynamic tree cannot represent cycles) is not supported yet";
        scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
        return NULL;
      }
    }
    ScrScParent self = {v, up};
    if (v->kind == SCR_DYN_ARR) {
      ScrDyn *out = scr_dyn_new_arr();
      for (size_t i = 0; i < v->v.arr.len; i++) {
        if (scr_dyn_is_hole(v->v.arr.items[i])) { /* a sparse array clones sparse */
          scr_dyn_arr_push_slot(out, scr_dyn_retain(scr_dyn_absent()));
          continue;
        }
        ScrDyn *c = scr_sc_clone(v->v.arr.items[i], &self);
        if (c == NULL) { /* threw */
          scr_dyn_release(out);
          return NULL;
        }
        scr_dyn_arr_push(out, c); /* ownership moves */
      }
      /* StructuredSerialize of an array also carries its own enumerable
       * NAMED properties (an exec result's index/input/groups): they clone
       * with the same walk, after the elements. */
      const ScrDyn *xs = scr_dyn_arr_extras(v);
      for (size_t i = 0; xs != NULL && i < xs->v.obj.len; i++) {
        const ScrDynEntry *e = &xs->v.obj.entries[i];
        ScrDyn *c = scr_sc_clone(e->value, &self);
        if (c == NULL) {
          scr_dyn_release(out);
          return NULL;
        }
        scr_dyn_arr_extra_set(out, e->key, e->key_len, c); /* ownership moves */
      }
      return out;
    }
    ScrDyn *out = scr_dyn_new_obj();
    for (size_t i = 0; i < v->v.obj.len; i++) {
      const ScrDynEntry *e = &v->v.obj.entries[i];
      /* StructuredSerialize reads each own enumerable property with
       * [[Get]], so an ENUMERABLE ACCESSOR's getter RUNS and its value is
       * what crosses — the clone is a plain data object either way, which
       * is Node's answer too. A tombstone is not an own enumerable key.
       * The key bytes are snapshotted before the getter can delete them. */
      const bool kstatic = e->key_static; /* a static key cannot be freed under the getter: no snapshot, copied by pointer */
      const char *kptr = e->key;
      const size_t klen = e->key_len;
      ScrStr *k = kstatic ? NULL : scr_str_new(e->key, e->key_len); /* +1 */
      bool sl_skip = false;
      ScrDyn *mv = scr_dyn_obj_entry_read((ScrDyn *)v, e, &sl_skip); /* +1 or NULL */
      if (mv == NULL) {
        scr_str_release(k);
        if (sl_skip) continue;
        scr_dyn_release(out);
        return NULL; /* the getter threw */
      }
      ScrDyn *c = scr_sc_clone(mv, &self);
      scr_dyn_release(mv);
      if (c == NULL) {
        scr_str_release(k);
        scr_dyn_release(out);
        return NULL;
      }
#ifdef SCR_DYNCEN_ON
      scr_dyncen_note_korigin(SCR_DYNCEN_KO_COPY);
#endif
      if (kstatic) scr_dyn_obj_set_lit(out, kptr, klen, c); /* ownership moves */
      else scr_dyn_obj_set(out, k->data, k->len, c); /* ownership moves */
      scr_str_release(k);
    }
    return out;
  }
  case SCR_DYN_JSVAL:
    /* Node CLONES a plain engine object — the DataCloneError default
     * below would be a wrong claim, and fabricating a shape would be a
     * silent wrong answer. Loud fence (lane dom-jsval-long-tail). */
    scr_dyn_isl_fence(v, "structuredClone");
    return NULL;
  case SCR_DYN_OBJINST:
    /* Node clones an instance's own properties as a PLAIN object; the box
     * cannot enumerate them, and a fabricated {} would be a silent wrong
     * answer (the JSVAL arm's reasoning). */
    scr_dyn_objinst_fence(v, "structuredClone");
    return NULL;
  case SCR_DYN_MAP:
    /* Node CLONES a Map or Set, entry by entry (both are on the
     * structured-clone list), so the DataCloneError default below would
     * be a wrong claim — but the box cannot walk the entries: it holds
     * the interned typeKey, not the per-element retain/copy the walk
     * would need to rebuild a value of the same static type. A fabricated
     * empty map would be a silent wrong answer of exactly the shape
     * estado-dynfunc.md 3.5 warns about. Loud fence. */
    scr_dyn_map_fence(v, "structuredClone");
    return NULL;
  case SCR_DYN_BIG:
    /* Bigints ARE cloneable (measured: structuredClone(5n) is 5n), so
     * the DataCloneError default below would be a wrong claim. The
     * digits are immutable, so "copy" and "retain" are the same
     * observation.
     *
     * scr_dyn_alloc_big with the ALREADY-INSTALLED table, not the gated
     * scr_dyn_from_big: this file is always linked, so naming the
     * constructor here left `undefined symbol: scr_dyn_from_big` in
     * every bigint-free binary — a hello-world caught it. Reaching this
     * arm means a BIG node exists, which means the table is installed. */
    return scr_dyn_alloc_big(v->v.big, scr_dyn_big_ops());
  case SCR_DYN_ARRBUF: {
    /* An ArrayBuffer is a transferable, and structuredClone COPIES it —
     * the one place this kind must not share its payload, since the
     * whole point of the call is a buffer the caller can mutate
     * independently. */
    ScrBytes *cp = scr_bytes_copy(v->v.bytes);
    ScrDyn *out = scr_dyn_new_arrbuf_ref(cp);
    scr_bytes_release(cp);
    return out;
  }
  case SCR_DYN_FUNC:
  case SCR_DYN_HANDLE:
  default: {
    /* Node names the value by its String() rendering ("function f() {}
     * could not be cloned."), which for a function IS its source text.
     * A box that carries none must not turn this DIAGNOSTIC into a
     * different exception — the message falls back to the native form
     * and the DataCloneError below still fires, which is the failure the
     * caller asked about. */
    if (v->kind == SCR_DYN_FUNC && scr_dyn_fn_src(v) == NULL) {
      ScrJsonBuf nb;
      scr_jb_init(&nb);
      scr_jb_puts(&nb, "function ");
      if (scr_dyn_fn_name(v)) scr_jb_puts(&nb, scr_dyn_fn_name(v));
      scr_jb_puts(&nb, "() { [native code] } could not be cloned.");
      scr_throw_domex_str("DataCloneError", scr_jb_finish(&nb)); /* takes ownership */
      return NULL;
    }
    ScrStr *what = scr_dyn_string_coerce(v);
    static const char suffix[] = " could not be cloned.";
    size_t len = what->len + sizeof suffix - 1;
    char *msg = malloc(len + 1);
    if (!msg) {
      scr_trap("scriptc: out of memory\n");
    }
    memcpy(msg, what->data, what->len);
    memcpy(msg + what->len, suffix, sizeof suffix);
    scr_str_release(what);
    ScrStr *m = scr_str_new(msg, len);
    free(msg);
    scr_throw_domex_str("DataCloneError", m); /* takes ownership of m */
    return NULL;
  }
  }
}

ScrDyn *scr_structured_clone(const ScrDyn *value, const ScrDyn *options) {
  scr_sc_validate_options(options);
  if (scr_exc_pending()) return NULL;
  return scr_sc_clone(value, NULL);
}

ScrDyn *scr_structured_clone_transfer_fail(void) {
  scr_throw_domex("DataCloneError", "Found invalid value in transferList.");
  return NULL;
}

ScrDyn *scr_structured_clone_missing(void) {
  /* Node's message, verbatim (its own template double-wraps the text). */
  static const char msg[] =
      "The \"The value argument must be specified\" argument must be specified";
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_MISSING_ARGS");
  return NULL;
}

static ScrDyn *scr_sc_dyn_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  if (argc == 0) return scr_structured_clone_missing();
  return scr_structured_clone(args[0], argc > 1 ? args[1] : scr_dyn_undefined());
}

static ScrClosure scr_sc_dyn_clo = SCR_CLO_STATIC(scr_sc_dyn_thunk);

ScrDyn *scr_structured_clone_dyn_value(void) {
  return scr_dyn_new_func(&scr_sc_dyn_clo, scr_sc_dyn_thunk, 1, "(value,options)", "structuredClone");
}

bool scr_dyn_err_instanceof(const ScrDyn *d, double kind) {
  /* A boxed instance of a class rooted in the Error hierarchy IS a ScrError:
   * its own vtable position is what `instanceof` reads, exactly as for the
   * error encoding below. */
  if (d->kind == SCR_DYN_OBJINST) return scr_dyn_class_ops != NULL && scr_dyn_class_ops->error_instanceof(d, (int)kind);
  /* A JSVAL node never came from a runtime ScrError, so the cache miss
   * below answers false — the documented contract ("a dyn value that
   * never came from an error answers false"). An ENGINE TypeError held
   * in 'unknown' thus answers false where Node answers true: covered by
   * lane dom-jsval-long-tail (needs the engine's class instanceof). */
  const ScrError *paired = scr_dyn_paired_error(d);
  if (paired != NULL) {
    const ScrVt *vt = paired->vt;
    int k = (int)kind;
    return scr_error_vts[k].pre <= vt->pre && vt->pre <= scr_error_vts[k].post;
  }
  return false;
}

/* ── Object.keys/values/entries over the checked-dynamic tree ──────────────────────────
 * JS own-key order: array-index keys ascending first, then the rest in
 * insertion order. entries answers [key, value] pairs; values RETAIN
 * the member nodes (reference semantics, like JS). Strings/arrays/bytes
 * answer their index keys; other scalars an empty array; null/undefined
 * throw Node's catchable TypeError. */

/* The array-index test (ECMA: a canonical numeric string < 2^32-1).
 * Forward-declared above scr_dyn_obj_key_order, the single own-key-order
 * projection this runtime enumerates through. */
bool scr_dyn_key_is_index(const char *key, size_t len, double *out) {
  if (len == 0 || len > 10) return false;
  if (key[0] == '0' && len > 1) return false;
  double v = 0;
  for (size_t i = 0; i < len; i++) {
    if (key[i] < '0' || key[i] > '9') return false;
    v = v * 10 + (key[i] - '0');
  }
  if (v > 4294967294.0) return false;
  *out = v;
  return true;
}


/* A fresh key string boxed into the checked-dynamic tree: scr_dyn_new_str RETAINS its
 * argument, so the local +1 drops right after. */
static ScrDyn *scr_dyn_objwalk_key(const char *key, size_t key_len) {
  ScrStr *k = scr_str_new(key, key_len);
  ScrDyn *d = scr_dyn_new_str(k);
  scr_str_release(k);
  return d;
}

void scr_dyn_objwalk_push(ScrDyn *out, ScrObjWalk mode, const char *key,
                                 size_t key_len, ScrDyn *value /* borrowed */) {
  switch (mode) {
  case SCR_OBJWALK_KEYS:
    scr_dyn_arr_push(out, scr_dyn_objwalk_key(key, key_len));
    break;
  case SCR_OBJWALK_VALUES:
    scr_dyn_arr_push(out, scr_dyn_retain(value));
    break;
  case SCR_OBJWALK_ENTRIES: {
    ScrDyn *pair = scr_dyn_new_arr();
    scr_dyn_arr_push(pair, scr_dyn_objwalk_key(key, key_len));
    scr_dyn_arr_push(pair, scr_dyn_retain(value));
    scr_dyn_arr_push(out, pair);
    break;
  }
  }
}

ScrDyn *scr_dyn_objwalk(const ScrDyn *v, ScrObjWalk mode) {
  SCR_VIEW_FRESH(v);
  if (v->kind == SCR_DYN_PROXY) return SCR_PX->walk((ScrDyn *)v, (int)mode);
  if (v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) {
    static const char msg[] = "Cannot convert undefined or null to object";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }
  if (v->kind == SCR_DYN_JSVAL) {
    /* The ENGINE walks its own object (own-key order, getters running,
     * Object.entries' pairs) and the results come back as a NATIVE dyn
     * array — keys are dyn strings, values wrap per element. */
    return scr_dyn_jsval_ops()->obj_walk(v->v.jsval.cell, (int)mode);
  }
  ScrDyn *out = scr_dyn_new_arr();
  {
    /* A String wrapper object's enumerable own properties are its indices (Object.keys(Object("ab")) is ["0", "1"]). */
    const ScrDyn *wp = scr_dyn_wrapper_prim(v);
    if (wp != NULL) {
      if (wp->kind == SCR_DYN_STR) {
        double wn = scr_str_utf16_len(wp->v.str);
        for (double wi = 0; wi < wn; wi += 1) {
          char kb[32];
          int kl = snprintf(kb, sizeof kb, "%.0f", wi);
          ScrStr *ch = scr_str_char_at(wp->v.str, wi);
          ScrDyn *cv = scr_dyn_new_str(ch);
          scr_str_release(ch);
          scr_dyn_objwalk_push(out, mode, kb, (size_t)kl, cv);
          scr_dyn_release(cv);
        }
      }
      /* ...then the wrapper's own enumerable properties (`Object("ab").x = 1`) fall through to the ordinary walk below. */
    }
  }
  if (v->kind == SCR_DYN_FUNC && scr_dyn_class_ops != NULL) {
    /* A CLASS VALUE's own enumerable keys are its static fields. */
    int cw = scr_dyn_class_ops->class_walk(v, mode, out);
    if (cw < 0) {
      scr_dyn_release(out);
      return NULL;
    }
    if (cw > 0) return out;
  }
  if (v->kind == SCR_DYN_OBJ) {
    /* JS's own-key order, from the shared projection. This used to be a
     * private two-pass selection scan living only here, which is how
     * Object.keys ended up right while JSON.stringify, util.format's %j
     * and util.inspect were all wrong about the same object. */
    size_t *ord = scr_dyn_obj_key_order(v);
    const size_t n = v->v.obj.len;
    for (size_t oi = 0; oi < n; oi++) {
      if (v->v.obj.len != n) break; /* a getter below resized the table */
      const ScrDynEntry *e = &v->v.obj.entries[ord ? ord[oi] : oi];
      /* KEYS runs nothing: Node lists an accessor's name without calling
       * its getter, and a call here would be an observable side effect
       * JS does not have. VALUES and ENTRIES do call it, once, in this
       * position. */
      if (mode == SCR_OBJWALK_KEYS) {
        if (!scr_dyn_obj_entry_listed(v, e)) continue;
        scr_dyn_objwalk_push(out, mode, e->key, e->key_len, e->value);
        continue;
      }
      /* SNAPSHOT the key before any user code runs: a getter can reach
       * this object through its closure and delete the key, which frees
       * the bytes `e` points at. */
      ScrStr *k = scr_str_new(e->key, e->key_len); /* +1 */
      bool skip = false;
      ScrDyn *val = scr_dyn_obj_entry_read((ScrDyn *)v, e, &skip); /* +1 or NULL */
      if (val == NULL) {
        scr_str_release(k);
        if (skip) continue;
        free(ord);
        scr_dyn_release(out);
        return NULL; /* the getter threw; the exception is pending */
      }
      scr_dyn_objwalk_push(out, mode, k->data, k->len, val);
      scr_dyn_release(val);
      scr_str_release(k);
    }
    free(ord);
    return out;
  }
  if (v->kind == SCR_DYN_HANDLE) {
    /* A handle's own members are the expandos a JS write put on it (a Date's, scr_date_dyn.c): the
     * walk is the expando object's own. A handle with none falls through to the empty list. */
    ScrDyn *props = scr_handle_own_props(v);
    if (props != NULL) {
      scr_dyn_release(out);
      return scr_dyn_objwalk(props, mode);
    }
  }
  if (v->kind == SCR_DYN_OBJINST && scr_dyn_objinst_error_rooted(v) && scr_dyn_class_ops != NULL) {
    scr_dyn_release(out); /* the class unit builds its own */
    return scr_dyn_class_ops->walk_error(v, mode);
  }
  if (v->kind == SCR_DYN_OBJINST && scr_dyn_objinst_has_props(v) && !scr_dyn_objinst_error_rooted(v)) {
    /* A class carrying the run-time property table: its own enumerable keys in creation order (the snapshot), then the usual projection. */
    bool unsup = false;
    ScrDyn *sn = scr_dyn_objinst_snapshot(v, &unsup);
    if (sn != NULL) {
      size_t *ord = scr_dyn_obj_key_order(sn);
      for (size_t oi = 0; oi < sn->v.obj.len; oi++) {
        const ScrDynEntry *e = &sn->v.obj.entries[ord != NULL ? ord[oi] : oi];
        if (mode == SCR_OBJWALK_KEYS) scr_dyn_arr_push(out, scr_dyn_objwalk_key(e->key, e->key_len));
        else scr_dyn_objwalk_push(out, mode, e->key, e->key_len, e->value);
      }
      free(ord);
      scr_dyn_release(sn);
      return out;
    }
    if (!unsup) { /* a read threw */
      scr_dyn_release(out);
      return NULL;
    }
  }
  if (v->kind == SCR_DYN_OBJINST && scr_dyn_objinst_enumerable(v)) {
    /* An instance's OWN ENUMERABLE properties are its declared FIELDS, in
     * declaration order. Methods are excluded and that is not an omission:
     * a class method is non-enumerable in JS, which is exactly why
     * Object.keys(new Box(7)) is ["v"] and not ["v","get"] -- measured
     * against v25.9.0, and the member table records the distinction per
     * row rather than re-deriving it here.
     *
     * Before the table this fell through to the empty-array tail, so
     * Object.keys answered [] for an object with fields: a wrong array at
     * exit 0, the `in` arm's silence one surface over. A class with no
     * table still answers [], exactly as it did. */
    const size_t nm = scr_dyn_objinst_member_count(v);
    for (size_t i = 0; i < nm; i++) {
      const ScrDynClassMember *m = scr_dyn_objinst_member_at(v, i);
      if (scr_dyn_member_hidden(m, v->v.inst.o)) continue;
      if (mode == SCR_OBJWALK_KEYS) {
        /* KEYS runs nothing -- the OBJ arm's rule: listing a name is not
         * a [[Get]], and reading the field here would be a side effect JS
         * does not have. */
        scr_dyn_arr_push(out, scr_dyn_objwalk_key(m->name, m->len));
        continue;
      }
      ScrDyn *val = m->get(v->v.inst.o); /* +1 */
      if (val == NULL) { /* the read threw */
        scr_dyn_release(out);
        return NULL;
      }
      scr_dyn_objwalk_push(out, mode, m->name, m->len, val);
      scr_dyn_release(val);
    }
    return out;
  }
  if (v->kind == SCR_DYN_OBJINST && !scr_dyn_objinst_enumerable(v) && scr_dyn_class_ops != NULL &&
      scr_dyn_objinst_class_of(v)->rt_root != 0) {
    scr_dyn_release(out); /* the class unit answers the runtime-rooted key set, or fences */
    return scr_dyn_class_ops->walk_error(v, mode);
  }
  if (v->kind == SCR_DYN_ARR || v->kind == SCR_DYN_BYTES) {
    size_t n = v->kind == SCR_DYN_ARR ? v->v.arr.len : v->v.bytes->len;
    for (size_t i = 0; i < n; i++) {
      /* A hole is not an own property: no key, no value, no entry. */
      if (v->kind == SCR_DYN_ARR && scr_dyn_is_hole(v->v.arr.items[i])) continue;
      char key[24];
      int klen = snprintf(key, sizeof key, "%zu", i);
      ScrDyn *val = NULL;
      if (mode != SCR_OBJWALK_KEYS) {
        val = v->kind == SCR_DYN_ARR ? scr_dyn_retain(v->v.arr.items[i])
                                     : scr_dyn_new_num((double)v->v.bytes->data[i]);
      }
      if (mode == SCR_OBJWALK_KEYS) {
        scr_dyn_arr_push(out, scr_dyn_objwalk_key(key, (size_t)klen));
      } else if (mode == SCR_OBJWALK_VALUES) {
        scr_dyn_arr_push(out, val);
      } else {
        ScrDyn *pair = scr_dyn_new_arr();
        scr_dyn_arr_push(pair, scr_dyn_objwalk_key(key, (size_t)klen));
        scr_dyn_arr_push(pair, val);
        scr_dyn_arr_push(out, pair);
      }
    }
    /* …then a bytes value's own NAMED properties, in insertion order. */
    if (v->kind == SCR_DYN_BYTES && scr_bytes_own_of(v->v.bytes) != NULL) {
      const ScrBytesOwn *t = scr_bytes_own_of(v->v.bytes);
      for (size_t i = 0; i < t->n; i++) {
        const ScrBytesOwnEnt *e = &t->ents[i];
        scr_dyn_objwalk_push(out, mode, e->key, e->klen, e->val);
      }
    }
    /* …then an array's own NAMED properties, in creation order (an exec
     * result lists index, input, groups after its elements). */
    if (v->kind == SCR_DYN_ARR) {
      const ScrDyn *x = scr_dyn_arr_extras(v);
      if (x != NULL) {
        for (size_t i = 0; i < x->v.obj.len; i++) {
          const ScrDynEntry *e = &x->v.obj.entries[i];
          scr_dyn_objwalk_push(out, mode, e->key, e->key_len, e->value);
        }
      }
    }
    return out;
  }
  if (v->kind == SCR_DYN_STR) {
    /* JS indexes strings by UTF-16 code units; the checked-dynamic tree stores UTF-8.
     * Code points walk one at a time — an astral code point stays WHOLE
     * (one entry where JS lists two lone surrogates; documented
     * approximation for values/entries — the KEYS list both indices). */
    const ScrStr *s = v->v.str;
    size_t unit = 0;
    for (size_t i = 0; i < s->len;) {
      unsigned char c = (unsigned char)s->data[i];
      size_t step = c < 0x80 ? 1 : c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4;
      char key[24];
      int klen = snprintf(key, sizeof key, "%zu", unit);
      if (mode == SCR_OBJWALK_KEYS) {
        scr_dyn_arr_push(out, scr_dyn_objwalk_key(key, (size_t)klen));
        if (step == 4) { /* an astral code point is TWO UTF-16 units: the keys (for-in, Object.keys) list both indices */
          unit++;
          klen = snprintf(key, sizeof key, "%zu", unit);
          scr_dyn_arr_push(out, scr_dyn_objwalk_key(key, (size_t)klen));
        }
      } else {
        ScrDyn *val = scr_dyn_objwalk_key(s->data + i, step);
        if (mode == SCR_OBJWALK_VALUES) {
          scr_dyn_arr_push(out, val);
        } else {
          ScrDyn *pair = scr_dyn_new_arr();
          scr_dyn_arr_push(pair, scr_dyn_objwalk_key(key, (size_t)klen));
          scr_dyn_arr_push(pair, val);
          scr_dyn_arr_push(out, pair);
        }
      }
      unit++;
      i += step;
    }
    return out;
  }
  if (v->kind == SCR_DYN_FUNC && scr_closure_props(scr_dyn_fn_clo(v))) {
    /* A function value's own ENUMERABLE keys — the property table, minus
     * the two built-ins. Without this arm the keyed WRITE would create a
     * new wrong answer of its own (`f.x = 1; Object.keys(f)` answering
     * [] where Node answers ["x"]), which is why it lands in the same
     * commit as the write rather than after it.
     *
     * `name`/`length` are skipped because they are the only keys that can
     * be in the table while Node calls them non-enumerable: the keyed
     * write REFUSES them (see scr_dyn_key_set), so the only way in is
     * Object.defineProperties, whose bare `{value: …}` descriptor is
     * non-enumerable in Node too. Every OTHER table key is enumerable in
     * Node when it got there by assignment; a defineProperties-written
     * one is listed here where Node hides it, which is the runtime's
     * already-documented "dyn properties are plain data properties"
     * divergence (SEMANTICS.md), not a new one. */
    ScrDyn *table = (ScrDyn *)scr_box_get_ref(scr_closure_props(scr_dyn_fn_clo(v))); /* +1 */
    if (table != NULL && table->kind == SCR_DYN_OBJ) {
      /* A function's own keys take the same projection as an object's —
       * `f.a = 1; f[0] = 2` lists ["0","a"] in Node too. */
      size_t *ford = scr_dyn_obj_key_order(table);
      for (size_t oi = 0; oi < table->v.obj.len; oi++) {
        const ScrDynEntry *e = &table->v.obj.entries[ford ? ford[oi] : oi];
        if ((e->key_len == 4 && memcmp(e->key, "name", 4) == 0) ||
            (e->key_len == 6 && memcmp(e->key, "length", 6) == 0) ||
            /* `prototype` joins them for the same reason and with the
             * same force: Node makes it non-enumerable, and it is now in
             * the table for every function whose prototype object has
             * been demanded — without this line `Object.keys(F)` would
             * answer ["prototype"] where Node answers [], and it would
             * do so as a side effect of an unrelated read. */
            (e->key_len == 9 && memcmp(e->key, "prototype", 9) == 0)) {
          continue;
        }
        scr_dyn_objwalk_push(out, mode, e->key, e->key_len, e->value);
      }
      free(ford);
    }
    scr_dyn_release(table);
    return out;
  }
  /* Scalars (numbers, booleans, handles) and a function with no property
   * table: no own enumerable string keys. */
  return out;
}

ScrDyn *scr_dyn_obj_keys(const ScrDyn *v) { return scr_dyn_objwalk(v, SCR_OBJWALK_KEYS); }

/* WHICH of a record shape's known key orders a dynamic object's own keys follow (IrRecordShape.keyOrders). `names`/`lens`
 * hold every order's names back to back (`counts[i]` of them for order i); the object's own keys, restricted to the names
 * the shape declares, are compared with each order restricted to the names the object really has. The first order that
 * agrees wins; an object that follows none of them answers order 0, the shape's declared one. */
size_t scr_dyn_keyorder_index(const ScrDyn *obj, const char *const *names, const size_t *lens, const size_t *counts, size_t k) {
  if (obj == NULL || obj->kind != SCR_DYN_OBJ || k < 2) return 0;
  ScrDyn *keys = scr_dyn_obj_keys(obj);
  if (keys == NULL) return 0;
  size_t found = 0;
  bool hit = false;
  size_t base = 0;
  for (size_t i = 0; i < k && !hit; i++) {
    size_t nk = keys->v.arr.len;
    size_t oi = 0; /* walks order i */
    size_t ki = 0; /* walks the object's keys */
    bool same = true;
    for (;;) {
      /* the next object key the order declares */
      while (ki < nk) {
        ScrDyn *kd = keys->v.arr.items[ki];
        bool declared = false;
        if (kd != NULL && kd->kind == SCR_DYN_STR) {
          for (size_t j = 0; j < counts[i] && !declared; j++) {
            declared = lens[base + j] == kd->v.str->len && memcmp(names[base + j], kd->v.str->data, lens[base + j]) == 0;
          }
        }
        if (declared) break;
        ki++;
      }
      /* the next order name the object has */
      while (oi < counts[i]) {
        bool has = false;
        for (size_t q = 0; q < nk && !has; q++) {
          ScrDyn *kd = keys->v.arr.items[q];
          has = kd != NULL && kd->kind == SCR_DYN_STR && kd->v.str->len == lens[base + oi] &&
                memcmp(names[base + oi], kd->v.str->data, lens[base + oi]) == 0;
        }
        if (has) break;
        oi++;
      }
      bool kend = ki >= nk;
      bool oend = oi >= counts[i];
      if (kend || oend) { same = kend && oend; break; }
      ScrDyn *kd = keys->v.arr.items[ki];
      if (!(lens[base + oi] == kd->v.str->len && memcmp(names[base + oi], kd->v.str->data, lens[base + oi]) == 0)) { same = false; break; }
      ki++;
      oi++;
    }
    if (same) { found = i; hit = true; }
    base += counts[i];
  }
  scr_dyn_release(keys);
  return found;
}

/* The members a for-in visits: Object.keys' own enumerable keys, then the
 * inherited enumerable ones a native handle's prototype contributes (a Stats
 * box's accessors and predicates, which the install hook lists). */
void (*scr_handle_forin_hook)(const ScrDyn *v, ScrDyn *out) = NULL;
/* One source's own enumerable members onto an OBJ target — the
 * CopyDataProperties walk Object.assign runs per source. OBJ sources copy
 * their members directly (last write wins); the index-keyed kinds
 * (arrays, strings, bytes) ride the entries walk, so the copied key set
 * is EXACTLY what Object.keys answers for that kind (string sources per
 * UTF-16 code unit, like Node's String exotic object); nullish sources
 * copy nothing (Node skips them) and the scalar/function/handle kinds
 * have no own enumerable string keys. Non-OBJ targets copy nothing (the
 * existing two-arg stance — a dyn array target has no property table). */
static void scr_dyn_assign_strs(ScrDyn *target, const ScrDyn *src);
static void scr_dyn_assign_from(ScrDyn *target, const ScrDyn *src) {
  scr_dyn_assign_strs(target, src);
#ifdef SCR_SYMTAB
  /* CopyDataProperties lists the string keys first and the ENUMERABLE symbol keys after them. The hook is NULL in every
   * program that links no symbol unit, which is the whole cost of this tail for them: one load and one test. */
  if (scr_dyn_sym_copy_enum == NULL || target->kind != SCR_DYN_OBJ) return;
  if (src->kind == SCR_DYN_PROXY) {
    if (!scr_exc_pending()) scr_dyn_sym_copy_enum(target, src); /* the proxy's ownKeys / getOwnPropertyDescriptor / get traps */
    return;
  }
  if (src->kind == SCR_DYN_OBJINST) {
    /* a boxed class instance keeps its symbol-keyed properties in the run-time property table */
    if (!scr_exc_pending()) scr_dyn_sym_copy_enum(target, src);
    return;
  }
  if (src->kind == SCR_DYN_JSVAL) {
    if (!scr_exc_pending()) scr_dyn_sym_copy_enum(target, src); /* the engine's own symbol keys */
    return;
  }
  if (src->kind == SCR_DYN_OBJ || src->kind == SCR_DYN_ARR) {
    if (scr_dyn_ext(src)->syms != NULL && !scr_exc_pending()) scr_dyn_sym_copy_enum(target, src);
  } else if (src->kind == SCR_DYN_FUNC) {
    if (scr_closure_props(scr_dyn_fn_clo(src)) != NULL && !scr_exc_pending()) scr_dyn_sym_copy_enum(target, src);
  } else if (src->kind == SCR_DYN_BYTES) {
    if (scr_bytes_own_of(src->v.bytes) != NULL && scr_bytes_own_of(src->v.bytes)->ext.syms != NULL && !scr_exc_pending()) scr_dyn_sym_copy_enum(target, src);
  } else if (src->kind == SCR_DYN_MAP) {
    if (scr_map_symx_table(src->v.map.m) != NULL && !scr_exc_pending()) scr_dyn_sym_copy_enum(target, src);
  }
#endif
}
static void scr_dyn_assign_strs(ScrDyn *target, const ScrDyn *src) {
  /* A boxed class INSTANCE target takes each source key through the keyed write (its field, its setter, an Error's cells),
   * which is what Object.assign's [[Set]] per key does. */
  if (target->kind == SCR_DYN_OBJINST && src->kind == SCR_DYN_OBJ) {
    const size_t n = src->v.obj.len;
    for (size_t i = 0; i < n; i++) {
      if (src->v.obj.len != n) break; /* a getter below resized the source */
      const ScrDynEntry *e = &src->v.obj.entries[i];
      ScrStr *k = scr_str_new(e->key, e->key_len); /* +1 */
      bool sl_skip = false;
      ScrDyn *mv = scr_dyn_obj_entry_read((ScrDyn *)src, e, &sl_skip); /* +1 or NULL */
      if (mv == NULL) {
        scr_str_release(k);
        if (sl_skip) continue;
        return; /* the getter threw; the pending exception unwinds */
      }
      scr_dyn_key_set(target, k, mv);
      scr_dyn_release(mv);
      scr_str_release(k);
      if (scr_exc_pending()) return;
    }
    return;
  }
  if (target->kind != SCR_DYN_OBJ) return;
  if (src->kind == SCR_DYN_UNDEF || src->kind == SCR_DYN_NULL) return;
  if (src->kind == SCR_DYN_OBJ) {
    const size_t n = src->v.obj.len;
    /* A table this copy would double for a key or two (a literal's is exact, so full) is sized for the members it will
     * hold, with an eighth of slack so that a target copied onto again and again still grows geometrically. */
    const size_t have = target->v.obj.len, cap = target->v.obj.cap;
    if (have + n > cap) {
      size_t added = 0;
      for (size_t i = 0; i < n; i++) added += scr_dyn_obj_get(target, src->v.obj.entries[i].key, src->v.obj.entries[i].key_len) == NULL;
      if (have + added > cap) scr_dyn_obj_reserve(target, have + added > cap + cap / 8 ? have + added : cap + cap / 8);
    }
    for (size_t i = 0; i < n; i++) {
      if (src->v.obj.len != n) break; /* a getter below resized the source */
      const ScrDynEntry *e = &src->v.obj.entries[i];
      /* CopyDataProperties is a [[Get]] per key, so an ENUMERABLE
       * ACCESSOR's getter runs and the TARGET receives an ordinary data
       * property — Object.assign copies values, never descriptors, which
       * is why `Object.keys(Object.assign({}, o))` and `Object.keys(o)`
       * agree while the target has no accessor at all. */
      /* A STATIC key (a literal stored by pointer) cannot be freed under the getter, so it needs no snapshot and is copied by pointer. */
      const bool kstatic = e->key_static;
      const char *kptr = e->key;
      const size_t klen = e->key_len;
      ScrStr *k = kstatic ? NULL : scr_str_new(e->key, e->key_len); /* +1 */
      bool sl_skip = false;
      ScrDyn *mv = scr_dyn_obj_entry_read((ScrDyn *)src, e, &sl_skip); /* +1 or NULL */
      if (mv == NULL) {
        scr_str_release(k);
        if (sl_skip) continue;
        return; /* the getter threw; the pending exception unwinds */
      }
#ifdef SCR_DYNCEN_ON
      scr_dyncen_note_korigin(SCR_DYNCEN_KO_COPY);
#endif
      if (kstatic) scr_dyn_obj_set_lit(target, kptr, klen, mv); /* ownership moves */
      else scr_dyn_obj_set(target, k->data, k->len, mv); /* ownership moves */
      scr_str_release(k);
    }
    return;
  }
  /* FUNC rides the entries walk too, for the same reason Object.keys
   * does: once a function value can CARRY own properties, "a function
   * source copies nothing" stops being Node's answer. The walk lists
   * exactly the enumerable set (built-ins skipped), so this arm and
   * Object.keys can never disagree. */
  /* A boxed class INSTANCE joins the entries walk, and joins it HERE
   * rather than as an arm of its own: the walk is scr_dyn_obj_entries,
   * i.e. the same own-key projection Object.keys reads, so assign and
   * Object.keys cannot come to disagree about which properties an
   * instance has -- including about the run-time-property-table gate,
   * which they now share by construction rather than by two spellings.
   *
   * Before the member table the projection answered nothing for an
   * OBJINST, so this kind was correctly excluded -- and correctly wrong,
   * silently: Object.assign({}, x) copied no fields where Node copies
   * them all. The exclusion is what has to go now, not the walk. */
  if (src->kind != SCR_DYN_ARR && src->kind != SCR_DYN_STR &&
      src->kind != SCR_DYN_BYTES && src->kind != SCR_DYN_FUNC &&
      src->kind != SCR_DYN_OBJINST) {
    return;
  }
  ScrDyn *pairs = scr_dyn_obj_entries(src); /* +1; never throws here */
  if (pairs == NULL) return;
  if (pairs->kind == SCR_DYN_ARR) {
    for (size_t i = 0; i < pairs->v.arr.len; i++) {
      const ScrDyn *pair = pairs->v.arr.items[i];
      if (pair->kind != SCR_DYN_ARR || pair->v.arr.len != 2) continue;
      const ScrDyn *k = pair->v.arr.items[0];
      if (k->kind != SCR_DYN_STR) continue;
#ifdef SCR_DYNCEN_ON
      scr_dyncen_note_korigin(SCR_DYNCEN_KO_COPY);
#endif
      scr_dyn_obj_set(target, k->v.str->data, k->v.str->len,
                      scr_dyn_retain(pair->v.arr.items[1]));
    }
  }
  scr_dyn_release(pairs);
}

/* Object.assign over dyn values: copies `src`'s own members onto `target`
 * (last write wins) and answers the target retained (+1). Nullish
 * receivers throw Node's ToObject TypeError; nullish sources copy
 * nothing; index-keyed sources (arrays/strings/bytes) copy their index
 * keys like Node; the remaining kinds have no own enumerable keys. */
ScrDyn *scr_dyn_assign(ScrDyn *target, const ScrDyn *src) {
  SCR_VIEW_FRESH(src);
  if (target->kind == SCR_DYN_UNDEF || target->kind == SCR_DYN_NULL) {
    const char *m = "Cannot convert undefined or null to object";
    scr_throw_error_msg(SCR_ERR_TYPE, m, strlen(m));
    return NULL;
  }
  if (target->kind == SCR_DYN_JSVAL) {
    /* An ENGINE target: the copy runs in the engine (Object.assign's own
     * semantics — setters fire, own-enumerable order); the source enters
     * per the uniform conversion (a wrapped source spreads by reference,
     * dyn data as the usual member deep copy). */
    if (!scr_dyn_jsval_ops()->assign(target->v.jsval.cell, src)) return NULL;
    return scr_dyn_retain(target);
  }
  if (src->kind == SCR_DYN_JSVAL) {
    /* A wrapped SOURCE onto a dyn target: the engine lists its own
     * [key, value] pairs (getters running) and each lands as a dyn
     * member — values wrap per element, scalars normalized. */
    if (target->kind == SCR_DYN_OBJ) {
      ScrDyn *entries = scr_dyn_jsval_ops()->obj_walk(src->v.jsval.cell, 2);
      if (!entries) return NULL;
      for (size_t i = 0; i < entries->v.arr.len; i++) {
        const ScrDyn *pair = entries->v.arr.items[i];
        const ScrDyn *k = pair->v.arr.items[0];
#ifdef SCR_DYNCEN_ON
        scr_dyncen_note_korigin(SCR_DYNCEN_KO_COPY);
#endif
        scr_dyn_obj_set(target, k->v.str->data, k->v.str->len,
                        scr_dyn_retain(pair->v.arr.items[1]));
      }
      scr_dyn_release(entries);
#ifdef SCR_SYMTAB
      /* the engine object's enumerable symbol keys follow its string keys */
      if (scr_dyn_sym_copy_enum != NULL && !scr_exc_pending()) scr_dyn_sym_copy_enum(target, src);
#endif
    }
    return scr_dyn_retain(target);
  }
#ifdef SCR_DYN_PROTO
  {
    /* A String wrapper object's own enumerable properties start with its indices. */
    const ScrDyn *wp = src->kind == SCR_DYN_OBJ ? scr_dyn_wrapper_prim(src) : NULL;
    if (wp != NULL && wp->kind == SCR_DYN_STR && target->kind == SCR_DYN_OBJ) {
      double wn = scr_str_utf16_len(wp->v.str);
      for (double wi = 0; wi < wn; wi += 1) {
        char kb[32];
        int kl = snprintf(kb, sizeof kb, "%.0f", wi);
        ScrStr *ch = scr_str_char_at(wp->v.str, wi);
        scr_dyn_obj_set(target, kb, (size_t)kl, scr_dyn_new_str(ch));
        scr_str_release(ch);
      }
    }
  }
#endif
  scr_dyn_assign_from(target, src);
  return scr_dyn_retain(target);
}

static bool scr_dyn_rest_skips(const ScrDyn *skip, const char *key, size_t len) {
  for (size_t i = 0; i < skip->v.arr.len; i++) {
    const ScrStr *k = skip->v.arr.items[i]->v.str;
    if (k->len == len && memcmp(k->data, key, len) == 0) return true;
  }
  return false;
}

ScrDyn *scr_dyn_rest_of(const ScrDyn *src, const ScrDyn *skip) {
  SCR_VIEW_FRESH(src);
  if (src->kind == SCR_DYN_UNDEF || src->kind == SCR_DYN_NULL) {
    const char *m = "Cannot destructure a value that is undefined or null";
    scr_throw_error_msg(SCR_ERR_TYPE, m, strlen(m));
    return NULL;
  }
  ScrDyn *out = scr_dyn_new_obj();
  if (src->kind != SCR_DYN_OBJ) {
    /* any other receiver: copy whole, then take the named keys off */
    scr_dyn_assign_from(out, src);
    for (size_t i = 0; !scr_exc_pending() && i < skip->v.arr.len; i++) (void)scr_dyn_key_delete_sloppy(out, skip->v.arr.items[i]->v.str);
  } else {
    const size_t n = src->v.obj.len;
    for (size_t i = 0; i < n && src->v.obj.len == n; i++) {
      const ScrDynEntry *e = &src->v.obj.entries[i];
      if (scr_dyn_rest_skips(skip, e->key, e->key_len)) continue;
      ScrStr *k = scr_str_new(e->key, e->key_len);
      bool sl_skip = false;
      ScrDyn *mv = scr_dyn_obj_entry_read((ScrDyn *)src, e, &sl_skip);
      if (mv != NULL) scr_dyn_obj_set(out, k->data, k->len, mv);
      scr_str_release(k);
      if (mv == NULL && !sl_skip) break; /* the getter threw */
    }
#ifdef SCR_SYMTAB
    if (!scr_exc_pending() && scr_dyn_sym_copy_enum != NULL && scr_dyn_ext(src)->syms != NULL) scr_dyn_sym_copy_enum(out, src);
#endif
  }
  if (scr_exc_pending()) {
    scr_dyn_release(out);
    return NULL;
  }
  return out;
}

/* Variadic Object.assign's argument pack (the `Object.assign({},
 * ...arr.map(f), tail)` shape): the compiler builds one fresh dyn array
 * of sources — plain arguments push borrowed (+1 in), spread arguments
 * flatten through the spread-call walk (scr_dyn_arr_push_spread's V8
 * TypeError texts, `what` spelling the spread expression for the nullish
 * form) — so every source evaluates and flattens BEFORE any copying,
 * exactly JS's ArgumentListEvaluation. */
void scr_dyn_pack_push(ScrDyn *pack, ScrDyn *v) {
  scr_dyn_arr_push(pack, scr_dyn_retain(v));
}

void scr_dyn_pack_push_spread(ScrDyn *pack, const ScrDyn *src, const ScrStr *what) {
  scr_dyn_arr_push_spread(pack, src, what->data);
}

/* The ITERATED-path spread completion: V8 only takes the optimized
 * apply-path texts (scr_dyn_arr_push_spread's — the expression spelled
 * for nullish sources) when the spread is the SINGLE LAST argument; a spread
 * followed by more arguments, or one of several spreads, drives the real
 * iterator protocol, whose failure text describes the VALUE instead —
 * "undefined", "object null", "number 5", "boolean true", "function",
 * bare "object" — + " is not iterable (cannot read property
 * Symbol(Symbol.iterator))". The compiler picks the variant by the
 * spread's syntactic position. MAY THROW (pending). Borrows src. */
void scr_dyn_pack_push_spread_iter(ScrDyn *pack, const ScrDyn *src) {
#ifdef SCR_DYN_PROTO
  {
    const ScrDyn *wp = scr_dyn_wrapper_prim(src); /* a String wrapper iterates its primitive */
    if (wp != NULL && wp->kind == SCR_DYN_STR) src = wp;
  }
#endif
  if ((src->kind == SCR_DYN_ARR || src->kind == SCR_DYN_BYTES ||
       src->kind == SCR_DYN_STR || scr_dyn_is_iterable_dynmap(src)) && !dyn_bytes_is_dataview(src)) {
    scr_dyn_arr_push_spread(pack, src, ""); /* iterable kinds never throw */
    return;
  }
  /* A DATAVIEW is not one of them: it falls to the kind-word text
   * below, and "object" is exactly what Node calls it there. */
  if (src->kind == SCR_DYN_JSVAL) {
    /* A wrapped engine value on the ITERATED path: the engine's own
     * protocol drains (the kind wording on a non-iterable — the
     * iterated path's value-describing texts, engine-side). */
    ScrDyn *drained = scr_dyn_jsval_ops()->iter_drain(src->v.jsval.cell, false, NULL);
    if (!drained) return; /* pending */
    for (size_t i = 0; i < drained->v.arr.len; i++) {
      scr_dyn_arr_push(pack, scr_dyn_retain(drained->v.arr.items[i]));
    }
    scr_dyn_release(drained);
    return;
  }
  if (dyn_iter_drain_proto(pack, src) != 0) return; /* drained through [Symbol.iterator], or it threw (pending) */
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_dyn_iter_kind_word(&b, src);
  scr_jb_puts(&b, " is not iterable (cannot read property Symbol(Symbol.iterator))");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
}

/* Object.assign(target, ...sources) over the flattened pack: the nullish
 * ToObject TypeError first (Node throws before looking at sources), then
 * each source's own-member copy left to right, answering the target
 * retained (+1) — identity, like JS. */
ScrDyn *scr_dyn_assign_all(ScrDyn *target, const ScrDyn *sources) {
  if (target->kind == SCR_DYN_UNDEF || target->kind == SCR_DYN_NULL) {
    const char *m = "Cannot convert undefined or null to object";
    scr_throw_error_msg(SCR_ERR_TYPE, m, strlen(m));
    return NULL;
  }
  if (sources->kind == SCR_DYN_ARR) {
    for (size_t i = 0; i < sources->v.arr.len; i++) {
      ScrDyn *r = scr_dyn_assign(target, sources->v.arr.items[i]);
      if (!r) return NULL;
      scr_dyn_release(r);
    }
  }
  return scr_dyn_retain(target);
}

/* The for-in visit guard's accessor arm (lower-stmts.ts lowerForInDyn): true when `key` is an own
 * ENUMERABLE accessor of a dyn object. Node's for-in lists such a name without running its getter, so
 * the value test (which would run it, and skip an undefined answer) must not decide it. */
bool scr_dyn_for_in_accessor(const ScrDyn *v, const ScrStr *key) {
  /* A class instance's checked-dynamic field row (enumerable 4) tells an own undefined from an absent field by the absent marker,
   * so a visible one is an own key whatever it holds -- the value test must not drop an own undefined. */
  if (v != NULL && v->kind == SCR_DYN_OBJINST) {
    const ScrDynClassMember *cm = scr_dyn_objinst_member(v, key->data, key->len);
    return cm != NULL && cm->enumerable == 4 && cm->get != NULL && !scr_dyn_member_hidden(cm, v->v.inst.o);
  }
  if (v == NULL || v->kind != SCR_DYN_OBJ) return false;
  bool is_data = true, enumerable = false;
  if (!scr_dyn_obj_hidden_attrs(v, key->data, key->len, &is_data, NULL, NULL, &enumerable)) return false;
  return !is_data && enumerable;
}
/* A native handle's own non-enumerable members (a Stats box's cached or written time
 * members) for Object.hasOwn; set by the handle unit. */
bool (*scr_handle_own_extra_hook)(const ScrDyn *v, const char *key, size_t key_len) = NULL;

/* Whether a class instance has `name` as an own key, for the presence bits of a view made of it. It never fences: a name the
 * member table and the instance's own cells do not hold is absent. */
static bool scr_dyn_inst_has_own_field(const ScrDyn *v, const char *name, size_t len) {
  if (v->kind == SCR_DYN_OBJ) return scr_dyn_obj_get(v, name, len) != NULL; /* a constructed object: the copy's own-key test */
  const ScrDynClassMember *cm = scr_dyn_objinst_member(v, name, len);
  if (cm != NULL) return cm->enumerable && !(cm->get != NULL && scr_dyn_member_hidden(cm, v->v.inst.o));
  const bool error_cell = scr_dyn_objinst_error_rooted(v) &&
      ((len == 5 && memcmp(name, "stack", 5) == 0) || (len == 7 && memcmp(name, "message", 7) == 0) || (len == 4 && memcmp(name, "name", 4) == 0));
  const bool table = scr_dyn_class_ops != NULL && scr_dyn_class_ops->objinst_props_has != NULL;
  if (!error_cell && !table) return false;
  ScrStr *key = scr_str_new(name, len);
  const bool own = error_cell ? scr_dyn_has_own(v, key) : scr_dyn_class_ops->objinst_props_has(v, key) == 1;
  scr_str_release(key);
  return own;
}

void scr_dyn_inst_own_mask(const ScrDyn *v, const char *names, size_t count, uint8_t *mask) {
  mask[0] = 1; /* valid */
  for (size_t i = 0; i < count; i++) {
    const size_t len = strlen(names);
    if (len != 0 && scr_dyn_inst_has_own_field(v, names, len)) mask[1 + (i >> 3)] |= (uint8_t)(1u << (i & 7));
    names += len + 1;
  }
}

bool scr_dyn_has_own(const ScrDyn *v, const ScrStr *key) {
  if (v->kind == SCR_DYN_HANDLE && scr_handle_own_extra_hook != NULL &&
      scr_handle_own_extra_hook(v, key->data, key->len)) {
    return true;
  }
  SCR_VIEW_FRESH(v);
  if (v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL) {
    const char *m = "Cannot convert undefined or null to object";
    scr_throw_error_msg(SCR_ERR_TYPE, m, strlen(m));
    return false;
  }
  /* Engine-held: the ENGINE's own Object.hasOwn answers (a bridged
   * surprise leaves the exception pending and answers false — callers
   * check pending like every fallible dyn op). */
  if (v->kind == SCR_DYN_JSVAL) {
    return scr_dyn_jsval_ops()->has_own(v->v.jsval.cell, key) == 1;
  }
  if (v->kind == SCR_DYN_HANDLE) {
    const ScrDyn *own = scr_handle_own_props(v);
    return own != NULL && scr_dyn_obj_has_own_prop(own, key->data, key->len);
  }
  if (v->kind == SCR_DYN_BYTES && scr_bytes_own_of(v->v.bytes) != NULL &&
      scr_bytes_own_ops->get(v->v.bytes, key->data, key->len) != NULL) {
    return true;
  }
  if (v->kind == SCR_DYN_OBJ) {
    /* Own presence, hidden table included: `hasOwn` differs from
     * Object.keys by ENUMERABILITY, not by which table a property is
     * filed in, and Node answers true for an own non-enumerable one. */
#ifdef SCR_DYN_PROTO
    {
      /* A String wrapper object's own properties include its indices and `length` (the String exotic object). */
      const ScrDyn *wp = scr_dyn_wrapper_prim(v);
      if (wp != NULL && wp->kind == SCR_DYN_STR) {
        if (key->len == 6 && memcmp(key->data, "length", 6) == 0) return true;
        size_t widx = 0;
        if (dyn_canonical_index(key, &widx) && widx < scr_str_utf16_len(wp->v.str)) return true;
      }
    }
#endif
    if (scr_dyn_obj_has_own_prop(v, key->data, key->len)) return true;
    /* An error's `stack` is an own property in Node (captured at construction); this encoding carries none. */
    return key->len == 5 && memcmp(key->data, "stack", 5) == 0 && scr_dyn_is_error_encoding(v);
  }
  if (v->kind == SCR_DYN_ARR) {
    if (key->len == 6 && memcmp(key->data, "length", 6) == 0) return true;
    size_t idx = 0;
    if (dyn_canonical_index(key, &idx)) return idx < v->v.arr.len && !scr_dyn_is_hole(v->v.arr.items[idx]);
    ScrDyn *x = scr_dyn_arr_extras(v);
    return x != NULL && scr_dyn_obj_get(x, key->data, key->len) != NULL;
  }
  /* A STRING exotic object's own properties are its INDICES plus a
   * non-writable own `length` — measured, not assumed:
   * Object.hasOwn("abc", "1") and Object.hasOwn("abc", "length") are both
   * true in Node. The index is a UTF-16 code-unit position, which is the
   * same unit the keyed read uses. */
  if (v->kind == SCR_DYN_STR) {
    if (key->len == 6 && memcmp(key->data, "length", 6) == 0) return true;
    size_t idx = 0;
    return dyn_canonical_index(key, &idx) && idx < scr_str_utf16_len(v->v.str);
  }
  /* A TYPED ARRAY's indices are own; its `length` is NOT — that one is an
   * accessor on %TypedArray%.prototype, so Object.hasOwn(u8, "length") is
   * FALSE in Node where the string above answers true. The two kinds
   * really do differ, which is why they are separate arms. */
  if (v->kind == SCR_DYN_BYTES) {
    size_t idx = 0;
    return dyn_canonical_index(key, &idx) && idx < v->v.bytes->len;
  }
  if (v->kind == SCR_DYN_FUNC) return scr_dyn_fn_has_own(v, key->data, key->len);
  /* A CLASS INSTANCE box carries no member table — the whole kind is a
   * pointer plus a descriptor, and every OTHER property question on it
   * takes the loud ladder (a read, a write, JSON.stringify). Answering
   * false here would be the one that did not: an instance field IS own in
   * Node, so false is a wrong ANSWER where the neighbours refuse. The
   * method spelling `inst.hasOwnProperty(k)` lands here too. */
  if (v->kind == SCR_DYN_OBJINST) {
    /* An instance's OWN properties are its declared FIELDS. A method and
     * an accessor live on the PROTOTYPE, so Object.hasOwn(new Box(7),
     * "get") is FALSE in Node while `"get" in x` is true -- the two
     * questions differ exactly here, and `enumerable` is already the
     * distinction the table records (it is set for data rows only). One
     * flag, both answers, no second rule to drift.
     *
     * A MISS keeps the fence unless the class is enumerable-complete: on
     * a class carrying the run-time property table the missing name may
     * be a key that table holds, and "false" would be a confident wrong
     * answer where the fence is an honest one. */
    const ScrDynClassMember *cm = scr_dyn_objinst_member(v, key->data, key->len);
    /* A field that does not exist until its write runs (enumerable 2/3: undefined means unset; 4: the absent marker) is not OWN
     * while unset: a name only the prototype carries is inherited, as `"k" in x` already says. */
    if (cm != NULL) return cm->enumerable && !(cm->get != NULL && scr_dyn_member_hidden(cm, v->v.inst.o));
    /* An Error-rooted instance's own `stack` (captured at construction) and `message` (a constructed error owns it, as the
     * dyn error encoding does) are not table rows: the runtime error's cells answer them. */
    if (scr_dyn_objinst_error_rooted(v)) {
      const ScrError *oe = (const ScrError *)v->v.inst.o;
      if (key->len == 5 && memcmp(key->data, "stack", 5) == 0) return true;
      /* `message` is own once a message was provided or assigned (`new Error()` has none), `name` once the program
       * assigned one -- even the canonical "Error": both are recorded as facts in the error object. */
      const bool in_bag = oe->props != NULL && oe->props->kind == SCR_DYN_OBJ && scr_dyn_obj_key_present(oe->props, key->data, key->len);
      if (key->len == 7 && memcmp(key->data, "message", 7) == 0) return oe->own_message || in_bag;
      if (key->len == 4 && memcmp(key->data, "name", 4) == 0) return oe->own_name || in_bag;
    }
    /* An emitter's own state cells (_events, _eventsCount, _maxListeners) are own properties; its
     * EventEmitter.prototype members are not. */
    if (scr_dyn_ee_ops != NULL && scr_dyn_objinst_emitter(v) != NULL && scr_dyn_ee_ops->is_state(key->data, key->len)) return true;
    /* A run-time property table answers for the keys it holds. */
    if (scr_dyn_class_ops != NULL && scr_dyn_class_ops->objinst_props_has != NULL) {
      const int th = scr_dyn_class_ops->objinst_props_has(v, key);
      if (th >= 0) return th == 1;
    }
    if (scr_dyn_objinst_enumerable(v)) return false;
    /* An Error-rooted class with a complete member table owns its rows (answered above), `stack` and `message` (above)
     * and whatever the program assigned or the constructor stored in the error's property bag (`cause`, an expando). */
    if (scr_dyn_objinst_error_rooted(v) && scr_dyn_objinst_has_members(v)) {
      const ScrError *err = (const ScrError *)v->v.inst.o;
      return err->props != NULL && err->props->kind == SCR_DYN_OBJ && scr_dyn_obj_key_present(err->props, key->data, key->len);
    }
    return scr_dyn_objinst_fence(v, "Object.hasOwn");
  }
  /* A MAP box is exact in the OTHER direction and it is worth saying why
   * it does NOT join the OBJINST arm: a Map's entries are internal slots,
   * not own properties, so `Object.hasOwn(new Map([["a",1]]), "a")` is
   * FALSE in Node (measured) — the same answer BIG, ARRBUF and PROMISE
   * get from the default tail below, and for the same reason. Fencing
   * here would refuse a question this tier can answer correctly. */
  /* HANDLE keeps FALSE, and it is the answer `in` already gives over the
   * same value: which members a native handle OWNS rather than inherits
   * is a distinction this tier has not measured, and the two spellings
   * agreeing is worth more than one of them guessing. BIG, ARRBUF and
   * PROMISE are exact — none of the three has an own property of any name
   * in Node. */
  return false;
}
ScrDyn *scr_dyn_obj_values(const ScrDyn *v) { return scr_dyn_objwalk(v, SCR_OBJWALK_VALUES); }
ScrDyn *scr_dyn_obj_entries(const ScrDyn *v) { return scr_dyn_objwalk(v, SCR_OBJWALK_ENTRIES); }

/* ── DOMException's dyn-touching half ─────────────────────────────────
 * Construction/cause/clone live HERE (not scr_error.c) so the error unit
 * stays linkable without the checked-dynamic tree (the runtime C-unit tests link
 * subsets). The cause teardown installs through scr_error.c's hook
 * before any cause can exist. */

static void scr_domex_cause_drop_impl(void *obj) {
  ScrDomException *d = (ScrDomException *)obj;
  scr_dyn_release(d->cause);
  d->cause = NULL;
}

ScrError *scr_domex_new(const ScrDyn *message, const ScrDyn *name_or_options) {
  scr_domex_install_cause_drop(&scr_domex_cause_drop_impl);
  ScrDomException *d = (ScrDomException *)scr_domex_alloc();
  d->message = (message == NULL || message->kind == SCR_DYN_UNDEF)
                   ? scr_str_new("", 0)
                   : scr_dyn_string_coerce(message);
  const ScrDyn *no = name_or_options;
  if (no == NULL || no->kind == SCR_DYN_UNDEF) {
    d->name = scr_str_new("Error", 5);
  } else if (no->kind == SCR_DYN_OBJ) {
    /* The options form (Node's extension): name is ToString of the `name`
     * member — String(undefined) is "undefined" when absent, exactly
     * Node — and `cause` records own-property PRESENCE (undefined-valued
     * members count, like `'cause' in options`). */
    ScrDyn *nm = scr_dyn_obj_get(no, "name", 4);
    d->name = nm ? scr_dyn_string_coerce(nm) : scr_str_new("undefined", 9);
    ScrDyn *cause = scr_dyn_obj_get(no, "cause", 5); /* borrowed; NULL = absent */
    if (cause) {
      d->has_cause = true;
      d->cause = scr_dyn_retain(cause);
    }
  } else {
    /* Everything else ToStrings (Node: new DOMException('m', null) has
     * name "null", a number names its decimal rendering). */
    d->name = scr_dyn_string_coerce(no);
  }
  d->dom_code = scr_domex_code_of(d->name);
  return (ScrError *)d;
}

ScrDyn *scr_domex_cause(ScrError *e) {
  ScrDomException *d = (ScrDomException *)e;
  return d->cause ? scr_dyn_retain(d->cause) : scr_dyn_undefined();
}

ScrError *scr_domex_clone(ScrError *e, const ScrDyn *options) {
  scr_sc_validate_options(options);
  if (scr_exc_pending()) return NULL;
  ScrDomException *src = (ScrDomException *)e;
  ScrDomException *d = (ScrDomException *)scr_domex_alloc();
  d->name = scr_str_retain(src->name);
  d->message = scr_str_retain(src->message);
  /* The legacy code re-derives from the name (spec: serialization carries
   * name + message; cause does not serialize). */
  d->dom_code = scr_domex_code_of(d->name);
  return (ScrError *)d;
}

/* ── atob/btoa — the WHATWG base64 globals (Node globals since v16) ───
 * They live HERE (not scr_string.c) because the argument is a dyn value:
 * WebIDL ToString runs over the dyn kind (Node's atob(null) decodes the
 * string "null"), and the string unit must stay linkable without the
 * dyn. atob is forgiving-base64 exactly — ASCII whitespace stripped, a
 * %4==0 input sheds up to two trailing '=', %4==1 refuses, leftover
 * bits discard — decoding to the latin1 code points as a UTF-8 string;
 * btoa refuses any code point over U+00FF. Malformed input throws the
 * catchable DOMException InvalidCharacterError with Node's exact
 * message. */

static int scr_b64_val(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

ScrStr *scr_atob(const ScrDyn *data) {
  ScrStr *s = scr_dyn_string_coerce(data);
  /* The WebIDL ToString ran the value's OWN toString, which can throw:
   * the empty-string dummy must not be decoded, or the argument's
   * exception is REPLACED by an InvalidCharacterError about a string the
   * program never produced. NULL is this function's throw shape and the
   * seeded call site checks it. */
  if (scr_exc_pending()) { scr_str_release(s); return NULL; }
  /* Strip ASCII whitespace (the forgiving step). */
  char *buf = malloc(s->len ? s->len : 1);
  if (!buf) scr_json_oom();
  size_t n = 0;
  for (size_t i = 0; i < s->len; i++) {
    unsigned char c = (unsigned char)s->data[i];
    if (c == 0x09 || c == 0x0a || c == 0x0c || c == 0x0d || c == 0x20) continue;
    buf[n++] = (char)c;
  }
  scr_str_release(s);
  /* A %4==0 input sheds one or two trailing '='. */
  if (n % 4 == 0 && n > 0) {
    if (buf[n - 1] == '=') n--;
    if (n > 0 && buf[n - 1] == '=') n--;
  }
  if (n % 4 == 1) goto invalid;
  /* Decode 6-bit groups; latin1 code points expand to UTF-8 (bytes over
   * 0x7F become two-byte sequences). */
  {
    size_t outBytes = (n / 4) * 3 + (n % 4 == 2 ? 1 : n % 4 == 3 ? 2 : 0);
    char *out = malloc(outBytes * 2 ? outBytes * 2 : 1);
    if (!out) scr_json_oom();
    size_t w = 0;
    unsigned acc = 0;
    int bits = 0;
    for (size_t i = 0; i < n; i++) {
      int v = scr_b64_val((unsigned char)buf[i]);
      if (v < 0) {
        free(out);
        goto invalid;
      }
      acc = (acc << 6) | (unsigned)v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        unsigned char b = (unsigned char)((acc >> bits) & 0xff);
        if (b < 0x80) {
          out[w++] = (char)b;
        } else {
          out[w++] = (char)(0xc0 | (b >> 6));
          out[w++] = (char)(0x80 | (b & 0x3f));
        }
      }
    }
    /* Leftover bits discard (forgiving-base64's final step). */
    free(buf);
    ScrStr *result = scr_str_new(out, w);
    free(out);
    return result;
  }
invalid:
  free(buf);
  scr_throw_domex("InvalidCharacterError",
                  "The string to be decoded is not correctly encoded.");
  return NULL;
}

ScrStr *scr_btoa(const ScrDyn *data) {
  static const char alphabet[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  ScrStr *s = scr_dyn_string_coerce(data);
  /* The coercion's own throw wins over any encoding complaint about the
   * empty-string dummy (scr_atob carries the same bail). */
  if (scr_exc_pending()) { scr_str_release(s); return NULL; }
  /* UTF-8 → code points, each must fit latin1 (one byte). The runtime's
   * strings are well-formed UTF-8, so only C2/C3 leads can stay in
   * range; every other lead byte names a code point over U+00FF. */
  char *bytes = malloc(s->len ? s->len : 1);
  if (!bytes) scr_json_oom();
  size_t n = 0;
  for (size_t i = 0; i < s->len;) {
    unsigned char c = (unsigned char)s->data[i];
    if (c < 0x80) {
      bytes[n++] = (char)c;
      i += 1;
    } else if ((c == 0xc2 || c == 0xc3) && i + 1 < s->len) {
      unsigned char c1 = (unsigned char)s->data[i + 1];
      bytes[n++] = (char)(((c & 0x1f) << 6) | (c1 & 0x3f));
      i += 2;
    } else {
      free(bytes);
      scr_str_release(s);
      scr_throw_domex("InvalidCharacterError", "Invalid character");
      return NULL;
    }
  }
  scr_str_release(s);
  {
    size_t cap = ((n + 2) / 3) * 4;
    char *out = malloc(cap ? cap : 1);
    if (!out) scr_json_oom();
    size_t w = 0;
    for (size_t i = 0; i < n; i += 3) {
      unsigned b0 = (unsigned char)bytes[i];
      unsigned b1 = i + 1 < n ? (unsigned char)bytes[i + 1] : 0;
      unsigned b2 = i + 2 < n ? (unsigned char)bytes[i + 2] : 0;
      unsigned triple = (b0 << 16) | (b1 << 8) | b2;
      out[w++] = alphabet[(triple >> 18) & 0x3f];
      out[w++] = alphabet[(triple >> 12) & 0x3f];
      out[w++] = i + 1 < n ? alphabet[(triple >> 6) & 0x3f] : '=';
      out[w++] = i + 2 < n ? alphabet[triple & 0x3f] : '=';
    }
    free(bytes);
    ScrStr *result = scr_str_new(out, w);
    free(out);
    return result;
  }
}

ScrStr *scr_b64_missing_arg(void) {
  static const char msg[] = "The \"input\" argument must be specified";
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1,
                           "ERR_MISSING_ARGS");
  return NULL;
}

/* ── own expando properties on error objects ──────────────────────────
 * `err.fatal = true`, `err.errno = 5`: Node errors are ordinary objects, and
 * programs hang their diagnostics off them. The bag is one dyn object in the
 * error's `props` slot (scr_runtime.h), created at the first write. It lives
 * HERE and not in scr_error.c so that unit stays linkable without the
 * checked-dynamic tree; the teardown reaches it through the hook below,
 * installed before any bag can exist (the DOMException cause precedent). */

static void scr_error_bag_install(void) { scr_error_install_props_drop(&scr_error_props_drop_impl); }

static void scr_error_props_drop_impl(void *obj) {
  ScrError *e = (ScrError *)obj;
  scr_dyn_release(e->props);
  e->props = NULL;
}

/* A bag about to be put on an Error by a writer that is not scr_error_prop_set (the symbol-keyed writes): the error unit
 * only releases `props` through this hook, so the bag leaks without it. */
void scr_error_bag_arm(void) { scr_error_install_props_drop(&scr_error_props_drop_impl); }

/* The bag's own enumerable key count (scr_error_mark_own's anchor): a tombstone or a non-enumerable property is not one. */
static size_t scr_error_props_count_impl(void *obj) {
  const ScrError *e = (const ScrError *)obj;
  return e->props != NULL && e->props->kind == SCR_DYN_OBJ ? scr_dyn_obj_enum_key_count(e->props) : 0;
}

/* A creation position that overflows ScrError's 16-bit slot: kept exactly, as a hidden number in the property table. */
static const char *const scr_error_spill_keys[3] = {"%at_name", "%at_code", "%at_msg"};
static void scr_error_spill_set_impl(void *obj, int which, size_t pos) {
  ScrError *e = (ScrError *)obj;
  if (e->props == NULL || e->props->kind != SCR_DYN_OBJ) return;
  ScrDyn *v = scr_dyn_new_num((double)pos);
  scr_dyn_obj_define_hidden_data(e->props, scr_error_spill_keys[which], strlen(scr_error_spill_keys[which]), v, true, true);
  scr_dyn_release(v);
}
static size_t scr_error_spill_get_impl(const void *obj, int which) {
  const ScrError *e = (const ScrError *)obj;
  if (e->props == NULL || e->props->kind != SCR_DYN_OBJ) return 0;
  ScrDyn *v = scr_dyn_obj_key_get(e->props, scr_error_spill_keys[which], strlen(scr_error_spill_keys[which]));
  size_t r = v != NULL && v->kind == SCR_DYN_NUM ? (size_t)v->v.num : 0;
  scr_dyn_release(v);
  return r;
}

/* A typed `e.name = ...` / `e.message = ...` on an error whose dyn copy exists: the copy is its own object (and the error's bag), so the
 * write is carried across. A property the copy gains here is created NOW, which is where a new key goes in insertion order. */
static void scr_error_props_sync_impl(void *obj, int which) {
  ScrError *e = (ScrError *)obj;
  ScrDyn *d = e->props;
  if (d == NULL || d->kind != SCR_DYN_OBJ || !scr_dyn_is_error_encoding(d)) return;
  if (which == 0) {
    if (scr_error_kind_of(e) == SCR_ERR_DOMEX) scr_err_hide(d, "name", 4, scr_dyn_new_str(e->name));
    else scr_dyn_obj_set(d, "name", 4, scr_dyn_new_str(e->name));
  } else if (which == 2) {
    if (e->msg_at == 0 && e->own_message && scr_dyn_obj_has_own_prop(d, "message", 7)) scr_err_hide(d, "message", 7, scr_dyn_new_str(e->message));
    else scr_dyn_obj_set(d, "message", 7, scr_dyn_new_str(e->message));
  }
}

/* An `err.code = "X"` the program assigned lands in the bag and wins over a stamped code (own data property); a non-string
 * value reads as no string. Installed beside the props drop, so a program without bags never reaches this unit. */
static bool scr_error_props_code_impl(ScrError *e, ScrStr **out) {
  if (e->props == NULL || e->props->kind != SCR_DYN_OBJ || !scr_dyn_obj_key_present(e->props, "code", 4)) return false;
  ScrDyn *v = scr_dyn_obj_key_get(e->props, "code", 4);
  *out = v != NULL && v->kind == SCR_DYN_STR ? scr_str_retain(v->v.str) : NULL;
  scr_dyn_release(v);
  return true;
}

void scr_error_prop_set(ScrError *e, ScrStr *key, ScrDyn *value) {
  scr_error_install_props_drop(&scr_error_props_drop_impl);
  /* `.stack` has a dedicated memo slot the stack readers already consult: a
   * string stored there is what `e.stack` answers afterwards. */
  if (key->len == 5 && memcmp(key->data, "stack", 5) == 0 && value->kind == SCR_DYN_STR) {
    ScrStr *s = scr_dyn_string_coerce(value);
    scr_str_release(e->stack);
    e->stack = s;
    return;
  }
  /* A compiled subclass's constructor starts the slot at the dyn UNDEFINED
   * (every DYN field does), so "no bag yet" is NULL or a non-object. */
  if (e->props == NULL || e->props->kind != SCR_DYN_OBJ) {
    scr_dyn_release(e->props);
    e->props = scr_dyn_new_obj();
  }
  /* The full [[Set]] (not a bare insert): an own NON-ENUMERABLE `cause` the
   * constructor option stored keeps its attributes when it is assigned. */
  scr_dyn_key_set(e->props, key, value);
}

/* AggregateError's own `errors` (Node: own, NON-ENUMERABLE, writable and
 * configurable, like `cause`). `arr` is owned (+1, given up here). */
void scr_error_set_errors(ScrError *e, ScrDyn *arr) {
  scr_error_install_props_drop(&scr_error_props_drop_impl);
  if (e->props == NULL || e->props->kind != SCR_DYN_OBJ) {
    scr_dyn_release(e->props);
    e->props = scr_dyn_new_obj();
  }
  scr_dyn_obj_define_hidden_data(e->props, "errors", 6, arr, true, true); /* borrows */
  scr_dyn_release(arr); /* the caller's +1 */
}

void scr_error_set_cause(ScrError *e, ScrDyn *value) {
  scr_error_install_props_drop(&scr_error_props_drop_impl);
  if (e->props == NULL || e->props->kind != SCR_DYN_OBJ) {
    scr_dyn_release(e->props);
    e->props = scr_dyn_new_obj();
  }
  scr_dyn_obj_define_hidden_data(e->props, "cause", 5, value, true, true);
}

/* ES2022 InstallErrorCause(O, options) for an options value known only at
 * run time (both args borrowed). Node: nothing unless options is an Object
 * (a function counts; null does not), and then only when HasProperty(options,
 * "cause") -- own OR inherited, `cause: undefined` included. The cause is
 * READ once ([[Get]]: a getter runs here) and installed as the own
 * non-enumerable, writable, configurable data property. A getter that threw
 * leaves its exception pending (NULL from key_get): nothing is installed and
 * the construction unwinds with it. */
/* The install for an options value whose STATIC type REQUIRES a `cause` member
 * (`{ cause: undefined }`, `{ cause: Error }`): the member is present, so the
 * cause is installed unconditionally with the value Get reads. The checked-
 * dynamic box can drop an undefined-valued member, so presence cannot be asked
 * of it; the static type already decided it. A non-object box takes the
 * general path. */
void scr_error_install_required_cause(ScrError *e, ScrDyn *options) {
  if (options == NULL || options->kind != SCR_DYN_OBJ) {
    scr_error_install_options(e, options);
    return;
  }
  ScrDyn *c = scr_dyn_obj_key_get(options, "cause", 5); /* +1: undefined when absent; NULL with a pending throw */
  if (c == NULL) return;
  scr_error_set_cause(e, c); /* borrows, see above */
  scr_dyn_release(c);
}

void scr_error_install_options(ScrError *e, ScrDyn *options) {
  if (options == NULL || options->kind == SCR_DYN_NULL) return;
  if (!scr_dyn_typeof_is_object(options) &&
      strcmp(scr_dyn_typeof_native(options), "function") != 0) return;
  /* A function keeps its own properties in the closure's table, which the
   * object walk does not read: presence and [[Get]] go through the FUNC
   * accessors (the same pair the keyed read uses). */
  if (options->kind == SCR_DYN_ARR) {
    /* An array's named properties live in its extras object (the same
     * table `"k" in arr` and arr.k read). */
    ScrDyn *ax = scr_dyn_arr_extras(options);
    if (ax == NULL || !scr_dyn_obj_key_present(ax, "cause", 5)) return;
    ScrDyn *ac = scr_dyn_obj_key_get(ax, "cause", 5); /* +1, NULL on a pending throw */
    if (ac == NULL) return;
    scr_error_set_cause(e, ac); /* borrows, see above */
    scr_dyn_release(ac);
    return;
  }
  if (options->kind == SCR_DYN_FUNC) {
    if (!scr_dyn_fn_has(options, "cause", 5)) return;
    ScrDyn *fc = scr_dyn_fn_get(options, "cause", 5); /* +1, NULL on a pending throw */
    if (fc == NULL) return;
    scr_error_set_cause(e, fc); /* borrows, see above */
    scr_dyn_release(fc);
    return;
  }
  if (!scr_dyn_obj_key_present(options, "cause", 5)) return;
  ScrDyn *c = scr_dyn_obj_key_get(options, "cause", 5); /* +1, NULL on a pending throw */
  if (c == NULL) return;
  scr_error_set_cause(e, c); /* borrows, see above */
  scr_dyn_release(c);
}

ScrDyn *scr_error_prop_get(ScrError *e, ScrStr *key) {
  if (e->props != NULL && e->props->kind == SCR_DYN_OBJ) {
    /* own data, hidden data (the constructor's `cause`) and accessors */
    if (scr_dyn_obj_key_present(e->props, key->data, key->len)) {
      ScrDyn *m = scr_dyn_obj_key_get(e->props, key->data, key->len); /* +1, or NULL when a getter threw */
      return m != NULL ? m : scr_dyn_retain(scr_dyn_undefined());
    }
  }
  if (key->len == 4 && memcmp(key->data, "code", 4) == 0 && e->code != NULL) {
    return scr_dyn_new_str(e->code);
  }
  if (key->len == 5 && memcmp(key->data, "stack", 5) == 0) {
    ScrStr *s = scr_error_stack(e);
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  return scr_dyn_undefined();
}

/* `Buffer.from(x)` over a checked-dynamic operand (ws's toBuffer on an untyped
 * value): a string encodes as UTF-8, a Buffer / Uint8Array / ArrayBuffer is
 * copied, an array of numbers packs each element through ToUint8 (non-numbers
 * contribute 0, as Node's array-like path does for NaN); any other kind throws
 * Node's ERR_INVALID_ARG_TYPE. +1 u8 bytes, flavor left to the caller. */
/* crypto Hash/Hmac `update(data)` over a checked-dynamic value: Node accepts a
 * string (hashed as UTF-8) or a Buffer/TypedArray/DataView (its bytes) and
 * throws ERR_INVALID_ARG_TYPE for everything else, an ArrayBuffer and an
 * array of numbers included. +1 u8 bytes, or NULL with the exception pending. */
ScrBytes *scr_crypto_input_bytes(const ScrDyn *v) {
  switch (v->kind) {
    case SCR_DYN_STR: {
      ScrStr *enc = scr_str_new("utf8", 4);
      ScrBytes *b = scr_bytes_from_str(v->v.str, enc);
      scr_str_release(enc);
      return b;
    }
    case SCR_DYN_BYTES: {
      const ScrBytes *src = v->v.bytes;
      size_t n = src->len * scr_bytes_elem_size(src->elem);
      ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)n);
      if (n > 0) memcpy(b->data, src->data, n);
      return b;
    }
    default:
      scr_dyn_arg_type_fail("data",
                            "of type string or an instance of Buffer, TypedArray, or DataView",
                            v);
      return NULL;
  }
}

/* Hash update(data, encoding): the encoding leg the Buffer names do not
 * share. MEASURED on Node v24.15.0 (lab/node/enc*.js): the name folds case
 * over the Buffer aliases; a name Node does not know, an empty one, and
 * undefined/null all mean utf8 with NO throw ('bogus', 'utf-16be',
 * 'constructor' hash the UTF-8 bytes). 'hex' validates the UTF-16 length
 * BEFORE decoding and throws ERR_INVALID_ARG_VALUE when it is odd. A view
 * (Buffer, typed array) ignores the encoding entirely. */
static const char *scr_hash_enc_canon(const ScrStr *enc) {
  static const struct { const char *from; const char *to; } map[] = {
    {"utf8", "utf8"}, {"utf-8", "utf8"}, {"hex", "hex"}, {"base64", "base64"},
    {"base64url", "base64url"}, {"latin1", "latin1"}, {"binary", "latin1"},
    {"ascii", "ascii"}, {"utf16le", "utf16le"}, {"utf-16le", "utf16le"},
    {"ucs2", "utf16le"}, {"ucs-2", "utf16le"},
  };
  for (size_t i = 0; i < sizeof map / sizeof map[0]; i++) {
    size_t n = strlen(map[i].from);
    if (enc->len != n) continue;
    int same = 1;
    for (size_t k = 0; k < n && same; k++) {
      unsigned char c = (unsigned char)enc->data[k];
      if (c >= 'A' && c <= 'Z') c = (unsigned char)(c + 32);
      if (c != (unsigned char)map[i].from[k]) same = 0;
    }
    if (same) return map[i].to;
  }
  return "utf8";
}

/* UTF-16 code units of a UTF-8 string: every code point is one unit, and a
 * four-byte lead (astral) is two. Node's length check reads this count. */
static size_t scr_hash_utf16_len(const ScrStr *s) {
  size_t units = 0;
  for (size_t i = 0; i < s->len; i++) {
    unsigned char b = (unsigned char)s->data[i];
    if ((b & 0xC0) != 0x80) units += (b >= 0xF0) ? 2 : 1;
  }
  return units;
}

/* A string's hash input under update(str, enc). +1 u8 bytes, or NULL with
 * ERR_INVALID_ARG_VALUE pending (odd 'hex' length). Args are borrowed. */
ScrBytes *scr_crypto_update_str_enc(const ScrStr *data, const ScrStr *enc) {
  const char *canon = scr_hash_enc_canon(enc);
  if (strcmp(canon, "hex") == 0) {
    size_t units = scr_hash_utf16_len(data);
    if (units % 2 != 0) {
      char msg[192];
      int len = snprintf(msg, sizeof msg,
                         "The argument 'encoding' is invalid for data of length %zu. Received '%.*s'",
                         units, (int)(enc->len < 64 ? enc->len : 64), enc->data);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)(len < 0 ? 0 : len), "ERR_INVALID_ARG_VALUE");
      return NULL;
    }
  }
  ScrStr *c = scr_str_new(canon, strlen(canon));
  ScrBytes *b = scr_bytes_from_str(data, c);
  scr_str_release(c);
  return b;
}

/* update(data, enc) over a checked-dynamic data value: a string takes the
 * encoding (scr_crypto_update_str_enc: unknown names mean utf8, odd 'hex'
 * throws); a view ignores it; anything else is scr_crypto_input_bytes'
 * ERR_INVALID_ARG_TYPE. +1 u8 bytes, or NULL with the exception pending. */
ScrBytes *scr_crypto_input_bytes_enc(const ScrDyn *v, const ScrStr *enc) {
  if (v->kind == SCR_DYN_STR) return scr_crypto_update_str_enc(v->v.str, enc);
  return scr_crypto_input_bytes(v);
}

/* TextDecoder.prototype.decode(x) over a checked-dynamic x. Node's decode: undefined is "" (and a
 * missing argument), a view or an ArrayBuffer decodes its bytes, anything else throws the one message
 * Node's decoder gives for every other value (its validator names the argument "list"). +1 string, or NULL
 * with the exception pending. */
ScrStr *scr_text_decode_dyn(const ScrDyn *v) {
  if (v->kind == SCR_DYN_UNDEF) return scr_str_new("", 0);
  if ((v->kind == SCR_DYN_BYTES || v->kind == SCR_DYN_ARRBUF) && v->v.bytes != NULL) {
    return scr_text_decode(v->v.bytes);
  }
  const char *m = "The \"list\" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.";
  scr_throw_error_msg_code(SCR_ERR_TYPE, m, strlen(m), "ERR_INVALID_ARG_TYPE");
  return NULL;
}

/* The same decode over a checked-dynamic input, on a flagged decoder (the receiver's flags). */
ScrStr *scr_text_decode_opt_dyn(const ScrStr *codec, const ScrDyn *v) {
  if (v->kind == SCR_DYN_UNDEF) return scr_str_new("", 0);
  if ((v->kind == SCR_DYN_BYTES || v->kind == SCR_DYN_ARRBUF) && v->v.bytes != NULL) {
    return scr_tc_decode_bytes(codec, v->v.bytes);
  }
  const char *m = "The \"list\" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.";
  scr_throw_error_msg_code(SCR_ERR_TYPE, m, strlen(m), "ERR_INVALID_ARG_TYPE");
  return NULL;
}

/* TextEncoder.prototype.encodeInto(src, dest) over a checked-dynamic dest: a Uint8Array (or Buffer) is the
 * destination's shared payload, +1; anything else throws Node's ERR_INVALID_ARG_TYPE naming "dest". */
ScrBytes *scr_text_dest_dyn(const ScrDyn *v) {
  if (v->kind == SCR_DYN_BYTES && v->v.bytes->elem == SCR_BYTES_U8 && v->v.bytes->flavor != SCR_BF_DATAVIEW) {
    return scr_bytes_retain(v->v.bytes);
  }
  scr_dyn_arg_type_fail("dest", "an instance of Uint8Array", v);
  return NULL;
}

/* A checked-dynamic Buffer/Uint8Array argument (`buf.copy(target)`): the same
 * shared payload, +1. Anything else throws ERR_INVALID_ARG_TYPE naming `name`. */
ScrBytes *scr_bytes_arg_chk(const ScrDyn *v, const ScrStr *name) {
  if (v->kind == SCR_DYN_BYTES && v->v.bytes->elem == SCR_BYTES_U8) {
    return scr_bytes_retain(v->v.bytes);
  }
  scr_dyn_arg_type_fail(name->data, "an instance of Buffer or Uint8Array", v);
  return NULL;
}

/* An untyped encoding argument's canonical name (the runtime sees only
 * canonical spellings). Undefined means utf8 (Buffer.from's and toString's
 * default); an unknown name or a non-string throws Node's catchable
 * ERR_UNKNOWN_ENCODING. NULL with the exception pending. */
static const char *scr_enc_canon_dyn(const ScrDyn *enc, bool lenient) {
  if (enc == NULL || enc->kind == SCR_DYN_UNDEF) return "utf8";
  /* Buffer.from(value, encoding): anything but a non-empty string means
   * utf8 (Node's `typeof encoding !== 'string' || encoding.length === 0`). */
  if (lenient && (enc->kind != SCR_DYN_STR || enc->v.str->len == 0)) return "utf8";
  if (enc->kind == SCR_DYN_STR) {
    const ScrStr *s = enc->v.str;
    char low[16];
    if (s->len == 4 && memcmp(s->data, "utf8", 4) == 0) return "utf8"; /* the spelling every driver passes per field */
    if (s->len > 0 && s->len < sizeof low) {
      for (size_t i = 0; i < s->len; i++) {
        char c = s->data[i];
        low[i] = c >= 'A' && c <= 'Z' ? (char)(c + 32) : c;
      }
      low[s->len] = 0;
      static const char *const table[][2] = {
          {"utf8", "utf8"},         {"utf-8", "utf8"},       {"hex", "hex"},          {"base64", "base64"},
          {"base64url", "base64url"}, {"latin1", "latin1"},  {"binary", "latin1"},    {"ascii", "ascii"},
          {"utf16le", "utf16le"},   {"utf-16le", "utf16le"}, {"ucs2", "utf16le"},     {"ucs-2", "utf16le"},
      };
      for (size_t i = 0; i < sizeof table / sizeof table[0]; i++) {
        if (strcmp(low, table[i][0]) == 0) return table[i][1];
      }
    }
  }
  ScrStr *shown = scr_dyn_string_coerce(enc);
  char msg[160];
  int n = snprintf(msg, sizeof msg, "Unknown encoding: %.*s", (int)(shown->len < 64 ? shown->len : 64), shown->data);
  scr_str_release(shown);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_UNKNOWN_ENCODING");
  return NULL;
}

ScrStr *scr_dyn_to_string_range_dyn(const ScrDyn *d, const ScrDyn *enc, ScrDyn *start, ScrDyn *end,
                                    const ScrStr *what) {
  const char *canon = "utf8";
  if (d->kind == SCR_DYN_BYTES && d->buffer) {
    canon = scr_enc_canon_dyn(enc, false);
    if (canon == NULL) return scr_str_new("", 0);
  }
  ScrStr *e = scr_str_new(canon, strlen(canon));
  ScrStr *r = scr_dyn_to_string_range(d, e, start, end, what);
  scr_str_release(e);
  return r;
}

/* The public face of the encoding canonicalizer for the gated Buffer-value unit (scr_dyn_ext.c). */
const char *scr_enc_canon_dyn_pub(const ScrDyn *enc, bool lenient) {
  return scr_enc_canon_dyn(enc, lenient);
}

/* VIEW GRANT: see scr_runtime.h. */
typedef struct ScrRecSrcEnt {
  void *src;
  const ScrRecSrcMap *map;
  void *rec;
  int state; /* 0 empty, 1 live, 2 deleted */
  int dyn_held; /* check mode: this entry holds an extra reference on its dynamic object */
} ScrRecSrcEnt;
static ScrRecSrcEnt *recsrc_tab = NULL;
static size_t recsrc_cap = 0, recsrc_used = 0;
static size_t recsrc_hash(const void *src, const ScrRecSrcMap *map, size_t cap) {
  uintptr_t x = (uintptr_t)src * 0x9E3779B97F4A7C15ull ^ (uintptr_t)map * 0xC2B2AE3D27D4EB4Full;
  return (size_t)((x >> 17) ^ x) & (cap - 1);
}
void *scr_recsrc_find(void *src, const ScrRecSrcMap *map) {
  if (recsrc_cap == 0) return NULL;
  for (size_t i = recsrc_hash(src, map, recsrc_cap), n = 0; n < recsrc_cap; i = (i + 1) & (recsrc_cap - 1), n++) {
    ScrRecSrcEnt *e = &recsrc_tab[i];
    if (e->state == 0) return NULL;
    if (e->state == 1 && e->src == src && e->map == map) return e->rec;
  }
  return NULL;
}
static void recsrc_grow(void) {
  /* Sized by what is live: views come and go with every read of a stored record, and doubling on tombstones alone would
   * make the table grow with the number of views ever built. */
  size_t live = 0;
  for (size_t i = 0; i < recsrc_cap; i++) if (recsrc_tab[i].state == 1) live++;
  size_t ncap = recsrc_cap == 0 ? 64 : (live * 4 >= recsrc_cap ? recsrc_cap * 2 : recsrc_cap);
  ScrRecSrcEnt *nt = (ScrRecSrcEnt *)calloc(ncap, sizeof *nt);
  if (nt == NULL) scr_json_oom();
  for (size_t i = 0; i < recsrc_cap; i++) {
    if (recsrc_tab[i].state != 1) continue;
    size_t j = recsrc_hash(recsrc_tab[i].src, recsrc_tab[i].map, ncap);
    while (nt[j].state != 0) j = (j + 1) & (ncap - 1);
    nt[j] = recsrc_tab[i];
  }
  free(recsrc_tab);
  recsrc_tab = nt;
  recsrc_cap = ncap;
  recsrc_used = 0;
  for (size_t i = 0; i < ncap; i++) if (nt[i].state == 1) recsrc_used++;
}
void scr_recsrc_register(void *rec, void *src, const ScrRecSrcMap *map) {
  if ((recsrc_used + 1) * 2 > recsrc_cap) recsrc_grow();
  size_t i = recsrc_hash(src, map, recsrc_cap);
  while (recsrc_tab[i].state == 1) i = (i + 1) & (recsrc_cap - 1);
  if (recsrc_tab[i].state == 0) recsrc_used++;
  recsrc_tab[i].src = src;
  recsrc_tab[i].map = map;
  recsrc_tab[i].rec = rec;
  recsrc_tab[i].dyn_held = 0;
  recsrc_tab[i].state = 1;
}
static void recsrc_unregister(void *src, const ScrRecSrcMap *map) {
  if (recsrc_cap == 0) return;
  for (size_t i = recsrc_hash(src, map, recsrc_cap), n = 0; n < recsrc_cap; i = (i + 1) & (recsrc_cap - 1), n++) {
    ScrRecSrcEnt *e = &recsrc_tab[i];
    if (e->state == 0) return;
    if (e->state == 1 && e->src == src && e->map == map) {
      e->state = 2;
      return;
    }
  }
}
static void *scr_recsrc_h_retain(void *h) {
  ((ScrRecSrc *)h)->rc++;
  scr_cyc_mark_live(h);
  return h;
}
static void scr_recsrc_trace(void *o, ScrTraceVisit visit, void *ctx) {
  const ScrRecSrc *r = (const ScrRecSrc *)o;
  r->map->edges(r, visit, ctx);
}
static void scr_recsrc_gcfree(void *o) {
  ScrRecSrc *r = (ScrRecSrc *)o;
  recsrc_unregister(r->src, r->map);
  r->map->gcdrop(r);
  free(r->seen);
  scr_cyc_free(r);
}
static bool scr_recsrc_h_cyc(void *h) {
  (void)h;
  return true;
}
static void scr_recsrc_h_release(void *h) {
  ScrRecSrc *r = (ScrRecSrc *)h;
  if (--r->rc != 0) {
    scr_cyc_on_release(r);
    return;
  }
  scr_cyc_on_dead(r);
  recsrc_unregister(r->src, r->map);
  if (r->seen != NULL) {
    r->map->drop(r->seen);
    free(r->seen);
  }
  r->map->release(r->src);
  scr_cyc_free(r);
}
static const ScrDynHandleOps scr_recsrc_ops = {
    .cls = "Object",
    .retain = scr_recsrc_h_retain,
    .release = scr_recsrc_h_release,
    .cyc = scr_recsrc_h_cyc,
};
ScrDyn *scr_recsrc_box(void *src, const ScrRecSrcMap *map) {
  if (scr_dynh_ops[SCR_DYNH_RECSRC] == NULL) scr_dyn_handle_install(SCR_DYNH_RECSRC, &scr_recsrc_ops);
  ScrRecSrc *h = (ScrRecSrc *)scr_cyc_alloc(sizeof *h, &scr_recsrc_trace, &scr_recsrc_gcfree);
  h->rc = 1;
  h->src = map->retain(src);
  h->map = map;
  h->seen = NULL;
  if (map->refresh != NULL && (h->seen = (void **)calloc(map->n, sizeof *h->seen)) == NULL) scr_json_oom();
  ScrDyn *d = scr_dyn_new_handle(h, SCR_DYNH_RECSRC); /* retains h */
  h->rc--; /* the handle holds it now */
  return d;
}
bool scr_recsrc_is(const ScrDyn *slot) {
  return slot != NULL && slot->kind == SCR_DYN_HANDLE && slot->v.handle.tag == SCR_DYNH_RECSRC;
}
const ScrRecSrc *scr_recsrc_of(const ScrDyn *slot) {
  return scr_recsrc_is(slot) ? (const ScrRecSrc *)slot->v.handle.ptr : NULL;
}
/* The source struct a view slot boxes under `map` (borrowed); NULL for any other slot. */
void *scr_recsrc_src(const ScrDyn *slot, const ScrRecSrcMap *map) {
  const ScrRecSrc *r = scr_recsrc_of(slot);
  return r != NULL && r->map == map ? r->src : NULL;
}
void *scr_recsrc_slot(const ScrDyn *slot, size_t idx) {
  const ScrRecSrc *r = scr_recsrc_of(slot);
  return (char *)r->src + r->map->off[idx];
}
/* A field the SOURCE struct does not hold (a class METHOD of a class-sourced view: the map's offset is negative) lives in the view record's own slot, which the caller names. */
void *scr_recsrc_slot_or(const ScrDyn *slot, size_t idx, void *own) {
  return scr_recsrc_slot_or_i(slot, idx, own);
}
/* The own-key question of target field `idx` answered from the SOURCE struct (see recordSrcPresent in ir/nodes.ts): the source's own-key mask when it has one armed and the field owns a bit, else the field's undefined-arm tag
 * test (`utag` < 0: no such arm, always present). A field the source does not hold (offset < 0, a class method) is present. Reads the source in place, never builds a dynamic copy. */
bool scr_recsrc_present(const ScrDyn *slot, size_t idx, int utag, bool or_slot) {
  const ScrRecSrc *r = scr_recsrc_of(slot);
  long long off = r->map->off[idx];
  bool arm = true;
  if (off < 0) return true;
  if (utag >= 0) {
    const ScrUnion *u = *(ScrUnion *const *)((const char *)r->src + off);
    arm = u->tag != (uint32_t)utag;
  }
  if (r->map->own_off >= 0 && r->map->own_bit[idx]) {
    const unsigned char *m = (const unsigned char *)r->src + r->map->own_off;
    if (m[0]) return ((m[r->map->own_byte[idx]] & r->map->own_bit[idx]) != 0) || (or_slot && utag >= 0 && arm);
  }
  return arm;
}
void scr_recsrc_unown(const ScrDyn *slot, size_t idx) {
  const ScrRecSrc *r = scr_recsrc_of(slot);
  if (r->map->own_off >= 0 && r->map->own_bit[idx]) ((unsigned char *)r->src + r->map->own_off)[r->map->own_byte[idx]] &= (unsigned char)~r->map->own_bit[idx];
}
void scr_recsrc_own(const ScrDyn *slot, size_t idx) {
  const ScrRecSrc *r = scr_recsrc_of(slot);
  if (r->map->own_off >= 0 && r->map->own_bit[idx]) ((unsigned char *)r->src + r->map->own_off)[r->map->own_byte[idx]] |= r->map->own_bit[idx];
}
/* A struct view over a source with a member that has no dynamic form (a platform object): the surfaces that need a dynamic copy
 * of the record (enumeration, JSON, inspect, crossing into untyped code) have none to give. Loud, never silent. */
static ScrDyn *scr_rec_view_unboxable(void) {
  static const char msg[] = "this record has a member with no dynamic form, so it cannot be enumerated, serialised or handed to untyped code through another type's view yet";
  scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
  return scr_dyn_undefined();
}
ScrDyn *scr_rec_view_get(ScrDyn *slot) {
  if (slot == NULL) return scr_dyn_undefined();
  const ScrRecSrc *r = scr_recsrc_of(slot);
  if (r != NULL) {
    if (r->map->snapshot == NULL) return scr_rec_view_unboxable();
    return r->map->snapshot(r->src);
  }
  return scr_dyn_retain(slot);
}
ScrDyn *scr_rec_view_cross(ScrDyn *slot) {
  const ScrRecSrc *r = scr_recsrc_of(slot);
  if (r != NULL) {
    if (r->map->cross == NULL) return scr_rec_view_unboxable();
    return r->map->cross(r->src);
  }
  return scr_rec_view_get(slot);
}
void scr_rec_view_promote(ScrDyn **slot, ScrDyn *obj) {
  ScrDyn *old = *slot;
  *slot = scr_dyn_retain(obj);
  if (old != NULL) scr_dyn_release(old);
}

/* VIEW GRANT, union-element live arrays: the converters ride the origin entry of the copy (every union array
 * shares one element retain function, so the array cannot name its own). */
const ScrDynElemOps *scr_dyn_origin_elem_ops(const ScrDyn *d) {
  if (d == NULL || !d->static_copy || dyn_origin_cap == 0) return NULL;
  ScrDynOriginEnt *e = &dyn_origin_tab[dyn_origin_slot(d)];
  return e->d == d ? (const ScrDynElemOps *)dyn_origin_ent_ops(e) : NULL;
}

ScrDyn *scr_dyn_origin_mark_elem_own(ScrDyn *d, void *obj, const char *tkey, void *(*retain)(void *),
                                     void (*release)(void *), const ScrDynElemOps *ops) {
  if (dyn_origin_sole_array(d, obj, release)) return d;
  return scr_dyn_origin_mark_elem(d, obj, tkey, retain, release, ops);
}

ScrDyn *scr_dyn_origin_mark_elem(ScrDyn *d, void *obj, const char *tkey, void *(*retain)(void *),
                                 void (*release)(void *), const ScrDynElemOps *ops) {
  ScrDyn *r = scr_dyn_origin_mark(d, obj, tkey, retain, release);
  if (ops != NULL && r != NULL && r->static_copy && dyn_origin_cap != 0) {
    ScrDynOriginEnt *e = &dyn_origin_tab[dyn_origin_slot(r)];
    if (e->d == r) e->elemops = (const void *)((uintptr_t)ops | ((uintptr_t)e->elemops & SCR_ORIGIN_TRACED));
  }
  return r;
}
/* DYN VIEW IDENTITY: one typed record per (dynamic object, shape). A record that is a view of a dynamic object (the checked cast of an
 * object into a view-granted shape) is the same JavaScript object however many times it is read off, so `===`, Map and Set keys, WeakMap
 * keys and indexOf, which compare record pointers, must see ONE pointer. The table is the struct-view table above (the key is the shape's
 * release function, never a ScrRecSrcMap): it does not own the records, a record leaves it when it dies (scr_dynview_unreg, from the
 * shape's release and cycle teardown; the dyn pointer is only a key there, never dereferenced). canon takes the freshly built record
 * `rec` (+1): the first one of its (view, shape) is registered and answered; a later one has its fresh contents exchanged into the
 * registered record (the sync of its snapshot, as scr_rec_swap_body does for a read) and is released, and the registered record is
 * answered (+1). */
/* CHECK MODE (SCR_DYNVIEW_CHECK=1, test only): the registry is verified instead of trusted. Each registered entry holds one extra reference
 * on its dynamic object, so the object's address cannot be reused while the entry stands (a stale entry can never be hit by another node's
 * lookup); a hit must name a record whose view slot is the looked-up object; and at exit every record has died, so an entry still standing
 * names a record that died without scr_dynview_unreg (a missed release hook): that aborts with a message. */
static int dynview_check = -1;
static size_t dynview_live = 0;
#ifndef SCR_LIB
static void dynview_exit_check(void) {
  size_t left = 0;
  for (size_t i = 0; i < recsrc_cap; i++) {
    ScrRecSrcEnt *e = &recsrc_tab[i];
    if (e->state == 1 && e->dyn_held) left++;
  }
  if (left != 0) {
    fprintf(stderr, "scr_dynview: %zu registry entr%s outlived the record%s (a release hook missed)\n", left, left == 1 ? "y" : "ies", left == 1 ? "" : "s");
    fflush(stderr);
    _Exit(70);
  }
}
#endif
void *scr_dynview_canon(void *rec, const void *view, const void *key, size_t size, size_t view_off, void *(*retain)(void *), void (*release)(void *)) {
  if (rec == NULL || view == NULL) return rec;
  if (__builtin_expect(dynview_check < 0, 0)) {
    const char *e = getenv("SCR_DYNVIEW_CHECK");
    dynview_check = (e != NULL && e[0] == '1') ? 1 : 0;
#ifndef SCR_LIB
    /* Test-only exit verification; a library build has no process exit to hook (its reset hook runs with live records), so only the per-hit checks apply there. */
    if (dynview_check) atexit(dynview_exit_check);
#endif
  }
  void *f = scr_recsrc_find((void *)view, (const ScrRecSrcMap *)key);
  if (f == NULL) {
    scr_recsrc_register(rec, (void *)view, (const ScrRecSrcMap *)key);
    if (dynview_check) {
      scr_dyn_retain((ScrDyn *)view);
      for (size_t i = recsrc_hash(view, (const ScrRecSrcMap *)key, recsrc_cap), n = 0; n < recsrc_cap; i = (i + 1) & (recsrc_cap - 1), n++) {
        ScrRecSrcEnt *e = &recsrc_tab[i];
        if (e->state == 1 && e->src == view && e->map == (const ScrRecSrcMap *)key) { e->dyn_held = 1; break; }
      }
      dynview_live++;
    }
    return rec;
  }
  if (dynview_check && *(void *const *)((const unsigned char *)f + view_off) != view) {
    fprintf(stderr, "scr_dynview: a registry hit names a record whose view is another object (stale entry)\n");
    fflush(stderr);
    _Exit(70);
  }
  if (f != rec) {
    scr_rec_swap_body(f, rec, size);
    release(rec);
  }
  return retain(f);
}
void scr_dynview_unreg(void *rec, const void *view, const void *key) {
  if (recsrc_cap == 0 || view == NULL) return;
  for (size_t i = recsrc_hash(view, (const ScrRecSrcMap *)key, recsrc_cap), n = 0; n < recsrc_cap; i = (i + 1) & (recsrc_cap - 1), n++) {
    ScrRecSrcEnt *e = &recsrc_tab[i];
    if (e->state == 0) return;
    if (e->state == 1 && e->src == view && e->map == (const ScrRecSrcMap *)key) {
      if (e->rec == rec) {
        e->state = 2;
        if (e->dyn_held) { e->dyn_held = 0; dynview_live--; scr_dyn_release((ScrDyn *)view); }
      }
      return;
    }
  }
}
void scr_rec_swap_body(void *a, void *b, size_t size) {
  unsigned char *x = (unsigned char *)a + sizeof(size_t), *y = (unsigned char *)b + sizeof(size_t);
  for (size_t i = 0; i + sizeof(size_t) < size; i++) { unsigned char t = x[i]; x[i] = y[i]; y[i] = t; }
}
