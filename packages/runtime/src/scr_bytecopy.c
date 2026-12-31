/* A LOOP THAT COPIES THE BYTES OF AN EARLIER WRITER CALL (ir/byte-copy.ts). Compiled only for a program with such a site.
 *
 * The site keeps a window in one dyn array local: [0] the state (bytes), then per way the writer and the value of a recorded turn. A turn whose
 * writer (code and captured values), value and length equal a recorded one appends the recorded bytes and advances the position; any other turn
 * makes the call. The compiler's summary of the accepted writers is what makes the bytes a function of that key and nothing else. The window
 * holds its own copy of the bytes, so nothing the program does to the buffer can change what is copied. */
#include "scr_runtime.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define BC_WAYS 8u
#define BC_MAX 64u   /* bytes of one turn; a longer one is never recorded */
#define BC_SCALARS 2u /* number and boolean captures of one writer */
#define BC_GIVE_UP 16u /* misses in a row after which this activation stops looking */

typedef struct {
  const void *fn;
  uint64_t vbits, lbits;
  uint64_t cbits[BC_SCALARS]; /* the number and boolean captures as they were at the turn: their slots are cells */
  uint32_t n;
  uint8_t vkind, lkind;
  uint8_t bytes[BC_MAX];
} BcWay;

typedef struct {
  BcWay way[BC_WAYS];
  BcWay key; /* the turn in flight */
  const ScrBytes *dest;
  size_t at;
  uint32_t next, run, pending;
  int32_t audit_way; /* audit: the way this turn hit, -1 none */
  /* for the turn copy: the turn ran a call nothing vouches for; the turn was answered by a recorded value */
  uint8_t dirty, vhit;
} BcState;

static const ScrBcFn *bc_fns;
static size_t bc_nfns;
/* 3: copy without moving the reuse epoch, the control of that move. 0 copy, 1 audit: a hit still makes the call and the two byte runs are compared, 2 the same with one wrong byte planted */
static int bc_mode;
static unsigned long long bc_n_try, bc_n_hit, bc_n_keep, bc_n_off, bc_n_compared, bc_n_short;
static const char *bc_stats_to;
/* why a turn that was looked at could not be a key, or was not recorded */
enum { BC_NOT_FN, BC_ADAPTER, BC_PROPS, BC_UNKNOWN, BC_OPERAND, BC_LIMITED, BC_CAPTURE, BC_OWN, BC_DEST, BC_THREW, BC_LONG, BC_REASONS };
static const char *const bc_reason[BC_REASONS] = {"notfn", "adapter", "props", "unknown", "operand", "limited", "capture", "own", "dest", "moved", "long"};
static unsigned long long bc_no[BC_REASONS];

/* the first bodies no summary covers, as offsets from scr_bc_set_table, for a counted build to name */
#define BC_UNK 16
static const void *bc_unk[BC_UNK];
static unsigned long long bc_unk_n[BC_UNK];

static unsigned long long tc_n_turn, tc_n_hit, tc_n_keep, tc_n_flush, tc_n_off, tc_n_compared, tc_n_vhit;
/* why a turn was not looked up or not recorded, for a counted build */
enum { TC_ARRAY, TC_DEST, TC_ELEM, TC_ROOM, TC_DIRTY, TC_SHAPE, TC_MOVED, TC_REASONS };
static const char *const tc_reason[TC_REASONS] = {"array", "dest", "elem", "room", "writer", "shape", "moved"};
static unsigned long long tc_no[TC_REASONS];

static void bc_unknown(const void *fn) {
  for (int i = 0; i < BC_UNK; i++) {
    if (bc_unk[i] == NULL) bc_unk[i] = fn;
    if (bc_unk[i] == fn) {
      bc_unk_n[i]++;
      return;
    }
  }
}

