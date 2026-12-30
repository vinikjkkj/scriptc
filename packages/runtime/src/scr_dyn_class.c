/* Class instances and class values in the checked-dynamic tree: the member
 * tables' consumers that need a program class (writes, deletes, class values,
 * Error-rooted instances). Linked only into a program that has a class
 * (moduleUsesDynClass), so the always-linked scr_json.c carries none of it;
 * scr_dyn_class_install() points scr_dyn_class_ops here from the emitted main. */
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static ScrDyn *dyn_cls_objwalk_key(const char *key, size_t key_len) {
  ScrStr *k = scr_str_new(key, key_len);
  ScrDyn *d = scr_dyn_new_str(k);
  scr_str_release(k);
  return d;
}

/* ── class VALUES: the static side of a class as a dyn function object ─────
 *
 * `x.constructor`, or a class handed to untyped code, is ONE immortal FUNC
 * box per class (minted on first use, kept in a small registry and released
 * at exit, so `a.constructor === b.constructor` is box identity and nothing
 * leaks). Its closure's single capture holds the class's emitted descriptor.
 * What makes it a CLASS is the thunk: called without `new` it throws Node's
 * "Class constructor X cannot be invoked without 'new'", and every other
 * arm recognizes the box by that thunk's address -- `new` runs the class's
 * synthesized `%dynNew`, a read goes to the descriptor's statics table
 * (a data row answers its value, a method row a bound function), a write to
 * `%dynStaticSet`. `name` is the FUNC box's own. */
static void *dyn_cls_noop_v(void *p) { return p; }
static void dyn_cls_noop_rel_v(void *p) { (void)p; }

static const ScrDynClass *dyn_class_of_clo(ScrClosure *clo) {
  return (const ScrDynClass *)scr_box_get_ref((ScrBox *)clo->caps[0]);
}

static ScrDyn *dyn_class_box_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Class constructor ");
  scr_jb_puts(&b, dyn_class_of_clo(clo)->name);
  scr_jb_puts(&b, " cannot be invoked without 'new'");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
  return NULL;
}

const ScrDynClass *dyn_cls_impl_of_value(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_FUNC || scr_dyn_fn_thunk(d) != dyn_class_box_thunk) return NULL;
  return dyn_class_of_clo(scr_dyn_fn_clo(d));
}

typedef struct { const ScrDynClass *cls; ScrDyn *box; } DynClsBox;
static DynClsBox *dyn_cls_boxes = NULL;
static size_t dyn_cls_boxes_n = 0;
static size_t dyn_cls_boxes_cap = 0;

static void dyn_cls_boxes_teardown(void) {
  for (size_t i = 0; i < dyn_cls_boxes_n; i++) scr_dyn_release(dyn_cls_boxes[i].box);
  free(dyn_cls_boxes);
  dyn_cls_boxes = NULL;
  dyn_cls_boxes_n = dyn_cls_boxes_cap = 0;
}

ScrDyn *dyn_cls_impl_box(const ScrDynClass *cls) {
  for (size_t i = 0; i < dyn_cls_boxes_n; i++) {
    if (dyn_cls_boxes[i].cls == cls) return scr_dyn_retain(dyn_cls_boxes[i].box);
  }
  ScrClosure *clo = scr_closure_new((void *)dyn_class_box_thunk, 1);
  clo->caps[0] = scr_box_new_obj(dyn_cls_noop_v, dyn_cls_noop_rel_v, NULL);
  scr_box_set_ref((ScrBox *)clo->caps[0], (void *)cls);
  /* No source text: Node prints the class's SOURCE, which this build does not carry, so String(V) / V.toString()
   * trap by name (scr_fn_to_string) instead of answering the `[native code]` form of a runtime-minted closure. */
  ScrDyn *b = scr_dyn_new_func_src(clo, dyn_class_box_thunk, 0, "()", cls->name, NULL);
  if (dyn_cls_boxes_cap == 0) scr_atexit(dyn_cls_boxes_teardown);
  if (dyn_cls_boxes_n == dyn_cls_boxes_cap) {
    dyn_cls_boxes_cap = dyn_cls_boxes_cap ? dyn_cls_boxes_cap * 2 : 8;
    dyn_cls_boxes = realloc(dyn_cls_boxes, dyn_cls_boxes_cap * sizeof *dyn_cls_boxes);
  }
  dyn_cls_boxes[dyn_cls_boxes_n].cls = cls;
  dyn_cls_boxes[dyn_cls_boxes_n].box = b; /* the registry's own +1 */
  dyn_cls_boxes_n++;
  return scr_dyn_retain(b);
}

ScrDyn *scr_dyn_class_value(const ScrClassObj *c) {
  size_t reg_n = 0;
  const ScrDynClass *const *reg = scr_dyn_class_registry(&reg_n);
  for (size_t i = 0; i < reg_n; i++) {
    const ScrDynClass *k = reg[i];
    if (k->pre == c->pre && k->post == c->post) return dyn_cls_impl_box(k);
  }
  /* The emitter interns the static type's class and every descendant before
   * it emits this call, so a class object with no descriptor is a compiler
   * bug, not a program's. */
  scr_trap("emitter bug: a class value with no registered descriptor");
  return NULL;
}

/* ── per-evaluation class values ──────────────────────────────────────────
 *
 * A class expression inside a function mints a fresh class at every evaluation
 * (frontend/lowering/lower-evalclass.ts): the evaluation is an object of the
 * synthetic static-side class, whose fields are the class's static fields and
 * whose methods are its static methods. Its class VALUE in a dyn slot is a
 * FUNC box like a declared class's, with two differences. It is NOT immortal: its closure
 * holds (strongly) a dyn box of the evaluation, so the evaluation lives exactly as long as some
 * box of it does (plain reference counting; an instance holds its evaluation the same way).
 * And its statics are the evaluation's own member rows (the inner box answers them
 * with the evaluation as the receiver), plus two synthesized rows on the static side:
 * `%dynNew(args)` and `%dynIsInst(x)`. Identity (===, Map keys) is the evaluation's address
 * (scr_dyn_fn_ident), because two boxes of one evaluation are one JS class. */
static ScrDyn *dyn_eval_class_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc);

static const ScrDyn *dyn_eval_inner_of_clo(ScrClosure *clo) {
  ScrDyn *in = (ScrDyn *)scr_box_get_ref((ScrBox *)clo->caps[0]); /* +1, dropped at once: the closure keeps it alive */
  scr_dyn_release(in);
  return in;
}

static const ScrDyn *dyn_cls_eval_inner(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_FUNC || scr_dyn_fn_thunk(d) != dyn_eval_class_thunk) return NULL;
  return dyn_eval_inner_of_clo(scr_dyn_fn_clo(d));
}

static ScrDyn *dyn_eval_class_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Class constructor ");
  scr_jb_puts(&b, scr_dyn_objinst_class_of(dyn_eval_inner_of_clo(clo))->name);
  scr_jb_puts(&b, " cannot be invoked without 'new'");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
  return NULL;
}

/* The class value of an evaluation is ONE function object while anything holds it, and the evaluation does not hold it. A strong
 * slot on the evaluation made a ring of the runtime's own (evaluation -> box -> closure -> inner -> evaluation) that JS does not
 * have: every `class` evaluated per call waited for the cycle collector. So a box with no state of its own is found through these two
 * maps, which own nothing, and leaves them when it dies; identity is the evaluation's address (scr_dyn_fn_ident), so a box made again
 * is the same function to the program. A box that gets state (an own property, a prototype object) moves to the evaluation's slot and
 * is owned from then on, as before. So is a box that has to be made a second time: a program that keeps asking for a class value it
 * does not hold (`x.constructor` in a loop) pays for one box again and then finds it in the slot. The slot holds `true` in between,
 * the mark that one box was made. */
typedef struct { const void *k; void *v; } EvalSlot;
typedef struct { EvalSlot *tab; size_t cap, len; } EvalMap;
static EvalMap eval_by_obj, eval_by_clo;

static size_t eval_home(const EvalMap *m, const void *k) {
  uint64_t x = (uint64_t)(uintptr_t)k * 0x9E3779B97F4A7C15ull;
  return (size_t)(x >> 32) & (m->cap - 1);
}
static void *eval_get(const EvalMap *m, const void *k) {
  if (m->cap == 0) return NULL;
  for (size_t i = eval_home(m, k);; i = (i + 1) & (m->cap - 1)) {
    if (m->tab[i].k == k) return m->tab[i].v;
    if (m->tab[i].k == NULL) return NULL;
  }
}
static void eval_put(EvalMap *m, const void *k, void *v) {
  if ((m->len + 1) * 2 > m->cap) {
    EvalMap big = { NULL, m->cap ? m->cap * 2 : 16, 0 };
    big.tab = (EvalSlot *)calloc(big.cap, sizeof *big.tab);
    if (big.tab == NULL) scr_trap("scriptc: out of memory\n");
    for (size_t j = 0; j < m->cap; j++)
      if (m->tab[j].k != NULL) eval_put(&big, m->tab[j].k, m->tab[j].v);
    free(m->tab);
    *m = big;
  }
  size_t i = eval_home(m, k);
  while (m->tab[i].k != NULL && m->tab[i].k != k) i = (i + 1) & (m->cap - 1);
  if (m->tab[i].k == NULL) m->len++;
  m->tab[i].k = k;
  m->tab[i].v = v;
}
static void eval_erase(EvalMap *m, const void *k) {
  if (m->cap == 0) return;
  size_t i = eval_home(m, k);
  while (m->tab[i].k != k) {
    if (m->tab[i].k == NULL) return;
    i = (i + 1) & (m->cap - 1);
  }
  m->tab[i].k = NULL;
  m->len--;
  for (size_t j = (i + 1) & (m->cap - 1); m->tab[j].k != NULL; j = (j + 1) & (m->cap - 1)) {
    EvalSlot s = m->tab[j];
    m->tab[j].k = NULL;
    m->len--;
    eval_put(m, s.k, s.v);
  }
}

/* The closure leaves both maps; the evaluation's entry only if it is still this closure's. */
static void eval_forget(ScrClosure *c) {
  void *o = eval_get(&eval_by_clo, c);
  if (o == NULL) return;
  eval_erase(&eval_by_clo, c);
  if (eval_get(&eval_by_obj, o) == c) eval_erase(&eval_by_obj, o);
}

static void eval_box_hook(ScrClosure *c, bool dying) {
  const bool weak = eval_get(&eval_by_clo, c) != NULL;
  eval_forget(c);
  if (dying || !weak) return;
  const ScrDyn *inner = dyn_eval_inner_of_clo(c);
  const ScrDynClassMember *bset = scr_dyn_objinst_member(inner, "%dynBoxSet", 10);
  ScrDyn *av[1] = { (ScrDyn *)c }; /* the closure IS the box; the slot takes its one reference */
  scr_dyn_release(bset->call(inner->v.inst.o, av, 1, "class value"));
}

ScrDyn *scr_dyn_new_evalclass(void *o, const ScrDynClass *cls) {
  ScrDyn *inner = scr_dyn_new_objinst(o, cls); /* +1, owned by the closure's box below */
  /* ONE box per evaluation: JS has one function object per class, so two crossings must share a closure (its own-property
   * table, the expandos). A box with state is in the evaluation's hidden slot (that ring is traced, scr_dyn_trace_v on the closure's
   * capture, so the cycle collector owns it); a box without is in eval_by_obj. */
  const ScrDynClassMember *bget = scr_dyn_objinst_member(inner, "%dynBoxGet", 10);
  const ScrDynClassMember *bset = scr_dyn_objinst_member(inner, "%dynBoxSet", 10);
  bool made_before = false;
  if (bget != NULL && bget->call != NULL) {
    ScrDyn *cached = bget->call(o, NULL, 0, "class value");
    if (cached != NULL && cached->kind == SCR_DYN_FUNC) {
      scr_dyn_release(inner);
      return cached; /* +1 */
    }
    made_before = cached != NULL && cached->kind == SCR_DYN_BOOL;
    scr_dyn_release(cached);
  }
  ScrClosure *live = (ScrClosure *)eval_get(&eval_by_obj, o);
  if (live != NULL && live->rc != 0) { /* a count of zero is a box already being released: never taken back */
    scr_dyn_release(inner);
    return (ScrDyn *)(uintptr_t)scr_closure_retain(live); /* +1 */
  }
  ScrClosure *clo = scr_closure_new((void *)dyn_eval_class_thunk, 1);
  clo->caps[0] = scr_box_new_dyn();
  scr_box_set_ref((ScrBox *)clo->caps[0], inner); /* takes the +1 */
  ScrDyn *made = scr_dyn_new_func_src(clo, dyn_eval_class_thunk, 0, "()", cls->name, NULL);
  /* The first boxing of a fresh closure answers the closure itself (ScrClosure): the maps hold that one object. */
  if (bset != NULL && bset->call != NULL && (void *)made == (void *)clo) {
#ifdef SCR_EVALBOX_OWNED /* tests/harness/evalclass-dead.test.ts plants the slot that owns every box */
    made_before = true;
#endif
    if (made_before) {
      ScrDyn *av[1] = { made };
      scr_dyn_release(bset->call(o, av, 1, "class value"));
    } else {
      scr_closure_weak_fn = (const void *)dyn_eval_class_thunk;
      scr_closure_weak_hook = eval_box_hook;
      eval_put(&eval_by_obj, o, clo);
      eval_put(&eval_by_clo, clo, o);
      ScrDyn *av[1] = { scr_dyn_new_bool(true) };
      scr_dyn_release(bset->call(o, av, 1, "class value"));
      scr_dyn_release(av[0]);
    }
  }
  return made;
}

