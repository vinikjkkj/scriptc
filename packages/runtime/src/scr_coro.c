/* Stackless coroutine frames -- see scr_coro.h for the design and for why
 * the promise WAITER list is the attach point rather than the cbs list.
 *
 * This file is deliberately small. The scheduler, the microtask queue, the
 * promise settle path and the uncaught/unhandled ledgers all stay exactly as
 * they are; a coroutine is an awaiter that happens not to own a stack, and
 * everything here is about making it indistinguishable from a fiber at the
 * two places that can observe the difference:
 *
 *   1. TURN ACCOUNTING -- scr_coro_park, which charges exactly one
 *      scr_ready_push per await on exactly one of its two arms.
 *   2. PER-TASK STATE -- scr_coro_resume_entry, which saves and restores the
 *      AsyncLocalStorage context and (for a fat frame) the exception cell.
 *      scr_switch did both for free on every fiber switch; a state machine
 *      does neither, and nothing else in the runtime will notice it missing.
 *      This is the quiet one, and it is why resume_entry brackets the body
 *      instead of the generated code doing it at each resume site.
 */
#include "scr_coro.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void scr_coro_oom(void) {
  fputs("scriptc: out of memory allocating a coroutine frame\n", stderr);
  abort();
}

ScrExcCell *scr_coro_exc(ScrCoroBase *base) {
  if (base == NULL || (base->flags & SCR_CORO_HAS_EXC) == 0) return NULL;
  return &((ScrCoroExc *)base)->exc;
}

void scr_coro_init(ScrCoroBase *base, ScrCoroResume resume, ScrPromise *promise,
                   bool has_exc) {
  base->resume = resume;
  base->promise = promise; /* the caller's +1 moves in */
  /* Node's init-time capture: a spawned task runs in the SPAWNER's ALS
   * context, which is what scr_async_spawn does with f->als. Snapshots are
   * immutable, so a retain is the whole copy. */
  base->als = scr_als_ctx_retain(*scr_als_active);
  base->state = 0;
  base->flags = has_exc ? SCR_CORO_HAS_EXC : 0u;
  base->rc = 1;
  if (has_exc) {
    /* SCR_EXC_NONE is 0, so a zeroed cell is a valid empty cell. */
    memset(&((ScrCoroExc *)base)->exc, 0, sizeof(ScrExcCell));
  }
}

ScrCoroBase *scr_coro_retain(ScrCoroBase *base) {
  if (base != NULL) base->rc++;
  return base;
}

void scr_coro_release(ScrCoroBase *base) {
  if (base == NULL || --base->rc != 0) return;
  if (base->promise != NULL) scr_promise_release(base->promise);
  scr_als_ctx_release(base->als);
#ifdef SCR_RC_AUDIT
  scr_note_coro_free();
#endif
  free(base);
}

/* ── spawn ───────────────────────────────────────── */

void *scr_coro_alloc(size_t size, ScrCoroResume resume, bool has_exc) {
  /* calloc, not malloc: generated code assigns only the fields it uses, and
   * a frame's unassigned pointer slots must be NULL for the death path to be
   * able to release them unconditionally. */
  ScrCoroBase *base = (ScrCoroBase *)calloc(1, size);
  if (base == NULL) scr_coro_oom();
#ifdef SCR_RC_AUDIT
  scr_note_coro_alloc();
#endif
  scr_coro_init(base, resume, scr_promise_new(), has_exc);
  return base;
}

ScrPromise *scr_coro_spawn(ScrCoroBase *base) {
  /* Retained BEFORE the body runs. A body that completes (or throws) without
   * ever suspending drops the frame's last reference inside resume_entry and
   * frees it, taking its promise reference with it -- scr_async_spawn retains
   * for exactly this reason before it may destroy the fiber. */
  ScrPromise *p = scr_promise_retain(base->promise);
  scr_coro_resume_entry(base);
  return p;
}

/* ── suspension ───────────────────────────────────────────────────────── */

/* SCR_TICK_POISON's extra turn, for a frame.
 *
 * scr_await_settled pays it by calling scr_await_yield() a SECOND time. A
 * frame cannot yield twice -- a second queue of the resume would run the
 * body twice -- so it is re-queued once through this thunk and the body
 * runs at the end of the second turn. Same observable, one extra microtask
 * turn before the continuation.
 *
 * This is the ONE place the "exactly one scr_ready_push per await"
 * invariant is broken on purpose, and only when the knob is set. Breaking
 * it is what the knob is for: it proves the turn net can still go red. */