static void bc_stats(void) {
  /* a path holds a separator of either kind: a Windows one may have no '/' at all */
  FILE *o = strpbrk(bc_stats_to, "/\\") == NULL ? stderr : fopen(bc_stats_to, "a");
  if (o == NULL) return;
  fprintf(o, "scriptc bytecopy: try=%llu hit=%llu keep=%llu off=%llu compared=%llu short=%llu state=%zu", bc_n_try, bc_n_hit, bc_n_keep, bc_n_off, bc_n_compared, bc_n_short, sizeof(BcState));
  for (int i = 0; i < BC_REASONS; i++) fprintf(o, " %s=%llu", bc_reason[i], bc_no[i]);
  for (int i = 0; i < BC_UNK && bc_unk[i] != NULL; i++)
    fprintf(o, " unk=%lld:%llu", (long long)((intptr_t)bc_unk[i] - (intptr_t)&scr_bc_set_table), bc_unk_n[i]);
  fputc('\n', o);
  if (tc_n_turn != 0) {
    fprintf(o, "scriptc turncopy: turn=%llu hit=%llu keep=%llu flush=%llu off=%llu compared=%llu valuehit=%llu", tc_n_turn, tc_n_hit, tc_n_keep, tc_n_flush, tc_n_off,
            tc_n_compared, tc_n_vhit);
    for (int i = 0; i < TC_REASONS; i++) fprintf(o, " %s=%llu", tc_reason[i], tc_no[i]);
    fputc('\n', o);
  }
  if (o != stderr) fclose(o);
}

void scr_bc_set_table(const ScrBcFn *tab, size_t n, int mode) {
  bc_fns = tab;
  bc_nfns = n;
  bc_mode = mode;
  bc_stats_to = getenv("SCRIPTC_BYTECOPY_STATS");
  if (bc_stats_to != NULL) atexit(bc_stats);
}

static BcState *bc_state(const ScrDyn *w) { return (BcState *)(void *)w->v.arr.items[0]->v.bytes->data; }

static void bc_set(ScrDyn *w, size_t i, ScrDyn *v) {
  ScrDyn *old = w->v.arr.items[i];
  w->v.arr.items[i] = scr_dyn_retain(v);
  scr_dyn_release(old);
}

/* `all` is what the loop indexes, `min` the fewest elements worth a window. Only a plain array that holds at least `min` gets one; anything
 * else (a shorter array, a Proxy, an object with a length of its own, no array at all) makes its calls as written. The length is taken from
 * the array's header: no code of the program runs here. It bounds the turns from above and only chooses what is faster, never what is right.
 * `min` 0 reads nothing and gives every loop a window (tests). */
static bool bc_short(const ScrDyn *all, double min) { return min > 0 && !(all->kind == SCR_DYN_ARR && (double)all->v.arr.len >= min); }

ScrDyn *scr_bc_new(ScrDyn *all, double min) {
  if (bc_short(all, min)) {
    bc_n_short++;
    return scr_dyn_retain(scr_dyn_undefined());
  }
  ScrDyn *w = scr_dyn_new_arr();
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)sizeof(BcState));
  scr_dyn_arr_push(w, scr_dyn_new_bytes_ref(b));
  scr_bytes_release(b);
  /* one writer and one value per way, and one of each for the turn in flight */
  for (size_t i = 0; i < 2u * (BC_WAYS + 1u); i++) scr_dyn_arr_push(w, scr_dyn_retain(scr_dyn_undefined()));
  memset(bc_state(w), 0, sizeof(BcState));
  return w;
}

/* kind and bits of an operand that is compared by value; false = not a key */
static bool bc_operand(const ScrDyn *v, uint8_t *kind, uint64_t *bits) {
  *kind = (uint8_t)v->kind;
  *bits = 0;
  switch (v->kind) {
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF:
  case SCR_DYN_STR:
  case SCR_DYN_BIG: return true; /* compared by content, past the bits */
  case SCR_DYN_BOOL: *bits = v->v.b ? 1u : 0u; return true;
  case SCR_DYN_NUM: memcpy(bits, &v->v.num, 8); return true;
  default: return false;
  }
}

static bool bc_same(const ScrDyn *a, const ScrDyn *b) {
  uint8_t ak, bk;
  uint64_t ax, bx;
  if (!bc_operand(a, &ak, &ax) || !bc_operand(b, &bk, &bx) || ak != bk || ax != bx) return false;
  if (a->kind == SCR_DYN_BIG) return scr_big_eq(a->v.big, b->v.big);
  return a->kind != SCR_DYN_STR || scr_str_eq_marker(a->v.str, b->v.str);
}

/* the capture i of a closure, NULL when it is not held by value as a dyn */
static const ScrDyn *bc_capture(const ScrClosure *c, size_t i) {
  const ScrBox *slot = c->caps[i];
  return scr_cap_tag(slot) == SCR_CAP_TAG_DYN ? (const ScrDyn *)((uintptr_t)slot & ~(uintptr_t)7) : NULL;
}