static ScrDyn *dyn_class_prototype(const ScrDyn *d);
static ScrStr *dyn_cls_ops_class_text(const ScrDyn *d);
static ScrDyn *dyn_ee_proto(void);

static void dyn_eval_fence(const ScrDyn *inner, const char *what) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, what);
  scr_jb_puts(&b, " on the class value ");
  scr_jb_puts(&b, scr_dyn_objinst_class_of(inner)->name);
  scr_jb_puts(&b, " is not supported yet");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
}

/* A static method read as a VALUE (`const f = V.make`, or the callee of `V.make()`): a function bound to
 * the evaluation, over the same row a call takes. */
static ScrDyn *dyn_eval_static_call_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *inner = (ScrDyn *)scr_box_get_ref((ScrBox *)clo->caps[0]); /* +1 */
  ScrDyn *nm = (ScrDyn *)scr_box_get_ref((ScrBox *)clo->caps[1]);    /* +1 */
  const ScrDynClassMember *m = scr_dyn_objinst_member(inner, nm->v.str->data, nm->v.str->len);
  ScrDyn *r = NULL;
  if (m != NULL && m->call != NULL) r = m->call(inner->v.inst.o, args, argc, "a static method");
  else dyn_eval_fence(inner, "a static member");
  scr_dyn_release(nm);
  scr_dyn_release(inner);
  return r;
}

static ScrDyn *dyn_eval_static_method_value(const ScrDyn *inner, const ScrDynClassMember *m) {
  ScrClosure *clo = scr_closure_new((void *)dyn_eval_static_call_thunk, 2);
  clo->caps[0] = scr_box_new_dyn();
  scr_box_set_ref((ScrBox *)clo->caps[0], scr_dyn_retain((ScrDyn *)inner));
  clo->caps[1] = scr_box_new_dyn();
  ScrStr *s = scr_str_new(m->name, m->len);
  ScrDyn *nameBox = scr_dyn_new_str(s);
  scr_str_release(s);
  scr_box_set_ref((ScrBox *)clo->caps[1], nameBox); /* takes the +1 */
  return scr_dyn_new_func(clo, dyn_eval_static_call_thunk, 0, "()", m->name);
}

/* A keyed read on an evaluation's class value: its static fields and methods (the evaluation's member rows,
 * the evaluation as the receiver). NULL with nothing pending lets the function-object arms (name, ...) answer. */
static ScrDyn *dyn_eval_static_get(const ScrDyn *inner, const char *key, size_t key_len) {
  const ScrDynClassMember *row = scr_dyn_objinst_member(inner, key, key_len);
  if (row != NULL && row->get == NULL && row->call != NULL && key[0] != '%') return dyn_eval_static_method_value(inner, row);
  /* a data row: the evaluation's own field (rows with a hidden name are the synthesized ones) */
  if (row != NULL && row->get != NULL && key[0] != '%') return row->get(inner->v.inst.o); /* +1, or NULL with the throw pending */
  if (key_len == 6 && memcmp(key, "length", 6) == 0) {
    /* the constructor's arity: a synthesized row */
    const ScrDynClassMember *lm = scr_dyn_objinst_member(inner, "%dynLen", 7);
    if (lm != NULL && lm->call != NULL) return lm->call(inner->v.inst.o, NULL, 0, "length");
  }
  if ((key_len == 6 && memcmp(key, "length", 6) == 0) || (key_len == 9 && memcmp(key, "prototype", 9) == 0)) {
    dyn_eval_fence(inner, key_len == 6 ? "reading 'length'" : "reading 'prototype'");
    return NULL;
  }
  return NULL;
}

static ScrDyn *dyn_eval_construct(const ScrDyn *inner, const ScrDyn *args) {
  const ScrDynClassMember *m = scr_dyn_objinst_member(inner, "%dynNew", 7);
  if (m == NULL || m->call == NULL) {
    dyn_eval_fence(inner, "`new`");
    return NULL;
  }
  ScrDyn *av[1] = { (ScrDyn *)args };
  return m->call(inner->v.inst.o, av, 1, "new");
}

static const ScrDynClassMember *dyn_class_static(const ScrDynClass *cls, const char *k, size_t n);

static ScrStr *dyn_cls_ops_class_text(const ScrDyn *d) {
  const ScrDyn *inner = dyn_cls_eval_inner(d);
  ScrDyn *r = NULL;
  if (inner != NULL) {
    const ScrDynClassMember *m = scr_dyn_objinst_member(inner, "%dynSrc", 7);
    if (m != NULL && m->call != NULL) r = m->call(inner->v.inst.o, NULL, 0, "String");
  } else {
    const ScrDynClass *cls = dyn_cls_impl_of_value(d);
    const ScrDynClassMember *m = cls != NULL ? dyn_class_static(cls, "%dynSrc", 7) : NULL;
    if (m != NULL && m->call != NULL) r = m->call(NULL, NULL, 0, "String");
  }
  if (r == NULL || r->kind != SCR_DYN_STR) {
    scr_dyn_release(r);
    return NULL;
  }
  ScrStr *s = scr_dyn_string_coerce(r); /* +1 */
  scr_dyn_release(r);
  return s;
}

static bool dyn_cls_ops_is_class_proto(const ScrDyn *p) {
  ScrDyn *c = scr_dyn_proto_chain_ctor_pub(p); /* +1 */
  if (c == NULL) return false;
  bool yes = c->kind == SCR_DYN_FUNC && (dyn_cls_eval_inner(c) != NULL || dyn_cls_impl_of_value(c) != NULL);
  scr_dyn_release(c);
  return yes;
}

static int dyn_cls_ops_class_walk(const ScrDyn *v, ScrObjWalk mode, ScrDyn *out) {
  const ScrDyn *inner = dyn_cls_eval_inner(v);
  const ScrDynClass *cls = inner != NULL ? scr_dyn_objinst_class_of(inner) : dyn_cls_impl_of_value(v);
  if (cls == NULL) return 0;
  /* An evaluation's statics are the rows of its own box (a receiver: the evaluation); a declared class's are its
   * statics table (receiver-free). Both list only ENUMERABLE data rows: static methods are not. */
  const ScrDynClassMember *rows = inner != NULL ? cls->members : cls->statics;
  size_t n = inner != NULL ? cls->nmembers : cls->nstatics;
  void *recv = inner != NULL ? inner->v.inst.o : NULL;
  for (size_t i = 0; i < n; i++) {
    const ScrDynClassMember *m = &rows[i];
    if (m->enumerable == 0 || m->enumerable == 3 || m->get == NULL || m->name[0] == '%') continue;
    if (inner != NULL && scr_dyn_member_hidden(m, recv)) continue;
    if (mode == SCR_OBJWALK_KEYS) {
      scr_dyn_objwalk_push(out, mode, m->name, m->len, NULL);
      continue;
    }
    ScrDyn *val = m->get(recv); /* +1 */
    if (val == NULL) return -1;
    scr_dyn_objwalk_push(out, mode, m->name, m->len, val);
    scr_dyn_release(val);
  }
  /* ...then the properties a program ADDED to the function object, in creation order. */
  if (scr_closure_props(scr_dyn_fn_clo(v)) != NULL) {
    ScrDyn *table = (ScrDyn *)scr_box_get_ref(scr_closure_props(scr_dyn_fn_clo(v))); /* +1 */
    ScrDyn *extra = table != NULL ? scr_dyn_objwalk(table, mode) : NULL;
    /* the minted `prototype` object lives in this table but is NON-enumerable on a class: it is no expando */
    ScrDyn *ekeys = table != NULL ? scr_dyn_objwalk(table, SCR_OBJWALK_KEYS) : NULL;
    scr_dyn_release(table);
    if (extra == NULL || ekeys == NULL) {
      scr_dyn_release(extra);
      scr_dyn_release(ekeys);
      return table != NULL ? -1 : 1;
    }
    for (size_t i = 0; i < extra->v.arr.len && i < ekeys->v.arr.len; i++) {
      const ScrDyn *kk = ekeys->v.arr.items[i];
      if (kk->kind == SCR_DYN_STR && kk->v.str->len == 9 && memcmp(kk->v.str->data, "prototype", 9) == 0) continue;
      scr_dyn_arr_push(out, scr_dyn_retain(extra->v.arr.items[i]));
    }
    scr_dyn_release(extra);
    scr_dyn_release(ekeys);
  }
  return 1;
}

static bool dyn_cls_ops_instance_of(const ScrDyn *v, const ScrDyn *fn, bool *handled) {
  *handled = true;
  const ScrDyn *inner = dyn_cls_eval_inner(fn);
  if (v->kind != SCR_DYN_OBJINST && (inner != NULL || dyn_cls_impl_of_value(fn) != NULL)) {
    /* an object whose [[Prototype]] chain may hold the class's prototype: the generic walk asks for it, so it must carry
     * the class's members and base link already */
    scr_dyn_release(dyn_class_prototype(fn));
    *handled = false;
    return false;
  }
  if (inner != NULL) {
    if (v->kind != SCR_DYN_OBJINST) return false;
    const ScrDynClassMember *m = scr_dyn_objinst_member(inner, "%dynIsInst", 10);
    if (m == NULL || m->call == NULL) {
      dyn_eval_fence(inner, "'instanceof'");
      return false;
    }
    ScrDyn *av[1] = { (ScrDyn *)v };
    ScrDyn *r = m->call(inner->v.inst.o, av, 1, "instanceof");
    if (r == NULL) return false; /* threw */
    bool yes = r->kind == SCR_DYN_BOOL && r->v.b;
    scr_dyn_release(r);
    return yes;
  }
  const ScrDynClass *cls = dyn_cls_impl_of_value(fn);
  if (cls != NULL) {
    if (v->kind != SCR_DYN_OBJINST) return false;
    size_t pre = scr_dyn_objinst_pre(v);
    return cls->pre <= pre && pre <= cls->post;
  }
  *handled = false;
  return false;
}

/* ── the class value's `prototype` object ─────────────────────────────────
 *
 * ONE object per class (declared) or per evaluation, minted on first demand by the generic implicit-prototype machinery
 * (scr_dyn_fn_prototype: stored in the closure's own-property table, so it is collector-owned like the box ring, and answering
 * `constructor` from the registry with no stored back-link) and then given what a CLASS prototype has: the own methods as
 * hidden (non-enumerable) data properties, each ONE stable function value, and the [[Prototype]] link to the base class's
 * prototype. An instance reaches its members through its class, so these function values dispatch on the receiver the call
 * supplies (`P.m.call(obj, ...)`): an instance of the class runs the method, anything else gets the TypeError a method body
 * throws on `this` of undefined. */
typedef struct DynProtoFn {
  ScrClosure clo; /* first: the closure the thunk is handed */
  const ScrDynClass *idesc;
  const ScrDynClassMember *row;
  int kind; /* 0 method, 1 getter, 2 setter */
  const char *name;
  size_t len;
  int isstatic; /* a STATIC accessor of the class value (no receiver check: the class value is the receiver) */
  char *jsname; /* an accessor's JS name, "get x" / "set x"; NULL for a method */
  struct DynProtoFn *next;
} DynProtoFn;
static DynProtoFn *dyn_proto_fns = NULL;

static const ScrDynClassMember *dyn_class_static(const ScrDynClass *cls, const char *k, size_t n);
static const char *dyn_accessor_name(const ScrDyn *d) {
  const DynProtoFn *w = (const DynProtoFn *)(const void *)scr_dyn_fn_clo(d);
  return w->jsname;
}