/* WHAT THIS COSTS A SHIPPED BINARY, AND WHY IT STAYS UNCONDITIONAL.
 *
 * Measured, not estimated, zig 0.16.0 / x86_64-windows-gnu / -O2, by building
 * one binary twice with only SCR_CORO_POISON_BLIND between them:
 *
 *     scr_coro.o                30,802 -> 30,304      498 B
 *     linked .text virtual size 547,718 -> 547,670     48 B
 *     .text raw size            547,840 -> 547,840      0 B
 *     total file size           691,712 -> 691,712      0 B
 *
 * The honest number is 48 BYTES of .text -- the branch plus this thunk. The
 * 498 B object delta is unreferenced function bodies, relocations and symbol
 * entries that the linker drops. The file size does not move at all because
 * 48 B fits inside the 512-byte PE alignment slack already there, which is
 * also why "the two exes are byte-identical in size" is NOT evidence that a
 * change is free: at this granularity anything under 512 B is invisible, and
 * reading that as zero is how a cost gets missed.
 *
 * KEPT UNCONDITIONAL, deliberately. scr_tick_poison() in scr_async.c is
 * already unconditional and already ships, so the fiber lane is poisonable in
 * a shipping binary. Gating this half behind a build flag would leave the
 * fiber lane poisonable and the stackless lane not -- which is exactly the
 * asymmetry that let a poisoned run move every fiber turn count and leave
 * every stackless one untouched, with the table green. 48 bytes against a
 * 547,718-byte .text is 0.009%, and it buys the only thing that makes the
 * turn net able to see the lane it was written for. */
static void scr_coro_poison_hop(void *base_as_void) {
  scr_queue_microtask_raw(&scr_coro_resume_entry, base_as_void, NULL);
}

ScrCoroParkKind scr_coro_park(ScrCoroBase *base, ScrPromise *p) {
  /* Set BEFORE either arm: scr_coro_resume_entry reads this after the body
   * returns to tell a park from a fall-out-of-the-body, and the two need
   * opposite handling. */
  base->flags |= SCR_CORO_SUSPENDED;
#ifdef SCR_RC_AUDIT
  scr_note_coro_park();
#endif

  /* The suspension owns a reference: between here and the resume, the only
   * things naming this frame are the ready queue or a promise waiter list,
   * and neither of them is a strong edge on its own. */
  scr_coro_retain(base);

  /* ARM 1 -- pending operand. Zero pushes now. The frame goes on the
   * promise's existing waiter list, and scr_promise_settle_wake's
   * `for (i) scr_ready_push(p->waiters[i])` pushes it exactly once, for a
   * fulfilment or a rejection alike. No new push site is introduced, which
   * is what keeps "one push per await" countable against the four that
   * exist in scr_async.c. */
  if (scr_coro_promise_park(p, &scr_coro_resume_entry, base, NULL)) {
    return SCR_CORO_PARK_PENDING;
  }

  /* ARM 2 -- already-settled operand. JS's await still yields exactly one
   * microtask turn, so the hop is charged HERE and now. This is the
   * stackless twin of scr_await_settled's
   *     if (p->state != SCR_PROM_PENDING) scr_await_yield();
   * and scr_queue_microtask_raw performs exactly one scr_ready_push. */
#ifdef SCR_CORO_POISON_SKIP_HOP
  /* DELIBERATE FAULT, test-only: resume inline instead of enqueueing. This
   * is precisely what attaching the resume to the promise's `cbs` list would
   * do -- consume zero microtask turns and run one turn early. It exists so
   * the turn-comparison test can be shown to FAIL when the invariant is
   * broken; a comparison that has never gone red is not evidence. */
  scr_coro_resume_entry(base);
  return SCR_CORO_PARK_HOP;
#else
#ifdef SCR_CORO_POISON_BLIND
  /* The REGRESSION, reproducible on demand: ignore the poison, exactly as
   * this file did before it consulted scr_coro_tick_poison at all. With
   * this set, run-poison.sh must FAIL -- that is what makes its green
   * meaningful rather than merely absent of complaint. */
  scr_queue_microtask_raw(&scr_coro_resume_entry, base, NULL);
#else
  if (scr_coro_tick_poison()) {
    /* the deliberate +1 turn; see scr_coro_poison_hop */
    scr_queue_microtask_raw(&scr_coro_poison_hop, base, NULL);
  } else {
    scr_queue_microtask_raw(&scr_coro_resume_entry, base, NULL);
  }
#endif
  return SCR_CORO_PARK_HOP;
#endif
}