/* The closure behind the checked adapters of the dyn boundary (capture 0 the function, capture 1 its thunk), NULL past four of them. */
static const ScrClosure *bc_inner(const ScrClosure *c) {
  for (int depth = 0; depth < 4 && (c->w & SCR_CLO_W_ALIAS) != 0; depth++) c = scr_closure_alias_origin(c);
  return (c->w & SCR_CLO_W_ALIAS) != 0 ? NULL : c;
}

/* two closures that write the same bytes: the same adapters around one body, every captured value of it equal */
static bool bc_same_writer(const ScrDyn *a, const ScrDyn *b, uint64_t scalars) {
  const ScrClosure *x = scr_dyn_fn_clo(a), *y = scr_dyn_fn_clo(b);
  for (int depth = 0; depth < 4 && x != y && (x->w & y->w & SCR_CLO_W_ALIAS) != 0; depth++) {
    /* an adapter converts by its own code and calls through its thunk: both must be the same */
    if (x->fn != y->fn || scr_box_get_thunk(x->caps[1]) != scr_box_get_thunk(y->caps[1])) return false;
    x = scr_closure_alias_origin(x);
    y = scr_closure_alias_origin(y);
  }
  if (x == y) return true;
  if (((x->w | y->w) & SCR_CLO_W_ALIAS) != 0) return false;
  const size_t n = scr_closure_ncaps(x);
  if (x->fn != y->fn || scr_closure_ncaps(y) != n) return false;
  for (size_t i = 0; i < n; i++) {
    if (i < 8 && (scalars & ((1u << i) | (0x100u << i))) != 0) continue; /* in the key */
    const ScrDyn *p = bc_capture(x, i), *q = bc_capture(y, i);
    if (p == NULL || q == NULL || !bc_same(p, q)) return false;
  }
  return true;
}

static const ScrBcFn *bc_lookup(const void *fn) {
  for (size_t i = 0; i < bc_nfns; i++)
    if (bc_fns[i].fn == fn) return &bc_fns[i];
  return NULL;
}

/* a plain Buffer of its own with no own member, and an integer position in it */
static bool bc_dest(const ScrDyn *buf, const ScrDyn *off, ScrBytes **bytes, size_t *at) {
  if (buf->kind != SCR_DYN_BYTES || off->kind != SCR_DYN_NUM) return false;
  ScrBytes *y = buf->v.bytes;
  if (scr_bytes_own_of(y) != NULL || y->flavor == SCR_BF_DATAVIEW || !(buf->buffer || y->flavor == SCR_BF_BUFFER)) return false;
  const double v = off->v.num;
  if (!(v >= 0 && v <= (double)y->len && (double)(size_t)v == v)) return false;
  *bytes = y;
  *at = (size_t)v;
  return true;
}

static double bc_refuse(int why) {
  bc_no[why]++;
  return -1.0;
}