static ScrDyn *dyn_proto_method_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  const DynProtoFn *w = (const DynProtoFn *)clo;
  if (w->isstatic) {
    /* the class value's own static accessor: the getter reads the row, the setter goes through the class's %dynStaticSet */
    if (w->kind == 1) return w->row->get(NULL);
    const ScrDynClassMember *ss = dyn_class_static(w->idesc, "%dynStaticSet", 13);
    if (ss == NULL || ss->call == NULL) return scr_dyn_retain(scr_dyn_undefined());
    ScrStr *ks = scr_str_new(w->name, w->len);
    ScrDyn *kd = scr_dyn_new_str(ks);
    scr_str_release(ks);
    ScrDyn *av[2] = { kd, argc > 0 ? args[0] : scr_dyn_undefined() };
    ScrDyn *rr = ss->call(NULL, av, 2, "a static write");
    scr_dyn_release(kd);
    if (rr == NULL) return NULL;
    scr_dyn_release(rr);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  ScrDyn *recv = scr_dyn_this_get(); /* +1 */
  ScrDyn *r = NULL;
  if (recv->kind == SCR_DYN_OBJINST && scr_dyn_objinst_is(recv, w->idesc->pre, w->idesc->post)) {
    if (w->kind == 1) {
      r = w->row->get(recv->v.inst.o); /* the getter's value, +1 */
    } else if (w->kind == 2) {
      const ScrDynClassMember *ds = scr_dyn_objinst_meta(recv, SCR_META_DYNSET);
      if (ds == NULL || ds->call == NULL) {
        dyn_eval_fence(recv, "a property write through the prototype's setter");
      } else {
        ScrStr *ks = scr_str_new(w->name, w->len);
        ScrDyn *kd = scr_dyn_new_str(ks);
        scr_str_release(ks);
        ScrDyn *av[2] = { kd, argc > 0 ? args[0] : scr_dyn_undefined() };
        ScrDyn *rr = ds->call(recv->v.inst.o, av, 2, "a property write");
        scr_dyn_release(kd);
        if (rr != NULL) {
          scr_dyn_release(rr);
          r = scr_dyn_retain(scr_dyn_undefined());
        }
      }
    } else {
      r = w->row->call(recv->v.inst.o, args, argc, "method");
    }
  } else {
    scr_throw_error_named(scr_str_new("TypeError", 9), scr_str_new("Cannot read properties of undefined", 35));
  }
  scr_dyn_release(recv);
  return r;
}

static ScrDyn *dyn_proto_fn_value(const ScrDynClass *idesc, const ScrDynClassMember *row, int kind, const char *name, size_t len, int isstatic) {
  DynProtoFn *w = dyn_proto_fns;
  while (w != NULL && !(w->idesc == idesc && w->row == row && w->kind == kind && w->len == len && w->isstatic == isstatic && memcmp(w->name, name, len) == 0)) w = w->next;
  if (w == NULL) {
    w = (DynProtoFn *)calloc(1, sizeof *w);
    if (w == NULL) scr_trap("scriptc: out of memory\n");
    scr_closure_init_static(&w->clo, (void *)dyn_proto_method_thunk); /* immortal, like an interned top-level function */
    w->idesc = idesc;
    w->row = row;
    w->kind = kind;
    w->name = name;
    w->len = len;
    w->isstatic = isstatic;
    if (kind != 0) {
      w->jsname = (char *)malloc(len + 5);
      if (w->jsname == NULL) scr_trap("scriptc: out of memory\n");
      memcpy(w->jsname, kind == 1 ? "get " : "set ", 4);
      memcpy(w->jsname + 4, name, len);
      w->jsname[len + 4] = '\0';
      w->name = w->jsname + 4; /* the caller's key may live in a transient array */
      scr_dyn_accessor_name_fn = dyn_accessor_name;
    }
    w->next = dyn_proto_fns;
    dyn_proto_fns = w;
  }
  return scr_dyn_new_func_src(&w->clo, dyn_proto_method_thunk, 0, "()", kind != 0 ? scr_dyn_accessor_name_mark : (row != NULL ? row->name : name), NULL);
}
static ScrDyn *dyn_proto_method_value(const ScrDynClass *idesc, const ScrDynClassMember *row, int kind, const char *name, size_t len) {
  return dyn_proto_fn_value(idesc, row, kind, name, len, 0);
}

static const ScrDynClassMember *dyn_row_in(const ScrDynClass *c, const char *k, size_t n) {
  for (size_t i = 0; i < c->nmembers; i++) {
    if (c->members[i].len == n && memcmp(c->members[i].name, k, n) == 0) return &c->members[i];
  }
  return NULL;
}

static const ScrDynClassMember *dyn_class_static(const ScrDynClass *cls, const char *k, size_t n);

/* The prototype of the class value `d`, +1; NULL with nothing pending when `d` carries no prototype rows. */
static ScrDyn *dyn_class_prototype(const ScrDyn *d) {
  const ScrDyn *inner = dyn_cls_eval_inner(d);
  const ScrDynClass *cls = inner != NULL ? scr_dyn_objinst_class_of(inner) : dyn_cls_impl_of_value(d);
  if (cls == NULL) return NULL;
  const ScrDynClassMember *ownRow = inner != NULL ? scr_dyn_objinst_member(inner, "%dynOwn", 7) : dyn_class_static(cls, "%dynOwn", 7);
  if (ownRow == NULL || ownRow->call == NULL) return NULL;
  void *recv = inner != NULL ? inner->v.inst.o : NULL;
  const bool first = scr_closure_proto(scr_dyn_fn_clo(d)) == NULL;
  ScrDyn *P = scr_dyn_fn_prototype((ScrDyn *)d); /* +1 */
  if (!first) return P;
  /* the instance class: an evaluation's through a stamped, never-constructed instance; a declared class's is its own */
  ScrDyn *ib = NULL;
  const ScrDynClass *idesc = cls;
  if (inner != NULL) {
    const ScrDynClassMember *im = scr_dyn_objinst_member(inner, "%dynInst", 8);
    if (im == NULL || im->call == NULL) return P;
    ib = im->call(recv, NULL, 0, "prototype");
    if (ib == NULL || ib->kind != SCR_DYN_OBJINST) {
      scr_dyn_release(ib);
      return P;
    }
    idesc = scr_dyn_objinst_class_of(ib);
  }
  ScrDyn *names = ownRow->call(recv, NULL, 0, "prototype");
  if (names != NULL && names->kind == SCR_DYN_ARR) {
    for (size_t i = 0; i < names->v.arr.len; i++) {
      const ScrDyn *nm = names->v.arr.items[i];
      if (nm->kind != SCR_DYN_STR) continue;
      const char *nd = nm->v.str->data;
      size_t nl = nm->v.str->len;
      if (nl > 4 && (memcmp(nd, "get:", 4) == 0 || memcmp(nd, "set:", 4) == 0)) {
        /* an accessor: ONE property per name, defined when its first half appears (a pair in declaration order) */
        const char *key = nd + 4;
        size_t kl = nl - 4;
        bool seen = false;
        for (size_t j = 0; j < i && !seen; j++) {
          const ScrDyn *pj = names->v.arr.items[j];
          seen = pj->kind == SCR_DYN_STR && pj->v.str->len == nl && memcmp(pj->v.str->data + 4, key, kl) == 0 && pj->v.str->len > 4 &&
                 (memcmp(pj->v.str->data, "get:", 4) == 0 || memcmp(pj->v.str->data, "set:", 4) == 0);
        }
        if (seen) continue;
        bool hasGet = false, hasSet = false;
        for (size_t j = 0; j < names->v.arr.len; j++) {
          const ScrDyn *pj = names->v.arr.items[j];
          if (pj->kind != SCR_DYN_STR || pj->v.str->len != nl || memcmp(pj->v.str->data + 4, key, kl) != 0) continue;
          if (memcmp(pj->v.str->data, "get:", 4) == 0) hasGet = true;
          if (memcmp(pj->v.str->data, "set:", 4) == 0) hasSet = true;
        }
        const ScrDynClassMember *arow = dyn_row_in(idesc, key, kl);
        ScrDyn *g = hasGet && arow != NULL && arow->get != NULL ? dyn_proto_method_value(idesc, arow, 1, key, kl) : NULL;
        ScrDyn *st = hasSet ? dyn_proto_method_value(idesc, NULL, 2, key, kl) : NULL;
        scr_dyn_obj_define_accessor(P, key, kl, g != NULL ? g : scr_dyn_undefined(), st != NULL ? st : scr_dyn_undefined(), true, false);
        scr_dyn_release(g);
        scr_dyn_release(st);
        continue;
      }
      const ScrDynClassMember *row = dyn_row_in(idesc, nd, nl);
      if (row == NULL || row->call == NULL) continue;
      ScrDyn *f = dyn_proto_method_value(idesc, row, 0, nd, nl);
      scr_dyn_obj_define_hidden_data(P, nd, nl, f, true, true);
      scr_dyn_release(f);
    }
  }
  scr_dyn_release(names);
  const ScrDynClassMember *baseRow = inner != NULL ? scr_dyn_objinst_member(inner, "%dynBase", 8) : dyn_class_static(cls, "%dynBase", 8);
  if (baseRow != NULL && baseRow->call != NULL) {
    ScrDyn *b = baseRow->call(recv, NULL, 0, "prototype");
    if (b != NULL && b->kind == SCR_DYN_STR && b->v.str->len == 23 && memcmp(b->v.str->data, "%EventEmitter.prototype", 23) == 0) {
      ScrDyn *ep = dyn_ee_proto();
      if (ep != NULL) {
        scr_dyn_obj_set_proto(P, ep);
        scr_dyn_release(ep);
      }
    } else if (b != NULL && b->kind == SCR_DYN_OBJ) {
      scr_dyn_obj_set_proto(P, b); /* a runtime base's own prototype object (Error.prototype) */
    } else if (b != NULL && b->kind == SCR_DYN_FUNC) {
      ScrDyn *bp = dyn_class_prototype(b);
      if (bp != NULL) {
        scr_dyn_obj_set_proto(P, bp);
        scr_dyn_release(bp);
      }
    }
    scr_dyn_release(b);
  }
  scr_dyn_release(ib);
  return P;
}

static const ScrDynClassMember *dyn_class_static(const ScrDynClass *cls, const char *k, size_t n) {
  for (size_t i = 0; i < cls->nstatics; i++) {
    const ScrDynClassMember *m = &cls->statics[i];
    if (m->len == n && memcmp(m->name, k, n) == 0) return m;
  }
  return NULL;
}

static void dyn_class_fence(const ScrDynClass *cls, const char *what) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, what);
  scr_jb_puts(&b, " on the class value ");
  scr_jb_puts(&b, cls->name);
  scr_jb_puts(&b, " is not supported yet");
  scr_throw_error(SCR_ERR_ERROR, scr_jb_finish(&b));
}

/* A static method read as a VALUE (`const f = C.make`): a function over the
 * same row a call takes. */
static ScrDyn *dyn_class_static_call_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  const ScrDynClass *cls = dyn_class_of_clo(clo);
  ScrDyn *nm = (ScrDyn *)scr_box_get_ref((ScrBox *)clo->caps[1]); /* +1 */
  const ScrDynClassMember *m = dyn_class_static(cls, nm->v.str->data, nm->v.str->len);
  scr_dyn_release(nm);
  if (m == NULL || m->call == NULL) {
    dyn_class_fence(cls, "a static member");
    return NULL;
  }
  return m->call(NULL, args, argc, "a static method");
}

static ScrDyn *dyn_class_static_method_value(const ScrDynClass *cls, const ScrDynClassMember *m) {
  ScrClosure *clo = scr_closure_new((void *)dyn_class_static_call_thunk, 2);
  clo->caps[0] = scr_box_new_obj(dyn_cls_noop_v, dyn_cls_noop_rel_v, NULL);
  scr_box_set_ref((ScrBox *)clo->caps[0], (void *)cls);
  clo->caps[1] = scr_box_new_dyn();
  ScrStr *s = scr_str_new(m->name, m->len);
  ScrDyn *nameBox = scr_dyn_new_str(s);
  scr_str_release(s);
  scr_box_set_ref((ScrBox *)clo->caps[1], nameBox); /* takes the +1 */
  return scr_dyn_new_func(clo, dyn_class_static_call_thunk, 0, "()", "bound");
}

/* A keyed read on a class value: its statics table, then the loud ladder for
 * the members this box cannot answer exactly. NULL with nothing pending lets
 * the caller's function-object arms (name, ...) answer. */
static ScrDyn *dyn_class_static_get(const ScrDynClass *cls, const char *key, size_t key_len) {
  const ScrDynClassMember *m = dyn_class_static(cls, key, key_len);
  if (m != NULL) return m->get != NULL ? m->get(NULL) : dyn_class_static_method_value(cls, m);
  /* `length` is the constructor's arity and `prototype` the object its
   * instances inherit from: neither is modeled for a class value, and the
   * function-object defaults (0, an empty object) would be wrong answers. */
  if (key_len == 6 && memcmp(key, "length", 6) == 0) {
    /* the constructor's arity: a synthesized row (`C.length`) */
    const ScrDynClassMember *lm = dyn_class_static(cls, "%dynLen", 7);
    if (lm != NULL && lm->call != NULL) return lm->call(NULL, NULL, 0, "length");
  }
  if ((key_len == 6 && memcmp(key, "length", 6) == 0) || (key_len == 9 && memcmp(key, "prototype", 9) == 0)) {
    dyn_class_fence(cls, key_len == 6 ? "reading 'length'" : "reading 'prototype'");
    return NULL;
  }
  if (cls->staticsOpaque && !(key_len == 4 && memcmp(key, "name", 4) == 0)) {
    dyn_class_fence(cls, "reading a static member");
    return NULL;
  }
  return NULL;
}