/* The bare microtask hop: one turn, no operand.
 *
 * This is scr_coro_park's ARM 2 with the promise taken out -- same retain,
 * same single scr_queue_microtask_raw, same "caller returns to the scheduler
 * immediately" contract -- and it is the stackless twin of scr_await_yield
 * the way park's arm 2 is the twin of scr_await_settled's hop.
 *
 * IT DELIBERATELY DOES NOT CONSULT scr_coro_tick_poison, and that asymmetry
 * with park is the point rather than an omission. The poison models the
 * pre-ES2019 extra turn on an AWAIT OF A SETTLED PROMISE: scr_await_settled
 * has the poison arm and scr_await_yield -- the fiber hop -- does not. A
 * stackless hop that poisoned would charge a turn its own reference lane
 * never charges, so the two lanes would disagree by one turn under
 * SCR_TICK_POISON and the oracle self-test would be measuring the
 * instrument. The lane this must match is the fiber hop, not the fiber
 * await.
 *
 * ONE scr_ready_push is charged per call, unconditionally -- there is no
 * second arm, because there is no operand that could already be settled. */
void scr_coro_hop(ScrCoroBase *base) {
  base->flags |= SCR_CORO_SUSPENDED;
#ifdef SCR_RC_AUDIT
  scr_note_coro_park();
#endif
  scr_coro_retain(base);
  scr_queue_microtask_raw(&scr_coro_resume_entry, base, NULL);
}

/* ── resumption (INV-5 lives here) ────────────────────────────────────── */

/* INV-5, EXTRACTED. These two are ALL of the invariant: install the frame
 * context, restore it. They were inline in scr_coro_resume_entry until a
 * second resumer appeared -- the consumer-driven path for a synchronous
 * generator, which settles no promise and holds no suspension reference.
 *
 * THE CUT IS HERE AND NOT AROUND THE WHOLE BODY, and that distinction was
 * read rather than assumed. The promise handling below LOOKS like part of
 * the invariant because scr_coro_finish_throw runs between install and
 * restore, but that is an ORDERING constraint, not membership: finish_throw
 * reads the ACTIVE cell. Cutting around the outcome check instead would
 * have forced it to learn about generators -- a yielding frame is neither
 * DONE nor SUSPENDED, which is exactly the case it aborts on -- and the
 * extraction would not have been pure. Cut here, resume_entry is unchanged
 * in behaviour and every line of it still runs in the same order.
 *
 * Factoring rather than conditioning was decided on failure mode: a wrong
 * factoring breaks BOTH resumers loudly on the first test, while an `if`
 * inside resume_entry fails low and far -- settling a promise that does not
 * exist, or never settling one and hanging. */
void scr_coro_state_in(ScrCoroBase *base, ScrCoroTaskState *st) {
  st->prev_als = scr_als_active;
#ifndef SCR_CORO_ALS_BLIND
  scr_als_active = &base->als;
#else
  /* The REGRESSION, reproducible on demand: do NOT install the frame's own
   * AsyncLocalStorage context, so a resumed body reads whatever is ambient on
   * the loop's stack. scr_switch did this swap for free on every fiber
   * switch; a state machine does not, and nothing else in the runtime would
   * notice it missing. coromixed's ALS arm must go red with this set.
   *
   * It moved HERE with the invariant, and that matters: the knob now covers
   * BOTH resumers at once, so a generator resume that forgot ALS would be
   * caught by the same arm rather than needing a second one. */
  (void)base;
#endif
  st->mine = scr_coro_exc(base);
  st->prev_cell = (st->mine != NULL) ? scr_exc_swap_cell(st->mine) : NULL;
}

void scr_coro_state_out(ScrCoroTaskState *st) {
  if (st->mine != NULL) (void)scr_exc_swap_cell(st->prev_cell);
  scr_als_active = st->prev_als;
}