/* The turn is `writer.call(self, value, len)` with the position `off` in `buf`. Answers the position after the copy, or -1: make the call. */
double scr_bc_try(ScrDyn *win, ScrDyn *writer, ScrDyn *value, ScrDyn *len, ScrDyn *self, ScrDyn *buf, ScrDyn *off) {
  BcState *s = bc_state(win);
  s->pending = 0;
  s->audit_way = -1;
  s->dirty = 1;
  s->vhit = 0;
  if (s->run >= BC_GIVE_UP) return -1.0;
  /* a counted build of a server that is killed still leaves its counters */
  if ((++bc_n_try & 4095u) == 0 && bc_stats_to != NULL) bc_stats();
  if (writer->kind != SCR_DYN_FUNC) return bc_refuse(BC_NOT_FN);
  const ScrClosure *outer = scr_dyn_fn_clo(writer);
  const ScrClosure *c = bc_inner(outer);
  if (c == NULL) return bc_refuse(BC_ADAPTER);
  /* own properties (an own `call` among them, kept on the wrapped function) or a prototype */
  if (((outer->w | c->w) & 1u) != 0) return bc_refuse(BC_PROPS);
  const ScrBcFn *f = bc_lookup(c->fn);
  if (f == NULL) {
    bc_unknown(c->fn);
    return bc_refuse(BC_UNKNOWN);
  }
  BcWay *k = &s->key;
  if (!bc_operand(value, &k->vkind, &k->vbits) || !bc_operand(len, &k->lkind, &k->lbits)) return bc_refuse(BC_OPERAND);
  /* a store that may write less than it advances: only a string whose UTF-8 length is the advance */
  if ((f->flags & SCR_BC_LIMITED) != 0 &&
      !(value->kind == SCR_DYN_STR && (len->kind == SCR_DYN_UNDEF || (len->kind == SCR_DYN_NUM && len->v.num == (double)value->v.str->len))))
    return bc_refuse(BC_LIMITED);
  size_t scalars = 0;
  memset(k->cbits, 0, sizeof k->cbits);
  for (size_t i = 0; i < scr_closure_ncaps(c); i++) {
    const uint64_t number = i < 8 ? (f->flags >> (8u + i)) & 1u : 0, boolean = i < 8 ? (f->flags >> (16u + i)) & 1u : 0;
    if (number | boolean) {
      if (scalars == BC_SCALARS || scr_cap_tag(c->caps[i]) != 0) return bc_refuse(BC_CAPTURE);
      if (number) {
        const double d = scr_box_get_f64(c->caps[i]);
        memcpy(&k->cbits[scalars], &d, 8);
      } else k->cbits[scalars] = scr_box_get_bool(c->caps[i]) ? 1u : 0u;
      scalars++;
      continue;
    }
    const ScrDyn *p = bc_capture(c, i);
    uint8_t pk;
    uint64_t px;
    if (p == NULL || !bc_operand(p, &pk, &px)) return bc_refuse(BC_CAPTURE);
  }
  /* a method the body names on its receiver, resolved by the runtime: an own member would replace it */
  if (f->own != NULL && scr_dyn_has_own(self, f->own)) return bc_refuse(BC_OWN);
  ScrBytes *y;
  size_t at;
  if (!bc_dest(buf, off, &y, &at)) return bc_refuse(BC_DEST);
  k->fn = outer->fn;
  for (size_t i = 0; i < BC_WAYS; i++) {
    const BcWay *w = &s->way[i];
    if (w->n == 0 || w->fn != k->fn || w->vkind != k->vkind || w->lkind != k->lkind || w->vbits != k->vbits || w->lbits != k->lbits) continue;
    if (w->cbits[0] != k->cbits[0] || w->cbits[1] != k->cbits[1]) continue;
    if (!bc_same_writer(win->v.arr.items[1u + 2u * i], writer, f->flags >> 8)) continue;
    if (k->vkind == SCR_DYN_BIG && !scr_big_eq(win->v.arr.items[2u + 2u * i]->v.big, value->v.big)) continue;
    if (k->vkind == SCR_DYN_STR && !scr_str_eq_marker(win->v.arr.items[2u + 2u * i]->v.str, value->v.str)) continue;
    if (at + w->n > y->len) break;
    s->run = 0;
    s->vhit = 1;
    bc_n_hit++;
    if (bc_mode == 1 || bc_mode == 2) { /* audit: the call is made, scr_bc_keep compares */
      s->audit_way = (int32_t)i;
      s->dest = y;
      s->at = at;
      return -1.0;
    }
    memcpy((uint8_t *)y->data + at, w->bytes, w->n);
#ifdef SCR_CALLREUSE
    if (bc_mode != 3) scr_cr_epoch++; /* the call not made wrote the buffer and the position: what its mark would have done */
#endif
    s->dirty = 0;
    return (double)(at + w->n);
  }
  if (++s->run == BC_GIVE_UP) bc_n_off++;
  bc_set(win, 1u + 2u * BC_WAYS, writer);
  bc_set(win, 2u + 2u * BC_WAYS, value);
  s->dest = y;
  s->at = at;
  s->pending = 1;
  return -1.0;
}

