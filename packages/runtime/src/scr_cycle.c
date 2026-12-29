/* Reference-cycle collector: synchronous Bacon–Rajan trial deletion (see
 * "Concurrent Cycle Collection in Reference Counted Systems", the
 * synchronous algorithm) over cycle-headered objects only — the object
 * model and the trace/teardown contract live in scr_runtime.h.
 *
 * Life of a candidate: a release that leaves rc > 0 buffers the object
 * (purple). Collection walks the buffer in three phases over the graph
 * reachable from it:
 *   markGray     trial-delete: decrement rc once per internal edge;
 *   scan         nodes still rc > 0 are externally referenced — re-blacken
 *                their subgraph and restore the trial decrements;
 *   collectWhite everything left white is a dead cycle: free it, releasing
 *                only edges that LEAVE the white set (each member's
 *                teardown releases its untraced children; traced edges were
 *                already accounted by markGray).
 * The white set is gathered first and freed after the walk — freeing
 * during the walk would leave dangling sibling edges for later visits.
 *
 * Correctness leans on two global invariants, both stated here:
 * - every strong reference is counted: stacks, locals, and runtime-owned
 *   buffers (timer callbacks, unhandled-rejection tracking) all hold +1,
 *   so trial deletion can never free something a root still reaches;
 * - mutators unlink before they release: a heap object's stored pointer is
 *   overwritten BEFORE the old value's release runs, so a threshold
 *   collection triggered inside that release never sees an edge whose
 *   count was already given up (which would over-decrement and free live
 *   data).
 *
 * TRAVERSAL DEPTH. All four phases walk an EXPLICIT WORKLIST; the note
 * that used to sit here said the recursion depth equalled the traced
 * structure's depth and was "acceptable for now, revisit with an explicit
 * stack if it ever traps". This is that revisit. The depth is heap now,
 * which matters more here than the arithmetic suggests: a collection can
 * run on a FIBER stack, which is fixed-size and much smaller than the main
 * thread's.
 *
 * IT DID NOT BUY CPU, and the number is in the block above the phases.
 * Measured on the real zapo messaging bench with both forms in ONE binary
 * and an env knob choosing between them, every phase moved less than the
 * A/A floor. The depth is the reason it is here.
 */
#include "scr_runtime.h"
#include "scr_cyc_pass.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Every heap object's first member is `size_t rc` (SCR_RC, scr_cyc_pass.h). */

/* The knobs of this file are read once each, through one shared reader: the getenv-and-strtol pair, inlined at every site, was the largest part of the file's
 * always-linked cold text. */
static __attribute__((noinline)) long scr_cyc_env_long(const char *name, long dflt) {
  const char *e = getenv(name);
  return e != NULL ? strtol(e, NULL, 10) : dflt;
}

static void scr_cyc_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* Cycle-headered objects currently allocated — the pacing denominator, see
 * the "pacing" note under the candidate-root buffer. Declared here because
 * the two functions that move it are the allocator and the free below. */
size_t scr_cyc_live = 0; /* external: scr_json.c folds its pacing estimate into it (see scr_dyn_phantom_update) */

/* Cycle-headered objects are the OTHER hot allocation site a compiled
 * program has (scr_string.c is the first): a per-function cycle profile
 * of the closure axis puts 5.2% of the run inside this calloc and 5.4%
 * inside the free below, on 80-byte blocks - a box and a one-capture
 * closure are the same size class. The pool contract is in scr_runtime.h;
 * the only extra work here is stamping the class into the header, since
 * scr_cyc_free is reached from ~16 different teardowns that do not know
 * their own size. */
static ScrPool scr_cyc_blocks;

#ifdef SCR_POOLSTAT_ON
/* tests/perf/poolstat/scr_pool_stat.h is -include'd BEFORE this file's own
 * headers, so it cannot see SCR_POOL_* or ScrPool. This TU can: it hands the
 * lane the build's pool configuration and names the pool it owns. Absent the
 * -include the symbol is undefined and this whole block is not compiled. */
__attribute__((constructor)) static void scr_poolstat_reg_cycle(void) {
  scr_poolstat_cfg(SCR_POOL_GRAIN, SCR_POOL_MAX, SCR_POOL_DEPTH, SCR_POOL_BUDGET);
  scr_poolstat_name(&scr_cyc_blocks, "cyc");
#ifdef SCR_POOLSTAT_ARM
  /* THE ARM. N real gives then N real takes of one known size through a real
   * pool, over the same scr_pool_give/scr_pool_take every other row is
   * counted by. Expected, and it is arithmetic rather than a hope:
   *   budget off, depth D:  gives=N accepts=D rejects=N-D hits=D
   *   budget B (>= N*sz):   gives=N accepts=N rejects=0   hits=N
   * An instrument that cannot tell those two apart cannot adjudicate the
   * question this lane exists for. */
  {
    static ScrPool scr_poolstat_armpool;
    const size_t sz = SCR_POOL_GRAIN * 2u;
    long i;
    scr_poolstat_name(&scr_poolstat_armpool, "ARM");
    for (i = 0; i < (long)(SCR_POOLSTAT_ARM); i++) {
      void *b = malloc(sz);
      if (!b) break;
      if (!scr_pool_give(&scr_poolstat_armpool, b, sz)) free(b);
    }
    for (i = 0; i < (long)(SCR_POOLSTAT_ARM); i++) {
      void *b = scr_pool_take(&scr_poolstat_armpool, sz);
      if (!b) break;
      free(b);
    }
    scr_poolstat_arm_ran = (unsigned long long)(SCR_POOLSTAT_ARM);
  }
#endif
}
#endif

#ifndef SCR_CYC_ZERO_WHOLE
#define SCR_CYC_ZERO_WHOLE 0
#endif

/* The collector's own cost, in cycles, when tests/perf/cycstat's header is
 * force-included with -DSCR_CYCSTAT_ON. Absent that, every hook below is
 * nothing at all and an ordinary build carries no trace of it -- the same
 * arrangement the census above uses, and for the same reason: the frequency
 * knobs answer "does this pay" differentially, and a differential inside the
 * A/A floor cannot tell a small cost from no cost. */
#ifndef SCR_CS_PASS_BEGIN
#define SCR_CS_PASS_BEGIN() ((void)0)
#define SCR_CS_PASS_END() ((void)0)
#define SCR_CS_PHASE_BEGIN() ((void)0)
#define SCR_CS_PHASE_END(which) ((void)0)
#define SCR_CS_ADD(which, n) ((void)0)
#define SCR_CS_BUMP(which) ((void)0)
#define SCR_CS_MAX(which, n) ((void)0)
#endif

/* The census hook, as one macro rather than an #ifdef inside each arm of
 * the allocator below. With tests/perf/cycensus/scr_cyc_census.h absent
 * this expands to nothing, which is what makes an ordinary build carry no
 * trace of it -- the property that header's comment checks by diffing the
 * two objects. */
#ifdef SCR_CYCEN_ON
#define SCR_CYCEN_NOTE_ALLOC(h, phys, size, fn, pooled) \
  scr_cycen_alloc_note((h), (phys), (size), (const void *)(fn), (pooled))
static inline void scr_cycen_alloc_note(ScrCycHdr *h, size_t phys, size_t size,
                                        const void *fn, int pooled) {
  scr_cycen_hdr_bytes = (long long)sizeof(ScrCycHdr);
  scr_cycen_note_alloc(h, phys, size, fn, pooled, scr_cyc_live);
}
#else
#define SCR_CYCEN_NOTE_ALLOC(h, phys, size, fn, pooled) ((void)0)
#endif

/* The four header fields every arm writes. `blk` is an ARGUMENT and not
 * recomputed here, because the two arms know different things about it:
 * a block scr_pool_take returned is in range by construction, while a
 * calloc'd one may not be. Folding that into one conditional cost five
 * instructions (`shr / xor / cmp / cmovb / mov`) on the path that already
 * knows the answer. */
static inline void scr_cyc_stamp(ScrCycHdr *h, uint32_t kind, uint8_t blk) {
  h->color = SCR_CYC_BLACK;
  h->blk = blk;
  h->kind_lo = (uint8_t)kind;
  /* buf_index and `buffered` start at zero, the kind's high four bits ride in the same word: one store for all three. */
  h->w = (kind >> 8) << SCR_CYC_KINDHI_SHIFT;
}

/* The free-list link of a free block (arena and pool alike) lives at SCR_CYC_LINK_OFF, in the payload: the header carries pad, blk and the kind and must survive. */
static inline void *scr_cyc_link_get(const void *b) {
  void *n;
  __builtin_memcpy(&n, (const char *)b + SCR_CYC_LINK_OFF, sizeof n);
  return n;
}
static inline void scr_cyc_link_set(void *b, void *n) { __builtin_memcpy((char *)b + SCR_CYC_LINK_OFF, &n, sizeof n); }

/* ── the block arena ──────────────────────────────────────────────────
 * The pool above recycles blocks; it does not change where a block COMES
 * FROM, and on this workload that is where the bytes are. Residency-
 * profiled on the real messaging bench, scr_cyc_alloc_miss's calloc was the
 * #2 live-heap site — 25.25 MiB, 31.31% of the live heap at its
 * high-water — and ScrCycHdr is already hand-minimized to exactly 16
 * bytes, so the header is not what is left. THE COUNT OF CRT BLOCKS IS.
 * Every calloc'd block carries the allocator's own per-block overhead
 * (~24 B measured across the process: ~26.6 MiB over ~1.16M live blocks),
 * and that term is not in any header this file controls.
 *
 * So the miss carves out of 64 KiB chunks instead — and, since this
 * revision, GIVES THE CHUNKS BACK. The shape is mimalloc's page (see
 * "Mimalloc: Free List Sharding in Action", Leijen/Zorn/de Moura, MSR-TR-
 * 2019-18) reduced to what one size-class family needs: a chunk is a page,
 * it serves ONE size class, it owns its own free list, it counts the blocks
 * it has handed out, and it is returned to the allocator the moment that
 * count reaches zero. jemalloc's runs and tcmalloc's spans are the same
 * idea with different names.
 *
 * WHY IT COULD NOT DO THAT BEFORE, and what changed. The previous form had
 * NO CHUNK HEADER on purpose, and the note here said so: given a block
 * pointer the arena could not name the chunk it came from, so it could
 * never learn that a chunk had emptied. Measured on tests/perf/zapo-rest
 * driven through a full WhatsApp history sync, that cost 1,053 chunks
 * allocated and zero freed — 65.81 MiB of a 96.40 MiB settled heap, 72% of
 * it, at 4% occupancy, against a genuine working set of ~11 MiB.
 *
 * WHAT IT IS WORTH, on that same rig and the same workload (8 chunks x 400
 * conversations x 6 messages x 300 B, settled = 45 s after the last chunk
 * decoded, then 60 s idle, read through the /shutdown route). The peak is
 * BIMODAL on this workload and knob-independent, so these are the HIGH-peak
 * arms only — 4 base, 3 reclaiming, interleaved, one host:
 *
 *   settled working set     163.39 -> 104.50 MiB   -58.89  (-36.0%)
 *   peak working set        248.34 -> 247.69       -0.65   (-0.3%)
 *   CRT-heap BUSY at settled 96.42 ->  40.66 MiB   -55.76  (-57.8%)
 *   heap uncommitted          8.55 ->  60.43 MiB   +51.88  (returned)
 *   65,536-byte busy blocks   1,110 ->    218
 *   arena chunks held at exit 1,053 ->    160      (peak 1,073, freed 1,236)
 *
 * THE PEAK DOES NOT MOVE and that is the honest half: the arena still takes
 * 1,073 chunks at the high-water, because that is what the sync genuinely
 * needs at once. What changes is that it gives 1,236 of the 1,397 it ever
 * took back.
 *
 * THE ~160 LEFT ARE NOT ALL CACHE, and the arithmetic says so: at most 33 of
 * them can be, one per size class, because that is the whole of what the
 * current-chunk rule below retains. The other ~128 are chunks that still
 * hold at least one LIVE block, which is the residual fragmentation any
 * per-page reclaimer has — a chunk cannot come back while one survivor
 * points into it. 10.0 MiB of chunk against a ~11 MiB working set is close
 * enough to that working set that there is little left in this term to win;
 * the next byte is somewhere else.
 *
 * THE NUMBER THAT EXPLAINS ALL OF IT is cycstat's `listhit`: 0 before and
 * 65,097,056 after. Routing carved blocks away from the size-class pool is
 * what turned the arena's free lists from a write-only sink into the
 * recycler, and a recycled block is a chunk that never had to be carved.
 *
 * THE MAP IS ScrCycHdr::pad, WITH NO EXTRA BYTE AND NO LOOKUP. The two
 * candidates were a per-block back-pointer (8 bytes on a 16-byte header
 * that has no room, so 16 after alignment — 20% on the 80-byte class that
 * dominates this heap) and a side registry keyed on the block address (a
 * hash probe on the free path, which is as hot as the allocate path). This
 * is neither. `pad` is ONE byte and it holds the block's offset from its
 * chunk in 256-byte granules; the chunk's own base is 256-ALIGNED, so
 *
 *     chunk = (block & ~255) - (pad << 8)
 *
 * is exact and is two instructions. Three things make it work and each is
 * load-bearing:
 *
 *   THE CHUNK IS 256-ALIGNED. malloc gives 16, so the chunk carves its
 *   base out of a 64 KiB malloc by rounding UP to 256 — at most 240 bytes
 *   lost, and the CRT block stays exactly 65,536 bytes, which is what
 *   tests/perf/heapcensus's histogram identifies an arena chunk by.
 *
 *   THE FIRST 256 BYTES ARE THE CHUNK HEADER. ScrCycChunk is 56 bytes; the
 *   zone is 256 so that NO BLOCK EVER SITS AT AN OFFSET BELOW 256, which
 *   is what keeps `pad != 0` the provenance test it already was. A calloc'd
 *   block is stamped 0 and must never reach the arena; a carved block is
 *   stamped 1..255 and must never reach free(). Both still read as one
 *   test of one byte.
 *
 *   THE CHUNK IS AT MOST 64 KiB. 255 granules of 256 is 65,280, and the
 *   last block of a 65,536-byte chunk starts below 65,536, so the offset
 *   always fits. The _Static_assert below is the guard, because a -D that
 *   raised the chunk size would otherwise alias two chunks silently.
 *
 * PROVENANCE IS STILL A HEADER FIELD, not a range check, and for the
 * original reason: a range check would need one contiguous reservation,
 * that means VirtualAlloc, and this runtime cross-compiles to ELF targets
 * that have no such call (cc-driver's five ELF cells are what rules it
 * out). A field in a header we own needs no platform symbol and is exact.
 *
 * BLOCKS ARE 8-BYTE ALIGNED, and the stride is `phys` itself. The size classes were already 8 bytes wide (SCR_POOL_GRAIN), but the carve rounded
 * every stride up to 16, so a 40-byte class (a 24-byte union or box payload behind the 16-byte header) was carved at 48, a 56 at 64, a 72 at 80:
 * 8 bytes of rounding on every object of an odd class. Measured at the redis peak: 23,681,152 live stride-rounded bytes against 22,008,384
 * physical, +1.67 MB (+7.6%) of rounding alone. The 16 existed to keep the OBJECT pointer 16-byte aligned behind the 16-byte header, and
 * nothing needs that: no type in the runtime or the emitted program is over-aligned (no _Alignas, long double, __int128 or SIMD-typed
 * member; the SHA code loads with _mm_loadu), the LLVM backend emits no `align 16`, the by-value capture tags use the low THREE bits and
 * trap on `p & 7`, the closure meta tag is bit 0, and the string arena has carved 8-aligned blocks since it was written. The chunk base stays
 * 256-aligned, which is all the `pad` block->chunk map needs. SCR_CYC_ARENA_STRIDE_ALIGN=16 restores the old stride (the control arm).
 *
 * THE SIZE-CLASS POOL IS EXCLUDED FROM CARVED BLOCKS, and that is the
 * deliberate half of this design. A pooled block keeps its chunk pinned:
 * scr_pool_give would park it for reuse, the chunk's count could not go to
 * zero, and 16 MiB of pool spread thin over a thousand chunks would pin all
 * of them — the exact failure this change exists to remove. Carrying chunk
 * identity THROUGH the pool is possible and is not enough: `pad` already
 * survives a pool round-trip (the pool writes only the block's first 8
 * bytes, and `pad` is byte 10), so the identity was never the problem; the
 * PINNING is. So scr_cyc_free routes on `pad` FIRST and a carved block goes
 * to its own chunk's list, never to the pool. The pool is not redundant
 * after that — it still recycles every block the arena does not own (the
 * >SCR_POOL_MAX sizes, the calloc fallback, and the whole of SCR_RC_AUDIT
 * and SCR_CYCLE_ARENA=0) — it simply no longer competes for the blocks the
 * arena has to be able to account for.
 *
 * That competition was also the retention bug. On the measured sync
 * cycstat reported listhit=0: not one of the ~45 MiB parked on the arena's
 * old global free lists was ever handed back out, because scr_pool_take
 * answered every reuse before a miss could reach the arena, and the pool's
 * byte budget rejected the gives that would have refilled the classes the
 * pool had starved. Blocks went one way. Routing on provenance closes that
 * by construction.
 *
 * SCR_CYCLE_ARENA=0 restores the calloc-and-pool arm. It is an env knob,
 * not a build flag, so both arms are the same binary. Off under
 * SCR_RC_AUDIT for exactly the reason the pool is: that lane exists to
 * prove every logical free is a real free. */
#ifndef SCR_CYC_ARENA
#define SCR_CYC_ARENA 1
#endif
#ifndef SCR_CYC_ARENA_CHUNK
#define SCR_CYC_ARENA_CHUNK ((size_t)64 << 10)
#endif
#ifndef SCR_CYC_ARENA_STRIDE_ALIGN
#define SCR_CYC_ARENA_STRIDE_ALIGN 8u
#endif
_Static_assert(SCR_CYC_ARENA_STRIDE_ALIGN >= 8u && (SCR_CYC_ARENA_STRIDE_ALIGN & (SCR_CYC_ARENA_STRIDE_ALIGN - 1u)) == 0,
               "SCR_CYC_ARENA_STRIDE_ALIGN must be a power of two of at least 8 (a free-list link is a pointer written at the block's start)");

/* The granule the block->chunk map is expressed in, and the size of the
 * chunk's own header zone. Both are 256 for one reason: ScrCycHdr::pad is
 * ONE BYTE, and the map has to fit in it with a value of 0 left over to
 * mean "not from a chunk at all". */
#define SCR_CYC_ARENA_GRAN ((size_t)256)

_Static_assert(SCR_CYC_ARENA_CHUNK <= (SCR_CYC_ARENA_GRAN * 256),
               "SCR_CYC_ARENA_CHUNK over 64 KiB: a block's offset no longer "
               "fits in ScrCycHdr::pad and two chunks would alias");
_Static_assert(SCR_CYC_ARENA_CHUNK >= SCR_CYC_ARENA_GRAN * 4,
               "SCR_CYC_ARENA_CHUNK too small to hold a header zone and carve");