/* `new C(...args)` over a class value: the class's synthesized `%dynNew`. */
static ScrDyn *dyn_class_construct(const ScrDynClass *cls, const ScrDyn *args) {
  if (cls->ee_off == 0 && cls->base == NULL && cls->rt_root == 1 && scr_dyn_ee_ops != NULL && scr_dyn_ee_ops->create != NULL) {
    /* The runtime's own EventEmitter class value (an emitter instance's `constructor`): a fresh bare emitter. Its only
     * option, captureRejections, has no lowering anywhere (a static `new EventEmitter({ captureRejections })` is refused
     * at compile time), so a truthy one reached here is named rather than ignored. */
    if (args != NULL && args->kind == SCR_DYN_ARR && args->v.arr.len > 0 && args->v.arr.items[0]->kind == SCR_DYN_OBJ) {
      const ScrDyn *cr = scr_dyn_obj_get(args->v.arr.items[0], "captureRejections", 17);
      if (cr != NULL && scr_dyn_truthy(cr)) {
        dyn_class_fence(cls, "`new` with the captureRejections option");
        return NULL;
      }
    }
    return scr_dyn_ee_ops->create(cls);
  }
  const ScrDynClassMember *m = dyn_class_static(cls, "%dynNew", 7);
  if (m == NULL || m->call == NULL) {
    dyn_class_fence(cls, "`new`");
    return NULL;
  }
  ScrDyn *av[1] = { (ScrDyn *)args };
  return m->call(NULL, av, 1, "new");
}


static bool dyn_err_key_is(const ScrStr *k, const char *lit, size_t n) {
  return k->len == n && memcmp(k->data, lit, n) == 0;
}

ScrDyn *dyn_cls_impl_err_get(ScrDyn *d, const ScrStr *key) {
  ScrError *e = (ScrError *)d->v.inst.o;
  /* An own property in the bag shadows the cell it names (a message or name
   * written with a non-string value lives there). */
  if (e->props != NULL && e->props->kind == SCR_DYN_OBJ &&
      scr_dyn_obj_key_present(e->props, key->data, key->len)) {
    return scr_dyn_obj_key_get(e->props, key->data, key->len); /* +1, or NULL when a getter threw */
  }
  if (dyn_err_key_is(key, "message", 7) || dyn_err_key_is(key, "name", 4)) {
    bool msg = key->data[0] == 'm';
    ScrStr *cell = msg ? e->message : e->name;
    if (cell != NULL) return scr_dyn_new_str(cell); /* retains */
    ScrStr *dflt = scr_str_new(msg ? "" : "Error", msg ? 0 : 5);
    ScrDyn *r = scr_dyn_new_str(dflt);
    scr_str_release(dflt);
    return r;
  }
  return scr_error_prop_get(e, (ScrStr *)key); /* code, stack, undefined */
}

void dyn_cls_impl_err_set(ScrDyn *d, const ScrStr *key, const ScrDyn *value) {
  ScrError *e = (ScrError *)d->v.inst.o;
  bool is_msg = dyn_err_key_is(key, "message", 7);
  bool is_name = dyn_err_key_is(key, "name", 4);
  bool is_code = dyn_err_key_is(key, "code", 4);
  if ((is_msg || is_name || is_code) && value->kind == SCR_DYN_STR) {
    ScrStr *s = scr_dyn_string_coerce((ScrDyn *)value);
    ScrStr **cell = is_msg ? &e->message : is_name ? &e->name : &e->code;
    ScrStr *old = *cell;
    *cell = s;
    scr_str_release(old);
    /* an assignment creates the own property, whatever the value; the mark records its place in the creation order */
    if (is_msg) scr_error_mark_own(e, 2);
    if (is_name) scr_error_mark_own(e, 0);
    if (is_code && old == NULL) scr_error_mark_own(e, 1);
    if (e->props != NULL && e->props->kind == SCR_DYN_OBJ) scr_dyn_key_delete(e->props, (ScrStr *)key);
    return;
  }
  scr_error_prop_set(e, (ScrStr *)key, (ScrDyn *)value);
}

bool dyn_cls_impl_err_has(const ScrDyn *d, const char *key, size_t key_len) {
  ScrError *e = (ScrError *)d->v.inst.o;
  if ((key_len == 7 && memcmp(key, "message", 7) == 0) || (key_len == 4 && memcmp(key, "name", 4) == 0) ||
      (key_len == 5 && memcmp(key, "stack", 5) == 0)) {
    return true;
  }
  /* a stamped or assigned code, or a class's own `code` field (a member row), which exists whatever it holds */
  if (key_len == 4 && memcmp(key, "code", 4) == 0 && (e->code != NULL || scr_dyn_objinst_member(d, "code", 4) != NULL)) return true;
  return e->props != NULL && e->props->kind == SCR_DYN_OBJ && scr_dyn_obj_key_present(e->props, key, key_len);
}

/* The assigned cells of an error that list as own ENUMERABLE keys, in creation order (ascending recorded position). Returns how
 * many (0..3). A class that declares the name itself lists it as its member row instead. */
typedef struct { int which; size_t pos; } ScrErrOwnSlot;
static size_t dyn_err_own_slots(const ScrDyn *v, const ScrError *e, ScrErrOwnSlot out[3]) {
  size_t n = 0;
  if (e->own_name && e->name != NULL && scr_dyn_objinst_member(v, "name", 4) == NULL) {
    out[n].which = 0;
    out[n++].pos = scr_error_own_pos(e, 0);
  }
  if (e->code != NULL && scr_dyn_objinst_member(v, "code", 4) == NULL) {
    out[n].which = 1;
    out[n++].pos = scr_error_own_pos(e, 1);
  }
  if (e->msg_at != 0 && e->message != NULL && scr_dyn_objinst_member(v, "message", 7) == NULL) {
    out[n].which = 2;
    out[n++].pos = scr_error_own_pos(e, 2);
  }
  for (size_t i = 1; i < n; i++) { /* insertion sort: at most three */
    ScrErrOwnSlot t = out[i];
    size_t j = i;
    while (j > 0 && out[j - 1].pos > t.pos) { out[j] = out[j - 1]; j--; }
    out[j] = t;
  }
  return n;
}

bool dyn_cls_impl_err_delete(ScrDyn *d, const ScrStr *key) {
  ScrError *e = (ScrError *)d->v.inst.o;
  if (dyn_err_key_is(key, "message", 7) || dyn_err_key_is(key, "name", 4) || dyn_err_key_is(key, "stack", 5) ||
      dyn_err_key_is(key, "code", 4)) {
    return false;
  }
  if (e->props != NULL && e->props->kind == SCR_DYN_OBJ) {
    /* The recorded creation positions of name/code/message count the bag's keys, so removing one that sits before them moves
     * them up by one: find its place in the merged order first. */
    size_t m = (size_t)-1;
    if (e->name_at != 0 || e->code_at != 0 || e->msg_at != 0) {
      ScrDyn *ks = scr_dyn_objwalk(e->props, SCR_OBJWALK_KEYS);
      if (ks != NULL) {
        ScrErrOwnSlot mk[3];
        const size_t nmk = dyn_err_own_slots(d, e, mk);
        size_t nmem = 0; /* the present member rows come first in the merged stream */
        const size_t nrows = scr_dyn_objinst_member_count(d);
        for (size_t i = 0; i < nrows; i++) {
          if (!scr_dyn_member_hidden(scr_dyn_objinst_member_at(d, i), d->v.inst.o)) nmem++;
        }
        size_t mi = 0;
        for (size_t bi = 0; bi < ks->v.arr.len; bi++) {
          while (mi < nmk && mk[mi].pos <= nmem + bi + mi) mi++;
          const ScrStr *ks_s = scr_dyn_str_value(ks->v.arr.items[bi]);
          if (ks_s->len == key->len && memcmp(ks_s->data, key->data, key->len) == 0) { m = nmem + bi + mi; break; }
        }
        scr_dyn_release(ks);
      } else if (scr_exc_pending()) {
        return false;
      }
    }
    bool r = scr_dyn_key_delete(e->props, (ScrStr *)key);
    if (r && m != (size_t)-1) {
      scr_error_own_pos_shift(e, m);
    }
    return r;
  }
  return true; /* nothing own by that name: Node answers true */
}

static ScrDyn *dyn_cls_ops_fn_get(const ScrDyn *d, const char *key, size_t key_len) {
  if (key_len == 9 && memcmp(key, "prototype", 9) == 0) {
    ScrDyn *p = dyn_class_prototype(d);
    if (p != NULL || scr_exc_pending()) return p;
  }
  {
    const ScrDyn *inner = dyn_cls_eval_inner(d);
    if (inner != NULL) {
      ScrDyn *s = dyn_eval_static_get(inner, key, key_len);
      if (s != NULL || scr_exc_pending()) return s;
      return NULL;
    }
  }
  /* A CLASS VALUE answers its statics first (dyn_class_static_get). */
  {
    const ScrDynClass *cls = dyn_cls_impl_of_value(d);
    if (cls != NULL) {
      ScrDyn *s = dyn_class_static_get(cls, key, key_len);
      if (s != NULL || scr_exc_pending()) return s;
    }
  }
  return NULL;
}

static ScrDyn *dyn_cls_ops_construct(const ScrDyn *fn, const ScrDyn *args, bool *handled) {
  *handled = true;
  {
    const ScrDyn *inner = dyn_cls_eval_inner(fn);
    if (inner != NULL) return dyn_eval_construct(inner, args);
  }
  /* A CLASS VALUE: the class's own constructor (dyn_class_construct). */
  {
    const ScrDynClass *cls = dyn_cls_impl_of_value(fn);
    if (cls != NULL) return dyn_class_construct(cls, args);
  }
  *handled = false;
  return NULL;
}

static bool dyn_cls_ops_set(ScrDyn *recv, const ScrStr *key, const ScrDyn *value) {
  if (recv->kind == SCR_DYN_FUNC && key->len == 9 && memcmp(key->data, "prototype", 9) == 0 &&
      (dyn_cls_eval_inner(recv) != NULL || dyn_cls_impl_of_value(recv) != NULL)) {
    /* A class's `prototype` is non-writable: a SLOPPY site ignores the assignment silently, a strict one throws V8's text. */
    if (scr_dyn_sloppy_write()) return true;
    ScrStr *txt = dyn_cls_ops_class_text(recv);
    const ScrDyn *in = dyn_cls_eval_inner(recv);
    const char *nm = in != NULL ? scr_dyn_objinst_class_of(in)->name : dyn_cls_impl_of_value(recv)->name;
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_puts(&b, "Cannot assign to read only property 'prototype' of function '");
    if (txt != NULL) scr_jb_write(&b, txt->data, txt->len);
    else {
      scr_jb_puts(&b, "class ");
      scr_jb_puts(&b, nm);
    }
    scr_jb_puts(&b, "'");
    scr_str_release(txt);
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
    return true;
  }
  if (recv->kind == SCR_DYN_OBJINST) {
    /* An emitter's own state cells (_events, _eventsCount, _maxListeners) are the registry's: a write would
     * land in the run-time property table (or a field) and shadow nothing Node's emitter reads, so the
     * write refuses loudly rather than diverge silently. */
    if (scr_dyn_ee_ops != NULL && scr_dyn_objinst_emitter(recv) != NULL && scr_dyn_ee_ops->is_state(key->data, key->len)) {
      if (!scr_dyn_ee_ops->state_set(scr_dyn_objinst_emitter(recv), key->data, key->len, value)) {
        scr_dyn_objinst_fence(recv, "assigning this EventEmitter state cell");
      }
      return true;
    }
    /* Node writes the instance's real field. The compiler lists one
     * synthesized member, `%dynSet(key, value): boolean`, on every class a
     * dyn box can hold (dynSetFn): it runs what the static side would have
     * run for the same write -- the field's checked store, a setter, the
     * run-time property table. true = taken. A class with no such member,
     * or a key nothing can hold, keeps the loud ladder: a write that
     * silently went nowhere is the one answer worse than a refusal (the
     * static_copy stance). */
    const ScrDynClassMember *ds = scr_dyn_objinst_meta(recv, SCR_META_DYNSET);
    if (ds != NULL && ds->call != NULL) {
      /* Writing a field `delete` removed re-creates the property at the END
       * of the key order in JS; the layout keeps declaration order, so the
       * list would come out wrong. Loud rather than reordered. */
      const ScrDynClassMember *rm = scr_dyn_objinst_member(recv, key->data, key->len);
      /* A field under a prototype-data name starts absent, so ITS first write is no re-adding (rm->value names the datum). */
      if (rm != NULL && rm->enumerable == 4 && rm->value == NULL && value != scr_dyn_absent() && scr_dyn_member_hidden(rm, recv->v.inst.o)) {
        scr_dyn_objinst_fence(recv, "re-adding a deleted field");
        return true;
      }
      ScrDyn *kd = scr_dyn_new_str((ScrStr *)key);
      ScrDyn *av[2] = { kd, (ScrDyn *)value };
      ScrDyn *r = ds->call(recv->v.inst.o, av, 2, "a property write");
      scr_dyn_release(kd);
      if (r == NULL) return true; /* the write threw */
      bool taken = r->kind == SCR_DYN_BOOL && r->v.b;
      scr_dyn_release(r);
      if (taken) return true;
    }
    /* An Error-rooted instance: the runtime's cells and expando bag. */
    if (scr_dyn_objinst_error_rooted(recv)) {
      dyn_cls_impl_err_set(recv, key, value);
      return true;
    }
    return false; /* the caller keeps the loud ladder */
  }
  if (recv->kind == SCR_DYN_FUNC && dyn_cls_eval_inner(recv) != NULL) {
    /* A write on an evaluation's class value: the evaluation's own static field or setter
     * (the inner box's %dynSet), else the loud ladder. */
    ScrDyn *inner = (ScrDyn *)dyn_cls_eval_inner(recv);
    if (dyn_cls_ops_set(inner, key, value)) return true;
    /* A name with no row is a NEW own property of the function object: the generic expando path takes it. */
    if (scr_dyn_objinst_member(inner, key->data, key->len) == NULL) return false;
    dyn_eval_fence(inner, "assigning a static member");
    return true;
  }
  if (recv->kind == SCR_DYN_FUNC && dyn_cls_impl_of_value(recv) != NULL) {
    /* A write on a CLASS VALUE: the class's own static field or setter
     * (%dynStaticSet), which answers false for a name it cannot hold -- an
     * inherited static would be an OWN property of this class in JS, and a
     * global cannot be -- and then keeps the loud ladder. */
    const ScrDynClass *cls = dyn_cls_impl_of_value(recv);
    const ScrDynClassMember *m = dyn_class_static(cls, "%dynStaticSet", 13);
    if (m != NULL && m->call != NULL) {
      ScrDyn *kd = scr_dyn_new_str((ScrStr *)key);
      ScrDyn *av[2] = { kd, (ScrDyn *)value };
      ScrDyn *r = m->call(NULL, av, 2, "a static write");
      scr_dyn_release(kd);
      if (r == NULL) return true; /* the write threw */
      bool taken = r->kind == SCR_DYN_BOOL && r->v.b;
      scr_dyn_release(r);
      if (taken) return true;
    }
    /* A name with no row (and a table that names every static) is a NEW own property: the expando path. */
    if (!cls->staticsOpaque && dyn_class_static(cls, key->data, key->len) == NULL) return false;
    dyn_class_fence(cls, "assigning a static member");
    return true;
  }
  return false;
}