/* The call of a turn scr_bc_try declined returned without throwing: `buf` and `off` as they are now. */
void scr_bc_keep(ScrDyn *win, ScrDyn *buf, ScrDyn *off) {
  BcState *s = bc_state(win);
  ScrBytes *y;
  size_t end;
  if (s->audit_way >= 0) {
    BcWay *w = &s->way[s->audit_way];
    s->audit_way = -1;
    bc_n_compared++;
    if (!bc_dest(buf, off, &y, &end) || y != s->dest || end != s->at + w->n || memcmp((const uint8_t *)y->data + s->at, w->bytes, w->n) != 0) {
      fprintf(stderr, "scriptc bytecopy audit: a copied turn differs from the call (position %zu, %u bytes)\n", s->at, w->n);
      abort();
    }
    s->dirty = 0;
    return;
  }
  if (!s->pending) return;
  s->pending = 0;
  if (!bc_dest(buf, off, &y, &end) || y != s->dest || end <= s->at) {
    bc_no[BC_THREW]++;
    return;
  }
  s->dirty = 0;
  if (end - s->at > BC_MAX) {
    bc_no[BC_LONG]++;
    return;
  }
  const size_t i = s->next;
  s->next = (uint32_t)((i + 1u) % BC_WAYS);
  BcWay *w = &s->way[i];
  *w = s->key;
  w->n = (uint32_t)(end - s->at);
  memcpy(w->bytes, (const uint8_t *)y->data + s->at, w->n);
  /* every record: one planted record alone may be evicted before a turn meets it, and the control would say nothing */
  if (bc_mode == 2) w->bytes[0] ^= 1u;
  bc_set(win, 1u + 2u * i, win->v.arr.items[1u + 2u * BC_WAYS]);
  bc_set(win, 2u + 2u * i, win->v.arr.items[2u + 2u * BC_WAYS]);
  bc_n_keep++;
}

/* ONE POINTER A TURN (ir/turn-copy.ts). The body of the loop reads one element of an array and only appends bytes that are a function of it,
 * so the same element object as P turns ago means the same bytes. An entry is where those bytes are in the buffer. Any turn that ran something
 * nothing vouches for empties the window: it may have written a record. */
#define TC_WAYS 8u

typedef struct {
  const ScrDyn *elem; /* alive as long as the array holds it, and no vouched turn writes the array: not retained */
  size_t at, n;
} TcTurn;

typedef struct {
  TcTurn ring[TC_WAYS];
  const ScrBytes *dest; /* the buffer the entries are in */
  uint32_t t, filled, last, run, off;
  int mode; /* 0 copy, 1 audit, 2 audit with every record planted */
  /* the turn in flight */
  const ScrDyn *elem;
  const ScrBytes *buf;
  size_t at;
  int32_t expect; /* audit: the entry this turn hit, -1 none */
  int asked;      /* the body reached its writer site */
} TcState;

static void tc_flush(TcState *s) {
  if (s->filled != 0) tc_n_flush++;
  s->filled = 0;
  s->elem = NULL;
  s->expect = -1;
}

static bool tc_shape(const ScrDyn *d, const ScrStr *reads);

static TcState *tc_state(const ScrDyn *w) { return (TcState *)(void *)w->v.arr.items[0]->v.bytes->data; }

/* `all` and `min` as for scr_bc_new: a short loop gets no window, and its turns neither look nor record. */
ScrDyn *scr_tc_new(double mode, ScrDyn *all, double min) {
  if (bc_short(all, min)) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *w = scr_dyn_new_arr();
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)sizeof(TcState));
  scr_dyn_arr_push(w, scr_dyn_new_bytes_ref(b));
  scr_bytes_release(b);
  TcState *s = tc_state(w);
  memset(s, 0, sizeof(TcState));
  s->mode = (int)mode;
  s->expect = -1;
  return w;
}