/* The ready-queue entry of an ASYNC GENERATOR's frame. It is a separate entry, selected by the PARK the emitter calls (scr_agen_coro_park /
 * scr_agen_coro_hop below), so scr_coro_resume_entry and scr_coro_release carry no async-generator test at all and an ordinary frame pays
 * exactly what it did. The frame answers a handle, not a promise, so the handle is held across the run (the body may drop the last consumer reference) and the four
 * outcomes (yielded, parked, done, threw) are read afterwards. */
static void scr_coro_release_agen(ScrCoroBase *base) {
  /* scr_coro_release without the promise: an async generator frame's `promise` slot holds its handle, which this frame does not own. */
  if (--base->rc != 0) return;
  scr_als_ctx_release(base->als);
#ifdef SCR_RC_AUDIT
  scr_note_coro_free();
#endif
  free(base);
}

static void scr_coro_resume_agen(void *base_as_void) {
  ScrCoroBase *base = (ScrCoroBase *)base_as_void;
  { extern void scr_lab_unpark(void *); scr_lab_unpark(base_as_void); } /* LAB */
  ScrCoroTaskState st;
  scr_coro_state_in(base, &st);
#ifdef SCR_RC_AUDIT
  if ((base->flags & SCR_CORO_SUSPENDED) != 0u) scr_note_coro_unpark();
#endif
  base->flags &= ~(uint32_t)SCR_CORO_SUSPENDED;
  base->flags |= SCR_CORO_RUNNING;
  ScrGen *agen = (ScrGen *)(void *)base->promise;
  if (agen != NULL) scr_gen_retain(agen);
  base->resume(base);
  base->flags &= ~(uint32_t)SCR_CORO_RUNNING;
  scr_agen_coro_resumed(base);
  scr_coro_state_out(&st);
  scr_gen_release(agen);
  scr_coro_release_agen(base);
}

static void scr_coro_poison_hop_agen(void *base_as_void) {
  scr_queue_microtask_raw(&scr_coro_resume_agen, base_as_void, NULL);
}

/* scr_coro_park / scr_coro_hop for an async generator frame: the same two arms and the same one-push accounting, resuming through
 * scr_coro_resume_agen. */
ScrCoroParkKind scr_agen_coro_park(ScrCoroBase *base, ScrPromise *p) {
  base->flags |= SCR_CORO_SUSPENDED;
#ifdef SCR_RC_AUDIT
  scr_note_coro_park();
#endif
  scr_coro_retain(base);
  if (scr_coro_promise_park(p, &scr_coro_resume_agen, base, NULL)) return SCR_CORO_PARK_PENDING;
  if (scr_coro_tick_poison()) scr_queue_microtask_raw(&scr_coro_poison_hop_agen, base, NULL);
  else scr_queue_microtask_raw(&scr_coro_resume_agen, base, NULL);
  return SCR_CORO_PARK_HOP;
}

void scr_agen_coro_hop(ScrCoroBase *base) {
  base->flags |= SCR_CORO_SUSPENDED;
#ifdef SCR_RC_AUDIT
  scr_note_coro_park();
#endif
  scr_coro_retain(base);
  scr_queue_microtask_raw(&scr_coro_resume_agen, base, NULL);
}

void scr_coro_resume_entry(void *base_as_void) {
  ScrCoroBase *base = (ScrCoroBase *)base_as_void;
  { extern void scr_lab_unpark(void *); scr_lab_unpark(base_as_void); } /* LAB */

  /* INV-5, in. A fiber got both of these from scr_switch; a state machine
   * runs on whatever stack the loop is on, so the per-task state has to be
   * installed explicitly around the body.
   *
   * ALS: unconditional. Every frame has a context, D1 included.
   * Exception cell: only a fat frame owns one. A lean frame deliberately
   * borrows the ambient cell -- it can never be suspended with an exception
   * pending, so there is nothing of its own to preserve across the gap. */
  ScrCoroTaskState st;
  scr_coro_state_in(base, &st);

#ifdef SCR_RC_AUDIT
  if ((base->flags & SCR_CORO_SUSPENDED) != 0u) scr_note_coro_unpark();
#endif
  base->flags &= ~(uint32_t)SCR_CORO_SUSPENDED;
  base->flags |= SCR_CORO_RUNNING;
  base->resume(base);
  base->flags &= ~(uint32_t)SCR_CORO_RUNNING;

  /* The body returned without parking and without finishing: an exception
   * escaped it. The fiber path turns this into a REJECTION inside
   * scr_fiber_finish, and JS requires the same -- an async function that
   * throws before its first await returns a rejected promise, it does not
   * throw at its caller. A LEAN frame borrows the ambient cell, so without
   * this the throw would propagate into whoever resumed us: the spawner on
   * the synchronous prefix, or the loop on a later turn.
   *
   * Checked while the frame's own cell is STILL INSTALLED, because
   * scr_promise_reject_pending reads the ACTIVE cell. */
  if ((base->flags & (SCR_CORO_DONE | SCR_CORO_SUSPENDED)) == 0u) {
    if (scr_exc_pending()) {
      scr_coro_finish_throw(base);
    } else {
      /* Neither parked, nor finished, nor threw. The resume function broke
       * its contract; staying quiet here would settle nothing and leak the
       * frame, so it is loud. */
      fputs("scriptc: internal error: a coroutine resume returned without "
            "suspending, finishing, or throwing\n", stderr);
      abort();
    }
  }

  /* INV-5, out. Restores whatever was active before, which is main's cell on
   * a loop resume and some other frame's when a coroutine resumes inline. */
  scr_coro_state_out(&st);

  /* The suspension's reference. A frame that finished drops to its last
   * reference here and is freed; one that parked again was retained by the
   * park before this release runs. */
  scr_coro_release(base);
}