/* -1: not ours (the caller's ladder runs); 0/1: the delete's answer. */
static int dyn_cls_ops_delete(ScrDyn *recv, const ScrStr *key) {
  if (recv->kind == SCR_DYN_OBJINST && scr_dyn_ee_ops != NULL && scr_dyn_objinst_emitter(recv) != NULL &&
      scr_dyn_ee_ops->is_state(key->data, key->len)) {
    scr_dyn_objinst_fence(recv, "'delete' of an EventEmitter state cell (_events, _eventsCount, _maxListeners)");
    return 0;
  }
  {
    /* The class's own `%dynDel(key): boolean` (dynDelFn) takes what a fixed
     * layout can hold -- a field whose slot admits undefined takes the
     * undefined arm, a run-time property table loses its key -- and
     * answers false for the rest, which fall to the ladder below. */
    /* A field held in a dyn slot is deleted by storing the ABSENT marker
     * (scr_dyn_absent) through the class's own checked write: every read
     * still sees undefined, and the own-key surfaces see a removed key. */
    {
      const ScrDynClassMember *fm = scr_dyn_objinst_member(recv, key->data, key->len);
      const ScrDynClassMember *ds = scr_dyn_objinst_meta(recv, SCR_META_DYNSET);
      if (fm != NULL && fm->enumerable == 4 && ds != NULL && ds->call != NULL) {
        ScrDyn *kd = scr_dyn_new_str((ScrStr *)key);
        ScrDyn *av[2] = { kd, scr_dyn_absent() };
        ScrDyn *r = ds->call(recv->v.inst.o, av, 2, "'delete'");
        scr_dyn_release(kd);
        if (r == NULL) return 0; /* the store threw */
        scr_dyn_release(r);
        return 1;
      }
    }
    const ScrDynClassMember *dd = scr_dyn_objinst_member(recv, "%dynDel", 7);
    if (dd != NULL && dd->call != NULL) {
      ScrDyn *kd = scr_dyn_new_str((ScrStr *)key);
      ScrDyn *av[1] = { kd };
      ScrDyn *r = dd->call(recv->v.inst.o, av, 1, "'delete'");
      scr_dyn_release(kd);
      if (r == NULL) return 0; /* the delete threw */
      bool taken = r->kind == SCR_DYN_BOOL && r->v.b;
      scr_dyn_release(r);
      if (taken) return 1;
    }
  }
  if (scr_dyn_objinst_member(recv, key->data, key->len) == NULL && scr_dyn_objinst_error_rooted(recv) &&
      dyn_cls_impl_err_delete(recv, key)) {
    return 1;
  }
  return -1;
}

/* The run-time property table (%props) of an instance whose class carries one (rt_root 3 or 4):
 * +1, or NULL when the table is not created yet. The table is an OBJ whose enumerable entries are
 * the run-time keys; its own key order is the insertion order Node uses. */
static ScrDyn *dyn_cls_props_bag(const ScrDyn *v) {
  const ScrDynClassMember *m = scr_dyn_objinst_meta(v, SCR_META_PROPS);
  if (m == NULL || m->get == NULL) return NULL;
  ScrDyn *b = m->get(v->v.inst.o); /* +1; NULL only when a read threw (none for a hidden field) */
  if (b == NULL) return NULL;
  if (b->kind != SCR_DYN_OBJ) {
    scr_dyn_release(b);
    return NULL;
  }
  return b;
}

/* True when `k` (a dyn string) is already in `keys`. */
static bool dyn_keys_has(const ScrDyn *keys, const ScrDyn *k) {
  const ScrStr *ks = scr_dyn_str_value(k);
  for (size_t i = 0; i < keys->v.arr.len; i++) {
    const ScrDyn *e = keys->v.arr.items[i];
    const ScrStr *es = scr_dyn_str_value(e);
    if (es->len == ks->len && memcmp(es->data, ks->data, ks->len) == 0) return true;
  }
  return false;
}

/* The ENUMERABLE keys of a run-time property table, in its own key order (+1 array of +1 strings).
 * A table entry's value is a descriptor row (data flag, value, getter, setter, enumerable): an entry
 * whose row says enumerable 0 is not listed, whatever the OBJ layer would say about it. */
static ScrDyn *dyn_bag_keys(const ScrDyn *bag) {
  ScrDyn *out = scr_dyn_new_arr();
  size_t *ord = scr_dyn_obj_key_order(bag);
  const size_t n = bag->v.obj.len;
  for (size_t oi = 0; oi < n; oi++) {
    const ScrDynEntry *e = &bag->v.obj.entries[ord != NULL ? ord[oi] : oi];
    const ScrDyn *q = e->value;
    if (e->key == NULL || q == NULL) continue;
    if (!e->plain_prop) { /* a plain entry is the default (enumerable) data property; any other is a row */
      if (q->kind != SCR_DYN_ARR) continue;
      if (!(q->v.arr.len >= 5 && scr_dyn_truthy(q->v.arr.items[4]))) continue;
    }
    scr_dyn_arr_push(out, dyn_cls_objwalk_key(e->key, e->key_len));
  }
  free(ord);
  return out;
}

/* Object.keys (and for-in's own keys) of an instance whose class carries a run-time property
 * table: the EventEmitter's own three keys when the chain roots in EventEmitter (rt_root 3), then
 * the enumerable declared and inferred members in creation order, then the table's enumerable keys
 * in insertion order. A key listed already (a table key that re-defines a member) keeps its first
 * place, as JS's [[OwnPropertyKeys]] does. */
static ScrDyn *dyn_cls_props_keys(const ScrDyn *v) {
  ScrDyn *keys = scr_dyn_new_arr();
  if (scr_dyn_objinst_class_of(v)->rt_root == 3) {
    static const char *const pre[] = {"_events", "_eventsCount", "_maxListeners"};
    for (size_t i = 0; i < 3; i++) scr_dyn_arr_push(keys, dyn_cls_objwalk_key(pre[i], strlen(pre[i])));
  }
  const size_t nm = scr_dyn_objinst_member_count(v);
  for (size_t i = 0; i < nm; i++) {
    const ScrDynClassMember *m = scr_dyn_objinst_member_at(v, i);
    if (scr_dyn_member_hidden(m, v->v.inst.o)) continue;
    ScrDyn *k = dyn_cls_objwalk_key(m->name, m->len);
    if (dyn_keys_has(keys, k)) scr_dyn_release(k);
    else scr_dyn_arr_push(keys, k); /* the array takes the +1 */
  }
  ScrDyn *bag = dyn_cls_props_bag(v);
  if (bag != NULL) {
    ScrDyn *bk = dyn_bag_keys(bag);
    scr_dyn_release(bag);
    for (size_t i = 0; i < bk->v.arr.len; i++) {
      ScrDyn *k = bk->v.arr.items[i];
      if (dyn_keys_has(keys, k)) continue;
      scr_dyn_arr_push(keys, scr_dyn_retain(k));
    }
    scr_dyn_release(bk);
  }
  return keys;
}

static ScrDyn *dyn_cls_ops_walk_error(const ScrDyn *v, ScrObjWalk mode) {
  const unsigned char rt = scr_dyn_objinst_class_of(v)->rt_root;
  if (rt == 3 || rt == 4 || rt == 6 || rt == 8) {
    /* A run-time property table's keys are listed here (dyn_cls_props_keys); values and entries
     * keep the loud fence, since the table's values are not a row of the class. */
    if (mode != SCR_OBJWALK_KEYS) {
      scr_dyn_objinst_fence(v, mode == SCR_OBJWALK_VALUES ? "Object.values" : "Object.entries");
      return NULL;
    }
    return dyn_cls_props_keys(v);
  }
  if (rt != 0) {
    /* A class rooted in the runtime's EventEmitter has the own enumerable keys _events,
     * _eventsCount and _maxListeners ahead of the program's fields. The key LIST is a fact of
     * the class (the values are the emitter's own state, which no row states), so Object.keys
     * answers it; values, entries and every class rooted in a stream (whose prefix is far
     * larger) or carrying a run-time property table keep the loud fence rather than a silently
     * short answer. */
    if (scr_dyn_objinst_class_of(v)->rt_root != 1 || mode != SCR_OBJWALK_KEYS) {
      scr_dyn_objinst_fence(v, mode == SCR_OBJWALK_KEYS ? "Object.keys" : mode == SCR_OBJWALK_VALUES ? "Object.values" : "Object.entries");
      return NULL;
    }
    ScrDyn *keys = scr_dyn_new_arr();
    static const char *const pre[] = {"_events", "_eventsCount", "_maxListeners"};
    for (size_t i = 0; i < 3; i++) scr_dyn_arr_push(keys, dyn_cls_objwalk_key(pre[i], strlen(pre[i])));
    const size_t nm = scr_dyn_objinst_member_count(v);
    for (size_t i = 0; i < nm; i++) {
      const ScrDynClassMember *m = scr_dyn_objinst_member_at(v, i);
      if (scr_dyn_member_hidden(m, v->v.inst.o)) continue;
      scr_dyn_arr_push(keys, dyn_cls_objwalk_key(m->name, m->len));
    }
    return keys;
  }
  ScrDyn *out = scr_dyn_new_arr();
  {
    /* An Error's own ENUMERABLE keys, in the order Node lists them -- creation order:
     *   - the class's DECLARED fields first, in declaration order (the field initialisers run before any later assignment);
     *   - then, merged by the position each was CREATED at (ScrError.name_at/code_at/msg_at, scr_error_mark_own), the cells the
     *     program ASSIGNED -- `name` (once assigned, even to the canonical value), `code` (assigned, or stamped by the throw
     *     site, which Node also makes own and enumerable) and a `message` an assignment created over an absent one -- and the
     *     expando bag's keys.
     * `message` constructed with the error and `stack` are own NON-enumerable and never listed; a class that declares `name`,
     * `code` or `message` itself has the member row, which is the same slot: listed once, there. */
    ScrError *e = (ScrError *)v->v.inst.o;
    /* The stream is: the class's present member rows (declared fields exist from construction; a JS constructor's inferred fields exist once
     * assigned), then the expando bag's keys; the assigned cells are merged into it by the position each was created at. */
    const size_t nm = scr_dyn_objinst_member_count(v);
    size_t nmem = 0;
    for (size_t i = 0; i < nm; i++) {
      if (!scr_dyn_member_hidden(scr_dyn_objinst_member_at(v, i), v->v.inst.o)) nmem++;
    }
    ScrDyn *bag = NULL;
    if (e->props != NULL && e->props->kind == SCR_DYN_OBJ) {
      bag = scr_dyn_objwalk(e->props, mode);
      if (bag == NULL) {
        scr_dyn_release(out);
        return NULL;
      }
    }
    ScrErrOwnSlot mk[3];
    const size_t nmk = dyn_err_own_slots(v, e, mk);
    const size_t nb = bag != NULL ? bag->v.arr.len : 0;
    size_t mem_i = 0, mem_done = 0, bi = 0, mi = 0;
    while (mem_done < nmem || bi < nb || mi < nmk) {
      const size_t at = mem_done + bi + mi;
      if (mi < nmk && (mk[mi].pos <= at || (mem_done >= nmem && bi >= nb))) {
        const ScrStr *cell = mk[mi].which == 0 ? e->name : mk[mi].which == 1 ? e->code : e->message;
        const char *kn = mk[mi].which == 0 ? "name" : mk[mi].which == 1 ? "code" : "message";
        ScrDyn *cv = scr_dyn_new_str((ScrStr *)cell);
        scr_dyn_objwalk_push(out, mode, kn, strlen(kn), cv);
        scr_dyn_release(cv);
        mi++;
      } else if (mem_done < nmem) {
        const ScrDynClassMember *m = scr_dyn_objinst_member_at(v, mem_i++);
        if (scr_dyn_member_hidden(m, v->v.inst.o)) continue;
        mem_done++;
        if (mode == SCR_OBJWALK_KEYS) {
          scr_dyn_arr_push(out, dyn_cls_objwalk_key(m->name, m->len));
          continue;
        }
        ScrDyn *val = m->get(v->v.inst.o);
        if (val == NULL) {
          if (bag != NULL) scr_dyn_release(bag);
          scr_dyn_release(out);
          return NULL;
        }
        scr_dyn_objwalk_push(out, mode, m->name, m->len, val);
        scr_dyn_release(val);
      } else {
        scr_dyn_arr_push(out, scr_dyn_retain(bag->v.arr.items[bi++]));
      }
    }
    if (bag != NULL) scr_dyn_release(bag);
    return out;
  }
}