/* THE ARENA'S CEILING, WHICH THE RECLAMATION ABOVE HAS MADE HARMFUL, and
 * the measurement that says so. It predates this revision: past the budget
 * a miss falls back to calloc, and a calloc'd block is stamped pad=0 so it
 * reaches free() and the NT heap can decommit it. That was the only way an
 * unreclaimable arena could give anything back.
 *
 * On the same rig and workload as the block above, medians of matched
 * peak-mode arms, settled working set:
 *
 *                        no budget    SCR_CYCLE_ARENA_BUDGET=16 MiB
 *   the old arena         163.39 MiB          143.02 MiB
 *   this arena            104.50              133.93
 *
 * The ceiling was worth -20 MiB when a chunk could never come back. It now
 * COSTS +29 MiB, because everything past it is a calloc'd block carrying
 * the allocator's own ~24 B of per-block overhead and fragmenting the heap
 * the arena exists to keep dense — cycstat counts 616,314 such fallbacks on
 * the budgeted arm against 41,628 on the unbudgeted one, and those 41,628
 * are the >SCR_POOL_MAX sizes the arena never served anyway.
 *
 * So the knob stays at 0, unbounded, which is what it already shipped as;
 * it is kept only as the diagnostic arm the table above is read from. The
 * check is one comparison on the CHUNK path, which runs once per 64 KiB;
 * the hot path is untouched. Env knob, not a build flag, so both arms are
 * the same binary. */
#ifndef SCR_CYC_ARENA_BUDGET
#define SCR_CYC_ARENA_BUDGET 0
#endif

/* WHERE A CHUNK'S 64 KiB COMES FROM, and it is the difference between
 * returning WORKING SET and returning COMMIT.
 *
 * The page-return block below hands whole free pages back with
 * DiscardVirtualMemory, and the comment there says why that was right at the
 * time and exactly what it costs: discard needs no reservation, so it works
 * on malloc'd memory, but it returns only the private working set -- the
 * commit charge stays. Decommit returns both, and requires the chunk to own
 * its reservation, "which means taking the arena off malloc". This is that
 * change, and that comment is its specification.
 *
 * WHAT IT BANKS, measured on the sync arm (CHUNKS=8 CONVS=400 MSGS=6, census
 * at +60 s idle, memcensus/logs/rec-census-main/n1.heapcen.txt):
 * `HCFREE 65520 47 3079440` -- 47 free CRT-heap blocks of 65,520 usable
 * bytes, 2.94 MiB, and 65,520 plus a 16-byte header is SCR_CYC_ARENA_CHUNK
 * exactly. Those are arena chunks this file already handed back with free(),
 * which the CRT heap then kept. On the same census the whole backend -- free
 * blocks over 16,384 B, which is the only band that is genuine loss rather
 * than reusable LFH slot inventory -- is 11.49 MiB. So this is 25.6% of the
 * part that is actually lost.
 *
 * It also runs ~8x cheaper per page than the discard it replaces (456 ns
 * against 3,719; tests/perf/pagecensus/vmprobe.c has both costs), recovers
 * ~7% more pages, and makes the 256-byte alignment carve in scr_cyc_ar_new a
 * no-op, because a Windows reservation is already 64 KiB-aligned.
 *
 * THE ONE PLACE IT CAN BE SILENTLY WRONG rather than merely slower is the
 * revival, and it is called out again at the line itself: a MEM_DECOMMITted
 * page is NOT TOUCHABLE. Windows has no auto-commit-on-fault, so a touch is
 * an access violation and not a soft fault (vmprobe.c:52). scr_cyc_pr_revive
 * has to re-commit explicitly before it re-stamps `pad` and re-threads.
 *
 * AND THE COUPLING THAT IS EASY TO MISS: this knob selects THE ALLOCATOR AND
 * THE DISCARD VERB TOGETHER. MEM_DECOMMIT inside a malloc'd block hands back
 * pages the CRT heap still believes are its own -- a corruption that surfaces
 * weeks later, somewhere else. scr_cyc_discard therefore takes the chunk's
 * own `vm` flag and refuses to decommit anything this file did not reserve.
 *
 * SCR_CYCLE_ARENA_VM=1 arms it. Env knob, not a build flag, so both arms are
 * one binary and the A/B carries no code-layout confound -- the arrangement
 * SCR_ARRAY_VM=0 already uses in scr_array.c, whose reserve/commit/release
 * trio this copies rather than redesigns.
 *
 * DEFAULT 0, AND THAT IS DELIBERATE RATHER THAN TIMID. The mechanism is
 * proved at artifact level: with it armed the 65,520 B free-block population
 * is ABSENT from the CRT heap where the malloc arm leaves 47 of them, the
 * busy 64 KiB population falls 169 -> 24, and recommit == revived exactly
 * across 1,182 chunk lifetimes with zero re-commit failures.
 *
 * What is NOT proved is any benefit. The four-arm A/B (sync shape, mirrored
 * order, one binary) came back at -0.62 MiB settled private WS against a
 * measured 0.87 MiB reproducibility floor, and -2.88 MiB commit against a
 * 3.10 MiB floor -- right sign in both columns, neither clearing its own
 * noise. The prize was also mis-sized going in: 2.94 MiB was a SNAPSHOT of
 * freed chunks, while `taken - given` leaves 112 chunks still held at exit
 * that the malloc arm holds too, so the settled plateau is the wrong instant
 * to catch a cumulative 553-chunk flow.
 *
 * A capability should land; a behaviour change nobody can measure should not.
 * So this ships OFF: merging adds the knob, the counters and the reservation
 * path without changing what any existing build does. Turning it on is a
 * separate decision that needs a measurement that resolves.
 *
 * TWO MACROS, NOT ONE, AND THE DIFFERENCE IS THE WHOLE POINT. The first cut of
 * this flip set SCR_CYC_ARENA_VM to 0 -- and that does not default the feature
 * off, it COMPILES IT OUT: the guard below is `#if SCR_CYC_ARENA_VM`, so the
 * reservation path, the counters and the report all vanish and
 * SCR_CYCLE_ARENA_VM=1 in the environment can no longer reach anything.
 * Measured: zero VM symbols in the object, 18 KB smaller. That ships the
 * absence of a capability while claiming to ship the capability.
 *
 * So SCR_CYC_ARENA_VM stays 1 -- the code is BUILT -- and
 * SCR_CYC_ARENA_VM_DEFAULT is what scr_cyc_vm_on() falls back to when the
 * environment says nothing. Same separation SCR_FIBER_POOL_DECAY_MS uses in
 * scr_async.c: always compiled, runtime default 0. */
#ifndef SCR_CYC_ARENA_VM
#define SCR_CYC_ARENA_VM 1
#endif
#ifndef SCR_CYC_ARENA_VM_DEFAULT
#define SCR_CYC_ARENA_VM_DEFAULT 0
#endif

/* One chunk serves one size class. `used` is the whole of the reclamation
 * contract: it counts blocks HANDED TO THE PROGRAM and not yet returned,
 * so it is incremented at the two places a block leaves this chunk (the
 * free-list pop and the bump carve) and decremented at the one place a
 * block comes back (scr_cyc_ar_give). used == 0 therefore means no block of
 * this chunk is in anyone's hands: every carved block is on `freelist`,
 * which is chunk-local, and nothing outside points into the chunk. That is
 * what makes free() on it sound. */
typedef struct ScrCycChunk ScrCycChunk;
struct ScrCycChunk {
  ScrCycChunk *next;   /* next chunk of this class with capacity */
  ScrCycChunk **prevp; /* the pointer that points HERE, for O(1) unlink */
  void *raw;           /* what malloc returned; what free() must be given */
  void *freelist;      /* this chunk's own free blocks, LIFO */
  unsigned char *bump; /* first byte never yet carved */
  unsigned char *lim;  /* one past the last usable byte */
  uint32_t used;       /* blocks out; see above */
  uint32_t stride;     /* this class's carve stride, bytes */
  uint8_t blk;         /* the class, ScrCycHdr::blk */
  /* 1 = scr_cyc_ar_refill can reach this chunk without searching, i.e. it
   * is its class's current chunk OR it is on scr_cyc_ar_part[blk]. The two
   * cases are conflated ON PURPOSE and it is worth four instructions per
   * free: the return path has to ask "does this chunk need putting back
   * where allocation will find it", and with a flag that meant only
   * "listed" the answer for the CURRENT chunk — which is where most frees
   * land — was no, but only after a second load of the class table to
   * prove it. One byte answers it. */
  uint8_t avail;
  /* 1 = these 64 KiB are a slot in a reservation this file owns, so they go
   * back with MEM_DECOMMIT and come back with MEM_COMMIT. 0 = malloc'd, and
   * nothing may decommit inside them. PER CHUNK, not global: flipping the
   * knob cannot retroactively change how memory already out was taken, so
   * both kinds can be live at once and each has to be given back its own
   * way. Read by scr_cyc_ar_release (which allocator), by scr_cyc_discard
   * (which verb), and by scr_cyc_pr_revive (whether a touch needs a commit
   * first). */
  uint8_t vm;
  /* Bitmap of this chunk's pages that have been UNTHREADED and handed back
   * (see the page-return block below). Bit p set means no block overlapping
   * page p is on `freelist`, and those blocks are free. 16 pages at 64 KiB. */
  uint16_t gone;
  /* Pages that were whole-free at the previous sweep and not yet returned: a page is handed back only on the SECOND consecutive
   * sweep that finds it whole-free, so a page that empties and refills inside one cycle of work is never discarded and
   * re-faulted (measured on a box churn: 708 madvise calls and a page fault each against 3 before this). */
  uint16_t cand;
  /* `used` as of the last sweep of this chunk (UINT32_MAX = never swept). A sweep reads every slot of the chunk, and it runs
   * for EVERY chunk with free space at the end of EVERY collector pass; a chunk whose live count has not dropped since its last
   * sweep, and that carries no pending candidate page, cannot have gained a whole-free page, so it is skipped for two loads. */
  uint32_t swept_used;
#ifdef SCR_PAGECEN_ON
  /* tests/perf/pagecensus's list of EVERY live chunk, and it exists because
   * the two lists above cannot answer the census's question. A chunk that is
   * neither current nor on its class's partial list is FULL — reachable from
   * nothing — and the census has to be able to SHOW that a full chunk
   * contributes no free page rather than infer it from an invariant. These
   * two fields are compiled in only when the census is armed, so the
   * shipping struct is byte-identical to its parent's. */
  ScrCycChunk *all_next;
  ScrCycChunk **all_prevp;
#endif
};

/* THE EMPTY CHUNK, and it is not a placeholder. Every class starts pointing
 * at this one shared object whose free list is permanently NULL, so the hot
 * path needs no "is there a chunk yet" test at all: the pop it already does
 * fails on the free list and falls to the cold path, which is where a first
 * chunk was going to come from anyway. mimalloc spends the same trick on
 * the same problem (`_mi_page_empty`), for the same two instructions.
 *
 * `used` is 1 so that nothing can ever mistake it for a chunk that has
 * emptied; nothing decrements it, because a block's chunk is computed from
 * the block and no block lives here. */
/* DESIGNATED, and that is the point rather than a style preference. This was
 * a positional list, and `vm` was inserted between `avail` and `gone` above.
 * A positional initialiser does not move with the struct: the trailing `0u`
 * slid onto `vm`, `gone` took the first `NULL` of the census pair, and
 * `uint16_t gone = (void *)0` is what the compiler finally objected to.
 *
 * It objected in ONE configuration. With SCR_PAGECEN_ON absent there is no
 * trailing pair, the list simply runs out early, and C zero-fills the rest --
 * so the build is green, the corpus is green, and only the page-census arm
 * ever sees it. A field inserted mid-struct behind a positional initialiser
 * is silent everywhere but one path.
 *
 * Designators do not slide. The next field inserted here changes nothing
 * below, and anything omitted is still zero-initialised by the same rule
 * that hid the defect. */
static ScrCycChunk scr_cyc_ar_empty = {
    .next = NULL,
    .prevp = NULL,
    .raw = NULL,
    .freelist = NULL,
    .bump = NULL,
    .lim = NULL,
    .used = 1u, /* see the note above: never mistakable for an emptied chunk */
    .stride = 0u,
    .blk = 0u,
    .avail = 0u,
    /* not a slot in a reservation: these bytes were never taken from one, so
     * nothing may decommit inside them. */
    .vm = 0u,
    /* gone: no page of a non-chunk is returned, and nothing may read it as a
     * pointer. */
    .gone = 0u,
    .cand = 0u,
    .swept_used = 0u,
#ifdef SCR_PAGECEN_ON
    /* never on the census's all-chunk list: it is not a chunk. */
    .all_next = NULL,
    .all_prevp = NULL,
#endif
};

/* The class's CURRENT chunk — the one and only one the hot path looks at,
 * the same shape as mimalloc's `pages_free_direct` slot. It is deliberately
 * NEVER released while it is current: a class that empties completely keeps
 * exactly one 64 KiB chunk as its cache, which is what stops an alternating
 * one-block-live workload from malloc/free'ing a chunk per turn (mimalloc
 * spends a retire counter on the same problem). The ceiling that buys is 32
 * classes x 64 KiB = 2 MiB, and a real program has a handful of live
 * classes, not 32. */
#define SCR_CYC_AR_E4                                                     \
  &scr_cyc_ar_empty, &scr_cyc_ar_empty, &scr_cyc_ar_empty, &scr_cyc_ar_empty
static ScrCycChunk *scr_cyc_ar_cur[SCR_POOL_MAX / SCR_POOL_GRAIN + 1u] = {
    SCR_CYC_AR_E4, SCR_CYC_AR_E4, SCR_CYC_AR_E4, SCR_CYC_AR_E4,
    SCR_CYC_AR_E4, SCR_CYC_AR_E4, SCR_CYC_AR_E4, SCR_CYC_AR_E4,
    &scr_cyc_ar_empty};
_Static_assert(SCR_POOL_MAX / SCR_POOL_GRAIN + 1u == 33u,
               "the empty-chunk initialiser above spells 33 slots by hand");
/* The class's other chunks that still have capacity. A chunk that is
 * neither current nor listed is FULL; the first free into it relinks it. */
static ScrCycChunk *scr_cyc_ar_part[SCR_POOL_MAX / SCR_POOL_GRAIN + 1u];
/* Chunk bytes this arena holds RIGHT NOW — the release path decrements it,
 * so the budget below is a ceiling on residency and not on lifetime
 * allocation. Only the budget reads it. */
static size_t scr_cyc_ar_held = 0;

/* ── returning whole free pages inside a live chunk ─────────────────────
 *
 * A chunk comes back to the allocator only when `used == 0`, so a chunk with
 * one live block keeps all 64 KiB. Measured at settle on the zapo history
 * sync: 117 chunks, 7.31 MiB held, 61.25% of it genuinely live -- and
 * 2.31 MiB of the remaining 2.83 MiB is whole free PAGES. This returns those
 * pages to the OS without moving an object or changing a pointer.
 *
 * WHY THIS WORKS HERE WHEN IT DID NOT ON THE CRT HEAP. The same idea was
 * refuted against the process heap and the refutation is recorded in
 * tests/perf/placement/discardsafe.c: that allocator keeps free-list links
 * and headers INSIDE free blocks, so a discarded page takes its bookkeeping
 * with it -- the poison arm there stalls the process inside the allocator,
 * where the null arm finishes the same work in seconds. The cycle arena has
 * no foreign metadata anywhere in a chunk's carve region: the chunk header is
 * ours and sits in the first 256 bytes, the free list is ours, and the header
 * page is excluded by construction below. Different allocator, different
 * answer, and the reason is auditable rather than hopeful.
 *
 * DiscardVirtualMemory, not MEM_DECOMMIT, and that was a decision rather than
 * a default. Decommit returns the commit charge too, but it leaves the pages
 * MEM_RESERVE and NOT TOUCHABLE -- Windows has no auto-commit-on-fault, so
 * every re-carve would have to re-commit first -- and it requires the chunk to
 * own its reservation, which means taking the arena off malloc. Discard is
 * transparent, needs no reservation, and returns the PRIVATE WORKING SET,
 * which is the column the retention is actually read in. The decommit form
 * stays available if commit ever becomes the target; its price is the
 * allocation-path change, and tests/perf/pagecensus/vmprobe.c has both costs.
 *
 * THE ONE THING THAT MAKES THIS NON-TRIVIAL is that the free list is
 * INTRUSIVE: a free block's first eight bytes are the next pointer, and a
 * discarded page reads back as zeroes. So a page cannot be returned while any
 * block on it is still threaded. The sweep below UNTHREADS first and records
 * the page in `gone`; the refill re-threads on demand. `pad` -- the block's
 * offset to its own chunk, stamped once at carve and relied on by
 * scr_cyc_free to route the block home -- is also zeroed by the discard, so
 * the revival re-stamps it. A revived block whose `pad` read 0 would be sent
 * to free() and corrupt the heap.
 *
 * SLOTS STRADDLE PAGES. The stride is not a page divisor, so a block can
 * cover two pages. A page is returnable only if every block overlapping it is
 * free; a block is re-threaded only when every page it overlaps is resident.
 * A block spanning two returned pages is therefore revived exactly once, when
 * the second of them comes back, and needs no per-block state to say so --
 * `gone` carries it.
 *
 * COST ON THE HOT PATH IS ZERO. Nothing is added to scr_cyc_alloc or
 * scr_cyc_free. The sweep runs at the end of a collector pass, over the
 * chunks that have free space at all; the revival runs only on a refill that
 * would otherwise have taken a new chunk.
 *
 * SCR_CYCLE_PAGERETURN=0 is an ENV knob, so both arms are one binary and the
 * comparison carries no code-layout confound.
 */
#ifndef SCR_CYC_PAGERETURN
#define SCR_CYC_PAGERETURN 1
#endif
#ifndef SCR_CYC_PAGE
#define SCR_CYC_PAGE 4096u
#endif
#define SCR_CYC_PPC ((unsigned)(SCR_CYC_ARENA_CHUNK / SCR_CYC_PAGE))

/* Hoisted out of the page-return guard: the reservation arm needs the same
 * headers and the two are independent knobs, so neither may own the include. */
#if (SCR_CYC_PAGERETURN || SCR_CYC_ARENA_VM) && !defined(SCR_RC_AUDIT)
#ifdef _WIN32
/* winsock.h's own guard: this file does not want sockets, and windows.h
 * drags them in with a `fd_set` that collides with the runtime's own. Same
 * arrangement tests/perf/prof/scr_prof.h uses and for the same reason. */
#ifndef _WINSOCKAPI_
#define _WINSOCKAPI_
#endif
#include <windows.h>
#elif defined(__linux__) || defined(__unix__) || defined(__APPLE__)
#include <sys/mman.h>
#endif
#endif

/* --- THE RESERVATION ---------------------------------------------------
 *
 * scr_array.c:345-369 already owns a reserve / commit / release trio for
 * ScrArr::data, and this is that trio COPIED rather than redesigned: same
 * shape, same "NULL is a refusal and never a trap" contract, same POSIX arm.
 * What differs is only what sits on top -- an array owns its whole
 * reservation and releases it outright, whereas chunks are uniform 64 KiB
 * and want to be recycled, so a reservation here is a SLAB of slots with a
 * bitmap and MEM_DECOMMIT in place of MEM_RELEASE.
 *
 * ONE RESERVATION IS 1,024 SLOTS = 64 MiB OF ADDRESS SPACE, which costs
 * nothing until committed -- that is the whole point of separating reserve
 * from commit. The arena's measured peak is 277 chunks (17.8 MiB, cycstat
 * `peakheld` on the sync arm), so one reservation covers it 3.7x over and
 * the second is never expected to be taken. SCR_CYC_VM_RES_MAX caps the
 * address space at 4 GiB so that a runaway cannot exhaust a 64-bit space
 * quietly; past it scr_cyc_vm_take refuses and the caller uses malloc.
 *
 * A SLOT IS 64 KiB ON A 64 KiB BOUNDARY because the reservation base is
 * 64 KiB-aligned (Windows allocation granularity) and the slots tile it. That
 * is what makes the 256-byte alignment carve in scr_cyc_ar_new a no-op, and
 * it is why ScrCycHdr::pad stays a valid chunk map on this arm. */