/* ── completion ───────────────────────────────────────────────────────── */

void scr_coro_finish_void(ScrCoroBase *base) {
  base->flags |= SCR_CORO_DONE;
  scr_promise_fulfill_void(base->promise);
}

void scr_coro_finish_f64(ScrCoroBase *base, double v) {
  base->flags |= SCR_CORO_DONE;
  scr_promise_fulfill_f64(base->promise, v);
}

/* A BOOL RESULT HAS ITS OWN FIELD, and routing it through finish_f64 was a
 * silent wrong answer rather than a crash. ScrPromise carries `f64` and `b`
 * as SEPARATE members (not a union) and a distinct payload_kind; the awaiting
 * side -- stackless scr_coro_take_bool AND fiber scr_await_bool alike -- reads
 * `p->b`. A coroutine that fulfilled through f64 left `b` at zero, so every
 * `await` of a bool-returning coroutine answered false whatever it returned.
 * Measured on zapo-rest: 62 such coroutines in the shipped build, and the
 * Noise handshake refused every certificate because its verifier is one. */
void scr_coro_finish_bool(ScrCoroBase *base, bool v) {
  base->flags |= SCR_CORO_DONE;
  scr_promise_fulfill_bool(base->promise, v);
}

void scr_coro_finish_ref(ScrCoroBase *base, void *v, void *(*retain)(void *),
                         void (*release)(void *), ScrTraceFn trace) {
  base->flags |= SCR_CORO_DONE;
  scr_promise_fulfill_ref(base->promise, v, retain, release, trace);
}

void scr_coro_finish_throw(ScrCoroBase *base) {
  base->flags |= SCR_CORO_DONE;
  /* Moves the pending exception out of the active cell and into the promise
   * as a rejection -- the same transition scr_fiber_finish makes. */
  scr_promise_reject_pending(base->promise);
}

/* ── await result extraction ──────────────────────────────────────────── */

/* By the time any of these runs the operand is settled: the frame only got
 * back here through the ready queue, and both park arms lead there after the
 * settlement. They are scr_await_f64 and friends with the parking removed. */

static bool scr_coro_settled_ok(ScrPromise *p) {
  scr_coro_promise_observe(p);
  if (scr_coro_promise_rejected(p)) {
    scr_coro_promise_rethrow(p);
    return false;
  }
  return true;
}

double scr_coro_take_f64(ScrCoroBase *base, ScrPromise *p) {
  (void)base;
  return scr_coro_settled_ok(p) ? scr_coro_promise_f64(p) : 0;
}

bool scr_coro_take_bool(ScrCoroBase *base, ScrPromise *p) {
  (void)base;
  return scr_coro_settled_ok(p) ? scr_coro_promise_bool(p) : false;
}

void *scr_coro_take_as(ScrCoroBase *base, ScrPromise *p, int repr) {
  (void)base;
  return scr_coro_settled_ok(p) ? scr_coro_promise_as(p, repr) : NULL;
}

void scr_coro_take_void(ScrCoroBase *base, ScrPromise *p) {
  (void)base;
  (void)scr_coro_settled_ok(p);
}