static bool dyn_cls_ops_error_rooted(const ScrDyn *d) {
  if (d == NULL || d->kind != SCR_DYN_OBJINST) return false;
  return scr_dyn_objinst_class_of(d)->errorRooted;
}

static bool dyn_cls_ops_error_instanceof(const ScrDyn *d, int k) {
  if (!dyn_cls_ops_error_rooted(d)) return false;
  size_t pre = scr_dyn_objinst_pre(d);
  return scr_error_vts[k].pre <= pre && pre <= scr_error_vts[k].post;
}

/* ── ToPrimitive over a class instance that DECLARES valueOf or toString ──
 * Moved here from scr_json.c so a program that declares no class never links
 * it. The member table carries the methods (scr_dyn_objinst_member, which reads
 * the instance's own class), so the answer is the same whichever spelling
 * reached it. OrdinaryToPrimitive: the STRING hint runs toString then valueOf,
 * the DEFAULT and NUMBER hints run valueOf then toString. A missing user method
 * falls through to the next one; the built-in table answers once both are gone
 * (scr_dyn_objinst_builtin_prim). A method that throws leaves the exception
 * pending and answers NULL. */
/* A primitive answer (the same kinds scr_json.c's scr_dyn_is_prim names). */
static bool dyn_cls_is_prim(const ScrDyn *d) {
  switch (d->kind) {
  case SCR_DYN_NUM:
  case SCR_DYN_STR:
  case SCR_DYN_BOOL:
  case SCR_DYN_NULL:
  case SCR_DYN_UNDEF: return true;
  default: return false;
  }
}

/* A callable answer: a function box, or a function held by the island engine. */
static bool dyn_cls_is_callable(const ScrDyn *v) {
  return v->kind == SCR_DYN_FUNC || (v->kind == SCR_DYN_JSVAL && scr_dyn_isl_typeof_is(v, "function"));
}

/* One ToPrimitive step over the member row `m` (Node's OrdinaryToPrimitive
 * Get-then-Call). A METHOD row runs with the instance as the receiver, the entry
 * the dyn method call uses. A DATA row (a declared field, or an accessor read
 * through its getter) is read, and when its value is callable it runs with the
 * instance as `this`; a non-callable value is skipped. Borrows the instance; +1
 * primitive (or BigInt), or NULL: with the exception pending when a member threw,
 * otherwise when the step did not answer a primitive. */
static ScrDyn *dyn_cls_toprim_step(const ScrDyn *d, const ScrDynClassMember *m, const char *name) {
  if (m == NULL) return NULL; /* no row: nothing to call */
  ScrDyn *r = NULL;
  if (m->call != NULL) {
    r = m->call(d->v.inst.o, NULL, 0, name);
  } else {
    ScrDyn *fv = m->get != NULL ? m->get(d->v.inst.o) : NULL; /* +1; NULL: the read threw */
    if (fv == NULL) return NULL;
    if (dyn_cls_is_callable(fv)) {
      scr_dyn_this_push_dyn(d);
      r = scr_dyn_call(fv, NULL, 0, name);
      scr_dyn_this_pop();
    }
    scr_dyn_release(fv);
  }
  if (r == NULL) return NULL; /* threw (pending), or not callable */
  if (dyn_cls_is_prim(r) || r->kind == SCR_DYN_BIG) return r; /* +1 */
  scr_dyn_release(r); /* an object answer: OrdinaryToPrimitive goes on */
  return NULL;
}

/* ToPrimitive over a class instance, in OrdinaryToPrimitive order. The STRING hint
 * asks toString then valueOf; DEFAULT and NUMBER ask valueOf then toString. A member
 * row is read by name through the table, so an own FIELD holding a function answers
 * exactly as a method does, and a field holding a non-callable value is skipped.
 * With no toString row, Object.prototype.toString answers a primitive and the chain
 * stops at the built-in table. With a toString row and no primitive answer, the
 * chain is exhausted: TypeError. */
static ScrDyn *dyn_cls_objinst_to_primitive(const ScrDyn *d, int hint) {
  const ScrDynClassMember *tm = scr_dyn_objinst_member(d, "toString", 8);
  const ScrDynClassMember *vm = scr_dyn_objinst_member(d, "valueOf", 7);
  ScrDyn *r;
  if (hint == SCR_TOPRIM_STRING) {
    if (tm == NULL) return scr_dyn_objinst_builtin_prim(d);
    r = dyn_cls_toprim_step(d, tm, "toString");
    if (r != NULL || scr_exc_pending()) return r;
    r = dyn_cls_toprim_step(d, vm, "valueOf");
    if (r != NULL || scr_exc_pending()) return r;
  } else {
    r = dyn_cls_toprim_step(d, vm, "valueOf");
    if (r != NULL || scr_exc_pending()) return r;
    if (tm == NULL) return scr_dyn_objinst_builtin_prim(d);
    r = dyn_cls_toprim_step(d, tm, "toString");
    if (r != NULL || scr_exc_pending()) return r;
  }
  static const char msg[] = "Cannot convert object to primitive value";
  scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
  return NULL;
}

/* util.format %s over a class instance: Node's hasBuiltInToString asks whether
 * `value.toString` is a function. A method row is one; so is a data row holding a
 * callable (the instance's own property). Returns 1 when it is, 0 when not, and 2
 * when reading the field threw (the exception stays pending). */
static int dyn_cls_objinst_user_tostring(const ScrDyn *d) {
  const ScrDynClassMember *cm = scr_dyn_objinst_member(d, "toString", 8);
  if (cm == NULL) return 0;
  if (cm->call != NULL) return 1;
  ScrDyn *fv = cm->get != NULL ? cm->get(d->v.inst.o) : NULL;
  if (fv == NULL) return scr_exc_pending() ? 2 : 0;
  int user = dyn_cls_is_callable(fv) ? 1 : 0;
  scr_dyn_release(fv);
  return user;
}

/* ToString(object) for a class instance: ToPrimitive with the STRING hint, then
 * ToString of the primitive. A class with no member table and no Error root has
 * no protocol at all: the built-in fence answers (String()'s wording). */
static ScrStr *dyn_cls_objinst_to_string(const ScrDyn *d) {
  if (!scr_dyn_objinst_has_members(d) && !scr_dyn_objinst_error_rooted(d)) return scr_dyn_objinst_builtin_string(d);
  ScrDyn *p = dyn_cls_objinst_to_primitive(d, SCR_TOPRIM_STRING);
  if (p == NULL) return scr_str_new("", 0); /* pending */
  ScrStr *ps = scr_dyn_string_coerce(p);
  scr_dyn_release(p);
  return ps;
}

static int dyn_cls_objinst_props_has(const ScrDyn *d, const ScrStr *key) {
  const unsigned char rt = scr_dyn_objinst_class_of(d)->rt_root;
  if (rt != 3 && rt != 4 && rt != 6 && rt != 8) return -1;
  ScrDyn *bag = dyn_cls_props_bag(d);
  if (bag == NULL) return 0;
  const ScrDyn *e = scr_dyn_obj_get(bag, key->data, key->len);
  scr_dyn_release(bag);
  return e != NULL ? 1 : 0;
}

/* A data row's value (+1) read straight off the table row; NULL for an accessor row (*acc set) or a missing key. scr_cls_props_get lives in
 * the dyn-invoke unit, which this unit cannot assume is linked. */
static ScrDyn *dyn_bag_data_get(const ScrDyn *bag, const char *k, size_t klen, bool *acc) {
  const ScrDynEntry *pe = scr_dyn_props_find(bag, k, klen);
  if (pe == NULL) return NULL;
  if (pe->plain_prop) return scr_dyn_retain(pe->value);
  const ScrDyn *ent = pe->value;
  if (ent->kind != SCR_DYN_ARR || ent->v.arr.len != 5) return NULL;
  if (!scr_dyn_truthy(ent->v.arr.items[0])) {
    if (acc != NULL) *acc = true;
    return NULL;
  }
  return scr_dyn_retain(ent->v.arr.items[1]);
}

/* A member the instance answers that no member row lists: a key of its run-time table (a function stored under a run-time key), or a
 * member of the class's prototype table (a computed write on `C.prototype`, answered through the synthesized %dynProto* rows).
 * +1, or NULL when there is none. */
static ScrDyn *dyn_cls_objinst_extra_get(const ScrDyn *d, const char *k, size_t klen) {
  ScrDyn *bag = dyn_cls_props_bag(d);
  if (bag != NULL) {
    const ScrDynEntry *pe = scr_dyn_props_find(bag, k, klen);
    if (pe != NULL && (pe->plain_prop || (pe->value->kind == SCR_DYN_ARR && pe->value->v.arr.len == 5))) {
      ScrDyn *v = dyn_bag_data_get(bag, k, klen, NULL); /* an accessor row is not answered here (NULL: the caller's own miss) */
      scr_dyn_release(bag);
      return v;
    }
    scr_dyn_release(bag);
  }
  const ScrDynClassMember *h = scr_dyn_objinst_member(d, "%dynProtoHas", 12);
  const ScrDynClassMember *g = scr_dyn_objinst_member(d, "%dynProtoGet", 12);
  if (h == NULL || g == NULL || h->call == NULL || g->call == NULL) return NULL;
  ScrStr *ks = scr_str_new(k, klen);
  ScrDyn *kd = scr_dyn_new_str(ks);
  scr_str_release(ks);
  ScrDyn *av[1] = { kd };
  ScrDyn *r = h->call(d->v.inst.o, av, 1, "a prototype lookup");
  bool has = r != NULL && r->kind == SCR_DYN_BOOL && r->v.b;
  if (r != NULL) scr_dyn_release(r);
  ScrDyn *out = has ? g->call(d->v.inst.o, av, 1, "a prototype lookup") : NULL;
  scr_dyn_release(kd);
  return out;
}

/* The enumerable keys of the class's prototype table (+1 array), or NULL: what for-in lists after the own keys. */
static ScrDyn *dyn_cls_objinst_proto_keys(const ScrDyn *d) {
  const ScrDynClassMember *kr = scr_dyn_objinst_member(d, "%dynProtoKeys", 13);
  if (kr == NULL || kr->call == NULL) return NULL;
  ScrDyn *r = kr->call(d->v.inst.o, NULL, 0, "a prototype lookup");
  if (r != NULL && r->kind != SCR_DYN_ARR) { scr_dyn_release(r); return NULL; }
  return r;
}

static bool dyn_row_is_marker(const ScrDyn *q) {
  return q != NULL && q->kind == SCR_DYN_ARR && q->v.arr.len == 6;
}