#if SCR_CYC_ARENA_VM && !defined(SCR_RC_AUDIT)

#define SCR_CYC_VM_RES_SLOTS 1024u
#define SCR_CYC_VM_RES_WORDS (SCR_CYC_VM_RES_SLOTS / 64u)
#define SCR_CYC_VM_RESERVE ((size_t)SCR_CYC_VM_RES_SLOTS * SCR_CYC_ARENA_CHUNK)
#define SCR_CYC_VM_RES_MAX 64u

typedef struct {
  unsigned char *base;
  uint64_t freemap[SCR_CYC_VM_RES_WORDS]; /* 1 = slot available */
  unsigned nfree;                         /* popcount of freemap, maintained */
} ScrCycVmRes;

static ScrCycVmRes scr_cyc_vm_res[SCR_CYC_VM_RES_MAX];
static unsigned scr_cyc_vm_nres;

/* COUNTERS, AND A ZERO IN ANY OF THEM HAS TO NAME ITS OWN CAUSE. Two arms of
 * one binary printing the same settled figure is NOT evidence the reservation
 * ran: a reservation that was never taken prints the same figure as one that
 * was taken and returned nothing. `reserved` separates "never reserved" from
 * "reserved and never recycled", and `refused` separates both from "tried and
 * the platform said no". */
static long long scr_cyc_vm_taken = 0;
static long long scr_cyc_vm_given = 0;
static long long scr_cyc_vm_reserved = 0;
static long long scr_cyc_vm_refused = 0;
static long long scr_cyc_vm_recommit = 0;
static long long scr_cyc_vm_recommitfail = 0;

static int scr_cyc_vm_on(void) {
  static int cached = -1;
  if (cached < 0) {
    cached = scr_cyc_env_long("SCR_CYCLE_ARENA_VM", SCR_CYC_ARENA_VM_DEFAULT) != 0;
  }
  return cached;
}