/* The turn reads arr[index] and appends at `off` in `buf`. Answers the position after the copy, or -1: run the body. */
double scr_tc_find(ScrDyn *win, ScrDyn *bc, ScrDyn *arr, double index, ScrDyn *buf, ScrDyn *off, ScrStr *reads) {
  if (win->kind != SCR_DYN_ARR) return -1.0;
  TcState *s = tc_state(win);
  BcState *values = bc->kind == SCR_DYN_ARR ? bc_state(bc) : NULL;
  /* unproven until a copy or a kept call of this turn says the writer was accepted */
  if (values != NULL) {
    values->dirty = 1;
    values->vhit = 0;
  }
  s->asked = 0;
  s->elem = NULL;
  s->expect = -1;
  if (s->off) return -1.0;
  if ((++tc_n_turn & 4095u) == 0 && bc_stats_to != NULL) bc_stats();
  ScrBytes *y;
  size_t at;
  const bool plain = arr->kind == SCR_DYN_ARR && arr->v.arr.ext == NULL && index >= 0 && index < (double)arr->v.arr.len && (double)(uint32_t)index == index;
  if (!plain || !bc_dest(buf, off, &y, &at)) {
    tc_no[plain ? TC_DEST : TC_ARRAY]++;
    tc_flush(s);
    return -1.0;
  }
  const ScrDyn *elem = arr->v.arr.items[(uint32_t)index];
  if (elem == NULL || elem->kind != SCR_DYN_OBJ) {
    tc_no[TC_ELEM]++;
    tc_flush(s);
    return -1.0;
  }
  s->elem = elem;
  s->buf = y;
  s->at = at;
  if (s->filled != 0 && s->dest == y) {
    /* the last distance that hit first, then 1..8 */
    for (uint32_t k = 0; k <= TC_WAYS; k++) {
      const uint32_t p = k == 0 ? s->last : k;
      if (p == 0 || p > s->filled) continue;
      const uint32_t i = (s->t - p) % TC_WAYS;
      const TcTurn *e = &s->ring[i];
      if (e->elem != elem) continue;
      if (at < e->at + e->n || at + e->n > y->len) {
        tc_no[TC_ROOM]++;
        break;
      }
      s->last = p;
      s->run = 0;
      tc_n_hit++;
      /* a value window that sees only the misses would give up on a loop that repeats */
      if (values != NULL) values->run = 0;
      if (s->mode != 0) {
        s->expect = (int32_t)i;
        return -1.0;
      }
      if (e->n != 0) {
        memcpy((uint8_t *)y->data + at, (const uint8_t *)y->data + e->at, e->n);
#ifdef SCR_CALLREUSE
        scr_cr_epoch++; /* the writes not made: what their marks would have done */
#endif
      }
      TcTurn *to = &s->ring[s->t % TC_WAYS];
      const size_t n = e->n;
      to->elem = elem;
      to->at = at;
      to->n = n;
      s->t++;
      if (s->filled < TC_WAYS) s->filled++;
      return (double)(at + n);
    }
  }
  if (++s->run == BC_GIVE_UP) {
    s->off = 1;
    tc_n_off++;
  }
  /* the body runs: a record that is not plain data before it may run code of the program, however tidy it is after. A turn answered by a copy
   * needs no such look: the same record was recorded, and every turn since that could have changed it emptied the window. */
  if (!tc_shape(elem, reads)) {
    tc_no[TC_SHAPE]++;
    tc_flush(s);
    s->elem = NULL;
  }
  return -1.0;
}

/* The chain of a plain object with no ext is Object.prototype and nothing else: whether it carries the name, as data or as an accessor. */
static bool tc_inherited(const char *key, size_t len) {
  const ScrDyn *op = scr_dyn_object_proto_named;
  if (op == NULL) return false;
  if (scr_dyn_obj_get(op, key, len) != NULL) return true;
  const ScrDyn *hidden = scr_dyn_ext(op)->hidden;
  return hidden != NULL && scr_dyn_obj_get(hidden, key, len) != NULL;
}

/* Every name in `reads` (comma separated, a leading * admits a function) reads from a plain object with no effect and the same every time: an own
 * data member holding a primitive, or a member absent from the object and from its chain. `constructor` is answered by no member, and a missing
 * function would be called. */
static bool tc_shape(const ScrDyn *d, const ScrStr *reads) {
  if (d->static_copy || d->v.obj.ext != NULL) return false;
  const char *p = reads->data, *end = p + reads->len;
  while (p < end) {
    const bool fn = *p == '*';
    if (fn) p++;
    const char *q = p;
    while (q < end && *q != ',') q++;
    const ScrDyn *m = scr_dyn_obj_get(d, p, (size_t)(q - p));
    uint8_t kind;
    uint64_t bits;
    if (m == NULL) {
      if (fn || (q - p == 11 && memcmp(p, "constructor", 11) == 0) || tc_inherited(p, (size_t)(q - p))) return false;
    } else if (!bc_operand(m, &kind, &bits) && !(fn && m->kind == SCR_DYN_FUNC)) {
      return false;
    }
    p = q + 1;
  }
  return true;
}