/* The own-property snapshot (scr_runtime.h). Marker mode: the table was written with field markers, so ITS insertion order is the
 * creation order of every own key (a marker names a field, a plain row a table key). Legacy mode (no marker: a class the lowering
 * never noted): the member rows in their own order, then the table keys. */
static ScrDyn *dyn_cls_objinst_snapshot(const ScrDyn *v, bool *unsup) {
  *unsup = false;
  const unsigned char rt = scr_dyn_objinst_class_of(v)->rt_root;
  if ((rt != 4 && rt != 6 && rt != 8) || scr_dyn_objinst_error_rooted(v)) { *unsup = true; return NULL; }
  const size_t nm = scr_dyn_objinst_member_count(v);
  for (size_t i = 0; i < nm; i++) {
    const ScrDynClassMember *m = scr_dyn_objinst_member_at(v, i);
    if (m->len > 7 && memcmp(m->name, "Symbol(", 7) == 0) { *unsup = true; return NULL; } /* a symbol-keyed field: the key is not a string */
  }
  ScrDyn *out = scr_dyn_new_obj();
  ScrDyn *bag = dyn_cls_props_bag(v);
  bool marked = false;
  if (bag != NULL) {
    for (size_t i = 0; i < bag->v.obj.len && !marked; i++) marked = !bag->v.obj.entries[i].plain_prop && dyn_row_is_marker(bag->v.obj.entries[i].value);
  }
  bool ok = true;
  if (marked) {
    size_t *ord = scr_dyn_obj_key_order(bag);
    (void)ord; /* insertion order is what matters here; integer-first projection happens on the OBJ below */
    free(ord);
    for (size_t i = 0; i < bag->v.obj.len && ok; i++) {
      const ScrDynEntry *e = &bag->v.obj.entries[i];
      const ScrDyn *q = e->value;
      if (e->key == NULL || q == NULL) continue;
      if (!e->plain_prop && (q->kind != SCR_DYN_ARR || q->v.arr.len < 5)) continue;
      ScrDyn *val = NULL;
      if (!e->plain_prop && dyn_row_is_marker(q)) {
        const ScrDynClassMember *m = scr_dyn_objinst_member(v, e->key, e->key_len);
        if (m == NULL || m->get == NULL || m->call != NULL || !m->enumerable) continue;
        val = m->get(v->v.inst.o);
        if (val == NULL) { ok = false; break; }
      } else {
        if (!e->plain_prop && !scr_dyn_truthy(q->v.arr.items[4])) continue;
        bool acc = false;
        val = dyn_bag_data_get(bag, e->key, e->key_len, &acc);
        if (val == NULL) { if (acc) *unsup = true; ok = false; break; } /* an accessor row: the loud fence */
      }
      scr_dyn_obj_set(out, e->key, e->key_len, val);
    }
  } else {
    for (size_t i = 0; i < nm && ok; i++) {
      const ScrDynClassMember *m = scr_dyn_objinst_member_at(v, i);
      if (scr_dyn_member_hidden(m, v->v.inst.o)) continue;
      ScrDyn *val = m->get(v->v.inst.o);
      if (val == NULL) { ok = false; break; }
      scr_dyn_obj_set(out, m->name, m->len, val);
    }
    if (ok && bag != NULL) {
      ScrDyn *bk = dyn_bag_keys(bag);
      for (size_t i = 0; i < bk->v.arr.len && ok; i++) {
        const ScrStr *ks = scr_dyn_str_value(bk->v.arr.items[i]);
        if (scr_dyn_obj_get(out, ks->data, ks->len) != NULL) continue;
        bool acc = false;
        ScrDyn *val = dyn_bag_data_get(bag, ks->data, ks->len, &acc);
        if (val == NULL) { if (acc) *unsup = true; ok = false; break; }
        scr_dyn_obj_set(out, ks->data, ks->len, val);
      }
      scr_dyn_release(bk);
    }
  }
  if (bag != NULL) scr_dyn_release(bag);
  if (!ok) { scr_dyn_release(out); return NULL; }
  return out;
}

static bool dyn_cls_objinst_own_shadows(const ScrDyn *d, const char *k, size_t klen) {
  const unsigned char rt = scr_dyn_objinst_class_of(d)->rt_root;
  if (rt != 3 && rt != 4 && rt != 6 && rt != 8) return false;
  ScrDyn *bag = dyn_cls_props_bag(d);
  if (bag == NULL) return false;
  const ScrDyn *e = scr_dyn_obj_get(bag, k, klen);
  scr_dyn_release(bag);
  return e != NULL;
}

static ScrDyn *dyn_cls_impl_prototype(const ScrDynClass *cls) {
  ScrDyn *box = dyn_cls_impl_box(cls); /* +1 */
  ScrDyn *P = dyn_class_prototype(box); /* +1 or NULL */
  scr_dyn_release(box);
  return P;
}

static int dyn_cls_impl_static_accessor(const ScrDyn *v, const char *key, size_t key_len, ScrDyn **getter, ScrDyn **setter) {
  if (dyn_cls_eval_inner(v) != NULL) return 0;
  const ScrDynClass *cls = dyn_cls_impl_of_value(v);
  if (cls == NULL) return 0;
  const ScrDynClassMember *m = dyn_class_static(cls, key, key_len);
  if (m == NULL || (m->accl & 1u) == 0) return 0;
  if (((m->accl >> 2) & 3u) != 0) return 2; /* declared by a base class: an own property of the base, not of this class value */
  const char *kname = m->name;
  if ((m->accl & 0x10u) == 0 && m->get != NULL) *getter = dyn_proto_fn_value(cls, m, 1, kname, m->len, 1);
  if ((m->accl & 0x12u) != 0) *setter = dyn_proto_fn_value(cls, m, 2, kname, m->len, 1);
  return 1;
}

static const ScrDynClassOps dyn_cls_ops_impl = {
  .class_box = dyn_cls_impl_box, .class_of_value = dyn_cls_impl_of_value,
  .error_get = dyn_cls_impl_err_get, .error_set = dyn_cls_impl_err_set, .error_has = dyn_cls_impl_err_has, .error_delete = dyn_cls_impl_err_delete,
  .fn_get = dyn_cls_ops_fn_get, .construct = dyn_cls_ops_construct, .set = dyn_cls_ops_set, .objinst_delete = dyn_cls_ops_delete, .walk_error = dyn_cls_ops_walk_error,
  .error_rooted = dyn_cls_ops_error_rooted, .error_instanceof = dyn_cls_ops_error_instanceof,
  .objinst_to_primitive = dyn_cls_objinst_to_primitive, .objinst_to_string = dyn_cls_objinst_to_string, .objinst_user_tostring = dyn_cls_objinst_user_tostring,
  .eval_inner = dyn_cls_eval_inner, .instance_of = dyn_cls_ops_instance_of, .class_walk = dyn_cls_ops_class_walk, .class_text = dyn_cls_ops_class_text, .is_class_proto = dyn_cls_ops_is_class_proto,
  .objinst_props_has = dyn_cls_objinst_props_has,
  .objinst_own_shadows = dyn_cls_objinst_own_shadows,
  .objinst_snapshot = dyn_cls_objinst_snapshot,
  .objinst_extra_get = dyn_cls_objinst_extra_get,
  .objinst_proto_keys = dyn_cls_objinst_proto_keys,
  .class_value_of = dyn_cls_impl_box,
  .class_prototype = dyn_cls_impl_prototype,
  .class_static_accessor = dyn_cls_impl_static_accessor,
};

void scr_dyn_class_install(void) { scr_dyn_class_ops = &dyn_cls_ops_impl; }


/* ── for-in over an EventEmitter subclass: the inherited enumerable keys ────────
 * ECMAScript EnumerateObjectProperties visits an instance's own enumerable keys,
 * then the enumerable keys of each prototype up the chain, once per name. For an
 * EventEmitter subclass the chain reaches EventEmitter.prototype, whose enumerable
 * string keys are the 15 below, in Node's order (for (k in EventEmitter.prototype)
 * on the pinned Node, v24.15.0). Object.keys, JSON and util.inspect do NOT walk the
 * chain, so only for-in uses this. A subclass member of the same name shadows the
 * prototype key (JS skips a shadowed name, enumerable or not).
 * packages/compiler/test/runtime-proto-keys.test.ts fails if Node's list changes. */
static const char *const SCR_EE_PROTO_KEYS[] = {
  /* the first three are the emitter's own state (the prototype carries them too): an instance
   * lists them as its own keys, so the appended walk skips them (scr_dyn_forin_keys). */
  "_events", "_eventsCount", "_maxListeners",
  "setMaxListeners", "getMaxListeners", "emit", "addListener", "on", "prependListener", "once",
  "prependOnceListener", "removeListener", "off", "removeAllListeners", "listeners", "rawListeners",
  "listenerCount", "eventNames",
};
#define SCR_EE_PROTO_KEY_COUNT (sizeof SCR_EE_PROTO_KEYS / sizeof SCR_EE_PROTO_KEYS[0])

/* EventEmitter.prototype (one process object): the three own enumerable state keys, then the member functions the dyn view of an
 * emitter instance already answers (one interned function per member, `on` is `addListener`), in Node's key order. */
static ScrDyn *dyn_ee_proto_cache = NULL;
static void dyn_ee_proto_teardown(void) {
  scr_dyn_release(dyn_ee_proto_cache);
  dyn_ee_proto_cache = NULL;
}
static ScrDyn *dyn_ee_proto(void) {
  if (dyn_ee_proto_cache == NULL) {
    if (scr_dyn_ee_ops == NULL) return NULL;
    ScrDyn *p = scr_dyn_new_obj();
    for (size_t i = 0; i < SCR_EE_PROTO_KEY_COUNT; i++) {
      const char *nm = SCR_EE_PROTO_KEYS[i];
      size_t nl = strlen(nm);
      ScrDyn *v = i == 1 ? scr_dyn_new_num(0) : (i == 0 || i == 2) ? scr_dyn_retain(scr_dyn_undefined()) : scr_dyn_ee_ops->value(nm, nl);
      if (v == NULL) continue;
      scr_dyn_obj_set(p, nm, nl, v); /* the object owns the +1 */
    }
    dyn_ee_proto_cache = p;
    scr_atexit(dyn_ee_proto_teardown);
  }
  return scr_dyn_retain(dyn_ee_proto_cache);
}

static bool ee_proto_key_index(const char *s, size_t n, size_t *idx) {
  for (size_t i = 0; i < SCR_EE_PROTO_KEY_COUNT; i++) {
    if (strlen(SCR_EE_PROTO_KEYS[i]) == n && memcmp(SCR_EE_PROTO_KEYS[i], s, n) == 0) {
      *idx = i;
      return true;
    }
  }
  return false;
}

/* True for an instance whose chain is rooted in the runtime's EventEmitter. */
static bool ee_rooted_instance(const ScrDyn *v) {
  return v != NULL && v->kind == SCR_DYN_OBJINST && scr_dyn_objinst_class_of(v)->rt_root == 1;
}

/* An instance whose chain roots in EventEmitter, with or without a run-time property table (rt_root 1 or 3):
 * the inherited EventEmitter.prototype keys are visited. */
static bool ee_keys_instance(const ScrDyn *v) {
  if (v == NULL || v->kind != SCR_DYN_OBJINST) return false;
  const unsigned char rt = scr_dyn_objinst_class_of(v)->rt_root;
  return rt == 1 || rt == 3 || rt == 5 || rt == 6 || rt == 7 || rt == 8; /* 5-8: a grafted class whose emitter keys are member rows */
}

/* An instance with a run-time property table (rt_root 3 or 4). */
static bool props_instance(const ScrDyn *v) {
  if (v == NULL || v->kind != SCR_DYN_OBJINST) return false;
  const unsigned char rt = scr_dyn_objinst_class_of(v)->rt_root;
  return rt == 3 || rt == 4 || rt == 6 || rt == 8;
}

static ScrDyn *dyn_forin_keys_core(const ScrDyn *v) {
  ScrDyn *keys = scr_dyn_obj_keys(v);
  /* A native handle's inherited enumerable members (a Stats box's prototype, listed by its unit). */
  if (keys != NULL && v->kind == SCR_DYN_HANDLE && scr_handle_forin_hook != NULL && keys->kind == SCR_DYN_ARR) {
    scr_handle_forin_hook(v, keys);
  }
  if (keys == NULL || !ee_keys_instance(v)) return keys;
  /* [0..2] are the emitter's own keys, listed already for a class rooted in EventEmitter; a grafted class lists them
   * as member rows once EventEmitter.call(this) ran, and before that they are the prototype's own enumerable keys. */
  const unsigned char rtk = scr_dyn_objinst_class_of(v)->rt_root;
  const bool grafted = rtk == 5 || rtk == 6 || rtk == 7 || rtk == 8;
  for (size_t i = grafted ? 0 : 3; i < SCR_EE_PROTO_KEY_COUNT; i++) {
    const char *name = SCR_EE_PROTO_KEYS[i];
    const size_t len = strlen(name);
    const ScrDynClassMember *sm = scr_dyn_objinst_member(v, name, len);
    if (sm != NULL && !scr_dyn_member_hidden(sm, v->v.inst.o)) continue; /* shadowed by a live member */
    scr_dyn_arr_push(keys, dyn_cls_objwalk_key(name, len));
  }
  return keys;
}