/* Reserve without committing. NULL is a refusal, never a trap. */
static void *scr_cyc_vm_reserve_slab(void) {
#ifdef _WIN32
  return VirtualAlloc(NULL, SCR_CYC_VM_RESERVE, MEM_RESERVE, PAGE_READWRITE);
#else
  void *p = mmap(NULL, SCR_CYC_VM_RESERVE, PROT_NONE,
                 MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  return p == MAP_FAILED ? NULL : p;
#endif
}

/* Idempotent on already-committed pages on both platforms, which is what lets
 * the revival commit one page without tracking whether it already did. */
static int scr_cyc_vm_commit(void *p, size_t n) {
#ifdef _WIN32
  return VirtualAlloc(p, n, MEM_COMMIT, PAGE_READWRITE) != NULL;
#else
  return mprotect(p, n, PROT_READ | PROT_WRITE) == 0;
#endif
}

static __attribute__((unused)) int scr_cyc_vm_recommit_page(void *p, size_t n) {
  int ok = scr_cyc_vm_commit(p, n);
  if (ok) scr_cyc_vm_recommit++;
  return ok;
}

/* Give the pages and their commit charge back, leaving the slot RESERVED so
 * the address range stays ours. */
static void scr_cyc_vm_decommit(void *p, size_t n) {
#ifdef _WIN32
  (void)VirtualFree(p, n, MEM_DECOMMIT);
#else
  /* madvise first -- some kernels want the mapping still accessible -- then
   * PROT_NONE, so that "returned but still reserved" means the same thing on
   * both platforms and a stray touch faults on both. */
  (void)madvise(p, n, MADV_DONTNEED);
  (void)mprotect(p, n, PROT_NONE);
#endif
}

/* A committed, 64 KiB-aligned 64 KiB, or NULL. NULL is always survivable:
 * every caller falls back to malloc. */
static void *scr_cyc_vm_take(void) {
  unsigned r, w;
  for (r = 0; r < scr_cyc_vm_nres; r++) {
    ScrCycVmRes *R = &scr_cyc_vm_res[r];
    if (R->nfree == 0) continue;
    for (w = 0; w < SCR_CYC_VM_RES_WORDS; w++) {
      uint64_t m = R->freemap[w];
      unsigned b;
      unsigned char *p;
      if (m == 0) continue;
      b = (unsigned)__builtin_ctzll(m);
      p = R->base + ((size_t)(w * 64u + b) * SCR_CYC_ARENA_CHUNK);
      if (!scr_cyc_vm_commit(p, SCR_CYC_ARENA_CHUNK)) {
        /* The slot stays marked free: nothing was handed out, so nothing has
         * to be given back. Commit failure is a real condition (the system
         * commit limit), not a corrupt state. */
        scr_cyc_vm_refused++;
        return NULL;
      }
      R->freemap[w] = m & ~((uint64_t)1 << b);
      R->nfree--;
      scr_cyc_vm_taken++;
      return p;
    }
  }
  if (scr_cyc_vm_nres >= SCR_CYC_VM_RES_MAX) {
    scr_cyc_vm_refused++;
    return NULL;
  }
  {
    ScrCycVmRes *R = &scr_cyc_vm_res[scr_cyc_vm_nres];
    unsigned char *p = (unsigned char *)scr_cyc_vm_reserve_slab();
    if (p == NULL) {
      scr_cyc_vm_refused++;
      return NULL;
    }
    R->base = p;
    for (w = 0; w < SCR_CYC_VM_RES_WORDS; w++) R->freemap[w] = ~(uint64_t)0;
    R->nfree = SCR_CYC_VM_RES_SLOTS;
    scr_cyc_vm_nres++;
    scr_cyc_vm_reserved++;
    if (!scr_cyc_vm_commit(p, SCR_CYC_ARENA_CHUNK)) {
      scr_cyc_vm_refused++;
      return NULL; /* the slab stays, with every slot still free */
    }
    R->freemap[0] &= ~(uint64_t)1;
    R->nfree--;
    scr_cyc_vm_taken++;
    return p;
  }
}

static void scr_cyc_vm_give(void *p) {
  unsigned char *q = (unsigned char *)p;
  unsigned r;
  for (r = 0; r < scr_cyc_vm_nres; r++) {
    ScrCycVmRes *R = &scr_cyc_vm_res[r];
    size_t off;
    unsigned i;
    if (q < R->base || q >= R->base + SCR_CYC_VM_RESERVE) continue;
    off = (size_t)(q - R->base);
    if (off % SCR_CYC_ARENA_CHUNK != 0) {
      scr_trap("scriptc: cycle arena vm: chunk is not on a slot boundary\n");
    }
    /* The WHOLE slot, including pages the page-return sweep already gave
     * back. MEM_DECOMMIT over an already-decommitted page succeeds, so this
     * needs no per-page state and `gone` can be forgotten here. */
    scr_cyc_vm_decommit(q, SCR_CYC_ARENA_CHUNK);
    i = (unsigned)(off / SCR_CYC_ARENA_CHUNK);
    R->freemap[i / 64u] |= (uint64_t)1 << (i % 64u);
    R->nfree++;
    scr_cyc_vm_given++;
    return;
  }
  /* A vm-flagged chunk that belongs to no reservation is memory corruption or
   * a mixed-up flag, and both are worse than a loud stop. */
  scr_trap("scriptc: cycle arena vm: chunk is in no reservation\n");
}

static __attribute__((cold)) void scr_cyc_vm_report(void) {
  fprintf(stderr,
          "[arenavm] reserved=%lld taken=%lld given=%lld refused=%lld"
          " recommit=%lld recommitfail=%lld slabs=%u\n",
          scr_cyc_vm_reserved, scr_cyc_vm_taken, scr_cyc_vm_given,
          scr_cyc_vm_refused, scr_cyc_vm_recommit, scr_cyc_vm_recommitfail,
          scr_cyc_vm_nres);
  if (scr_cyc_vm_reserved == 0) {
    fprintf(stderr,
            "[arenavm] NOTHING RESERVED - SCR_CYCLE_ARENA_VM=0, or the arena"
            " never took a chunk at all. The reservation path is INERT in this"
            " run; this is NOT a measurement of what it would return.\n");
  } else if (scr_cyc_vm_given == 0) {
    fprintf(stderr,
            "[arenavm] NOTHING GIVEN BACK - %lld slots taken and none reached"
            " used==0. That is PLACEMENT, not inertness, and it is the same"
            " condition that keeps the malloc arm's chunks resident.\n",
            scr_cyc_vm_taken);
  }
  if (scr_cyc_vm_refused != 0) {
    fprintf(stderr,
            "[arenavm] REFUSED %lld times - those chunks came from malloc and"
            " are NOT decommittable. A mixed run; the arm is not clean.\n",
            scr_cyc_vm_refused);
  }
  if (scr_cyc_vm_recommitfail != 0) {
    fprintf(stderr,
            "[arenavm] RE-COMMIT FAILED %lld times - those pages stayed `gone`"
            " and their chunks cannot grow. Sound, but wasting a chunk"
            " each.\n",
            scr_cyc_vm_recommitfail);
  }
}

#define SCR_CYC_VM_ON() scr_cyc_vm_on()
#define SCR_CYC_VM_RECOMMIT(p, n) scr_cyc_vm_recommit_page((p), (n))
#define SCR_CYC_VM_REPORT() scr_cyc_vm_report()

#else /* compiled out: every chunk is a malloc chunk */

static __attribute__((unused)) long long scr_cyc_vm_recommitfail = 0;
static __attribute__((unused)) void *scr_cyc_vm_take(void) { return NULL; }
static __attribute__((unused)) void scr_cyc_vm_give(void *p) { (void)p; }
#define SCR_CYC_VM_ON() 0
#define SCR_CYC_VM_RECOMMIT(p, n) ((void)(p), (void)(n), 1)
#define SCR_CYC_VM_REPORT() ((void)0)

#endif

/* THE ONLY WAY THESE NUMBERS LEAVE A zapo-rest PROCESS, and it is not
 * decoration. process.exit() lowers to _Exit, which skips every atexit
 * handler, so the arm scr_cyc_pr_arm installs is silently dead in exactly the
 * binary the measurement is taken on -- and an instrument that cannot report
 * is indistinguishable from a treatment that did nothing.
 *
 * tests/perf/heapcensus/scr_heap_census.h interposes _Exit and already calls
 * scr_cs_report() from there for exactly this reason. This is the same
 * arrangement: NON-STATIC so that header can declare it extern and chain it,
 * defined in BOTH arms so linking never depends on which way the feature was
 * compiled, and idempotent so being reached twice costs a duplicate line
 * rather than doubled counters. */
/* DEFINED BELOW, outside the page-return block, because it calls BOTH
 * reporters and must exist however either feature was compiled. */
void scr_cyc_arenavm_report(void);

/* AN ABSENT INSTRUMENT MUST SAY SO IN ITS OWN VOICE. A build without the
 * page-return reporter that simply printed nothing would be indistinguishable
 * from a sweep that ran and returned nothing -- the exact confusion these
 * counters exist to prevent, reintroduced by the build flag. So the absence
 * announces itself and names which flag would fix it. */
static __attribute__((cold, unused)) void scr_cyc_pr_absent(const char *why) {
  fprintf(stderr, "[pgret] NOT COMPILED IN (%s) - whether the sweep fired is"
                  " UNOBSERVED in this binary. This is NOT a zero.\n", why);
}

#if SCR_CYC_PAGERETURN && !defined(SCR_RC_AUDIT)
_Static_assert(SCR_CYC_PPC <= 16, "the `gone` bitmap is a uint16_t");

#ifdef _WIN32
typedef unsigned long(__stdcall *ScrCycDiscardFn)(void *, size_t);
static ScrCycDiscardFn scr_cyc_discard_fn;
static int scr_cyc_discard_looked;
#endif

static long long scr_cyc_pr_pages = 0;   /* pages returned */
static long long scr_cyc_pr_revived = 0; /* pages faulted back deliberately */
static long long scr_cyc_pr_sweeps = 0;
static long long scr_cyc_pr_chunks = 0;  /* chunks that gave up a page */
static long long scr_cyc_pr_failed = 0;  /* discard calls the OS refused */
/* Chunks the sweep LOOKED at, whatever it decided. Without it, pages=0 has
 * three indistinguishable causes and the report can only name one: never
 * called, called and refused, called and nothing available. `sweeps` separates
 * the first, `failed` the second, and this separates "the arena held no chunk
 * with free space" from "chunks existed and none met the threshold" -- which
 * are inertness and placement respectively, and want different responses. */
static long long scr_cyc_pr_visited = 0;

long long scr_cyc_pr_stat(int which) {
  return which == 0   ? scr_cyc_pr_pages
         : which == 1 ? scr_cyc_pr_revived
         : which == 2 ? scr_cyc_pr_sweeps
                      : scr_cyc_pr_chunks;
}

#ifndef SCR_CYC_PAGERETURN_STAT
/* The counters READ in an ordinary build, but their report does not ship.
 * The three-way diagnosis below is ~930 bytes of .rdata and its code another
 * few hundred, and a shipping binary carries it for a line nobody will ever
 * ask it to print. Measured: the whole page-return block cost the regex
 * program exactly one 4096-byte page, which is the size guard`s tolerance to
 * the byte, and the strings were the difference. Diagnostics belong in an
 * instrumented build, which is where every census in tests/perf already
 * lives. Build with -DSCR_CYC_PAGERETURN_STAT=1 and the env knob works.
 *
 * scr_cyc_pr_stat() stays in every build: it is four loads and it is how a
 * harness reads the counters without parsing text. */
#define SCR_CYC_PAGERETURN_STAT 0
#endif
#if SCR_CYC_PAGERETURN_STAT
/* SCR_CYCLE_PAGERETURN_STAT=1 prints the counters at exit. It exists because
 * two arms of one binary printing the same answer is NOT evidence the return
 * path ran -- a sweep that returned nothing prints the same answer. A zero
 * here is the only thing that can say it did not, and the knob-off arm is the
 * control that shows the counter can read zero. */
static int scr_cyc_pr_reported = 0;
static __attribute__((cold)) void scr_cyc_pr_report(void) {
  /* IDEMPOTENT, because there are now two ways in and a harness may take both:
   * the _Exit interposition (the only one that fires in zapo-rest) and the
   * atexit arm below (the only one that fires in a test driver that returns
   * from main). Two reports of the same counters would read as two sweeps. */
  if (scr_cyc_pr_reported) return;
  scr_cyc_pr_reported = 1;
  fprintf(stderr, "[pgret] pages=%lld revived=%lld sweeps=%lld chunks=%lld failed=%lld\n",
          scr_cyc_pr_pages, scr_cyc_pr_revived, scr_cyc_pr_sweeps,
          scr_cyc_pr_chunks, scr_cyc_pr_failed);
  fprintf(stderr, "[pgret] visited=%lld\n", scr_cyc_pr_visited);
  /* THE THREE-WAY, named rather than left to the reader. A zero page count is
   * not one fact. */
  if (scr_cyc_pr_sweeps == 0) {
    fprintf(stderr, "[pgret] NEVER SWEPT - the collector never reached the"
                    " sweep point, or SCR_CYCLE_PAGERETURN=0. The path is"
                    " INERT in this run; this is not a measurement of what it"
                    " would return.\n");
  } else if (scr_cyc_pr_visited == 0) {
    fprintf(stderr, "[pgret] NOTHING VISITED - swept %lld times and found no"
                    " chunk with free space at all. The arena held nothing"
                    " to return.\n", scr_cyc_pr_sweeps);
  } else if (scr_cyc_pr_chunks == 0) {
    fprintf(stderr, "[pgret] NOTHING MET THE THRESHOLD - looked at %lld chunks"
                    " over %lld sweeps and none offered enough whole free"
                    " pages. That is PLACEMENT, not inertness.\n",
            scr_cyc_pr_visited, scr_cyc_pr_sweeps);
  }
  if (scr_cyc_pr_failed != 0) {
    fprintf(stderr, "[pgret] DISCARD REFUSED %lld times - the pages were"
                    " unthreaded and are still resident. Sound, but returning"
                    " nothing.\n", scr_cyc_pr_failed);
  }
  if (scr_cyc_pr_pages == 0 && scr_cyc_pr_sweeps != 0 &&
      scr_cyc_pr_visited != 0 && scr_cyc_pr_chunks != 0 &&
      scr_cyc_pr_failed == 0) {
    fprintf(stderr, "[pgret] NOTHING RETURNED and no cause identified - chunks"
                    " free page, or SCR_CYCLE_PAGERETURN=0, or the platform"
                    " call is absent. Not a measurement of the return path.\n");
  }
}

static __attribute__((cold)) void scr_cyc_pr_arm(void) {
  static int armed = 0;
  const char *e;
  if (armed) return;
  armed = 1;
  e = getenv("SCR_CYCLE_PAGERETURN_STAT");
  if (e != NULL && strtol(e, NULL, 10) != 0) atexit(scr_cyc_pr_report);
}

#define SCR_CYC_PR_REPORT() scr_cyc_pr_report()

#else
#define scr_cyc_pr_arm() ((void)0)
/* The reporter is not in this build. Say which flag would put it there rather
 * than printing nothing, because printing nothing is what a sweep that
 * returned nothing also does. */
#define SCR_CYC_PR_REPORT() scr_cyc_pr_absent("built without -DSCR_CYC_PAGERETURN_STAT=1")
#endif

static inline __attribute__((always_inline)) int scr_cyc_pr_on(void) {
  static int cached = -1;
  if (cached < 0) {
    cached = scr_cyc_env_long("SCR_CYCLE_PAGERETURN", SCR_CYC_PAGERETURN) != 0;
  }
  return cached;
}

/* The platform call. NULL/failure is a slower program, never a broken one:
 * every caller leaves the pages threaded and simply does not return them. */
static __attribute__((cold)) int scr_cyc_discard(void *p, size_t n, int vm) {
#ifdef _WIN32
  /* OWNED MEMORY ONLY, and this branch is the whole of that guarantee.
   * Decommit returns the commit charge as well as the working set, but it is
   * legal only inside a reservation this file made. `vm` is the chunk's own
   * flag rather than a read of the knob, because the knob can change while
   * malloc'd chunks are still live. */
  if (vm) return VirtualFree(p, n, MEM_DECOMMIT) != 0;
  if (!scr_cyc_discard_looked) {
    scr_cyc_discard_looked = 1;
    scr_cyc_discard_fn = (ScrCycDiscardFn)(void *)GetProcAddress(
        GetModuleHandleA("kernel32.dll"), "DiscardVirtualMemory");
  }
  return scr_cyc_discard_fn != NULL && scr_cyc_discard_fn(p, n) == 0;
#elif defined(MADV_DONTNEED)
  /* POSIX has one verb for both arms and it is the right one either way:
   * MADV_DONTNEED on private anonymous memory drops the pages AND the charge,
   * and they fault back as zeroes with no re-commit needed. The commit versus
   * working-set distinction the `vm` flag exists for is a Windows
   * distinction. Saying so costs a comment; leaving it out invites a reader
   * to conclude the POSIX arm was forgotten. */
  (void)vm;
  return madvise(p, n, MADV_DONTNEED) == 0;
#else
  (void)p; (void)n; (void)vm;
  return 0;
#endif
}

/* Slots are at most one per 16 bytes of chunk. */
static unsigned char scr_cyc_pr_freemap[SCR_CYC_ARENA_CHUNK / 16u];

static unsigned scr_cyc_pr_thresh(void) {
  static int cached = -1;
  if (cached < 0) {
    cached = (int)scr_cyc_env_long("SCR_CYCLE_PAGERETURN_MIN", 1);
    if (cached < 1) cached = 1;
  }
  return (unsigned)cached;
}

/* PAGE BOUNDARIES ARE ABSOLUTE, NOT CHUNK-RELATIVE, and the first version of
 * this file got that wrong. A chunk base is 256-aligned (that is what makes
 * ScrCycHdr::pad a valid chunk map) and is therefore almost never
 * page-aligned, so `base + p * PAGE` is not a page boundary. The counters
 * caught it immediately -- 935 chunks swept, 947 pages revived, and ZERO
 * pages actually returned, because every discard call was refused. It is the
 * same distinction tests/perf/pagecensus/scr_page_census.h draws between its
 * ALIGNED and ACTUAL models; the shipping code needs ACTUAL.
 *
 * So the candidate pages are the whole pages strictly inside the carve region
 * at their real addresses: first = align_up(cs), last = align_down(bump), and
 * page k covers [first + k*PAGE, first + (k+1)*PAGE). The chunk header falls
 * below `first` by construction, so it needs no special case. */
static __attribute__((cold, noinline, minsize)) void scr_cyc_pr_sweep_chunk(ScrCycChunk *c, unsigned thresh) {
  unsigned char *base = (unsigned char *)(void *)c;
  unsigned char *cs = base + SCR_CYC_ARENA_GRAN;
  size_t stride = (size_t)c->stride, nslots, i;
  uintptr_t first, last;
  unsigned npages, k, n = 0;
  unsigned mask = 0;
  unsigned char used_page[SCR_CYC_PPC + 2u];
  void *b;
  size_t guard;

  scr_cyc_pr_visited++;
  if (c->cand == 0 && c->used >= c->swept_used) return; /* nothing was freed here since the last sweep */
  c->swept_used = c->used;
  if (stride == 0 || c->bump <= cs) return;
  nslots = (size_t)(c->bump - cs) / stride;
  if (nslots == 0 || nslots > sizeof scr_cyc_pr_freemap) return;
  first = ((uintptr_t)(void *)cs + (SCR_CYC_PAGE - 1u)) & ~(uintptr_t)(SCR_CYC_PAGE - 1u);
  last = (uintptr_t)(void *)c->bump & ~(uintptr_t)(SCR_CYC_PAGE - 1u);
  if (last <= first) return;
  npages = (unsigned)((last - first) / SCR_CYC_PAGE);
  if (npages > SCR_CYC_PPC) npages = SCR_CYC_PPC;

  memset(scr_cyc_pr_freemap, 0, nslots);
  guard = 0;
  for (b = c->freelist; b != NULL && guard <= nslots; guard++) {
    unsigned char *bp = (unsigned char *)b;
    size_t idx;
    if (bp < cs || bp >= c->bump) break;
    idx = (size_t)(bp - cs) / stride;
    if (idx < nslots) scr_cyc_pr_freemap[idx] = 1;
    b = scr_cyc_link_get(bp);
  }

  memset(used_page, 0, sizeof used_page);
  for (i = 0; i < nslots; i++) {
    uintptr_t a = (uintptr_t)(void *)(cs + i * stride);
    uintptr_t z = a + stride;
    unsigned k0, k1;
    int on_gone = 0;
    if (z <= first || a >= last) continue;
    k0 = a <= first ? 0u : (unsigned)((a - first) / SCR_CYC_PAGE);
    k1 = (unsigned)((z - 1u - first) / SCR_CYC_PAGE);
    if (k1 >= npages) k1 = npages - 1u;
    /* A block on an already-returned page is free and deliberately unlisted;
     * without this it reads as live and pins its own page forever. */
    for (k = k0; k <= k1; k++) {
      if ((c->gone >> k) & 1u) on_gone = 1;
    }
    if (on_gone) scr_cyc_pr_freemap[i] = 1;
    if (scr_cyc_pr_freemap[i]) continue;
    for (k = k0; k <= k1; k++) used_page[k] = 1;
  }

  for (k = 0; k < npages; k++) {
    if (used_page[k] || ((c->gone >> k) & 1u)) continue;
    mask |= 1u << k;
  }
  {
    unsigned cand = mask;
    mask &= (unsigned)c->cand; /* whole-free at the last sweep too */
    c->cand = (uint16_t)(cand & ~mask);
    for (k = 0; k < npages; k++) n += (mask >> k) & 1u;
  }
  if (n < thresh) return;

  /* UNTHREAD FIRST: the next pointers live in the pages about to go. */
  {
    void **link = &c->freelist;
    while (*link != NULL) {
      unsigned char *bp = (unsigned char *)*link;
      uintptr_t a = (uintptr_t)(void *)bp;
      uintptr_t z = a + stride;
      void *next;
      next = scr_cyc_link_get(bp);
      if (z > first && a < last) {
        unsigned k0 = a <= first ? 0u : (unsigned)((a - first) / SCR_CYC_PAGE);
        unsigned k1 = (unsigned)((z - 1u - first) / SCR_CYC_PAGE);
        unsigned kk;
        int hit = 0;
        if (k1 >= npages) k1 = npages - 1u;
        for (kk = k0; kk <= k1; kk++) {
          if ((mask >> kk) & 1u) hit = 1;
        }
        if (hit) {
          *link = next;
          continue;
        }
      }
      link = (void **)(void *)(bp + SCR_CYC_LINK_OFF);
    }
  }
  for (k = 0; k < npages; k++) {
    unsigned q;
    if (!((mask >> k) & 1u)) continue;
    q = k;
    while (q + 1u < npages && ((mask >> (q + 1u)) & 1u)) q++;
    if (scr_cyc_discard((void *)(first + (uintptr_t)k * SCR_CYC_PAGE),
                        (size_t)(q - k + 1u) * SCR_CYC_PAGE, c->vm)) {
      scr_cyc_pr_pages += (long long)(q - k + 1u);
    } else {
      scr_cyc_pr_failed++;
    }
    /* `gone` records UNTHREADED, not discarded: the revival's correctness
     * rests on "no block on a gone page is on the free list", and that is
     * true whether or not the platform call succeeded. */
    c->gone |= (uint16_t)((((1u << (q - k + 1u)) - 1u) << k));
    k = q;
  }
  scr_cyc_pr_chunks++;
}

/* Bring the lowest returned page back and re-thread the blocks on it whose
 * other pages are resident. `pad` is re-stamped because the discard zeroed
 * it, and a block whose pad reads 0 is routed to free() by scr_cyc_free --
 * which would hand a chunk-interior pointer to the CRT heap. */
static __attribute__((cold, noinline, minsize)) int scr_cyc_pr_revive(ScrCycChunk *c) {
  unsigned char *base = (unsigned char *)(void *)c;
  unsigned char *cs = base + SCR_CYC_ARENA_GRAN;
  size_t stride = (size_t)c->stride, nslots, i;
  uintptr_t first, last;
  unsigned npages, k, target;

  if (c->gone == 0 || stride == 0 || c->bump <= cs) return 0;
  first = ((uintptr_t)(void *)cs + (SCR_CYC_PAGE - 1u)) & ~(uintptr_t)(SCR_CYC_PAGE - 1u);
  last = (uintptr_t)(void *)c->bump & ~(uintptr_t)(SCR_CYC_PAGE - 1u);
  if (last <= first) return 0;
  npages = (unsigned)((last - first) / SCR_CYC_PAGE);
  if (npages > SCR_CYC_PPC) npages = SCR_CYC_PPC;
  for (target = 0; target < npages; target++) {
    if ((c->gone >> target) & 1u) break;
  }
  if (target >= npages) return 0;
  /* THE ONE PLACE THE RESERVATION ARM CAN BE SILENTLY WRONG RATHER THAN
   * MERELY SLOWER. Under the malloc arm the page was DISCARDED: still
   * committed, still touchable, and the writes below simply fault in a zero
   * page. Under the reservation arm it was DECOMMITTED: MEM_RESERVE, and not
   * touchable at all, because Windows has no auto-commit-on-fault. The very
   * next statements re-stamp `pad` and thread blocks onto the free list --
   * WRITES -- so without this the revival is an access violation, not a slow
   * path.
   *
   * ORDER IS LOAD-BEARING: commit first, clear `gone` second. A failed commit
   * must leave the bit SET, because `gone` is the invariant the revival rests
   * on -- "no block on a gone page is on the free list" -- and a cleared bit
   * over an uncommitted page would let the next sweep read those blocks as
   * live and let a refill thread them. Leaving it set costs a chunk that
   * cannot grow; clearing it wrongly costs the process. */
  if (c->vm &&
      !SCR_CYC_VM_RECOMMIT((void *)(first + (uintptr_t)target * SCR_CYC_PAGE),
                           SCR_CYC_PAGE)) {
    scr_cyc_vm_recommitfail++;
    return 0;
  }
  c->gone &= (uint16_t)(~(1u << target));
  scr_cyc_pr_revived++;
  nslots = (size_t)(c->bump - cs) / stride;
  /* Only the slots that overlap the page being revived can pass the `target` test below, so visit those and no others: the chunk holds
   * 64 KiB / stride slots (1,600 at a 40-byte stride) and a revival used to walk all of them to thread about 100. */
  {
    uintptr_t pl = first + (uintptr_t)target * SCR_CYC_PAGE;
    uintptr_t ph = pl + SCR_CYC_PAGE;
    size_t i0 = pl > (uintptr_t)(void *)cs ? (size_t)((pl - (uintptr_t)(void *)cs) / stride) : 0;
    size_t i1 = (size_t)((ph - 1u - (uintptr_t)(void *)cs) / stride) + 1u;
    if (i1 < nslots) nslots = i1;
    i = i0;
  }
  for (; i < nslots; i++) {
    uintptr_t a = (uintptr_t)(void *)(cs + i * stride);
    uintptr_t z = a + stride;
    unsigned k0, k1;
    int still_out = 0;
    if (z <= first || a >= last) continue;
    k0 = a <= first ? 0u : (unsigned)((a - first) / SCR_CYC_PAGE);
    k1 = (unsigned)((z - 1u - first) / SCR_CYC_PAGE);
    if (k1 >= npages) k1 = npages - 1u;
    if (target < k0 || target > k1) continue;
    for (k = k0; k <= k1; k++) {
      if ((c->gone >> k) & 1u) still_out = 1;
    }
    if (still_out) continue; /* comes back with the last of its pages */
    {
      ScrCycHdr *h = (ScrCycHdr *)(void *)(cs + i * stride);
      h->pad = (uint8_t)(((uintptr_t)(void *)h - (uintptr_t)(void *)c) /
                         SCR_CYC_ARENA_GRAN);
      scr_cyc_link_set(h, c->freelist);
      c->freelist = h;
    }
  }
  return 1;
}

/* THE SWEEP POINT is the end of a collector pass: the free lists are as long
 * as they are going to get and nothing is mid-allocation. Only chunks with
 * free space are visited, and those are exactly the ones reachable from the
 * current slot and the partial lists -- a chunk on neither is FULL, so it has
 * no free page by construction. */
static __attribute__((cold, noinline, minsize)) void scr_cyc_pr_sweep(void) {
  unsigned i;
  unsigned thresh;
  /* Armed BEFORE the knob test, so the knob-off arm still writes a report --
   * and that report says NOTHING RETURNED by name rather than being silent.
   * An instrument that says nothing in the arm it exists to refute is not an
   * instrument. */
  scr_cyc_pr_arm();
  if (!scr_cyc_pr_on()) return;
  thresh = scr_cyc_pr_thresh();
  scr_cyc_pr_sweeps++;
  for (i = 0; i <= SCR_POOL_MAX / SCR_POOL_GRAIN; i++) {
    ScrCycChunk *c = scr_cyc_ar_cur[i];
    ScrCycChunk *n;
    if (c != &scr_cyc_ar_empty) scr_cyc_pr_sweep_chunk(c, thresh);
    for (c = scr_cyc_ar_part[i]; c != NULL; c = n) {
      n = c->next;
      scr_cyc_pr_sweep_chunk(c, thresh);
    }
  }
}
#define SCR_CYC_PR_SWEEP() scr_cyc_pr_sweep()

#define SCR_CYC_PR_REVIVE(c) \
  ((c)->gone != 0 && scr_cyc_pr_on() && scr_cyc_pr_revive(c))
#else
#define SCR_CYC_PR_REVIVE(c) 0
#define SCR_CYC_PR_SWEEP() ((void)0)
/* Page return compiled out altogether -- SCR_CYC_PAGERETURN=0 or SCR_RC_AUDIT.
 * Still not silent, and for a different reason than the one above, so it says
 * which. */
#define SCR_CYC_PR_REPORT() scr_cyc_pr_absent("page return is compiled out")
#endif

/* THE SINGLE ENTRY POINT FOR BOTH SETS OF COUNTERS, and the only way either
 * leaves a zapo-rest process: process.exit() lowers to _Exit, which skips
 * every atexit handler, so the arm scr_cyc_pr_arm installs is silently dead in
 * exactly the binary a measurement is taken on. An instrument that cannot
 * report is indistinguishable from a treatment that did nothing.
 *
 * BOTH REPORTS FIRE TOGETHER AND UNCONDITIONALLY. The page-return counters
 * answer "did the baseline arm's sweep fire at all", which is not optional
 * context for the reservation A/B -- comparing against a baseline whose
 * behaviour is unobserved is not a control. And they print even when every
 * counter reads zero, for the same reason the >= 520,192 census row is kept
 * when it is empty: a line that disappears when there is nothing to say
 * cannot tell you there was nothing to say.
 *
 * NON-STATIC so tests/perf/heapcensus/scr_heap_census.h and
 * tests/perf/arenavm/scr_arenavm_stat.h can each declare it extern and chain
 * it from their _Exit interposition, exactly as that census already does for
 * scr_cs_report(). Defined in BOTH arms of both features so linking never
 * depends on how anything was compiled, and idempotent so being reached twice
 * costs nothing. */
static int scr_cyc_arenavm_reported = 0;
void scr_cyc_arenavm_report(void) {
  if (scr_cyc_arenavm_reported) return;
  scr_cyc_arenavm_reported = 1;
  SCR_CYC_PR_REPORT();
  SCR_CYC_VM_REPORT();
}


/* ── the page census hook ─────────────────────────────────────────────────
 * The arena frees a chunk only when it is COMPLETELY empty, so one survivor
 * keeps 64 KiB. tests/perf/pagecensus asks how much of what is still held is
 * whole free pages — the ceiling on any per-page reclaimer. Everything below
 * is nothing at all unless that header was force-included with
 * -DSCR_PAGECEN_ON; see its comment for the controls. */
#ifdef SCR_PAGECEN_ON
_Static_assert(SCR_PC_CHUNK == SCR_CYC_ARENA_CHUNK,
               "the page census was compiled for a different chunk size");
_Static_assert(SCR_PC_LINK_OFF == SCR_CYC_LINK_OFF, "the page census reads the free-list link at a different offset");
static ScrCycChunk *scr_cyc_ar_all = NULL;

static void scr_cyc_ar_pagecensus(const char *when) {
  ScrCycChunk *c;
  scr_pc_reset();
  for (c = scr_cyc_ar_all; c != NULL; c = c->all_next) {
    int role = scr_cyc_ar_cur[c->blk] == c
                   ? SCR_PC_CUR
                   : (c->avail ? SCR_PC_PART : SCR_PC_FULL);
    scr_pc_note_chunk(c, c->raw, c->lim, SCR_CYC_ARENA_GRAN, c->stride, c->bump,
                      c->used, c->freelist, role, c->gone);
  }
  /* One instant: the byte counter read here, the list walked just above. */
  scr_pc_arena_held = (unsigned long)(scr_cyc_ar_held / SCR_CYC_ARENA_CHUNK);
  scr_pc_report(when);
}


/* Armed from the allocation miss and from the collector pass rather than
 * from a constructor: this target's PE images run no .CRT teardown and the
 * census must be registered by whichever hook the program actually reaches,
 * including a program whose arena is switched off — that arm has to be able
 * to print NO CHUNKS. */
static void scr_pc_arm(void) {
  if (!scr_pc_registered) {
    scr_pc_registered = 1;
    /* The synthetic arm first, and BEFORE any chunk exists: it resets the
     * accumulators, so running it later would erase a real reading. */
    scr_pc_synth();
    /* Hand the walk to the header, which owns both exit routes -- atexit AND
     * the _Exit interposer. This program leaves through _Exit, so atexit
     * alone reported nothing at all. */
    scr_pc_walk_fn = scr_cyc_ar_pagecensus;
    /* BOTH routes, as cycstat does: the constructor's atexit covers a normal
     * return, the header's _Exit interposer covers process.exit(), and
     * scr_pc_report_exit is idempotent so a program that does both reports
     * once. Registering here as well means a target whose constructors do not
     * run still gets the atexit route. */
    scr_pc_install();
  }
}
#define SCR_PC_ARM() scr_pc_arm()
#define SCR_PC_PASS()                                     \
  do {                                                    \
    if (scr_pc_every_on()) scr_cyc_ar_pagecensus("pass"); \
  } while (0)
#define SCR_PC_LINK(c)                                          \
  do {                                                          \
    (c)->all_next = scr_cyc_ar_all;                             \
    (c)->all_prevp = &scr_cyc_ar_all;                           \
    if ((c)->all_next != NULL)                                  \
      (c)->all_next->all_prevp = &(c)->all_next;                \
    scr_cyc_ar_all = (c);                                       \
  } while (0)
#define SCR_PC_UNLINK(c)                                        \
  do {                                                          \
    *(c)->all_prevp = (c)->all_next;                            \
    if ((c)->all_next != NULL)                                  \
      (c)->all_next->all_prevp = (c)->all_prevp;                \
  } while (0)
#else
#define SCR_PC_ARM() ((void)0)
#define SCR_PC_PASS() ((void)0)
#define SCR_PC_LINK(c) ((void)0)
#define SCR_PC_UNLINK(c) ((void)0)
#endif

/* -- the lifetime census hook --------------------------------------------
 * tests/perf/lifecensus asks whether an object's KIND or its ALLOCATION SITE
 * predicts how long it lives, and whether the survivors in the chunks the
 * arena still holds are dense enough to fill chunks of their own.  It rides
 * the page census's all-chunk list rather than keeping a second one: one
 * list, two independent walks of it that have to agree.  Nothing at all
 * unless scr_life_census.h was force-included with -DSCR_LIFECEN_ON.
 *
 * NOTHING HERE CHANGES THE ARENA'S GEOMETRY.  No field is added to
 * ScrCycHdr, no stride moves, no chunk is carved differently; the three
 * hooks are a counter bump, a hash insert and a hash delete.
 *
 * IT IS STILL NOT FREE, AND THE CONTROL SAYS SO.  Two binaries of this tree,
 * one with the header and one without, two runs each on the zapo history
 * sync: the settled live set is bit-exact within a binary and differs
 * between them by 1,804 blocks / 115,456 bytes, +2.5%.  See
 * tests/perf/lifecensus/README.md -- the figure is stated there rather than
 * assumed away. */
#ifdef SCR_LIFECEN_ON
#if !defined(SCR_PAGECEN_ON)
#error "SCR_LIFECEN_ON needs SCR_PAGECEN_ON: the chunk walk rides its list"
#endif
static void scr_cyc_ar_lifecensus(const char *when) {
  ScrCycChunk *c;
  scr_life_reset_walk();
  for (c = scr_cyc_ar_all; c != NULL; c = c->all_next) {
    int role = scr_cyc_ar_cur[c->blk] == c ? 0 : (c->avail ? 1 : 2);
    scr_life_note_chunk(c, c->lim, SCR_CYC_ARENA_GRAN, c->stride, c->bump,
                        c->used, c->freelist, role, c->gone, SCR_CYC_PAGE);
  }
  scr_life_arena_held = (unsigned long)(scr_cyc_ar_held / SCR_CYC_ARENA_CHUNK);
  scr_life_report(when);
}
#define SCR_LIFE_NOTE_ALLOC(h, phys, fn)                          \
  scr_life_note_alloc((const void *)(h), (phys), (const void *)(fn), \
                      scr_life_ra)
#define SCR_LIFE_NOTE_FREE(obj) \
  scr_life_note_free((const void *)scr_cyc_hdr(obj))
#define SCR_LIFE_SITE() (scr_life_ra = __builtin_return_address(0))
#define SCR_LIFE_ARM()                          \
  do {                                          \
    if (scr_life_walk_fn == NULL) {             \
      scr_life_walk_fn = scr_cyc_ar_lifecensus; \
      scr_life_install();                       \
    }                                           \
  } while (0)
#else
#define SCR_LIFE_NOTE_ALLOC(h, phys, fn) ((void)0)
#define SCR_LIFE_NOTE_FREE(obj) ((void)0)
#define SCR_LIFE_SITE() ((void)0)
#define SCR_LIFE_ARM() ((void)0)
#endif

static size_t scr_cyc_ar_budget(void) {
#ifdef SCR_RC_AUDIT
  return 0;
#else
  static long long cached = -1;
  if (cached < 0) {
    const char *env = getenv("SCR_CYCLE_ARENA_BUDGET");
    cached = env != NULL ? strtoll(env, NULL, 10)
                         : (long long)SCR_CYC_ARENA_BUDGET;
    if (cached < 0) cached = 0;
  }
  return (size_t)cached;
#endif
}

static int scr_cyc_arena_on(void) {
#ifdef SCR_RC_AUDIT
  return 0;
#else
  static int cached = -1;
  if (cached < 0) {
    cached = scr_cyc_env_long("SCR_CYCLE_ARENA", SCR_CYC_ARENA) != 0;
  }
  return cached;
#endif
}

/* The map, and the only place it is spelled. Two instructions: mask the
 * block down to its granule, subtract the granule count the header carries.
 * Sound because the chunk base is 256-aligned, so the block's low 8 address
 * bits ARE the low 8 bits of its offset from that base. */
static inline ScrCycChunk *scr_cyc_ar_chunk(const ScrCycHdr *h) {
  uintptr_t a = (uintptr_t)(const void *)h;
  return (ScrCycChunk *)(void *)((a & ~(uintptr_t)(SCR_CYC_ARENA_GRAN - 1u)) -
                                 (uintptr_t)h->pad * SCR_CYC_ARENA_GRAN);
}

/* THE MAP'S OWN TEST, and it is off in every shipping build. A chunk freed
 * while a live block still points into it is a use-after-free that looks
 * like random corruption a long way from here, so the one thing that must
 * not be taken on trust is that `chunk = (block & ~255) - (pad << 8)` names
 * the chunk the block was actually carved from. -DSCR_CYC_ARENA_VERIFY=1
 * checks four things on EVERY free of a carved block:
 *   the block lies inside the chunk's carve region;
 *   it sits on the chunk's stride grid;
 *   the chunk's class agrees with the block's own ScrCycHdr::blk;
 *   the chunk still has a block out to account for (used != 0).
 * Any of them failing is a trap with a name, not a corrupted heap two
 * seconds later. Run the differential corpus with it on: it is the only
 * lane that exercises the map over every allocation shape the compiler
 * emits. */
#ifndef SCR_CYC_ARENA_VERIFY
#define SCR_CYC_ARENA_VERIFY 0
#endif

#if SCR_CYC_ARENA_VERIFY
static void scr_cyc_ar_verify(const ScrCycChunk *c, const ScrCycHdr *h) {
  const unsigned char *b = (const unsigned char *)(const void *)h;
  const unsigned char *base = (const unsigned char *)(const void *)c;
  size_t off;
  if (b < base + SCR_CYC_ARENA_GRAN || b >= c->lim) {
    scr_trap("scriptc: cycle arena verify: block outside its chunk\n");
  }
  off = (size_t)(b - (base + SCR_CYC_ARENA_GRAN));
  if (c->stride == 0 || off % c->stride != 0) {
    scr_trap("scriptc: cycle arena verify: block off the stride grid\n");
  }
  /* Masked: blk's top bit is the weak-key stamp, not part of the class. */
  if (c->blk != (h->blk & SCR_CYC_BLK_MASK)) {
    scr_trap("scriptc: cycle arena verify: chunk class does not match block\n");
  }
  if (c->used == 0) {
    scr_trap("scriptc: cycle arena verify: free into a chunk with none out\n");
  }
}
#else
#define scr_cyc_ar_verify(c, h) ((void)0)
#endif

static void scr_cyc_ar_link(ScrCycChunk *c) {
  ScrCycChunk **head = &scr_cyc_ar_part[c->blk];
  c->next = *head;
  c->prevp = head;
  if (c->next != NULL) c->next->prevp = &c->next;
  *head = c;
  c->avail = 1;
}

/* Removes the chunk from its class's partial list. It does NOT touch
 * `avail`, because the two callers mean opposite things by it: the refill
 * unlinks a chunk in order to make it CURRENT, which is still available. */
static void scr_cyc_ar_unlink(ScrCycChunk *c) {
  *c->prevp = c->next;
  if (c->next != NULL) c->next->prevp = c->prevp;
  c->next = NULL;
  c->prevp = NULL;
}

/* NULL when the chunk could not be had — a budget refusal or a real OOM.
 * Every caller falls back to calloc, so a failure here is a slower program
 * and not a broken one. */
static ScrCycChunk *scr_cyc_ar_new(uint8_t blk, size_t stride) {
  unsigned char *raw, *base;
  ScrCycChunk *c;
  int vm;
  size_t bud = scr_cyc_ar_budget();
  if (bud != 0 && scr_cyc_ar_held + SCR_CYC_ARENA_CHUNK > bud) return NULL;
  /* The reservation first, malloc as the FALLBACK -- and it is a fallback,
   * not a second arm: a refused reservation (address space gone, the
   * SCR_CYC_VM_RES_MAX ceiling reached, a failed commit) has to leave a
   * working program, exactly as a refused chunk already falls back to calloc
   * one level up. A slower program, never a broken one. */
  vm = 0;
  raw = NULL;
  if (SCR_CYC_VM_ON()) {
    raw = (unsigned char *)scr_cyc_vm_take();
    if (raw != NULL) vm = 1;
  }
  if (raw == NULL) raw = (unsigned char *)malloc(SCR_CYC_ARENA_CHUNK);
  if (raw == NULL) return NULL;
  /* A NO-OP ON THE RESERVATION ARM, and left in rather than branched around:
   * a Windows reservation is 64 KiB-aligned by the allocation granularity, so
   * aligning up to 256 returns `raw` unchanged. One expression for both arms
   * is worth more than the three instructions it costs on a path that runs
   * once per 64 KiB. */
  base = (unsigned char *)(void *)(((uintptr_t)(void *)raw +
                                    (SCR_CYC_ARENA_GRAN - 1u)) &
                                   ~(uintptr_t)(SCR_CYC_ARENA_GRAN - 1u));
  c = (ScrCycChunk *)(void *)base;
  c->next = NULL;
  c->prevp = NULL;
  c->raw = raw;
  c->freelist = NULL;
  c->bump = base + SCR_CYC_ARENA_GRAN;
  c->lim = raw + SCR_CYC_ARENA_CHUNK;
  c->used = 0;
  c->stride = (uint32_t)stride;
  c->blk = blk;
  c->avail = 1; /* the caller makes it current the moment it returns */
  c->vm = (uint8_t)vm;
  /* A REUSED RESERVATION SLOT COMES BACK FULLY COMMITTED, so `gone = 0` is a
   * statement about the memory and not only about the header: scr_cyc_vm_give
   * decommits the whole 64 KiB and scr_cyc_vm_take commits the whole 64 KiB,
   * so no page of a fresh chunk is ever missing. Were that asymmetric, a
   * recycled slot would start with pages that read as present and are not. */
  c->gone = 0;
  c->cand = 0;
  c->swept_used = UINT32_MAX;
  scr_cyc_ar_held += SCR_CYC_ARENA_CHUNK;
  SCR_PC_LINK(c);
  SCR_CS_BUMP(archunk);
  SCR_CS_MAX(arpeak, scr_cyc_ar_held / SCR_CYC_ARENA_CHUNK);
  return c;
}

/* Only ever reached for a chunk that is NOT its class's current one, so
 * `avail` here can only mean "on the partial list". */
static void scr_cyc_ar_release(ScrCycChunk *c) {
  if (c->avail) scr_cyc_ar_unlink(c);
  SCR_PC_UNLINK(c);
  scr_cyc_ar_held -= SCR_CYC_ARENA_CHUNK;
  SCR_CS_BUMP(arfree);
  if (c->vm) scr_cyc_vm_give(c->raw);
  else free(c->raw);
}

/* THE HOT ARM, and the whole of it: the class's current chunk, one pop off
 * its free list, one increment. Two dependent loads where the size-class
 * pool had one (the chunk, then its list head) — mimalloc's fast path pays
 * the same two for the same reason, and the cost is measured in the block
 * above scr_cyc_alloc rather than asserted here. NULL means "the cold path
 * has to do something", which is every case: no chunk, an empty list, or a
 * size the arena does not serve. */
static inline ScrCycHdr *scr_cyc_ar_pop(size_t phys) {
  ScrCycChunk *c;
  void *b;
  if (phys > SCR_POOL_MAX) return NULL;
  c = scr_cyc_ar_cur[phys / SCR_POOL_GRAIN]; /* never NULL; see the sentinel */
  b = c->freelist;
  if (b == NULL) return NULL;
  c->freelist = scr_cyc_link_get(b);
  c->used++;
  SCR_CS_BUMP(arhit);
  return (ScrCycHdr *)b;
}

/* The cold arm: the current chunk had nothing on its list, so carve, or
 * promote a partial chunk, or take a new one. Returns a block whose `pad`
 * is already correct — the carve stamps it, and a block off a free list
 * never lost it. */
static ScrCycHdr *scr_cyc_ar_refill(size_t phys, uint8_t blk) {
  size_t stride = (phys + (SCR_CYC_ARENA_STRIDE_ALIGN - 1u)) & ~(size_t)(SCR_CYC_ARENA_STRIDE_ALIGN - 1u);
  for (;;) {
    ScrCycChunk *c = scr_cyc_ar_cur[blk];
    void *b;
    if (c == &scr_cyc_ar_empty) {
      c = scr_cyc_ar_part[blk];
      if (c != NULL) {
        scr_cyc_ar_unlink(c); /* still available: it is about to be current */
      } else {
        c = scr_cyc_ar_new(blk, stride);
        if (c == NULL) return NULL;
      }
      scr_cyc_ar_cur[blk] = c;
    }
    b = c->freelist;
    if (b != NULL) {
      c->freelist = scr_cyc_link_get(b);
      c->used++;
      SCR_CS_BUMP(arhit);
      return (ScrCycHdr *)b;
    }
    if ((size_t)(c->lim - c->bump) >= (size_t)c->stride) {
      ScrCycHdr *h = (ScrCycHdr *)(void *)c->bump;
      c->bump += c->stride;
      c->used++;
      SCR_CS_BUMP(arcarve);
      /* The map, stamped once per block for the life of the block: the
       * offset from the chunk base in 256-byte granules, 1..255. */
      h->pad = (uint8_t)(((uintptr_t)(void *)h - (uintptr_t)(void *)c) /
                         SCR_CYC_ARENA_GRAN);
      return h;
    }
    /* Exhausted: no free block and no room to carve another. It stops being
     * the current chunk and goes on NO list — it is full, so there is
     * nothing to allocate from it. The first free INTO it relinks it. */
    /* Before giving the chunk up, take back a page it returned earlier. This
     * is the only place the re-fault is paid, and it is paid instead of
     * taking a whole new chunk. */
    if (SCR_CYC_PR_REVIVE(c)) continue;
    c->avail = 0;
    scr_cyc_ar_cur[blk] = &scr_cyc_ar_empty;
  }
}

/* The return path. Push onto the chunk's own list, drop the count, and — if
 * that emptied a chunk that is not its class's cache — hand the 64 KiB back
 * to the allocator. */
static void scr_cyc_ar_give(ScrCycHdr *h) {
  ScrCycChunk *c = scr_cyc_ar_chunk(h);
  SCR_CS_BUMP(argive);
  scr_cyc_ar_verify(c, h);
  scr_cyc_link_set(h, c->freelist);
  c->freelist = h;
  if (--c->used == 0) {
    if (scr_cyc_ar_cur[c->blk] != c) scr_cyc_ar_release(c);
    return;
  }
  /* It was full — neither current nor listed — and now it has capacity
   * again, so put it where scr_cyc_ar_refill will find it. `avail` is what
   * makes this ONE byte-test on the path every free takes; see its
   * declaration. */
  if (!c->avail) scr_cyc_ar_link(c);
}

/* ── the kind table ──────────────────────────────────────────────────────
 * One row per distinct (trace, free) pair, indexed by the 12-bit kind in the header (scr_runtime.h). Index 0 means "not assigned". scr_cyc_kind_of is the only
 * writer: it hashes the pair into an open-addressed table of indices and assigns the next row on a miss. It runs once per allocation site (the site caches the
 * answer), plus on every allocation of the one site that passes variable functions (scr_error.c), so it is a hash, not a scan. */
ScrCycKindRow scr_cyc_kind_tab[SCR_CYC_KIND_MAX];
ScrTraceFn scr_cyc_trace_abs[SCR_CYC_KIND_MAX];
static uint32_t scr_cyc_nkinds = SCR_CYC_KIND_FIXED_END;
static uint16_t scr_cyc_kind_hash[8192];
__attribute__((noinline)) uint16_t scr_cyc_kind_of(ScrTraceFn trace, ScrCycFreeFn free_fn) {
  int32_t t = scr_cyc_off((const void *)trace);
  int32_t f = scr_cyc_off((const void *)free_fn);
  uint32_t hs = (((uint32_t)f * 2654435761u) ^ (uint32_t)t) >> 19; /* 13 bits */
  for (;;) {
    uint16_t k = scr_cyc_kind_hash[hs];
    if (k == 0) break;
    if (scr_cyc_kind_tab[k].trace_off == t && scr_cyc_kind_tab[k].free_off == f) return k;
    hs = (hs + 1u) & 8191u;
  }
  /* An index whose low byte is 1 (SCR_CYC_KIND_DYN) would look like a dyn node to the one-byte kind_lo check (the dyn phantom test): skip it. */
  if ((scr_cyc_nkinds & 0xffu) == SCR_CYC_KIND_DYN) scr_cyc_nkinds++;
  if (scr_cyc_nkinds >= SCR_CYC_KIND_MAX) scr_trap("scriptc: more than 4095 distinct cycle-object kinds in one program (the 8-byte cycle header's kind index is 12 bits)\n");
  {
    uint16_t k = (uint16_t)scr_cyc_nkinds++;
    scr_cyc_kind_tab[k].trace_off = t;
    scr_cyc_trace_abs[k] = trace;
    scr_cyc_kind_tab[k].free_off = f;
    scr_cyc_kind_hash[hs] = k;
    return k;
  }
}

/* A pair that owns a reserved index (the hottest runtime kinds). The row is written once. */
uint16_t scr_cyc_kind_fixed(uint32_t idx, ScrTraceFn trace, ScrCycFreeFn free_fn) {
  scr_cyc_trace_abs[idx] = trace;
  scr_cyc_kind_tab[idx].trace_off = scr_cyc_off((const void *)trace);
  scr_cyc_kind_tab[idx].free_off = scr_cyc_off((const void *)free_fn);
  return (uint16_t)idx;
}

/* ── pinned nodes ────────────────────────────────────────────────────
 * A node that a module binding holds until exit is never garbage, and walking through it only finds that again in every pass. Pinning moves it to
 * a kind whose trace visits nothing: the walk stops AT it, its own count is still handled by its parents' edges, and whatever it holds keeps the
 * count of that reference, i.e. is held from outside. Nothing is assumed about its members: one it drops is a candidate like any other. A wrong
 * pin can only keep garbage, never free a live node. The kind is the only thing changed, so retain, release and the four phases have no test
 * for it; a dyn node keeps the low byte that identifies it (SCR_CYC_KIND_DYN_PINNED). Unpinned before the globals are released at exit, so that
 * a cycle through a pinned node is collected and audited like any other. */
#define SCR_CYC_KIND_DYN_PINNED (0x100u | SCR_CYC_KIND_DYN) /* scr_cyc_kind_of skips every index with the dyn low byte */
typedef struct { void *obj; uint32_t kind; } ScrCycPin;
static ScrCycPin *scr_pins = NULL;
static size_t scr_npins = 0, scr_pins_cap = 0;
static void scr_trace_pinned(void *o, ScrTraceVisit visit, void *ctx) {
  (void)o;
  (void)visit;
  (void)ctx;
}
static void scr_cyc_set_kind(ScrCycHdr *h, uint32_t kind) {
  h->kind_lo = (uint8_t)kind;
  h->w = (h->w & ((1u << SCR_CYC_KINDHI_SHIFT) - 1u)) | ((kind >> 8) << SCR_CYC_KINDHI_SHIFT);
}
__attribute__((cold, minsize)) void scr_cyc_pin(void *obj) {
  if (obj == NULL || *(const size_t *)obj == SIZE_MAX) return; /* an unassigned slot, or an immortal static */
  ScrCycHdr *h = scr_cyc_hdr(obj);
  if (scr_cyc_trace_of(h) == scr_trace_pinned) return; /* two bindings of one value */
  if (scr_npins == scr_pins_cap) {
    scr_pins_cap = scr_pins_cap ? scr_pins_cap * 2 : 64;
    scr_pins = realloc(scr_pins, scr_pins_cap * sizeof *scr_pins);
    if (!scr_pins) scr_cyc_oom();
  }
  scr_pins[scr_npins].obj = obj;
  scr_pins[scr_npins++].kind = scr_cyc_kind(h);
  ScrCycFreeFn free_fn = scr_cyc_free_of(h);
  scr_cyc_set_kind(h, h->kind_lo == SCR_CYC_KIND_DYN ? scr_cyc_kind_fixed(SCR_CYC_KIND_DYN_PINNED, scr_trace_pinned, free_fn)
                                                     : scr_cyc_kind_of(scr_trace_pinned, free_fn));
}
__attribute__((cold, minsize)) void scr_cyc_unpin_all(void) {
  while (scr_npins != 0) {
    scr_npins--;
    scr_cyc_set_kind(scr_cyc_hdr(scr_pins[scr_npins].obj), scr_pins[scr_npins].kind);
  }
  free(scr_pins);
  scr_pins = NULL;
  scr_pins_cap = 0;
}

/* The old entry point, kept for a site whose functions are not constants. */
void *scr_cyc_alloc(size_t size, ScrTraceFn trace, ScrCycFreeFn free_fn) {
  return scr_cyc_alloc_k(size, scr_cyc_kind_of(trace, free_fn));
}

/* The miss, and DELIBERATELY the whole of it: the refill, the pool, the
 * calloc, the stamp, the counter and the return. On closure-churn the
 * fast arm above answers 800,026 of 800,031 calls.
 *
 * Both halves of that are load-bearing and both were measured. `noinline`
 * alone is not enough - with only the calloc out of line, clang still
 * kept `trace`, `free_fn` and `phys` in callee-saved registers across the
 * cold call, and the hot path paid 5 pushes and 5 pops for a path it
 * essentially never takes: 43 instructions per call rather than 33.
 * Taking the SAME three arguments this function does makes the miss a
 * TAIL call, so the hot path holds nothing across anything and needs no
 * frame at all. `phys` is recomputed here rather than passed for the same
 * reason - a fourth argument would be a register shuffle in the caller.
 *
 * THE THREE SOURCES ARE TRIED IN THE ORDER THAT OWNS THE BLOCK. The arena
 * first, because a carved block is the only kind whose chunk can be given
 * back. The size-class pool second: it is unreachable for a carved size
 * while the arena is on (scr_cyc_free routes those away from it before it
 * can ever be offered one), so on the shipping arm this is the recycler
 * for the >SCR_POOL_MAX sizes only — but it is the WHOLE recycler under
 * SCR_CYCLE_ARENA=0 and under SCR_RC_AUDIT, which is why it stays. calloc
 * last.
 *
 * `pad` IS NOT WRITTEN HERE and that is the invariant, not an omission.
 * A carved block already carries its chunk offset (scr_cyc_ar_refill
 * stamped it, and neither the pool nor the arena's free list touches byte
 * 10 of a block), a calloc'd block was zeroed by calloc, and a pooled
 * block was calloc'd once and has been 0 ever since. Zeroing the payload
 * rather than the whole block is what keeps that true — a memset over the
 * header would send a carved block to free(). */
static __attribute__((noinline)) void *scr_cyc_alloc_miss(size_t size, uint32_t kind) {
  size_t phys = scr_pool_bytes(sizeof(ScrCycHdr) + size);
  uint8_t blk = phys <= SCR_POOL_MAX ? (uint8_t)(phys / SCR_POOL_GRAIN) : 0u;
  ScrCycHdr *h = NULL;
  /* Nothing at all in an unarmed build. Here rather than in the hot path
   * because a program that never misses never has a chunk to census, and
   * here rather than in scr_cyc_ar_new so the SCR_CYCLE_ARENA=0 arm still
   * arms and can print its NO CHUNKS refusal. */
  SCR_PC_ARM();
  SCR_LIFE_ARM();
  if (blk != 0 && scr_cyc_arena_on()) h = scr_cyc_ar_refill(phys, blk);
  if (h == NULL) h = (ScrCycHdr *)scr_pool_take_at(&scr_cyc_blocks, phys, SCR_CYC_LINK_OFF);
  if (h == NULL) {
    SCR_CS_BUMP(arcalloc);
    h = calloc(1, phys);
    if (h == NULL) scr_cyc_oom();
    /* calloc zeroed the whole block, `pad` included: provenance 0, which
     * is what sends it to free() rather than to a chunk. */
  }
  scr_cyc_stamp(h, kind, blk);
  scr_cyc_live++; /* the pacing denominator; see below */
  SCR_CYCEN_NOTE_ALLOC(h, phys, size, scr_cyc_free_of(h), 0);
  SCR_LIFE_NOTE_ALLOC(h, phys, scr_cyc_free_of(h));
  /* calloc's contract, kept, and only over the payload; see the note in
   * scr_cyc_alloc for why the header is stamped rather than zeroed. */
  return memset((unsigned char *)h + sizeof(ScrCycHdr), 0,
                phys - sizeof(ScrCycHdr));
}

/* WHERE THE 60 INSTRUCTIONS WENT, and where the 33 go now. Read off the
 * disassembly by tests/perf/cycalloc/isa.mjs: x86_64-linux-gnu -O2,
 * closure-churn under callgrind, 800,031 calls, every count exact and
 * reproduced to the instruction by an A/A pair.
 *
 *                                              before  after
 *   the stack frame                              16      3
 *   staging arguments into surviving registers    3      2
 *   scr_pool_bytes' round-up                      3      3
 *   the pool's range check                        3      3
 *   the size-class index                          5      1
 *   the pool pop (head, test, unlink, n--)        7      7
 *   the header stamp, five fields                 8      7
 *   the blk stamp                                 5      1
 *   scr_cyc_live++                                1      1
 *   the object pointer, h + 1                     1      1
 *   memset's arguments                            4      2
 *   the call to memset                            2      2   a tail jmp now
 *   restoring h across that call                  1      0
 *   the branch merge                              1      0
 *   SELF                                         60     33
 *   memset itself, inside libc, NOT self         12     12
 *
 * THE STACK FRAME WAS THE LARGEST SINGLE TERM, 16 of 60 -- seven pushes,
 * seven pops, an rsp alignment and the frame pointer. It is 3 now, and all
 * three are the frame pointer this toolchain does not omit. Two things
 * caused it and neither is the allocation:
 *
 *   the ORDER. The body zeroed the payload FIRST and stamped the header
 *   after, so `trace`, `free_fn` and `phys` all had to survive the memset
 *   and clang put them in callee-saved registers. Stamping first leaves
 *   nothing live across it, and `memset` RETURNS ITS DESTINATION, which is
 *   exactly this function's return value -- so the memset becomes a tail
 *   call and there is nothing to unwind.
 *
 *   the MISS. calloc on the cold path is a second call, so the same
 *   registers had to survive that too. Moving the whole miss out of line
 *   with the same three arguments makes it a tail call as well.
 *
 * The other two terms are one line each. The size-class index cost 5
 * because `int c` made `p->head[c]` a signed index (see scr_pool_take);
 * `blk` cost 5 because it recomputed `phys / GRAIN` and re-tested a range
 * the pooled arm had already proved. Both are 1 now.
 *
 * WHAT DID NOT MOVE, and the brief guessed some of these: the pool pop is
 * 7 and was 7, the round-up and range check are 6 and were 6, and the
 * memset is 12 instructions inside libc that no amount of inlining can
 * remove -- zeroing 64 bytes is real work. 33 of the remaining 33 are
 * arithmetic and stores on the object; there is no dispatch, no boxing and
 * no tagged round-trip in this function at all.
 *
 * WHAT THE RECLAIMING ARENA COSTS THIS FUNCTION, counted the same way -
 * `zig cc -target x86_64-linux-gnu -O2 -S`, the TAKEN path from the entry
 * to the `jmp memset`, both trees compiled in the same session with the
 * same toolchain:
 *
 *                                   pool arm  chunk arm
 *   the range check                     3         2
 *   the class lookup and the pop        7        10
 *   everything else                    22        22
 *   SELF, taken path                   32        34  <- before the sentinel
 *                                      32        32  <- shipped
 *
 * TWO OF THE THREE EXTRA INSTRUCTIONS WERE THE "IS THERE A CHUNK YET"
 * TEST, and the empty-chunk sentinel deletes both, which is exactly why
 * mimalloc has one. The third is paid back by the range check: the pool
 * needed `phys != 0 && phys <= MAX` (3), the chunk table needs only
 * `phys <= MAX` (2), because sizeof(ScrCycHdr) already makes phys
 * non-zero. So the SHIPPED count is 32 against 32 - identical.
 *
 * The instruction count is not the whole cost and this note will not
 * pretend it is. THE REAL DIFFERENCE IS ONE MORE DEPENDENT LOAD: the pool
 * chased `head[c]` then the block, the arena chases `cur[c]`, then the
 * chunk's free-list head, then the block. The chunk header is one cache
 * line per LIVE size class and a program has a handful of those, so it
 * stays resident; mimalloc's fast path is this same three-load chain.
 *
 * scr_cyc_free is the other half and it came out AHEAD: 21 instructions
 * on the taken path against the pool's 22, because the block->chunk map
 * (mask, shift, subtract) plus `used--` is cheaper than the pool's range
 * check plus its byte-budget comparison and store.
 *
 * WALL CLOCK, because instruction counts are not time. An allocation-heavy
 * cycle-churn program (a 60k-node spike four times over, then 600k rounds
 * of small-graph churn, ~8.5M cycle frees) built from both trees, 12
 * interleaved reps, first 3 discarded, medians: +1.86%, against an A/A
 * floor measured the same way on the same host of +2.61%. Inside the
 * floor. This is a Windows host and the binaries differ in layout, which
 * is the confound an A/A floor exists to bound - it does not license
 * reading +1.86% as a real number, only as "not distinguishable here".
 *
 * Zeroed allocation with a cycle header in front; returns the OBJECT
 * pointer (header at scr_cyc_hdr). Aborts on OOM. */
static void *scr_lab_alloc_k(size_t size, uint32_t kind);
#if defined(__linux__) && defined(__GLIBC__)
static void scr_lab_born(void *o);
static int scr_lab_who_flag(void);
#endif
__attribute__((noinline)) void *scr_cyc_alloc_k(size_t size, uint32_t kind) {
  void *p = scr_lab_alloc_k(size, kind);
#if defined(__linux__) && defined(__GLIBC__)
  if (__builtin_expect(scr_lab_who_flag(), 0)) scr_lab_born(p);
#endif
  return p;
}
static inline __attribute__((always_inline)) void *scr_lab_alloc_k(size_t size, uint32_t kind) {
  SCR_LIFE_SITE();
  size_t phys = scr_pool_bytes(sizeof(ScrCycHdr) + size);
  ScrCycHdr *h = scr_cyc_ar_pop(phys);
  if (h == NULL) return scr_cyc_alloc_miss(size, kind);
  /* The carved arm. scr_cyc_ar_pop only returns a block whose physical size
   * is in range, so `blk` needs no test, and `phys / SCR_POOL_GRAIN` is the
   * class index it just computed. The block's `pad` — its offset from the
   * chunk that owns it — was stamped at the carve and is NOT rewritten
   * here: a block never migrates between chunks or classes, which is the
   * same invariant the size-class pool relies on, for the same reason. */
#if SCR_CYC_ZERO_WHOLE
  {
    /* `pad` is the block's PROVENANCE and outlives one use of the block:
     * wiping it would send a carved block to free() and lose the chunk it
     * has to be counted against. The default arm never touches it, so it
     * only has to be saved here. */
    uint8_t prov = h->pad;
    memset(h, 0, phys);
    h->pad = prov;
  }
#endif
  scr_cyc_stamp(h, kind, (uint8_t)(phys / SCR_POOL_GRAIN));
#if !SCR_CYC_ZERO_WHOLE
  /* calloc's contract, kept, but only where it is observable. Four of the
   * header's six fields are assigned by the stamp and the other two are
   * assigned here, so zeroing the header as well as the payload wrote 16 of
   * every 80 bytes twice. The OBJECT is what the callers read before
   * writing (scr_box_new leaves `slot` at zero and scr_box_trace's
   * "freshly-created boxes hold NULL" rule depends on it), so the payload
   * zeroing is NOT optional and is kept exactly. SCR_CYC_ZERO_WHOLE=1
   * restores the old single memset. */
#endif
  scr_cyc_live++;
  SCR_CYCEN_NOTE_ALLOC(h, phys, size, scr_cyc_free_of(h), 1);
  SCR_LIFE_NOTE_ALLOC(h, phys, scr_cyc_free_of(h));
#if SCR_CYC_ZERO_WHOLE
  return h + 1;
#else
  /* The tail call. memset returns its destination, so this IS `return
   * h + 1` with the zeroing folded into it, and clang emits `jmp memset`.
   * Nothing above is live here, which is why there is no frame to unwind. */
  return memset(h + 1, 0, phys - sizeof(ScrCycHdr));
#endif
}

/* The cycle-headered kinds' weak-key stamp, installed as a ScrWeakMap's
 * key_mark. Only ever reached for a key the compiler proved carries a
 * header (see the declaration in scr_runtime.h for why that proof is the
 * caller's job and not this function's). One OR into a byte the free path
 * already loads.
 *
 * The stamp is not cleared when the last map holding the key drops the
 * entry — clearing would need a per-key count of how many maps hold it,
 * and a stale mark costs one wasted registry walk in that key's own free,
 * never a wrong answer. It IS cleared when the block is recycled, because
 * scr_cyc_stamp rewrites blk wholesale at every allocation; that half is
 * mandatory rather than a trade. */
void scr_cyc_weak_mark(void *key) {
  if (key != NULL) scr_cyc_hdr(key)->blk |= SCR_CYC_WEAKKEY;
}

/* THE ROUTE IS DECIDED BY PROVENANCE, AND THAT ORDER IS THE DESIGN. A
 * carved block goes to the chunk that owns it and nowhere else: not to
 * free(), which would corrupt the chunk, and not to the size-class pool,
 * which would park it where the chunk's live count could never fall to
 * zero. Everything else — the >SCR_POOL_MAX sizes, the calloc fallback,
 * and every block in an SCR_CYCLE_ARENA=0 or SCR_RC_AUDIT process — is
 * offered to the pool and then to free(), exactly as before. */
void scr_cyc_free(void *obj) {
  scr_cyc_live--;
  SCR_LIFE_NOTE_FREE(obj);
  ScrCycHdr *h = scr_cyc_hdr(obj);
  /* THE WEAKMAP DEATH HOOK, AND IT IS FIRST ON PURPOSE — before the arena
   * give-back, before the pool give-back, before free(). All three hand
   * this address to the next allocation, and a WeakMap entry that outlived
   * its key by even one allocation is not a leak but a WRONG ANSWER: the
   * table is keyed by address and the object that lands here next would
   * read the dead key's value. See scr_weak.c's header.
   *
   * THIS IS THE CONVERGENCE POINT, and that is what makes one line enough.
   * A cycle-headered object dies two ways and only two: ordinary release
   * to zero, which runs the type's own teardown and ends in scr_cyc_free
   * (scr_arr_gc_free, the emitted shape gcFrees, ~16 others); and the
   * collector, whose collectWhite loop calls scr_cyc_free_of(hdr)(obj) —
   * the same per-type teardown, reached without any release running. Both
   * arrive here. The release-side hooks in scr_bytes.c and scr_array.c
   * cover the kinds that never get a header at all.
   *
   * WHY THE EVICTION IS SAFE INSIDE THE COLLECTOR'S FREE LOOP, where the
   * loop's own comment says teardowns must not touch traced (white,
   * already-accounted) edges. Dropping the entry releases the VALUE, and a
   * weakmap value can never be white: the weakmap v-adapters register NO
   * trace (emit-types.ts, deliberately — see the ephemeron note in
   * scr_weak.c), so markGray never decrements the value's refcount for the
   * table's reference, so scan sees rc > 0 and blackens it. The one
   * property that would break this is adding a trace over the values,
   * which is also the wrong half of ephemeron support on its own. */
  if ((h->blk & SCR_CYC_WEAKKEY) != 0 && scr_weak_died_hook != NULL) {
    scr_weak_died_hook(obj);
  }
  if (h->pad != 0) {
#ifdef SCR_CYCEN_ON
    scr_cycen_note_free(h, 1, scr_cyc_live);
#endif
    scr_cyc_ar_give(h);
    return;
  }
  /* Masked: the top bit is the stamp above, not part of the size class. */
  const uint8_t cls = h->blk & SCR_CYC_BLK_MASK;
  if (cls != 0 &&
      scr_pool_give_at(&scr_cyc_blocks, h, (size_t)cls * SCR_POOL_GRAIN, SCR_CYC_LINK_OFF)) {
#ifdef SCR_CYCEN_ON
    scr_cycen_note_free(h, 1, scr_cyc_live);
#endif
    return;
  }
#ifdef SCR_CYCEN_ON
  scr_cycen_note_free(h, 0, scr_cyc_live);
#endif
  free(h);
}

/* ── the candidate-root buffer ────────────────────────────────────────── */

void **scr_roots = NULL; /* external: scr_json.c's pacing sample reads the buffered candidates */
size_t scr_nroots = 0;
static size_t scr_roots_cap = 0;

/* The base threshold (SCR_CYCLE_THRESHOLD, default 256); 0 = not read yet. */
static size_t scr_cyc_thr_base = 0;
/* The floor the release path's inline trigger test compares against: the base threshold, SIZE_MAX while a pass runs (so the single compare
 * also answers "not collecting"), and 0 before the env is read (so the first call takes the slow path, which reads it). */
static size_t scr_cyc_floor = 0;


/* ── pacing ───────────────────────────────────────────────────────────
 * The threshold counts BUFFERED CANDIDATES, but a pass costs O(the graph
 * reachable from them), not O(the buffer): markGray visits every node
 * reachable from every candidate, and scan/scanBlack/collectWhite walk it
 * again. With a FIXED threshold the total cost of a run is
 * O(churn / threshold * live) — quadratic in the live set.
 *
 * That was survivable while the candidate population was boxes, closures,
 * shapes and containers. It stopped being survivable when dyn values
 * became cycle nodes, because the checked-dynamic tree is both the largest
 * live population in a compiled program and the most churned: a program
 * holding a 20 000-entry live dyn graph while churning rings went from
 * 294 ms to 17.8 s — 58x — with an identical trace and an identical
 * answer. Raising SCR_CYCLE_THRESHOLD by hand fixed it exactly
 * (256 -> 17.0 s, 4096 -> 1.35 s, 65536 -> 0.41 s), which is what
 * identifies the FREQUENCY rather than the walk as the cost.
 *
 * So the interval scales with the live node count instead of being fixed:
 * one pass per live/SCR_CYC_PACE nodes buffered, never below the base
 * threshold. Then a run's total collection work is
 * O(churn / (live/PACE) * live) = O(PACE * churn) — amortized LINEAR in
 * the churn, independent of how big the live graph is. It also bounds the
 * garbage held between passes by a fraction of the live set rather than by
 * an absolute constant, so it self-scales in both directions: a small
 * program keeps the historic 256 exactly.
 *
 * What this deliberately does NOT touch: exit and an explicit
 * scr_collect_cycles() run a full pass regardless of the budget, so WHAT a
 * program has freed by the time it exits is unchanged — only how often it
 * pays for a pass mid-run. Event-loop quiescence used to be on that list
 * too; scr_collect_cycles_idle below is why it no longer is.
 */
#define SCR_CYC_PACE 8

/* ── pacing by yield ──────────────────────────────────────────
 * A pass over a large live graph that frees next to nothing of what it walked (an open client: every candidate inside it reaches the
 * whole graph, and something outside holds it) will do the same again. Such a pass doubles the number of candidates the next one waits
 * for at the between-turns trigger (the release trigger keeps its own pace), up to SCR_CYC_BACKOFF_MAX; a pass that pays, or a cheap one, restores the normal pace. The backoff never
 * applies once the cycle nodes have grown by an eighth since the last pass; closing a socket, where a whole client usually becomes
 * garbage, restores the normal pace too. New Buffer and large string storage ends the wait by itself: a dead ring of a few nodes can
 * own megabytes, so past SCR_CYC_BYTES_FORCE of it the next turn passes whatever the candidate count. */
#define SCR_CYC_BACKOFF_MAX 16u
#define SCR_CYC_YIELD_DIV 64u  /* a pass that freed fewer than visits / this did not pay */
#define SCR_CYC_COSTLY 4096u   /* a walk smaller than this is never backed off */
#ifndef SCR_CYC_BYTES_FORCE /* tests/harness/cycle-dead-rings.test.ts plants a collector that never counts them */
#define SCR_CYC_BYTES_FORCE (16u << 20)
#endif
size_t scr_cyc_ext_alloc = 0;  /* bytes of Buffer and large string storage ever allocated (scr_bytes.c, scr_string.c) */
size_t scr_cyc_backoff = 1;
static size_t scr_cyc_grown_at = 0, scr_cyc_ext_at_pass = 0, scr_cyc_visits = 0;

/* ── the event loop's between-turns pass ──────────────────────
 * The loop calls this every time the ready queue drains (scr_loop_run's
 * quiescence point), and it used to be an UNCONDITIONAL full pass. On an
 * RPC-shaped program that is the collector's whole bill: the loop goes
 * quiescent once per round trip, so a thousand awaits buy a thousand
 * O(live) passes to reclaim whatever handful of candidates each turn
 * happened to buffer. The pacing above never saw any of it, because this
 * site bypassed the threshold entirely.
 *
 * MEASURED, and this is why the fix is here and not in the threshold: on
 * the real zapo messaging bench (the preserved pre-regression binary, full
 * default workload) SCR_CYCLE_THRESHOLD 256 -> 4096 -> 65536 moves
 * recv_group's cycles by nothing at all — 33.0 / 31.7 / 33.5 Gcycles
 * against a measured 1.2% A/A floor on that phase. The threshold-triggered
 * passes were never the cost.
 *
 * So this point is paced too, with a quantum 8x SMALLER than the release
 * path's (a turn boundary is the cheapest moment to collect, so it stays
 * the eager one) and, crucially, a floor of ONE: while the live cycle-node
 * population is under SCR_CYC_IDLE_PACE this is exactly the unconditional
 * pass it always was — which is every program small enough for the pacing
 * question not to arise. Only a large live set, where a pass is expensive
 * and reclaiming three promises is not worth paying for it, starts skipping
 * turns; and the release path's own budget still bounds how long a
 * candidate can wait, so nothing is held indefinitely.
 *
 * SCR_CYCLE_IDLE_PACE=0 restores the unconditional pass. That is the A/B
 * control arm, and it is an env knob rather than a build flag on purpose:
 * both arms are then the SAME BINARY, so the measurement carries no code
 * layout confound. */
#ifndef SCR_CYC_IDLE_PACE
#define SCR_CYC_IDLE_PACE 64
#endif

static size_t scr_cyc_idle_pace(void) {
  static bool once = false;
  static size_t cached = SCR_CYC_IDLE_PACE;
  if (!once) {
    long v = scr_cyc_env_long("SCR_CYCLE_IDLE_PACE", -1);
    if (v >= 0) cached = (size_t)v;
    once = true;
  }
  return cached;
}

/* Between-turns work that is NOT collection, registered by whoever owns it.
 *
 * A DIRECT CALL TO scr_map_idle_shrink HERE WAS A LINK ERROR, and the
 * reason is worth keeping: scr_cycle.c is linked by unit test TUs that do
 * NOT link scr_map.c (packages/runtime/test/{intern,number,tonumber}), so a
 * hard edge from the collector to the map broke five builds that had never
 * depended on maps. The full suite is the only thing that exercises those
 * link lines -- a single-file self-test cannot see them.
 *
 * So the collector owns a pointer and calls through it, the same shape as
 * the pagecensus walk hook. NO CONSTRUCTOR is involved: scr_map.c installs
 * this at the moment the first map becomes a shrink candidate, which
 * removes the init-order question entirely. Before that moment there is
 * nothing to shrink, so NULL is not merely safe here, it is correct. */
extern int scr_lab_why;
void (*scr_cyc_idle_hook)(void) = NULL;
/* Run by scr_collect_cycles once its sweep has finished (scr_json.c's parked-buffer trim). */
void (*scr_cyc_idle_trim_hook)(void) = NULL;
#if defined(__GLIBC__)
bool (*scr_idle_drain_hook)(void) = NULL;
#endif

__attribute__((minsize)) void scr_collect_cycles_idle(void) {
  /* Runs FIRST, before the pace gate below can return early. This is not a
   * collection: pacing it by the cycle-root count would tie "does memory
   * come back" to an unrelated threshold, and a burst that leaves sparse
   * maps need not leave cycle roots. */
  if (scr_cyc_idle_hook != NULL) scr_cyc_idle_hook();

  size_t pace = scr_cyc_idle_pace();
  if (pace != 0 && scr_cyc_ext_alloc - scr_cyc_ext_at_pass <= SCR_CYC_BYTES_FORCE) {
    size_t want = scr_cyc_live / pace;
    if (want < 1) want = 1;
    if (scr_cyc_live <= scr_cyc_grown_at) want *= scr_cyc_backoff;
    if (scr_nroots < want) return;
  }
  scr_lab_why = 'T';
  scr_collect_cycles();
}

/* ── the quiet pass ──────────────────────────────────────────
 * The between-turns pass above waits longer (scr_cyc_backoff) after passes that free nothing, and a program that then goes quiet buffers no more
 * candidates: the dead rings of its last turns stay until traffic returns. MEASURED on the zapo redis bench, connected and before traffic: one
 * prekey batch of ioredis commands, 124,065 dead nodes, 8 MB of resident heap, waiting for 65,600 candidates with 13,554 buffered.
 *
 * So the loop, when it is about to block, asks scr_collect_cycles_quiet_wanted and, if nothing arrives for SCR_IDLE_COLLECT_MS, runs one pass.
 * It wants one only at the normal pace (live / SCR_CYC_IDLE_PACE candidates, the between-turns backoff ignored), and has a backoff of its own:
 * a program fed sparsely is quiet after every message, so a quiet pass that freed little of what it walked doubles what the next one waits for.
 * The between-turns backoff is put back as it was: this pass never changes how often the loaded program collects. SCR_IDLE_COLLECT=0 is the
 * negative control; SCR_IDLE_COLLECT_STAT=1 prints one line per quiet pass.
 *
 * A candidate count says nothing about what hangs from the candidates: 454 of them held 700,000 dead nodes on the zapo redis bench, inside `live`,
 * which raised the bar that should have collected them. THE WEIGHT PASS is for those: with any candidate buffered, it is wanted once the live
 * nodes have grown by a quarter and at least SCR_CYC_WEIGHT_GROWN since the last quiet pass left them. Passes between turns do not move that
 * mark: what was alive when one of them ran and died afterwards is exactly what it must not hide. It backs off by itself: a pass that frees
 * nothing raises what the next one is measured from, so data that only grows is walked a geometric number of times. A pass over that much blocks
 * the loop for tens of milliseconds, so the loop runs it only some seconds into a silence (scr_async.c). SCR_IDLE_COLLECT=0 turns it off too. */
#define SCR_CYC_QUIET_BACKOFF_MAX 64u
static size_t scr_cyc_quiet_backoff = 1;
#define SCR_CYC_WEIGHT_GROWN 65536u
static size_t scr_cyc_quiet_live = 0; /* live nodes as the last quiet pass left them, teardowns done */
static const char *scr_cyc_quiet_why = "roots";

static bool scr_cyc_quiet_on(void) {
  static int on = -1;
  if (on < 0) on = scr_cyc_env_long("SCR_IDLE_COLLECT", 1) != 0;
  return on != 0;
}

bool scr_collect_cycles_quiet_wanted(void) {
  if (!scr_cyc_quiet_on() || scr_nroots == 0 || scr_cyc_floor == SIZE_MAX) return false;
  size_t want = scr_cyc_live / 64u;
  if (want < 1) want = 1;
  return scr_nroots >= want * scr_cyc_quiet_backoff;
}

__attribute__((minsize)) void scr_collect_cycles_quiet(void) {
  size_t between = scr_cyc_backoff, roots = scr_nroots, live = scr_cyc_live;
  scr_lab_why = scr_cyc_quiet_why[0] == 'w' ? 'W' : 'Q';
  scr_collect_cycles();
  /* scr_cyc_repace left 1 for a pass that paid (or was too cheap to matter) */
  if (scr_cyc_backoff == 1) scr_cyc_quiet_backoff = 1;
  else if (scr_cyc_quiet_backoff < SCR_CYC_QUIET_BACKOFF_MAX) scr_cyc_quiet_backoff *= 2;
  scr_cyc_backoff = between;
  scr_cyc_quiet_live = scr_cyc_live;
  static int stat = -1;
  if (stat < 0) stat = scr_cyc_env_long("SCR_IDLE_COLLECT_STAT", 0) != 0;
  if (stat) fprintf(stderr, "[idlecollect] roots=%zu freed=%zu live=%zu next=%zu why=%s\n", roots, live > scr_cyc_live ? live - scr_cyc_live : 0, scr_cyc_live, scr_cyc_quiet_backoff, scr_cyc_quiet_why);
}

#if defined(__GLIBC__)
bool scr_collect_cycles_weight_wanted(void) {
  if (!scr_cyc_quiet_on() || scr_nroots == 0 || scr_cyc_floor == SIZE_MAX) return false;
  size_t grown = scr_cyc_quiet_live / 4u;
  if (grown < SCR_CYC_WEIGHT_GROWN) grown = SCR_CYC_WEIGHT_GROWN;
  return scr_cyc_live >= scr_cyc_quiet_live + grown;
}

__attribute__((minsize)) void scr_collect_cycles_weight(void) {
  scr_cyc_quiet_why = "weight";
  scr_collect_cycles_quiet();
  scr_cyc_quiet_why = "roots";
}
#endif

void scr_cyc_on_dead(void *obj) {
  ScrCycHdr *h = scr_cyc_hdr(obj);
  if (!SCR_CYC_BUFFERED(h)) return;
  /* O(1) removal: swap the last entry into the hole. */
  size_t i = (size_t)(h->w & SCR_CYC_IDX_MASK);
  void *last = scr_roots[--scr_nroots];
  scr_roots[i] = last;
  if (last != obj) {
    ScrCycHdr *lh = scr_cyc_hdr(last);
    lh->w = (lh->w & ~SCR_CYC_IDX_MASK) | (uint32_t)i;
  }
  SCR_CYC_CLR_BUFFERED(h);
}

/* A teardown releases untraced payloads (an abort signal's reason), which can leave a new candidate behind for the NEXT pass. A running program gets
 * that pass from its next trigger; at exit there is none, so run passes until the buffer stays empty. Each pass takes one more link of a chain of
 * such payloads; a buffer that never empties is a collector defect and is reported as one. */
void scr_collect_cycles_settled(void) {
  for (long pass = 0; scr_nroots != 0 && scr_cyc_floor != SIZE_MAX; pass++) {
    if (pass == 1000000) {
      fputs("scriptc: cycle collection did not settle at exit\n", stderr);
      abort();
    }
    scr_lab_why = 'S';
    scr_collect_cycles();
  }
}

/* The cold half of scr_cyc_on_release, one function so the minimal program links one: (1) with `obj`, the candidate buffer is full: double it and insert `obj`
 * (the caller has already bought the header); (2) the trigger test, reached when the inline compare says the buffered count is at or above the limit, or after
 * a growth: the exact condition the release path always had (`nroots >= max(live / PACE, base)` outside a pass), plus the one-time read of the env. Out of
 * line so the common release (below the limit) is a compare and a return, with no value live across a call and no register-saving prologue. */
static __attribute__((noinline, cold, minsize)) void scr_cyc_release_slow(void *obj) {
  if (obj != NULL) {
    size_t ncap = scr_roots_cap ? scr_roots_cap * 2 : 64;
    /* The 27-bit index of the cycle header addresses at most SCR_CYC_IDX_MASK + 1 slots; past that the buffer cannot be indexed, which is the same abort as running out of memory. */
    void *nr = ncap > (size_t)SCR_CYC_IDX_MASK + 1u ? NULL : realloc(scr_roots, ncap * sizeof *scr_roots);
    if (!nr) scr_cyc_oom();
    scr_roots = nr;
    scr_roots_cap = ncap;
    scr_cyc_on_release(obj); /* room now: inserts, and runs the trigger test, exactly as an ordinary release */
    return;
  }
  size_t base = scr_cyc_thr_base;
  if (base == 0) {
    long v = scr_cyc_env_long("SCR_CYCLE_THRESHOLD", 0);
    scr_cyc_thr_base = scr_cyc_floor = base = v > 0 ? (size_t)v : 256; /* the floor is 0 only while the base is (see scr_cyc_floor) */
  }
  /* Never reached while a pass runs: the floor is SIZE_MAX then, and no count reaches it. */
  size_t paced = scr_cyc_live / SCR_CYC_PACE;
  if (scr_nroots >= (paced > base ? paced : base)) {
    scr_lab_why = 'G';
    scr_collect_cycles();
  }
}

void scr_cyc_on_release(void *obj) {
  ScrCycHdr *h = scr_cyc_hdr(obj);
  h->color = SCR_CYC_PURPLE;
  if (!SCR_CYC_BUFFERED(h)) {
    if (__builtin_expect(scr_nroots == scr_roots_cap, 0)) {
      scr_cyc_release_slow(obj); /* grows, inserts, and runs the trigger test */
      return;
    }
    h->w = (h->w & ~SCR_CYC_IDX_MASK) | SCR_CYC_BUF | (uint32_t)scr_nroots;
    scr_roots[scr_nroots++] = obj;
  }
  /* Threshold trigger. Never re-entered: a teardown's releases of untraced children
   * can buffer new candidates mid-collection, but they only wait for the next pass
   * (the floor is SIZE_MAX while a pass runs). */
  size_t lim = scr_cyc_live / SCR_CYC_PACE;
  if (lim < scr_cyc_floor) lim = scr_cyc_floor;
  if (__builtin_expect(scr_nroots >= lim, 0)) scr_cyc_release_slow(NULL);
}

/* ── trial deletion ───────────────────────────────────────────────────── */


/* The gathered white set (freed after the walk completes). */
static void **scr_white = NULL;
static size_t scr_nwhite = 0, scr_white_cap = 0;

/* ── the four phases, over an explicit worklist ─────────────────────
 * Same algorithm, same visit-order guarantees, no C stack.
 *
 *   DEPTH — the reason this is here. The recursive form's depth was the
 *   traced structure's depth, so a long list or a deep promise chain was a
 *   deep C stack, and in this runtime the stack a collection runs on may be
 *   a FIBER stack: fixed-size and much smaller than the main thread's. The
 *   worklist's depth is heap.
 *
 *   THE ALREADY-VISITED EDGE was the reason it was expected to be FASTER,
 *   and it is not. On a dense live graph most edges point at a node the
 *   phase has already been to; recursively that costs a call, a header
 *   load, a compare and a return, and on the worklist the visitor does the
 *   compare itself and the call never happens. MEASURED ON THE REAL BENCH
 *   AND IT IS A NULL: the preserved messaging TU relinked against this
 *   runtime, full default workload, both forms in ONE binary with a
 *   temporary env knob as the arm (removed after the measurement: two
 *   traversals of one graph cost 1,024 bytes of always-linked runtime, and
 *   the static hello-world's size class has no room for a form that pays
 *   nothing), 2 interleaved reps — send_1to1 -0.77%,
 *   recv_1to1 -4.43%, send_group -0.28%, recv_group -1.01% against an A/A
 *   floor of +4.89% / -4.01% / +1.04% / -1.81% on the same four phases.
 *   Every one of them is inside the floor.
 *
 *   THE REASON IT IS A NULL is one measurement up: on this bench the
 *   collector is not on the critical path at all any more. With the pass
 *   frequency turned all the way down (SCR_CYCLE_IDLE_PACE=1 and
 *   SCR_CYCLE_THRESHOLD=1e9, so no pass runs during the measured phases at
 *   all) the four phases move by +3.3% / -2.6% / +0.1% / 0.0% — nothing,
 *   against arms that provably differ, because the same switch costs
 *   +9.3 MiB of peak RSS in retained garbage. There is no collector CPU
 *   left on this workload for a faster traversal to win.
 *
 * WHERE THIS DIFFERS FROM THE RECURSION IT REPLACED:
 *
 *   The node is COLOURED WHEN IT IS PUSHED, not when it is popped, in all
 *   four phases. That is what bounds the stack by the node count instead
 *   of the edge count — a node can be pushed at most once, because the
 *   colour that admits it is gone by the time a second parent looks. The
 *   recursion coloured at the same moment for the same reason (it coloured
 *   before it traced).
 *
 *   collectWhite's gather is PRE-order here and was post-order. The order
 *   of the white set does not reach the program: a member's teardown
 *   releases exactly the children its trace does NOT visit (the partition
 *   is the contract in scr_runtime.h and scr_box_gcfree is the worked
 *   example), so no white object's teardown can touch another white
 *   object. Both forms free the same set.
 *
 *   scanBlack nests INSIDE scan on the same stack, bounded by the mark it
 *   took on entry. It cannot escape below that mark, so the outer phase's
 *   pending nodes are untouched. */
void **scr_wl = NULL;
size_t scr_wl_n = 0, scr_wl_cap = 0;

__attribute__((noinline)) void scr_wl_grow(void) {
  scr_wl_cap = scr_wl_cap ? scr_wl_cap * 2 : 256;
  scr_wl = realloc(scr_wl, scr_wl_cap * sizeof *scr_wl);
  if (!scr_wl) scr_cyc_oom();
}

static void scr_mark_gray(void *obj) {
  ScrCycHdr *h = scr_cyc_hdr(obj);
  size_t floor = scr_wl_n;
  if (h->color == SCR_CYC_GRAY) return;
  h->color = SCR_CYC_GRAY;
  scr_wl_push(obj);
  while (scr_wl_n > floor) {
    void *o = scr_wl[--scr_wl_n];
    scr_cyc_visits++;
    scr_cyc_trace_call(scr_cyc_hdr(o), o, scr_cyc_mg_visit_fn, NULL);
  }
}

/* NOT always_inline: inlined into the scan phase it grew scr_collect_cycles by about 150 bytes and measured slower on redis (v4); out of line it is one call per black subtree. */
static __attribute__((noinline)) void scr_scan_black(void *obj) {
  size_t floor = scr_wl_n;
  scr_cyc_hdr(obj)->color = SCR_CYC_BLACK;
  scr_wl_push(obj);
  while (scr_wl_n > floor) {
    void *o = scr_wl[--scr_wl_n];
    scr_cyc_trace_call(scr_cyc_hdr(o), o, scr_cyc_sb_visit_fn, NULL);
  }
}

static void scr_scan_visit(void *child, void *ctx) {
  (void)ctx;
  if (SCR_CYC_SKIP(child)) return;
  ScrCycHdr *h = scr_cyc_hdr(child);
  if (h->color != SCR_CYC_GRAY) return;
  if (SCR_RC(child) > 0) {
    /* Externally referenced: this whole subgraph stays. Nested on the same
     * stack, bounded by the mark scr_scan_black takes on entry. */
    scr_scan_black(child);
    return;
  }
  h->color = SCR_CYC_WHITE;
  scr_wl_push(child);
}
static void scr_scan(void *obj) {
  ScrCycHdr *h = scr_cyc_hdr(obj);
  size_t floor = scr_wl_n;
  if (h->color != SCR_CYC_GRAY) return;
  if (SCR_RC(obj) > 0) {
    scr_scan_black(obj);
    return;
  }
  h->color = SCR_CYC_WHITE;
  scr_wl_push(obj);
  while (scr_wl_n > floor) {
    void *o = scr_wl[--scr_wl_n];
    /* A node whitened before a later scanBlack reached it is black now,
     * and that scanBlack blackened all of its children, so there is
     * nothing here for this phase to do. */
    if (scr_cyc_hdr(o)->color != SCR_CYC_WHITE) continue;
    scr_cyc_trace_call(scr_cyc_hdr(o), o, scr_scan_visit, NULL);
  }
}

static void scr_cw_visit(void *child, void *ctx) {
  (void)ctx;
  if (SCR_CYC_SKIP(child)) return;
  ScrCycHdr *h = scr_cyc_hdr(child);
  if (h->color != SCR_CYC_WHITE || SCR_CYC_BUFFERED(h)) return;
  h->color = SCR_CYC_BLACK; /* visited marker — prevents re-gathering */
  scr_wl_push(child);
}
static void scr_collect_white(void *obj) {
  ScrCycHdr *h = scr_cyc_hdr(obj);
  size_t floor = scr_wl_n;
  if (h->color != SCR_CYC_WHITE || SCR_CYC_BUFFERED(h)) return;
  h->color = SCR_CYC_BLACK;
  scr_wl_push(obj);
  while (scr_wl_n > floor) {
    void *o = scr_wl[--scr_wl_n];
    scr_cyc_trace_call(scr_cyc_hdr(o), o, scr_cw_visit, NULL);
    if (scr_nwhite == scr_white_cap) {
      scr_white_cap = scr_white_cap ? scr_white_cap * 2 : 64;
      scr_white = realloc(scr_white, scr_white_cap * sizeof *scr_white);
      if (!scr_white) scr_cyc_oom();
    }
    scr_white[scr_nwhite++] = o;
  }
}

/* After the walk, before the teardowns: did this pass pay, and where the heap stands for the growth tests. */
static __attribute__((noinline, minsize)) void scr_cyc_repace(void) {
  /* LAB (rootwalk): the floor comes from the environment so one binary serves every arm */
  static size_t lab_floor = 0;
  if (lab_floor == 0) {
    long v = scr_cyc_env_long("SCR_LAB_FLOOR", SCR_CYC_COSTLY);
    lab_floor = v > 0 ? (size_t)v : SCR_CYC_COSTLY;
  }
  bool paid = scr_cyc_visits < lab_floor + scr_nwhite * SCR_CYC_YIELD_DIV;
  scr_cyc_backoff = paid ? 1 : scr_cyc_backoff < SCR_CYC_BACKOFF_MAX ? scr_cyc_backoff * 2 : SCR_CYC_BACKOFF_MAX;
  scr_cyc_visits = 0;
  scr_cyc_grown_at = (scr_cyc_live - scr_nwhite) / 8u * 9u;
  scr_cyc_ext_at_pass = scr_cyc_ext_alloc;
}

#ifdef SCR_CYC_FREED_STAT /* tests/harness/evalclass-dead.test.ts: how much waited for the collector, printed at exit */
static unsigned long long scr_cyc_freed_total = 0;
static void scr_cyc_freed_report(void) { fprintf(stderr, "cycfreed %llu\n", scr_cyc_freed_total); }
#endif


/* LAB (rootwalk): SCR_LAB_PASS=1 prints one line a cycle pass; SCR_LAB_WHO=1 also names the dead, the back edges and the heaviest roots. */
int scr_lab_why = 'O';
#if defined(__linux__) && defined(__GLIBC__)
#include <execinfo.h>
#include <fcntl.h>
#include <time.h>
#include <unistd.h>
#include <sys/resource.h>
static int scr_lab_pass_on = -1, scr_lab_who_on = -1;
static int scr_lab_on(void) {
  if (scr_lab_pass_on < 0) scr_lab_pass_on = getenv("SCR_LAB_PASS") != NULL;
  return scr_lab_pass_on;
}
static int scr_lab_who(void) {
  if (scr_lab_who_on < 0) scr_lab_who_on = getenv("SCR_LAB_WHO") != NULL;
  return scr_lab_who_on;
}
static int scr_lab_who_flag(void) { return scr_lab_who(); }
static unsigned long long scr_lab_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (unsigned long long)ts.tv_sec * 1000000000ull + (unsigned long long)ts.tv_nsec;
}
/* pages of the program's own read-only file mappings (code and constants) that this process has mapped in */
static unsigned long long scr_lab_lo[64], scr_lab_hi[64];
static int scr_lab_nmap = -1;
static long long scr_lab_text_present(void) {
  if (scr_lab_nmap < 0) {
    char exe[512], line[1024];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
    exe[n > 0 ? n : 0] = 0;
    FILE *f = fopen("/proc/self/maps", "r");
    scr_lab_nmap = 0;
    while (f != NULL && fgets(line, sizeof line, f) != NULL && scr_lab_nmap < 64) {
      unsigned long long lo, hi;
      char perms[8];
      if (sscanf(line, "%llx-%llx %7s", &lo, &hi, perms) == 3 && perms[1] != 'w' && strstr(line, exe) != NULL) {
        scr_lab_lo[scr_lab_nmap] = lo;
        scr_lab_hi[scr_lab_nmap++] = hi;
      }
    }
    if (f != NULL) fclose(f);
  }
  static int fd = -2;
  if (fd == -2) fd = open("/proc/self/pagemap", O_RDONLY);
  if (fd < 0) return -1;
  long long present = 0;
  static uint64_t buf[1024];
  for (int m = 0; m < scr_lab_nmap; m++)
    for (unsigned long long a = scr_lab_lo[m] / 4096; a < scr_lab_hi[m] / 4096;) {
      unsigned long long k = scr_lab_hi[m] / 4096 - a;
      if (k > 1024) k = 1024;
      if (pread(fd, buf, k * 8, (off_t)(a * 8)) != (ssize_t)(k * 8)) break;
      for (unsigned long long i = 0; i < k; i++) present += (long long)(buf[i] >> 63);
      a += k;
    }
  return present;
}
static long long scr_lab_minflt(void) {
  struct rusage u;
  getrusage(RUSAGE_SELF, &u);
  return (long long)u.ru_minflt + (long long)u.ru_majflt;
}
/* allocation sites (who arm only) */
#define SCR_LAB_OBJ (1u << 22)
#define SCR_LAB_SITES 8192
#define SCR_LAB_DEPTH 8
static struct { void *obj; unsigned site; } *scr_lab_obj;
static struct { long long f[SCR_LAB_DEPTH]; } scr_lab_site[SCR_LAB_SITES];
static unsigned scr_lab_nsite = 1;
static unsigned scr_lab_h(unsigned long long x) { return (unsigned)(x * 0x9e3779b97f4a7c15ull >> 40); }
static size_t scr_lab_obj_at(void *o) {
  size_t i = scr_lab_h((unsigned long long)(uintptr_t)o) & (SCR_LAB_OBJ - 1);
  for (int probe = 0; probe < 64 && scr_lab_obj[i].obj != NULL && scr_lab_obj[i].obj != o; probe++) i = (i + 1) & (SCR_LAB_OBJ - 1);
  return i;
}
static void scr_lab_born(void *o) {
  static unsigned idx[SCR_LAB_SITES * 2];
  if (scr_lab_obj == NULL) scr_lab_obj = calloc(SCR_LAB_OBJ, sizeof *scr_lab_obj);
  void *bt[SCR_LAB_DEPTH + 2];
  int n = backtrace(bt, SCR_LAB_DEPTH + 2);
  long long f[SCR_LAB_DEPTH] = {0};
  unsigned long long h = 1469598103934665603ull;
  for (int i = 0; i < SCR_LAB_DEPTH && i + 2 < n; i++) {
    f[i] = (long long)((uintptr_t)bt[i + 2] - (uintptr_t)(void *)&scr_collect_cycles);
    h = (h ^ (unsigned long long)f[i]) * 1099511628211ull;
  }
  unsigned s = (unsigned)(h % (SCR_LAB_SITES * 2));
  while (idx[s] != 0 && memcmp(scr_lab_site[idx[s]].f, f, sizeof f) != 0) s = (s + 1) % (SCR_LAB_SITES * 2);
  if (idx[s] == 0) {
    if (scr_lab_nsite >= SCR_LAB_SITES - 1) return;
    idx[s] = scr_lab_nsite++;
    memcpy(scr_lab_site[idx[s]].f, f, sizeof f);
    fprintf(stderr, "[site %u", idx[s]);
    for (int i = 0; i < SCR_LAB_DEPTH; i++) fprintf(stderr, " %lld", f[i]);
    fputs("]\n", stderr);
  }
  size_t at = scr_lab_obj_at(o);
  scr_lab_obj[at].obj = o;
  scr_lab_obj[at].site = idx[s];
}
static unsigned scr_lab_site_of(void *o) {
  if (scr_lab_obj == NULL) return 0;
  size_t at = scr_lab_obj_at(o);
  return scr_lab_obj[at].obj == o ? scr_lab_obj[at].site : 0;
}
static long long scr_lab_key(void *obj) {
  ScrCycHdr *h = scr_cyc_hdr(obj);
  if (h->kind_lo == SCR_CYC_KIND_DYN) return 0x10000000000ll + (long long)((const ScrDyn *)obj)->kind;
  if (scr_cyc_kind(h) == SCR_CYC_KIND_CLOSURE)
    return 0x20000000000ll + (long long)((uintptr_t)((const ScrClosure *)obj)->fn - (uintptr_t)(void *)&scr_collect_cycles);
  return (long long)((uintptr_t)(void *)scr_cyc_trace_of(h) - (uintptr_t)(void *)&scr_collect_cycles);
}
/* per-pass aggregation: (tag, a, b) -> n */
#define SCR_LAB_AGG 4096
static struct { int tag; long long a, b, c; unsigned long long n; } scr_lab_agg[SCR_LAB_AGG];
static void scr_lab_add(int tag, long long a, long long b, long long c, unsigned long long n) {
  unsigned i = scr_lab_h((unsigned long long)a * 31u + (unsigned long long)b * 7u + (unsigned long long)c + (unsigned)tag) % SCR_LAB_AGG;
  for (int probe = 0; probe < SCR_LAB_AGG; probe++, i = (i + 1) % SCR_LAB_AGG) {
    if (scr_lab_agg[i].tag == 0) {
      scr_lab_agg[i].tag = tag;
      scr_lab_agg[i].a = a;
      scr_lab_agg[i].b = b;
      scr_lab_agg[i].c = c;
    }
    if (scr_lab_agg[i].tag == tag && scr_lab_agg[i].a == a && scr_lab_agg[i].b == b && scr_lab_agg[i].c == c) {
      scr_lab_agg[i].n += n;
      return;
    }
  }
}
static void scr_lab_flush(void) {
  for (int i = 0; i < SCR_LAB_AGG; i++)
    if (scr_lab_agg[i].tag != 0) {
      fprintf(stderr, "[who %c %lld %lld %lld %llu]\n", scr_lab_agg[i].tag, scr_lab_agg[i].a, scr_lab_agg[i].b, scr_lab_agg[i].c, scr_lab_agg[i].n);
      scr_lab_agg[i].tag = 0;
      scr_lab_agg[i].n = 0;
    }
}
/* the dead set of one pass, walked depth first: the edges that close a cycle */
typedef struct { void *obj; size_t first, next, end; } ScrLabFrame;
static void **scr_lab_set, **scr_lab_kid;
static unsigned char *scr_lab_state;
static size_t scr_lab_cap, scr_lab_nkid, scr_lab_kid_cap;
static size_t scr_lab_at(void *o) {
  size_t i = scr_lab_h((unsigned long long)(uintptr_t)o) & (scr_lab_cap - 1);
  while (scr_lab_set[i] != NULL && scr_lab_set[i] != o) i = (i + 1) & (scr_lab_cap - 1);
  return i;
}
static void scr_lab_kid_add(void *child, void *ctx) {
  (void)ctx;
  if (child == NULL) return;
  if (scr_lab_nkid == scr_lab_kid_cap) {
    scr_lab_kid_cap = scr_lab_kid_cap ? scr_lab_kid_cap * 2 : 1024;
    scr_lab_kid = realloc(scr_lab_kid, scr_lab_kid_cap * sizeof *scr_lab_kid);
  }
  scr_lab_kid[scr_lab_nkid++] = child;
}
static void scr_lab_dead(void **white, size_t n) {
  if (n == 0) return;
  size_t cap = 64;
  while (cap < n * 2) cap *= 2;
  scr_lab_cap = cap;
  scr_lab_set = calloc(cap, sizeof *scr_lab_set);
  scr_lab_state = calloc(cap, 1);
  ScrLabFrame *stack = malloc(n * sizeof *stack);
  for (size_t i = 0; i < n; i++) {
    scr_lab_set[scr_lab_at(white[i])] = white[i];
    scr_lab_add('d', scr_lab_key(white[i]), (long long)scr_lab_site_of(white[i]), 0, 1);
  }
  for (size_t r = 0; r < n; r++) {
    if (scr_lab_state[scr_lab_at(white[r])] != 0) continue;
    size_t depth = 0;
    void *enter = white[r];
    for (;;) {
      if (enter != NULL) {
        scr_lab_state[scr_lab_at(enter)] = 1;
        ScrLabFrame f = {enter, scr_lab_nkid, scr_lab_nkid, 0};
        scr_cyc_trace_call(scr_cyc_hdr(enter), enter, scr_lab_kid_add, NULL);
        f.end = scr_lab_nkid;
        stack[depth++] = f;
        enter = NULL;
      }
      if (depth == 0) break;
      ScrLabFrame *f = &stack[depth - 1];
      if (f->next == f->end) {
        scr_lab_state[scr_lab_at(f->obj)] = 2;
        scr_lab_nkid = f->first;
        depth--;
        continue;
      }
      void *kid = scr_lab_kid[f->next++];
      size_t k = scr_lab_at(kid);
      if (scr_lab_set[k] == NULL) continue;
      if (scr_lab_state[k] == 1) scr_lab_add('b', scr_lab_key(f->obj), scr_lab_key(kid), (long long)scr_lab_site_of(f->obj), 1);
      if (scr_lab_state[k] == 0) enter = kid;
    }
  }
  free(stack);
  free(scr_lab_set);
  free(scr_lab_state);
}
#else
#define scr_lab_on() 0
#define scr_lab_who() 0
#endif