/* The body of a turn scr_tc_find declined returned: record what it wrote, or empty the window. */
void scr_tc_keep(ScrDyn *win, ScrDyn *bc, ScrDyn *buf, ScrDyn *off, ScrStr *reads) {
  if (win->kind != SCR_DYN_ARR) return;
  TcState *s = tc_state(win);
  if (s->off && s->expect < 0) return;
  const BcState *values = bc->kind == SCR_DYN_ARR ? bc_state(bc) : NULL;
  ScrBytes *y;
  size_t end;
  int why = -1;
  if (s->elem == NULL) why = TC_REASONS; /* counted by the look */
  /* a writer site reached with no window to judge it (none for this loop, a receiver that is not the class, a window that gave up) */
  else if (s->asked && (values == NULL || values->dirty)) why = TC_DIRTY;
  else if (!bc_dest(buf, off, &y, &end) || y != s->buf || end < s->at) why = TC_MOVED;
  else if (!tc_shape(s->elem, reads)) why = TC_SHAPE;
  if (why >= 0 && why < TC_REASONS) tc_no[why]++;
  const bool clean = why < 0;
  if (s->expect >= 0) { /* audit: the body ran on a turn a copy would have answered */
    const TcTurn *e = &s->ring[s->expect];
    s->expect = -1;
    tc_n_compared++;
    bool same = clean && end - s->at == e->n;
    if (same && e->n != 0) {
      const uint8_t *now = (const uint8_t *)y->data + s->at, *was = (const uint8_t *)y->data + e->at;
      same = now[0] == (uint8_t)(was[0] ^ (s->mode == 2 ? 1u : 0u)) && memcmp(now + 1, was + 1, e->n - 1) == 0;
    }
    if (!same) {
      fprintf(stderr, "scriptc turncopy audit: a copied turn differs from the body (position %zu, %zu bytes)\n", s->at, e->n);
      abort();
    }
  }
  if (!clean) {
    if (s->filled != 0) tc_n_flush++;
    s->filled = 0;
    return;
  }
  if (values != NULL && values->vhit) tc_n_vhit++;
  if (s->dest != y) s->filled = 0;
  s->dest = y;
  TcTurn *to = &s->ring[s->t % TC_WAYS];
  to->elem = s->elem;
  to->at = s->at;
  to->n = end - s->at;
  s->t++;
  if (s->filled < TC_WAYS) s->filled++;
  tc_n_keep++;
  s->elem = NULL; /* one record a look */
}

/* The body is about to reach its writer site. */
void scr_tc_reached(ScrDyn *win) {
  if (win->kind == SCR_DYN_ARR) tc_state(win)->asked = 1;
}

/* A turn that is not looked at or not recorded (a skipped branch is taken, a number is not one, the receiver is not the class): it may do
 * anything, so nothing from before it answers a later turn. */
void scr_tc_empty(ScrDyn *win) {
  if (win->kind == SCR_DYN_ARR) tc_flush(tc_state(win));
}

/* ONE ADDITION A TURN (ir/turn-sum.ts). The whole effect of a turn is at most one addition of a number that is a function of the element, so a
 * record per element object answers it: does it add, and what. The records last one activation of the loop, in which no code of the program
 * runs: a turn that could run some (a record that is not plain data, an operand that is not a number) empties them. */
typedef struct {
  const ScrDyn *elem; /* alive as long as the array holds it: not retained */
  uint64_t bits;      /* the addend */
  uint8_t adds;
} TsTurn;

typedef struct {
  TsTurn ring[TC_WAYS];
  uint32_t t, filled, run, off;
  int mode; /* 0 replay, 1 audit, 2 audit with every record planted */
  const ScrDyn *elem; /* the turn in flight, NULL: record nothing */
  int32_t expect;     /* audit: the record this turn hit, -1 none */
  double addend;
} TsState;

static unsigned long long ts_n_turn, ts_n_hit, ts_n_keep, ts_n_flush, ts_n_off, ts_n_compared;
enum { TS_ARRAY, TS_ELEM, TS_SHAPE, TS_ADDEND, TS_REASONS };
static const char *const ts_reason[TS_REASONS] = {"array", "elem", "shape", "addend"};
static unsigned long long ts_no[TS_REASONS];
static const char *ts_stats_to;

static void ts_stats(void) {
  FILE *o = strpbrk(ts_stats_to, "/\\") == NULL ? stderr : fopen(ts_stats_to, "a");
  if (o == NULL) return;
  fprintf(o, "scriptc turnsum: turn=%llu hit=%llu keep=%llu flush=%llu off=%llu compared=%llu", ts_n_turn, ts_n_hit, ts_n_keep, ts_n_flush, ts_n_off, ts_n_compared);
  for (int i = 0; i < TS_REASONS; i++) fprintf(o, " %s=%llu", ts_reason[i], ts_no[i]);
  fputc('\n', o);
  if (o != stderr) fclose(o);
}

static TsState *ts_state(const ScrDyn *w) { return (TsState *)(void *)w->v.arr.items[0]->v.bytes->data; }