/* A field row with prototype data (row->value) whose field is still unset: the name is an enumerable INHERITED property. */
static bool dyn_cls_datum_member_unset(const ScrDyn *v, const ScrDynClassMember *m) {
  return m->value != NULL && m->get != NULL && m->name[0] != '%' && m->enumerable >= 2 && scr_dyn_member_hidden(m, v->v.inst.o);
}

/* The enumerable keys a plain object inherits along its [[Prototype]] chain, appended after its own: per level in Object.keys order (array
 * indices ascending, then strings in insertion order), nearer levels first, and a key any nearer level has as an OWN property of any kind
 * (a non-enumerable or accessor one included) shadows the farther one, exactly as the spec's EnumerateObjectProperties does. An object with
 * no prototype link costs one load. */
__attribute__((noinline)) static void dyn_forin_append_inherited(const ScrDyn *v, ScrDyn *keys) {
  const ScrDyn *p = scr_dyn_ext(v)->proto;
  for (int depth = 0; p != NULL && p->kind == SCR_DYN_OBJ && depth < 256; depth++, p = scr_dyn_ext(p)->proto) {
    ScrDyn *pk = scr_dyn_obj_keys(p);
    if (pk == NULL) continue;
    if (pk->kind == SCR_DYN_ARR) {
      for (size_t i = 0; i < pk->v.arr.len; i++) {
        ScrDyn *k = pk->v.arr.items[i];
        const ScrStr *ks = scr_dyn_str_value(k);
        bool shadowed = false;
        for (const ScrDyn *q = v; q != p && !shadowed; q = scr_dyn_ext(q)->proto) shadowed = scr_dyn_has_own(q, ks);
        if (shadowed || dyn_keys_has(keys, k)) continue;
        scr_dyn_arr_push(keys, scr_dyn_retain(k));
      }
    }
    scr_dyn_release(pk);
  }
}

/* Is `key` an enumerable property `v` inherits (for-in's per-visit presence test for a key the walk took from the prototype chain)? */
static bool dyn_forin_inherited_has(const ScrDyn *v, const ScrStr *key) {
  for (const ScrDyn *p = scr_dyn_ext(v)->proto; p != NULL && p->kind == SCR_DYN_OBJ; p = scr_dyn_ext(p)->proto) {
    if (scr_dyn_obj_get(p, key->data, key->len) != NULL) return true; /* an own enumerable entry: the nearest level that has the key decides */
    if (scr_dyn_has_own(p, key)) return false; /* shadowed by a non-enumerable own property */
  }
  return false;
}

/* The enumerable own keys of %Buffer.prototype% (Node v24, `Object.keys(Buffer.prototype)`): a Buffer inherits them, so for-in visits them after its indices. */
static const char *const dyn_buffer_proto_keys[] = {
  "readBigUInt64LE", "readBigUInt64BE", "readBigUint64LE", "readBigUint64BE", "readBigInt64LE", "readBigInt64BE", "writeBigUInt64LE",
  "writeBigUInt64BE", "writeBigUint64LE", "writeBigUint64BE", "writeBigInt64LE", "writeBigInt64BE", "readUIntLE", "readUInt32LE", "readUInt16LE",
  "readUInt8", "readUIntBE", "readUInt32BE", "readUInt16BE", "readUintLE", "readUint32LE", "readUint16LE", "readUint8", "readUintBE", "readUint32BE",
  "readUint16BE", "readIntLE", "readInt32LE", "readInt16LE", "readInt8", "readIntBE", "readInt32BE", "readInt16BE", "writeUIntLE", "writeUInt32LE",
  "writeUInt16LE", "writeUInt8", "writeUIntBE", "writeUInt32BE", "writeUInt16BE", "writeUintLE", "writeUint32LE", "writeUint16LE", "writeUint8",
  "writeUintBE", "writeUint32BE", "writeUint16BE", "writeIntLE", "writeInt32LE", "writeInt16LE", "writeInt8", "writeIntBE", "writeInt32BE",
  "writeInt16BE", "readFloatLE", "readFloatBE", "readDoubleLE", "readDoubleBE", "writeFloatLE", "writeFloatBE", "writeDoubleLE", "writeDoubleBE",
  "asciiSlice", "base64Slice", "base64urlSlice", "latin1Slice", "hexSlice", "ucs2Slice", "utf8Slice", "asciiWrite", "base64Write", "base64urlWrite",
  "latin1Write", "hexWrite", "ucs2Write", "utf8Write", "parent", "offset", "copy", "toString", "equals", "inspect", "compare", "indexOf",
  "lastIndexOf", "includes", "fill", "write", "toJSON", "subarray", "slice", "swap16", "swap32", "swap64", "toLocaleString",
};
#define DYN_BUFFER_PROTO_KEY_COUNT (sizeof dyn_buffer_proto_keys / sizeof dyn_buffer_proto_keys[0])
static bool dyn_buffer_proto_key(const ScrStr *key) {
  for (size_t i = 0; i < DYN_BUFFER_PROTO_KEY_COUNT; i++)
    if (strlen(dyn_buffer_proto_keys[i]) == key->len && memcmp(dyn_buffer_proto_keys[i], key->data, key->len) == 0) return true;
  return false;
}

ScrDyn *scr_dyn_forin_keys(const ScrDyn *v) {
  ScrDyn *keys = dyn_forin_keys_core(v);
  if (keys == NULL || keys->kind != SCR_DYN_ARR) return keys;
  if (v->kind == SCR_DYN_BYTES && v->buffer) {
    for (size_t i = 0; i < DYN_BUFFER_PROTO_KEY_COUNT; i++) {
      const char *name = dyn_buffer_proto_keys[i];
      scr_dyn_arr_push(keys, dyn_cls_objwalk_key(name, strlen(name)));
    }
    return keys;
  }
  if (v->kind != SCR_DYN_OBJINST) {
    if (__builtin_expect(v->kind == SCR_DYN_OBJ && v->v.obj.ext != NULL && v->v.obj.ext->proto != NULL, 0)) dyn_forin_append_inherited(v, keys);
    return keys;
  }
  {
    const ScrDynClass *dc = scr_dyn_objinst_class_of(v);
    /* The prototype data names, nearest class level first (the compiler's %dynDatumKeys row: the flattened member table below lists the base
     * level first, which is not Node's order). A class without the row keeps the member order. */
    const ScrDynClassMember *dr = scr_dyn_objinst_member(v, "%dynDatumKeys", 13);
    ScrDyn *order = dr != NULL && dr->call != NULL ? dr->call(v->v.inst.o, NULL, 0, "a prototype lookup") : NULL;
    if (order != NULL && order->kind == SCR_DYN_ARR) {
      for (size_t i = 0; i < order->v.arr.len; i++) {
        const ScrStr *nm = scr_dyn_str_value(order->v.arr.items[i]);
        const ScrDynClassMember *m = scr_dyn_objinst_member(v, nm->data, nm->len);
        if (m == NULL || !dyn_cls_datum_member_unset(v, m)) continue;
        ScrDyn *k = dyn_cls_objwalk_key(m->name, m->len);
        if (!dyn_keys_has(keys, k)) scr_dyn_arr_push(keys, k);
        else scr_dyn_release(k);
      }
    } else {
      for (size_t i = 0; i < dc->nmembers; i++) {
        const ScrDynClassMember *m = &dc->members[i];
        if (!dyn_cls_datum_member_unset(v, m)) continue;
        ScrDyn *k = dyn_cls_objwalk_key(m->name, m->len);
        if (!dyn_keys_has(keys, k)) scr_dyn_arr_push(keys, k);
        else scr_dyn_release(k);
      }
    }
    if (order != NULL) scr_dyn_release(order);
  }
  ScrDyn *pk = dyn_cls_objinst_proto_keys(v); /* the prototype table's enumerable keys follow the own ones */
  if (pk == NULL) return keys;
  for (size_t i = 0; i < pk->v.arr.len; i++) {
    ScrDyn *k = pk->v.arr.items[i];
    if (dyn_keys_has(keys, k)) continue;
    scr_dyn_arr_push(keys, scr_dyn_retain(k));
  }
  scr_dyn_release(pk);
  return keys;
}

/* Is `s` one of the class's prototype-table keys (an enumerable inherited property for-in visits)? */
static bool dyn_cls_proto_key_visited(const ScrDyn *v, const char *s, size_t n) {
  if (v->kind != SCR_DYN_OBJINST) return false;
  {
    const ScrDynClassMember *dm = scr_dyn_objinst_member(v, s, n);
    if (dm != NULL && dyn_cls_datum_member_unset(v, dm)) return true;
  }
  ScrDyn *pk = dyn_cls_objinst_proto_keys(v);
  if (pk == NULL) return false;
  bool hit = false;
  for (size_t i = 0; i < pk->v.arr.len && !hit; i++) {
    const ScrStr *ks = scr_dyn_str_value(pk->v.arr.items[i]);
    hit = ks->len == n && memcmp(ks->data, s, n) == 0;
  }
  scr_dyn_release(pk);
  return hit;
}

/* A key for-in visits WITHOUT a value check, on an EventEmitter-rooted instance: one of the
 * emitter's own keys (_events, _eventsCount, _maxListeners: created by its constructor, so
 * Node visits them even when undefined), a visible member, or an inherited EventEmitter.prototype
 * key that no member shadows. */
bool scr_dyn_forin_certain(const ScrDyn *v, const ScrStr *key) {
  /* Only a handle or a class instance can be "certain": every other receiver (a plain object above all) leaves at once, the per-visit cost of
   * the common own-keys loop. */
  if (v->kind != SCR_DYN_OBJINST) {
    /* A native handle's inherited member (no own shadow): visited without a value check. */
    return v->kind == SCR_DYN_HANDLE && key != NULL && scr_handle_inherited_has_hook != NULL &&
           scr_handle_inherited_has_hook(v, key->data, key->len);
  }
  if (key == NULL || !(ee_keys_instance(v) || props_instance(v))) return false;
  const char *s = key->data;
  const size_t n = key->len;
  const unsigned char rt = scr_dyn_objinst_class_of(v)->rt_root;
  static const char *const own_pre[] = {"_events", "_eventsCount", "_maxListeners"};
  for (size_t i = 0; i < 3 && (rt == 1 || rt == 3); i++) {
    if (strlen(own_pre[i]) == n && memcmp(own_pre[i], s, n) == 0) return true;
  }
  const ScrDynClassMember *m = scr_dyn_objinst_member(v, s, n);
  if (m != NULL && !scr_dyn_member_hidden(m, v->v.inst.o)) return true;
  if (props_instance(v)) {
    /* A table key is visited while the table lists it (enumerable): the same key list Object.keys walks. */
    ScrDyn *bag = dyn_cls_props_bag(v);
    bool listed = false;
    if (bag != NULL) {
      ScrDyn *bk = dyn_bag_keys(bag);
      scr_dyn_release(bag);
      for (size_t i = 0; i < bk->v.arr.len && !listed; i++) {
        const ScrStr *ks = scr_dyn_str_value(bk->v.arr.items[i]);
        listed = ks->len == n && memcmp(ks->data, s, n) == 0;
      }
      scr_dyn_release(bk);
    }
    if (listed) return true;
    if (dyn_cls_proto_key_visited(v, s, n)) return true;
    if (rt == 4) return false;
  }
  size_t idx = 0;
  if (ee_proto_key_index(s, n, &idx)) return true;
  return dyn_cls_proto_key_visited(v, s, n);
}

/* for-in's own-key test for every receiver that is NOT EventEmitter-rooted (the same answer
 * Object.hasOwn gives). EventEmitter-rooted instances answer through scr_dyn_forin_certain. */
/* The visit test of a key that is NOT an own property of a non-instance receiver: an inherited enumerable key of a plain object. Out of line
 * so the own-keys loop's per-visit path stays what it was. */
__attribute__((noinline)) static bool dyn_forin_plain_inherited(const ScrDyn *v, const ScrStr *key) {
  return v->kind == SCR_DYN_OBJ && v->v.obj.ext != NULL && v->v.obj.ext->proto != NULL && dyn_forin_inherited_has(v, key);
}

bool scr_dyn_forin_plain(const ScrDyn *v, const ScrStr *key) {
  if (v->kind == SCR_DYN_BYTES && v->buffer && dyn_buffer_proto_key(key)) return true;
  if (ee_keys_instance(v) || props_instance(v)) return false;
  if (scr_dyn_has_own(v, key) || dyn_cls_proto_key_visited(v, key->data, key->len)) return true;
  return dyn_forin_plain_inherited(v, key);
}