void scr_collect_cycles(void) {
  if (scr_cyc_floor == SIZE_MAX || scr_nroots == 0) return; /* SIZE_MAX is the floor of a running pass */
  int lab_why = scr_lab_why;
  scr_lab_why = 'O';
#if defined(__linux__) && defined(__GLIBC__)
  unsigned long long lab_t0 = 0, lab_tm = 0, lab_ts = 0, lab_ts1 = 0, lab_te = 0;
  long long lab_text0 = 0, lab_flt0 = 0, lab_pages0 = 0, lab_cand = 0, lab_live = 0, lab_visits = 0, lab_freed = 0;
  void *lab_top[20];
  unsigned long long lab_topn[20] = {0};
  if (scr_lab_on()) {
    lab_text0 = scr_lab_text_present();
    lab_flt0 = scr_lab_minflt();
    lab_cand = (long long)scr_nroots;
    lab_live = (long long)scr_cyc_live;
#if SCR_CYC_PAGERETURN && !defined(SCR_RC_AUDIT)
    lab_pages0 = scr_cyc_pr_pages;
#endif
    lab_t0 = scr_lab_ns();
  }
#endif
  scr_cyc_floor = SIZE_MAX; /* the release path's inline trigger test cannot fire while a pass runs */
  SCR_CS_PASS_BEGIN();

  /* markRoots: keep live candidates (still purple), drop the rest — an
   * object re-retained since buffering is black; one grayed by an earlier
   * candidate's walk is already covered by that candidate's subgraph. */
  SCR_CS_PHASE_BEGIN();
  size_t out = 0;
  for (size_t i = 0; i < scr_nroots; i++) {
    void *obj = scr_roots[i];
    ScrCycHdr *h = scr_cyc_hdr(obj);
    if (h->color == SCR_CYC_PURPLE) {
#if defined(__linux__) && defined(__GLIBC__)
      if (scr_lab_who()) {
        unsigned long long before = scr_cyc_visits;
        scr_mark_gray(obj);
        unsigned long long d = scr_cyc_visits - before;
        int least = 0;
        for (int k = 1; k < 20; k++)
          if (lab_topn[k] < lab_topn[least]) least = k;
        if (d > lab_topn[least]) {
          lab_topn[least] = d;
          lab_top[least] = obj;
        }
      } else
#endif
      scr_mark_gray(obj);
      h->w = (h->w & ~SCR_CYC_IDX_MASK) | (uint32_t)out;
      scr_roots[out++] = obj;
    } else {
      SCR_CYC_CLR_BUFFERED(h);
    }
  }
  scr_nroots = out;
  SCR_CS_PHASE_END(mark);
#if defined(__linux__) && defined(__GLIBC__)
  if (scr_lab_on()) {
    lab_visits = (long long)scr_cyc_visits;
    lab_tm = scr_lab_ns();
    if (scr_lab_who())
      for (int k = 0; k < 20; k++)
        if (lab_topn[k] != 0) scr_lab_add('r', scr_lab_key(lab_top[k]), (long long)scr_lab_site_of(lab_top[k]), 0, lab_topn[k]);
  }
#endif
  SCR_CS_ADD(roots, scr_nroots);

  SCR_CS_PHASE_BEGIN();
  for (size_t i = 0; i < scr_nroots; i++) scr_scan(scr_roots[i]);
  SCR_CS_PHASE_END(scan);

  /* collectWhite over a drained buffer: clear every buffered flag first so
   * the recursion can gather buffered members of an earlier root's cycle. */
  size_t n = scr_nroots;
  scr_nroots = 0;
  for (size_t i = 0; i < n; i++) SCR_CYC_CLR_BUFFERED(scr_cyc_hdr(scr_roots[i]));
  scr_nwhite = 0;
  SCR_CS_PHASE_BEGIN();
  for (size_t i = 0; i < n; i++) scr_collect_white(scr_roots[i]);
  SCR_CS_PHASE_END(white);
  SCR_CS_ADD(freed, scr_nwhite);
#if defined(__linux__) && defined(__GLIBC__)
  if (scr_lab_on()) {
    lab_freed = (long long)scr_nwhite;
    if (scr_lab_who()) scr_lab_dead(scr_white, scr_nwhite);
  }
#endif
#ifdef SCR_CYC_FREED_STAT
  if (scr_cyc_freed_total == 0 && scr_nwhite != 0) atexit(scr_cyc_freed_report);
  scr_cyc_freed_total += scr_nwhite;
#endif
  scr_cyc_repace();
  /* Teardowns run after the full walk. They may release untraced children
   * (plain RC) — which can re-buffer survivors for the NEXT pass — but
   * never touch traced (white, already-accounted) edges. */
  SCR_CS_PHASE_BEGIN();
  for (size_t i = 0; i < scr_nwhite; i++) {
    void *obj = scr_white[i];
    scr_cyc_free_of(scr_cyc_hdr(obj))(obj);
  }
  SCR_CS_PHASE_END(free);
  scr_nwhite = 0;

  SCR_CS_PASS_END();
  /* The end of a sweep is the one point in the process where the arena's
   * free lists are as long as they are going to get, which is why it is
   * both where the census reads and where a per-page reclaimer would run.
   * Nothing at all unless SCR_PAGECEN_EVERY says otherwise. */
#if defined(__linux__) && defined(__GLIBC__)
  if (scr_lab_on()) lab_ts = scr_lab_ns();
#endif
  SCR_CYC_PR_SWEEP();
#if defined(__linux__) && defined(__GLIBC__)
  if (scr_lab_on()) lab_ts1 = scr_lab_ns();
#endif
  SCR_PC_PASS();
  scr_cyc_floor = scr_cyc_thr_base; /* 0 when the env was never read: the next release takes the slow path, which reads it */
  /* The sweep is over and nothing is walking: parked dyn buffers past their keep size go back to the allocator. */
  if (scr_cyc_idle_trim_hook != NULL) scr_cyc_idle_trim_hook();
#if defined(__linux__) && defined(__GLIBC__)
  if (scr_lab_on()) {
    lab_te = scr_lab_ns();
    long long text1 = scr_lab_text_present(), pages = 0;
#if SCR_CYC_PAGERETURN && !defined(SCR_RC_AUDIT)
    pages = scr_cyc_pr_pages - lab_pages0;
#endif
    fprintf(stderr, "[pass %c %lld %lld %lld %lld %llu %llu %llu %lld %lld %lld %lld]\n", lab_why, lab_cand, lab_visits, lab_freed, lab_live,
            lab_te - lab_t0, lab_tm - lab_t0, lab_ts1 - lab_ts, pages, text1 - lab_text0, scr_lab_minflt() - lab_flt0, text1);
    if (scr_lab_who()) scr_lab_flush();
  }
#endif
}