static void ts_empty(TsState *s) {
  if (s->filled != 0) ts_n_flush++;
  s->filled = 0;
  s->t = 0;
  s->elem = NULL;
  s->expect = -1;
}

/* `all` and `min` as for scr_bc_new. */
ScrDyn *scr_ts_new(double mode, ScrDyn *all, double min) {
  static bool asked;
  if (!asked) {
    asked = true;
    ts_stats_to = getenv("SCRIPTC_BYTECOPY_STATS");
    if (ts_stats_to != NULL) atexit(ts_stats);
  }
  if (bc_short(all, min)) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *w = scr_dyn_new_arr();
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)sizeof(TsState));
  scr_dyn_arr_push(w, scr_dyn_new_bytes_ref(b));
  scr_bytes_release(b);
  TsState *s = ts_state(w);
  memset(s, 0, sizeof(TsState));
  s->mode = (int)mode;
  s->expect = -1;
  return w;
}

/* The turn reads arr[index]. Answers 0: run the body; 1: the turn does nothing; 2: it adds scr_ts_addend. */
double scr_ts_find(ScrDyn *win, ScrDyn *arr, double index, ScrStr *reads) {
  if (win->kind != SCR_DYN_ARR) return 0;
  TsState *s = ts_state(win);
  s->elem = NULL;
  s->expect = -1;
  if (s->off) return 0;
  /* a counted build of a server that is killed still leaves its counters */
  if ((++ts_n_turn & 4095u) == 0 && ts_stats_to != NULL) ts_stats();
  const bool plain = arr->kind == SCR_DYN_ARR && arr->v.arr.ext == NULL && index >= 0 && index < (double)arr->v.arr.len && (double)(uint32_t)index == index;
  const ScrDyn *elem = plain ? arr->v.arr.items[(uint32_t)index] : NULL;
  if (elem == NULL || elem->kind != SCR_DYN_OBJ) {
    ts_no[plain ? TS_ELEM : TS_ARRAY]++;
    ts_empty(s);
    return 0;
  }
  for (uint32_t i = 0; i < s->filled; i++) {
    const TsTurn *e = &s->ring[i];
    if (e->elem != elem) continue;
    s->run = 0;
    ts_n_hit++;
    if (s->mode != 0) {
      s->elem = elem;
      s->expect = (int32_t)i;
      return 0;
    }
    if (!e->adds) return 1;
    memcpy(&s->addend, &e->bits, 8);
    return 2;
  }
  if (++s->run == BC_GIVE_UP) {
    s->off = 1;
    ts_n_off++;
  }
  /* before the body: a record that is not plain data may run code of the program when it is read */
  if (!tc_shape(elem, reads)) {
    ts_no[TS_SHAPE]++;
    ts_empty(s);
    return 0;
  }
  s->elem = elem;
  return 0;
}

double scr_ts_addend(ScrDyn *win) { return win->kind == SCR_DYN_ARR ? ts_state(win)->addend : 0; }

/* The body of a turn scr_ts_find declined returned. */
void scr_ts_keep(ScrDyn *win, double added, ScrDyn *value) {
  if (win->kind != SCR_DYN_ARR) return;
  TsState *s = ts_state(win);
  if (s->elem == NULL) return;
  const uint8_t adds = added != 0;
  const bool number = !adds || value->kind == SCR_DYN_NUM;
  uint64_t bits = 0;
  if (adds && number) memcpy(&bits, &value->v.num, 8);
  if (s->expect >= 0) { /* audit: the body ran on a turn a record would have answered */
    const TsTurn *e = &s->ring[s->expect];
    s->expect = -1;
    s->elem = NULL;
    ts_n_compared++;
    if (!number || adds != e->adds || (adds && bits != (e->bits ^ (s->mode == 2 ? 1u : 0u)))) {
      fprintf(stderr, "scriptc turnsum audit: a replayed turn differs from the body\n");
      abort();
    }
    return;
  }
  if (!number) {
    ts_no[TS_ADDEND]++;
    s->elem = NULL;
    return;
  }
  TsTurn *to = &s->ring[s->t % TC_WAYS];
  to->elem = s->elem;
  to->bits = bits;
  to->adds = adds;
  s->t++;
  if (s->filled < TC_WAYS) s->filled++;
  ts_n_keep++;
  s->elem = NULL;
}

/* An operand of the loop is not a number: the turn may do anything. */
void scr_ts_flush(ScrDyn *win) {
  if (win->kind == SCR_DYN_ARR) ts_empty(ts_state(win));
}
