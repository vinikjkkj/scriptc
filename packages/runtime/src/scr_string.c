#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* See scr_runtime.h: the exit audit's extension point, null unless a translation unit registered a release. */
void (*scr_audit_release_hook)(void) = NULL;

/* Live heap-string count for the RC audit lane (-DSCR_RC_AUDIT): the test
 * harness builds with it to prove the emitted retain/release discipline
 * leaks nothing and frees nothing twice (double-free shows up as ASan
 * use-after-free on the rc field or a negative count here). */
#ifdef SCR_RC_AUDIT
static long scr_live_strings = 0;
/* THE OBSERVER DRAINS THE CONTENT-INTERN TABLE FIRST, and that is the whole
 * re-statement of this counter's contract under interning.
 *
 * What it counted before interning: live heap-string OBJECTS, which was the
 * same number as "strings the program can still reach", because the runtime
 * held no string of its own. Interning breaks that equality in one
 * direction only -- the table is an extra OWNING reference, so a string the
 * program has finished with can still be an object. It is never the other
 * way round: the table cannot make a reachable string unreachable.
 *
 * So the two numbers are "objects" and "objects the program can reach", and
 * this function answers the SECOND, by dropping the table before it looks.
 * That keeps every assertion written against it literally true -- `strings0
 * + 4`, "aa and bb released, cc and dd shared", "no strings leaked", and
 * scr_console.c's atexit audit -- and it keeps them MEANING what they said,
 * which deleting them or slackening them to an inequality would not.
 *
 * The first number is not lost: scr_str_live_objects() below reports it
 * undrained, and packages/runtime/test/test_intern.c asserts the gap between
 * the two is exactly the table's holdings. A test that could not see the
 * gap would be a test that cannot tell interning from its absence. */
long scr_str_live_count(void) {
  scr_str_intern_drain();
  return scr_live_strings;
}
/* Undrained: live string OBJECTS, table holdings included. */
long scr_str_live_objects(void) { return scr_live_strings; }
#endif

static void scr_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* ── UTF-16 index cache ───────────────────────────────────────────────
 * JS string semantics are UTF-16 indices over our UTF-8 storage, so
 * .length, charCodeAt, charAt, indexOf and slice all need unit↔byte
 * conversions. Computed from scratch each is O(len), which turns the
 * canonical `for (i = 0; i < s.length; i++) s.charCodeAt(i)` loop into
 * O(len²). This small direct cache remembers, per recently-touched string,
 * the UTF-16 length (computed once) and one unit↔byte cursor that walking
 * code advances incrementally — sequential scans in either direction
 * become O(1) amortized per access.
 *
 * Correctness: entries are keyed by pointer, so any path that frees a
 * string MUST purge its entry (all frees go through scr_str_release) and
 * the in-place concat below invalidates the cached length (the prefix —
 * and therefore the cursor — stays valid). Strings are immutable in every
 * other respect. The runtime is single-threaded by design.
 */
#define SCR_SIDX_N 4
#define SCR_U16_UNKNOWN SIZE_MAX
typedef struct {
  const ScrStr *s; /* NULL = empty slot */
  size_t u16len;   /* SCR_U16_UNKNOWN until computed */
  size_t ub;       /* the byte length u16len was computed for: an in-place append grows the string past it, and scr_sidx extends u16len by the new tail */
  size_t cu, cb;   /* cursor: byte offset cb starts the char at unit cu */
} ScrSidx;
static ScrSidx scr_sidx_tab[SCR_SIDX_N];
static unsigned scr_sidx_clock;

static void scr_sidx_purge(const ScrStr *s) {
  for (int i = 0; i < SCR_SIDX_N; i++) {
    if (scr_sidx_tab[i].s == s) scr_sidx_tab[i].s = NULL;
  }
}

/* UTF-16 units of a byte range of valid UTF-8 (the tail an in-place append added): every byte that is not a continuation byte starts one code point, and a
 * 4-byte lead adds the second unit of its surrogate pair. A scalar loop, kept out of line and un-vectorised on purpose: it runs once per `.length` after a
 * run of appends and counts only the new bytes, and the compiler's unrolled form is a kilobyte nobody needs (the Windows regex program's .text is pinned to
 * a few hundred bytes). It is not scr_utf16_units: that one is larger than the whole append path. */
#if defined(__GNUC__)
__attribute__((noinline))
#endif
static size_t scr_u16_appended(const char *d, size_t n) {
  size_t u = 0;
#if defined(__clang__)
#pragma clang loop vectorize(disable) interleave(disable) unroll(disable)
#elif defined(__GNUC__) && __GNUC__ >= 14
#pragma GCC novector
#pragma GCC unroll 1
#endif
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)d[i];
    u += (size_t)((c & 0xC0) != 0x80) + (size_t)((c & 0xF8) == 0xF0);
  }
  return u;
}


static ScrSidx *scr_sidx(const ScrStr *s) {
  for (int i = 0; i < SCR_SIDX_N; i++) {
    if (scr_sidx_tab[i].s == s) {
      ScrSidx *h = &scr_sidx_tab[i];
      /* The string grew in place since the length was cached (scr_str_concat appends to a uniquely-owned string): both halves are valid UTF-8, so no code
       * point spans the join and the units of the new tail simply add. Never shrinks: a mutation other than append does not exist. */
      if (h->u16len != SCR_U16_UNKNOWN && h->ub != s->len) {
        h->u16len += scr_u16_appended(s->data + h->ub, s->len - h->ub);
        h->ub = s->len;
      }
      return h;
    }
  }
  ScrSidx *e = &scr_sidx_tab[scr_sidx_clock++ % SCR_SIDX_N];
  e->s = s;
  e->u16len = SCR_U16_UNKNOWN;
  e->cu = 0;
  e->cb = 0;
  return e;
}

/* Slack handed to a concat whose LEFT side is SHARED and whose result is
 * short, so the next link of an `a + b + c` chain can append in place.
 * 0 disables it, which is what the ablation control is built with.
 *
 * 8 was measured against 16 and 32, not chosen, and the choice is a TRADE
 * rather than a free win. At identical fixed work on the messaging bench's
 * SEND group (1,500,000 map sets on both sides, and scr_str_concat /
 * scr_str_release / scr_map_set call counts BIT-IDENTICAL so nothing was
 * skipped) the exact instrument counts, slack 16 against none:
 *     scr_str_alloc   4,542,077 -> 3,041,069   (-1,501,008, -33.0%)
 * exactly ONE allocation removed per inner iteration, plus the
 * scr_sidx_purge and scr_str_take_spare that ride on it.
 *
 * Timing, isolated, 15 alternating runs, machine quiet, A/A control quoted:
 *   SEND group   slack 8  1.115x wall  1.1036x CPU  peak RSS 1.1032x BETTER
 *                slack 16 1.123x       1.1152x                1.1067x
 *                A/A      1.033x       1.0290x                0.9998x
 *   SEND 1:1     slack 8  0.977x wall  0.9792x CPU  peak RSS 0.9305x WORSE
 *                slack 16 0.954x       0.9592x                0.9308x
 *                A/A      0.983x       0.9792x                1.0000x
 *
 * So 8 buys SEND group's win at a CPU cost on SEND 1:1 that is IDENTICAL
 * to the A/A control (0.9792 both), where 16 costs a further 4.1% there.
 * The peak-RSS cost is the same for both and is real: the digest strings
 * SEND 1:1 stores carry the slack, +7.5% on that scenario, against -10%
 * on SEND group, whose stored key is no longer the 1.5x-grown copy.
 * Whole-bench peak RSS moves 92,506 -> 90,890 KiB, i.e. down. 32 measured
 * no better on either scenario and costs more capacity per string. */
#ifndef SCR_STR_CHAIN_SLACK
#define SCR_STR_CHAIN_SLACK 8
#endif

/* The arena's counters, tests/perf/cycstat/scr_cyc_stat.h's, which already
 * carries the cycle arena's five. With that header absent every hook below
 * is nothing at all, so an uninstrumented build carries no instruction of
 * it -- the same contract scr_cycle.c states for the same macros. They are
 * the POSITIVE CONTROL for this arena: a carve is invisible to any malloc
 * interposer, because no malloc happens, so "the residency profile moved"
 * and "the arena ran" are two claims and only one of them has a counter. */
#ifndef SCR_CS_BUMP
#define SCR_CS_BUMP(which) ((void)0)
#endif
#ifndef SCR_CS_MAX
/* The high-water form. Nothing at all in an unarmed build, like its two
 * neighbours: this TU carries no trace of the census unless the header is
 * force-included. */
#define SCR_CS_MAX(which, n) ((void)(n))
#endif
#ifndef SCR_CS_ARM
#define SCR_CS_ARM() ((void)0)
#endif

/* ── allocation ─────────────────────────────────────────────────────── */

/* Blocks freed by scr_str_release come back here instead of going to the
 * CRT. Every string this file allocates and every string it frees goes
 * through these two functions, so the pool is self-consistent by
 * construction: a block is only ever given back to the class its own
 * `cap` puts it in, and `cap` is the field the size was computed from.
 *
 * This is the one line the previous block's allocation profile named:
 * scr_string.c:68 was 85.6% of every allocation and 92.5% of every byte
 * on the messaging workload, at a mean of 76 bytes - squarely inside the
 * pool's range and nowhere near the 512-byte floor of the one-slot spare
 * block below, which is why the spare could never touch it. */
static ScrPool scr_str_blocks;

#ifdef SCR_POOLSTAT_ON
__attribute__((constructor)) static void scr_poolstat_reg_string(void) {
  scr_poolstat_name(&scr_str_blocks, "str");
}
#endif

/* ── CONTENT INTERNING ────────────────────────────────────────────────
 * WHAT IT IS FOR. The census of the real messaging bench (SCR_STRCEN_ON)
 * says the live heap-string population at its high-water mark is 541,092
 * strings, and that only 20,322 of the 456,257 the walk reads are
 * DISTINCT -- 95.55% of the live population is byte-equal to another live
 * string. That is 41% of the whole live heap duplicated. No allocator
 * change can touch it; only not making the copy can. It is not a few hot
 * strings either: the top 24 contents hold 1.72% of the peak, and the
 * count scales as group_members x messages, one retained JID copy per
 * (group message x recipient) out of send_group's fanout.
 *
 * THE SHAPE. A fixed-size SET-ASSOCIATIVE cache of OWNING references, not
 * a table with eviction sweeps. Two properties carry it:
 *
 *   OWNING. An entry always has rc >= 1 from the table, so an interned
 *   string can never be seen with rc == 1 by scr_str_concat's in-place
 *   arm or by scr_str_regrow (whose contract is rc == 1 and whose only
 *   caller is the JSON builder's own buffer, never a concat result). The
 *   one way interning could corrupt a value -- mutating a string the
 *   table still points at -- cannot arise. It is the whole safety
 *   argument, and it is a property of the DATA, not of a review of the
 *   call sites.
 *
 *   SET-ASSOCIATIVE, WITH ADMISSION BY rc. The victim is the
 *   LEAST-REFERENCED way, and a set whose every way is still referenced by
 *   the PROGRAM (rc > 1) refuses the newcomer entirely. rc == 1 means "the
 *   table is the only thing holding this", i.e. dead weight, and dead
 *   weight is all the table ever gives up, so a hot entry is never evicted
 *   by a cold one.
 *
 *   WHAT THAT DID AND DID NOT BUY, because the reason it was built is not
 *   the reason to keep it. It was built to remove a 15.6% run-to-run spread
 *   in peak RSS (156.68-181.20 MiB across six runs of one arm) that had
 *   been attributed to two hot contents colliding in a direct-mapped table.
 *   IT DID NOT: 24 runs per arm on the real messaging bench, memory store,
 *   palindrome order, against an A/A floor of 0.28% on peak RSS --
 *
 *     intern off                179.09 MiB median, 177.38-181.22,  2.1%
 *     direct-mapped, evict all  168.48        -10.61, 155.51-182.46, 16.0%
 *     4-way, admission by rc    166.78        -12.31, 152.70-178.03, 15.2%
 *
 *   -- so associativity moved the spread 16.0% -> 15.2% and the diagnosis
 *   was wrong. THE TABLE IS NOT WHERE THE VARIANCE LIVES, and the counters
 *   say so directly: across three instrumented runs the hit rate is
 *   97.27/97.36/97.27%, evictions 78,428/73,454/76,502, the live string
 *   high-water 4.290/4.218/4.280 MiB and the arena's committed chunks
 *   57/57/58 -- every string-side quantity inside 2% -- while peak process
 *   RSS on those same three runs was 337.54/336.21/358.98 MiB. Two runs
 *   whose table behaviour is identical to four digits differ by 22.8 MiB.
 *   Removing a large STABLE term from a max() exposes the noisy smaller
 *   terms underneath; that is the whole effect, and no table can fix it.
 *
 *   What the change IS worth keeping for is the TAIL. The direct-mapped
 *   arm's worst run (182.46) is worse than not interning at all (max
 *   181.22); the admission-gated arm's worst (178.03) is not. Never worse
 *   is a property; a smaller variance is not one this bought.
 *
 * WAYS IS A RUNTIME KNOB, and that is deliberate: SCR_STRING_INTERN_WAYS=1
 * turns this back into exactly the direct-mapped table, in the SAME image
 * with the same hash and the same array, so the spread claim above is an
 * A/B and not a comparison across binaries. It is also the POSITIVE
 * CONTROL for the counters -- see scr_cs_sievict / scr_cs_sirefuse in
 * tests/perf/cycstat/scr_cyc_stat.h: on ways 1 the eviction counter must
 * be enormous, and a build where it reads small on BOTH settings is a
 * broken instrument, not a well-behaved cache.
 *
 * Only scr_str_concat's copy path is hooked, because that is where the
 * measured population is born, and because a narrow hook is a narrow blast
 * radius. Nothing that builds a string by any other route -- slice,
 * Buffer.toString, the JSON builder, scr_str_alloc_raw's nine call sites --
 * can reach the table at all. MINLEN keeps chain INTERMEDIATES out:
 * `"5511" + digits` is 14 bytes and is not a value anyone stores, and
 * interning it would only cost the next link its in-place append.
 *
 * WHAT IT IS WORTH, measured on the real zapo messaging bench with the fake
 * server in a separate node process, on top of the arena and the growth
 * threshold that are already in this file:
 *
 *   STRING BYTES, and this is the number that is DETERMINISTIC. The live
 *   string high-water goes 34.51 MiB -> 4.29 MiB (-30.2 MiB, -87.6%) and
 *   the live count 541,092 -> 64,312, both inside 2% across runs. The
 *   string arena's committed chunks go 464 -> 57, i.e. 29.0 MiB -> 3.6 MiB
 *   of address space it never gives back. Allocations go 11,775,088 ->
 *   7,505,024: 4.27 million memcpy-plus-block that do not happen.
 *
 *   PEAK PROCESS RSS, and this is the number that is NOT. Median -12.31 MiB
 *   (-6.9%) on the memory store over 24 runs, but spread over 152.70-178.03
 *   where the un-interned arm holds 177.38-181.22. On the sqlite store the
 *   median is +1.99 MiB, which is inside that lane's 4.4% A/A floor -- no
 *   claim in either direction there, and the floor is the reason, not the
 *   sign. Peak RSS is a max() over the whole run and the string high-water
 *   stops being the term that wins it.
 *
 *   CPU: no claim. The six-phase cycle sum reads 1.05x against a position
 *   floor of 11.1% on this host, and the fixed-work instruction count that
 *   could settle it needs callgrind, which needs an ELF binary and a
 *   valgrind this Windows host does not have.
 *
 * WHAT IT COSTS. 512 KiB of BSS for the pointers, faulted in lazily. Up to
 * SCR_STR_INTERN_SLOTS strings the program has finished with, held until
 * something displaces them: 65,536 * ~152 B = 9.5 MiB is the worst case at
 * MAXLEN, and 3.5 MiB is what the bench actually holds at exit. It does not
 * scale with the program -- the table is the bound. And an FNV pass over
 * the result bytes on every concat in the band, hit or miss, which is what
 * a workload with no duplication pays for nothing.
 *
 * IT IS COMPILED IN UNDER SCR_RC_AUDIT, unlike the pool, the spare block
 * and the arena. Those three are compiled out because that lane exists to
 * prove every logical free is a real free and ASan can only see that if
 * the free reaches the CRT -- an argument about WHERE a block goes. A
 * table that holds references across the whole run is a different thing:
 * it is a LIFETIME shape, and a lifetime shape that the lifetime lane does
 * not run is a lifetime shape nothing checks. So it runs there, and
 * scr_str_live_count drains the table before answering -- see the note on
 * that function. */
#ifndef SCR_STR_INTERN
#define SCR_STR_INTERN 1
#endif
#ifndef SCR_STR_INTERN_BITS
#define SCR_STR_INTERN_BITS 16
#endif
#define SCR_STR_INTERN_SLOTS (1u << SCR_STR_INTERN_BITS)
/* 4, over 16,384 sets for the bench's 20,322 distinct live contents: mean
 * occupancy 1.24 per set, so a Poisson tail puts ~1.2% of sets at four or
 * more and the refusal counter can be read against that. 1 is the
 * direct-mapped control. */
#ifndef SCR_STR_INTERN_WAYS
#define SCR_STR_INTERN_WAYS 4
#endif
#ifndef SCR_STR_INTERN_MINLEN
#define SCR_STR_INTERN_MINLEN 16
#endif
#ifndef SCR_STR_INTERN_MAXLEN
#define SCR_STR_INTERN_MAXLEN 128
#endif

/* NON-OWNING (WEAK) TABLE ENTRIES. Off by default: this is a THIRD ARM in
 * one image, selected at runtime, so the owning table, no table at all and
 * the weak table are an A/B/C over the same bytes rather than a comparison
 * across binaries -- the same discipline SCR_STRING_INTERN_WAYS=1 already
 * follows for the direct-mapped control.
 *
 * WHY. The owning table does `s->rc++` on put, so every interned string is
 * held for the life of its entry: the note above budgets that at "up to
 * SCR_STR_INTERN_SLOTS strings the program has finished with", 3.5 MiB at
 * exit on the bench. MEASURED on zapo-rest 2026-09-25, that hold is
 * 4.12 MiB of settled private working set against a 1.21 MiB A/A floor,
 * with the arms' ranges disjoint -- turning interning OFF entirely made
 * settled memory BETTER, not worse, which is the opposite of what losing
 * dedup predicts. The table is a retention source.
 *
 * A weak entry keeps the dedup and drops the hold: an entry is a borrowed
 * pointer, a string evicts itself on death, and the table can therefore
 * only ever name strings the program still references.
 *
 * WHAT IT TRADES. Dedup between CONCURRENTLY LIVE duplicates survives
 * untouched -- that is the term behind the live-string high-water falling
 * 34.51 -> 4.29 MiB. TEMPORAL reuse does not: content built, dropped and
 * rebuilt later hits in the owning table and misses in this one, so some
 * of the 4.27 million avoided allocations come back. Retention against
 * allocation count is exactly the trade this arm exists to price, and on
 * this machine retention is the objective. THE DEFAULT IS ON since 2026-11-16: same-run CI A/B of weak against owning entries measured the
 * retention at 4.6 MB of REST-history heap and 3-6 MB of peak RSS on redis, sqlite and memory, for +0.3..+0.7% Ir; SCR_STRING_INTERN_WEAK=0
 * restores the owning table, and SCR_STRING_INTERN=0 (no table at all) is NOT a substitute: it loses the dedup between live strings, +47% peak RSS
 * on the memory store and +49% on sqlite. */
#ifndef SCR_STR_INTERN_WEAK
#define SCR_STR_INTERN_WEAK 1
#endif

static ScrStr *scr_str_itab[SCR_STR_INTERN_SLOTS];
/* Non-NULL slots. Only so the drain below can be O(1) when nothing was ever
 * interned: a table-wide scan would otherwise fault in all 512 KiB of BSS
 * in a program that never made a single concat in the band. */
static size_t scr_str_itab_used;

/* The environment read of every on/off knob below lives in ONE cold out-of-line function: the call sites (release, concat, regrow, drain and the
 * accessors, which the compiler inlines) keep a load and a test. With the getenv/strtol sequence repeated at each knob and each inlined copy,
 * flipping the weak knob's DEFAULT changed the code of four functions and grew a hello-world's .text past the size-class tolerance. */
/* 1 once the intern table is in use AND its entries are weak: the death, regrow and in-place-append paths test only this (a plain load), because an
 * entry can exist only after scr_str_intern_on() ran, which publishes the knob here. Those paths never read the environment, so a program that never
 * concatenates in the band links none of the knob's code. */
static int scr_str_weak_live;
static __attribute__((noinline, cold)) int scr_str_env_flag(const char *name, int dflt) {
  const char *env = getenv(name);
  return env != NULL ? (strtol(env, NULL, 10) != 0) : dflt;
}

static int scr_str_intern_on(void) {
  static int cached = -1;
  SCR_CS_ARM();
  if (cached < 0) {
    cached = scr_str_env_flag("SCR_STRING_INTERN", SCR_STR_INTERN != 0);
    if (cached) scr_str_weak_live = scr_str_env_flag("SCR_STRING_INTERN_WEAK", SCR_STR_INTERN_WEAK != 0);
  }
  return cached;
}

/* Ways, clamped to a power of two in [1, 64] that divides the table. An
 * unparseable or out-of-range value falls back to the compiled default
 * rather than to 1: a typo must not silently select the arm this cache
 * exists to avoid. */
static unsigned scr_str_intern_ways(void) {
  static unsigned cached = 0;
  if (cached == 0) {
    unsigned w = (unsigned)SCR_STR_INTERN_WAYS;
    const char *env = getenv("SCR_STRING_INTERN_WAYS");
    if (env != NULL) {
      long v = strtol(env, NULL, 10);
      if (v >= 1 && v <= 64 && (v & (v - 1)) == 0) w = (unsigned)v;
    }
    if (w > SCR_STR_INTERN_SLOTS) w = SCR_STR_INTERN_SLOTS;
    cached = w;
  }
  return cached;
}

/* Admission: 1 = a set gives up only a way the PROGRAM has finished with
 * (rc == 1), 0 = a miss always evicts the least-referenced way. This is a
 * SECOND knob and not folded into ways for one reason: the table that
 * thrashed was direct-mapped AND unconditionally evicting, and those are two
 * changes. With them separate, WAYS=1 ADMIT=0 reproduces that table exactly,
 * in the same image, so the variance this cache was rebuilt to remove can be
 * attributed to one of them rather than to "the rewrite". */
static int scr_str_intern_admit(void) {
  static int cached = -1;
  if (cached < 0) cached = scr_str_env_flag("SCR_STRING_INTERN_ADMIT", 1);
  return cached;
}

/* Weak entries on/off. Cached like every other knob here, so the branch is
 * a load and the shipping default is the non-owning table. */
static int scr_str_intern_weak(void) {
  static int cached = -1;
  if (cached < 0) cached = scr_str_env_flag("SCR_STRING_INTERN_WEAK", SCR_STR_INTERN_WEAK != 0);
  return cached;
}

/* A hash of the CONCATENATION of two spans, without forming it (see scr_str_ihash). */
static inline unsigned long long scr_ih_mix(unsigned long long h, unsigned long long w) {
  h = (h ^ w) * 0x9E3779B97F4A7C15ULL;
  return h ^ (h >> 32);
}
/* A word at a time: the hash is over the CONCATENATED stream x||y cut into 8-byte little-endian words (the last one zero padded), so the two-piece
 * call a concat makes before it has the result and the one-piece call the death and regrow paths make on the stored bytes give the SAME value for
 * every split point (the pairing the table depends on). The byte-at-a-time FNV this replaced cost ~5 Ir per byte, 157 Ir for a 35-byte result, and
 * was 27% of a concat-heavy callgrind micro. */
/* The zero padded little-endian word of r (0 <= r < 8) bytes, from two overlapping loads and no libc call (a variable-length memcpy here became a
 * call to the libc memcpy: +49M Ir on the mysql A/B that ate most of the hash's gain). Equal to memcpy of r bytes into a zeroed word on a little-endian host. */
static inline unsigned long long scr_ih_tail(const char *p, size_t r) {
  if (r >= 4) {
    unsigned lo, hi;
    memcpy(&lo, p, 4);
    memcpy(&hi, p + r - 4, 4);
    return (unsigned long long)lo | ((unsigned long long)hi << (8 * (r - 4)));
  }
  if (r >= 2) {
    unsigned short lo, hi;
    memcpy(&lo, p, 2);
    memcpy(&hi, p + r - 2, 2);
    return (unsigned long long)lo | ((unsigned long long)hi << (8 * (r - 2)));
  }
  return r == 1 ? (unsigned char)p[0] : 0ULL;
}
static unsigned scr_str_ihash(const char *x, size_t nx, const char *y, size_t ny) {
  unsigned long long h = 1469598103934665603ULL;
  size_t i = 0;
  for (; i + 8 <= nx; i += 8) { unsigned long long w; memcpy(&w, x + i, 8); h = scr_ih_mix(h, w); }
  size_t r = nx - i, j = 0;
  if (r != 0) { /* the tail of x joins the head of y in one word */
    size_t take = 8 - r;
    if (take > ny) take = ny;
    unsigned long long w = scr_ih_tail(x + i, r) | (scr_ih_tail(y, take) << (8 * r));
    j = take;
    h = scr_ih_mix(h, w);
  }
  const char *yp = y + j;
  size_t yn = ny - j, k = 0;
  for (; k + 8 <= yn; k += 8) { unsigned long long w; memcpy(&w, yp + k, 8); h = scr_ih_mix(h, w); }
  size_t t = yn - k;
  if (t != 0) h = scr_ih_mix(h, scr_ih_tail(yp + k, t));
  h ^= (unsigned long long)(nx + ny) * 2654435761ULL;
  /* A multiply moves bits upward only, and a second shift-xor here would undo the one of the last word: the value is taken from the top of one
   * more product, which every byte reaches. */
  h *= 0x9E3779B97F4A7C15ULL;
  return (unsigned)(h >> 32) & SCR_STR_HASH_MASK;
}

#ifdef SCR_STRHASH_CHECK
static unsigned long long scr_strhash_uses, scr_strhash_bad, scr_strhash_tags;
/* The distinct map keys, by their 64-bit byte hash, with the cached-hash value each was placed by: how many collide in 28 bits, and how many
 * fall in a taken bucket of a table twice their count, new against old. */
#define SCR_STRHASH_SEEN (1u << 22)
static uint64_t scr_strhash_old[SCR_STRHASH_SEEN];
static uint32_t scr_strhash_new[SCR_STRHASH_SEEN];
static size_t scr_strhash_nkeys;
void scr_strhash_note(const ScrStr *s, uint32_t h) {
  uint64_t old = scr_map_hash_bytes((const unsigned char *)s->data, s->len) | 1u;
  for (size_t i = (size_t)(old >> 1) & (SCR_STRHASH_SEEN - 1u);; i = (i + 1) & (SCR_STRHASH_SEEN - 1u)) {
    if (scr_strhash_old[i] == old) return;
    if (scr_strhash_old[i] == 0) {
      if (scr_strhash_nkeys >= SCR_STRHASH_SEEN / 2) return;
      scr_strhash_old[i] = old;
      scr_strhash_new[i] = h;
      scr_strhash_nkeys++;
      return;
    }
  }
}
static int scr_strhash_cmp(const void *a, const void *b) {
  uint32_t x = *(const uint32_t *)a, y = *(const uint32_t *)b;
  return x < y ? -1 : x > y;
}
static void scr_strhash_collisions(void) {
  size_t n = scr_strhash_nkeys, k = 0, buckets = 2, same = 0, taken_new = 0, taken_old = 0;
  if (n == 0) return;
  while (buckets < 2 * n) buckets *= 2;
  uint32_t *hs = malloc(n * sizeof *hs);
  unsigned char *a = calloc(buckets, 1), *b = calloc(buckets, 1);
  if (!hs || !a || !b) return;
  for (size_t i = 0; i < SCR_STRHASH_SEEN; i++) {
    if (scr_strhash_old[i] == 0) continue;
    hs[k++] = scr_strhash_new[i];
    uint64_t x = (uint64_t)scr_strhash_new[i] * UINT64_C(0x9E3779B97F4A7C15);
    size_t bn = (size_t)(x ^ (x >> 32)) & (buckets - 1), bo = (size_t)(scr_strhash_old[i] & ~(uint64_t)1) & (buckets - 1);
    taken_new += a[bn]; a[bn] = 1;
    taken_old += b[bo]; b[bo] = 1;
  }
  qsort(hs, k, sizeof *hs, scr_strhash_cmp);
  for (size_t i = 1; i < k; i++) same += hs[i] == hs[i - 1];
  fprintf(stderr, "STRKEYS distinct=%zu same28=%zu buckets=%zu taken_new=%zu taken_old=%zu\n", k, same, buckets, taken_new, taken_old);
  free(hs); free(a); free(b);
}
__attribute__((destructor)) static void scr_strhash_report(void) {
  scr_strhash_collisions();
  fprintf(stderr, "STRHASH tags=%llu cached_uses=%llu mismatches=%llu\n", scr_strhash_tags, scr_strhash_uses, scr_strhash_bad);
}
#endif

/* The cached hash of a hashed string. */
static inline uint32_t scr_str_cached_hash(const ScrStr *s) {
  uint32_t h = s->cap & SCR_STR_HASH_MASK;
#ifdef SCR_STRHASH_CHECK
  uint32_t fresh = scr_str_ihash(s->data, s->len, NULL, 0);
  scr_strhash_uses++;
  if (fresh != h) {
    scr_strhash_bad++;
    return fresh;
  }
#endif
  return h;
}

/* Keep `h` in s->cap when the string is a plain heap string and its block is at most three classes wider than one sized for len. */
static inline void scr_str_tag(ScrStr *s, uint32_t h) {
  if (s->rc == SCR_STR_IMMORTAL || s->cap >= SCR_STR_HASH_BASE) return;
  size_t extra = (scr_pool_bytes(sizeof(ScrStr) + (size_t)s->cap + 1) - scr_pool_bytes(sizeof(ScrStr) + (size_t)s->len + 1)) / SCR_POOL_GRAIN;
  if (extra > 3) return;
#ifdef SCR_STRHASH_CHECK
#ifdef SCR_STRHASH_PLANT
  if (scr_strhash_tags == 0) h ^= 1u;
#endif
  scr_strhash_tags++;
#endif
  s->cap = SCR_STR_HASH_BASE | ((uint32_t)extra << 28) | h;
}

/* Give a hashed string a capacity of the class its block was taken in. */
static inline void scr_str_untag(ScrStr *s) {
  size_t extra = (s->cap >> 28) & 3u;
  s->cap = (uint32_t)(scr_pool_bytes(sizeof(ScrStr) + (size_t)s->len + 1) + extra * SCR_POOL_GRAIN - sizeof(ScrStr) - 1);
}

uint32_t scr_str_hash(ScrStr *s) {
  if (scr_str_hashed(s)) return scr_str_cached_hash(s);
  uint32_t h = scr_str_ihash(s->data, s->len, NULL, 0);
  if (!scr_str_halved(s)) scr_str_tag(s, h);
  return h;
}

/* A RETAINED string with these bytes if the cache holds one, else NULL.
 * *slot is always written with the SET BASE: a miss still names where a put
 * would look, so the caller hashes once. */
static ScrStr *scr_str_intern_get(const char *x, size_t nx, const char *y,
                                  size_t ny, unsigned *slot) {
  unsigned w = scr_str_intern_ways();
  unsigned h = scr_str_ihash(x, nx, y, ny);
  unsigned base = h & (SCR_STR_INTERN_SLOTS - 1u) & ~(w - 1u);
  unsigned i;
  *slot = h;
  for (i = 0; i < w; i++) {
    ScrStr *e = scr_str_itab[base + i];
    if (e == NULL) continue;
    if ((size_t)e->len != nx + ny) continue;
    /* rc is 32 bits and UINT32_MAX is the immortal marker. Half of it is
     * more references than any real program holds (the bench's measured
     * maximum is 1,001), and stopping there means the counter can never
     * reach the marker by sharing. */
    if (e->rc > (SCR_STR_IMMORTAL >> 1)) continue;
    if (nx != 0 && memcmp(e->data, x, nx) != 0) continue;
    if (ny != 0 && memcmp(e->data + nx, y, ny) != 0) continue;
    e->rc++;
    SCR_CS_BUMP(sihit);
    return e;
  }
  SCR_CS_BUMP(simiss);
  return NULL;
}

/* Offer s to the set at `base`. Takes an empty way; failing that, evicts the
 * least-referenced way, but ONLY when that way is table-only (rc == 1). A
 * set every one of whose ways the program still holds keeps them all and s
 * is simply not cached -- see the admission note above. */
static void scr_str_intern_put(unsigned h, ScrStr *s) {
  unsigned w = scr_str_intern_ways();
  unsigned base = h & (SCR_STR_INTERN_SLOTS - 1u) & ~(w - 1u);
  unsigned i, victim = base;
  scr_str_tag(s, h);
  int weak = scr_str_intern_weak();
  uint32_t best = UINT32_MAX;
  for (i = 0; i < w; i++) {
    ScrStr *e = scr_str_itab[base + i];
    if (e == NULL) {
      if (!weak) s->rc++; /* the table's OWN reference; see the note on rc >= 1 above */
      scr_str_itab[base + i] = s;
      scr_str_itab_used++;
      SCR_CS_BUMP(siput);
      return;
    }
    if (e->rc < best) { best = e->rc; victim = base + i; }
  }
  /* THE ADMISSION RULE IS AN OWNING-TABLE RULE. Its job is to refuse an
   * eviction that would FREE a string the program is still using -- with
   * owning entries the victim's release can be the last one. A weak entry
   * owns nothing, so eviction drops a borrowed pointer and cannot change
   * any lifetime; refusing would only keep a colder entry. So under weak
   * the least-referenced way is always taken, and `best` means program
   * references rather than program-plus-table. The knob keeps its exact
   * historical behaviour on the owning path, which is where the documented
   * WAYS=1 ADMIT=0 positive control lives. */
  if (!weak && best != 1 && scr_str_intern_admit()) {
    /* every way is still referenced by the program */
    SCR_CS_BUMP(sirefuse);
    return;
  }
  {
    ScrStr *e = scr_str_itab[victim];
    if (!weak) s->rc++;
    scr_str_itab[victim] = s;
    SCR_CS_BUMP(siput);
    SCR_CS_BUMP(sievict);
    if (!weak) scr_str_release(e);
  }
}

/* Remove `s` from the table if it is there. O(ways) after one FNV over the
 * bytes, and the hash is the SAME function the put used: scr_str_ihash
 * folds the two spans and then mixes the total length, so hashing the
 * finished bytes as a single span lands in the set the concatenated halves
 * landed in. That equality is what makes an O(1) eviction possible without
 * a slot field in ScrStr, whose layout is pinned by runtime-layout.test.ts.
 *
 * The band test comes first because it is two compares and skips every
 * string that could not be in the table at all, and `itab_used` skips the
 * whole thing for a program that never interned. */
static void scr_str_intern_forget(ScrStr *s) {
  size_t n;
  unsigned w, base, i;
  if (scr_str_itab_used == 0) return;
  n = (size_t)s->len;
  if (n < SCR_STR_INTERN_MINLEN || n > SCR_STR_INTERN_MAXLEN) return;
  w = scr_str_intern_ways();
  base = (scr_str_hashed(s) ? scr_str_cached_hash(s) : scr_str_ihash(s->data, n, NULL, 0)) & (SCR_STR_INTERN_SLOTS - 1u) & ~(w - 1u);
  for (i = 0; i < w; i++) {
    if (scr_str_itab[base + i] == s) {
      scr_str_itab[base + i] = NULL;
      scr_str_itab_used--;
      return;
    }
  }
}

/* Before an append in place: the capacity comes back and the hash goes, with the table entry that was filed under it. */
static inline void scr_str_unhash(ScrStr *s) {
  if (scr_str_weak_live) scr_str_intern_forget(s);
  scr_str_untag(s);
}


/* Drop every reference the table holds. A cache reference is not a program
 * reference: dropping the whole table can change WHEN a string is freed and
 * can never change any value, because an entry is byte-equal to whatever the
 * next miss will build. This is what makes scr_str_live_count mean the same
 * thing it meant before interning existed. */
void scr_str_intern_drain(void) {
  size_t i;
  int weak = scr_str_intern_weak();
  if (scr_str_itab_used == 0) return;
  for (i = 0; i < SCR_STR_INTERN_SLOTS; i++) {
    ScrStr *e = scr_str_itab[i];
    if (e == NULL) continue;
    scr_str_itab[i] = NULL;
    /* A weak entry is a borrowed pointer: releasing it here would drop a
     * reference the table never took, and the audit lane -- which is where
     * this function matters -- would report the deficit as a leak in the
     * PROGRAM. Under weak the drain is already a no-op for counting, since
     * the table holds nothing; the slots are cleared anyway so the function
     * means the same thing on both paths. */
    if (!weak) scr_str_release(e);
  }
  scr_str_itab_used = 0;
}

/* 512, MEASURED, not chosen. On the real zapo messaging bench, memory store,
 * six runs per arm pooled over both halves of a palindrome arm order (so the
 * per-arm mean position, and with it the 11.1% cycle drift across a rep, is
 * identical for every arm):
 *
 *     arena off, growth 0   191.93 MiB peak working set   (this is main)
 *     arena on,  growth 0   183.21   -8.71
 *     arena on,  growth 512 178.07  -13.85
 *
 * with an A/A floor of 0.43% on peak RSS taken from the SAME session, and
 * six-phase cycles at 0.9478 against a cycle floor of 11.1% -- i.e. no cycle
 * claim in either direction.
 *
 * WHY THE THRESHOLD IS SAFE, as a bound rather than as a benchmark. Above
 * 512 bytes nothing changes at all: both geometric arms still apply, so an
 * accumulator is amortized exactly as it is today. Below 512 a result falls
 * to the SCR_STR_CHAIN_SLACK arm and grows by a constant instead, so a
 * string built from empty pays at most 512/SCR_STR_CHAIN_SLACK = 64 extra
 * reallocations and 512^2/(2*8) = 16 KiB of extra copying on its way to the
 * threshold, once, and nothing after it. That is the whole worst case.
 *
 * WHAT IT BUYS, from the census rather than from the delta: 93.70% of the
 * live heap strings at the bench's high-water mark carry capacity 50 for a
 * payload of about 28 bytes, and every one of those 22 slack bytes comes
 * from the `a->rc == 1` arm below firing on a 28-byte result. The arm was
 * measured on CHURN and had never been priced against RETENTION. */
#ifndef SCR_STR_GROWTH_MIN
#define SCR_STR_GROWTH_MIN 512
#endif

/* The minimum RESULT LENGTH at which the geometric arms apply. 0 = always,
 * which is the shipped behaviour. A threshold is the interesting shape and a
 * boolean is not: the arms exist to amortize APPEND LOOPS, and an append
 * loop is large by the time it matters, while the population this costs is
 * 28 bytes long. Gating on length keeps the amortization where it pays and
 * removes the slack where it is only retained.
 *
 * SCR_STRING_GROWTH=0 is kept as the spelling for "never", because the first
 * measurement in this block used it and the two arms have to stay
 * comparable. SCR_STRING_SLACK overrides SCR_STR_CHAIN_SLACK the same way,
 * so ONE image can hold every point on the curve. */
static size_t scr_str_growth_min(void) {
  static int done = 0;
  static size_t cached = 0;
  if (!done) {
    const char *env = getenv("SCR_STRING_GROWTH_MIN");
    const char *off = getenv("SCR_STRING_GROWTH");
    done = 1;
    cached = (size_t)SCR_STR_GROWTH_MIN;
    if (env != NULL) cached = (size_t)strtoull(env, NULL, 10);
    else if (off != NULL && strtol(off, NULL, 10) == 0) cached = (size_t)-1;
  }
  return cached;
}

static size_t scr_str_slack(void) {
  static int done = 0;
  static size_t cached = 0;
  if (!done) {
    const char *env = getenv("SCR_STRING_SLACK");
    done = 1;
    cached = env != NULL ? (size_t)strtoull(env, NULL, 10)
                         : (size_t)SCR_STR_CHAIN_SLACK;
  }
  return cached;
}

/* ── the string block arena ───────────────────────────────────────────
 * The pool above recycles blocks; it does not change where a block COMES
 * FROM, and on the real messaging bench that is where the bytes are.
 * Residency-profiled there, this file's malloc is the #1 live-heap site,
 * and ScrStr's header is already 12 bytes — the header is not what is
 * left. THE COUNT OF CRT BLOCKS IS: every malloc'd block carries the
 * allocator's own per-block cost, which on this target is an 8-byte header
 * rounded to a 16-byte grain, i.e. 8 or 16 bytes on top of a request that
 * is already a multiple of SCR_POOL_GRAIN. Twelve bytes on average, on a
 * population whose mean physical block is under 60. That term is in no
 * header this file controls.
 *
 * So the pool miss carves out of 64 KiB chunks instead. This is
 * scr_cycle.c's arena, ported, and it can be simpler in exactly one way
 * that matters:
 *
 *   PROVENANCE NEEDS NO BIT, because it is a FUNCTION OF `cap`. The arena
 *   serves exactly the class range the pool serves — scr_pool_bytes(want)
 *   in [SCR_POOL_GRAIN, SCR_POOL_MAX] — and every block in that range
 *   comes from here. `cap` is the field the size was computed from at
 *   birth and the field scr_str_release recomputes the class from at
 *   death, so the two cannot disagree: the same predicate that decides
 *   "the pool may hold this" decides "this must never reach free()".
 *   scr_cycle.c had to spend ScrCycHdr::pad on the question because a
 *   cycle block's size is not recoverable from any field the object
 *   itself carries; a string's is.
 *
 *   The one place the invariant could be broken is scr_str_regrow, which
 *   is a realloc. It is redirected to copy-and-give for a carved block —
 *   see the comment there.
 *
 * NO ARENA HEADER, and BLOCKS NEVER MIGRATE between classes: the free list
 * is indexed by the same class the pool's is, so a block handed back is
 * handed out at exactly its own width. The carve stride is the physical
 * size itself, already a multiple of SCR_POOL_GRAIN (8) — enough for the
 * free-list link that lives in the block's first word and for ScrStr's own
 * 4-byte fields. The arena does not return chunks; the < 256 B tail of a
 * chunk that cannot fit the next stride is abandoned (0.4% at worst).
 *
 * OFF UNDER SCR_RC_AUDIT for exactly the reason the pool is: that lane
 * exists to prove every logical free is a real free, and ASan can only see
 * that if the free reaches the CRT.
 *
 * SCR_STRING_ARENA=0 restores the malloc. It is an env knob, not a build
 * flag, so both arms are the same binary — and it is read once and cached,
 * so it cannot change between a block's birth and its death. */
#ifndef SCR_STR_ARENA
#define SCR_STR_ARENA 1
#endif
#ifndef SCR_STR_ARENA_CHUNK
#define SCR_STR_ARENA_CHUNK ((size_t)64 << 10)
#endif

/* Compiled out entirely in the audit lane, exactly like scr_str_spare below
 * and for the same reason, so that lane carries no instruction of it. */
#ifndef SCR_RC_AUDIT

/* ---- per-chunk accounting, so a chunk can learn that it emptied ---------
 *
 * The arena could not free a chunk even in principle: scr_str_ar_take called
 * malloc and stored the pointer only in scr_str_ar_cur/_lim, both overwritten
 * by the next chunk, so the address malloc returned did not survive anywhere
 * in the process. tests/perf/cycstat has carried charged/freed/foreign
 * counters for this since a391411df, declared deliberately before any
 * implementation existed; this is the implementation they were shaped for.
 *
 * THE CHUNK IS DERIVED FROM THE BLOCK BY A SEARCH. The sentence that stood
 * here said the opposite -- it claimed a MASK over 64 KiB-aligned chunks and
 * named that as the whole reason the chunks were aligned -- and the code
 * never did it: scr_str_ar_chunk_of has been a binary search over a sorted
 * registry since it was written, for the reason its own note gives. The
 * alignment was therefore paying for a mechanism that does not exist, and
 * the chunks are plain malloc as of this change; see scr_str_chunk_alloc.
 * The search costs ~7 compares and it runs once per FREE BLOCK AT THE DRAIN,
 * not once per string -- the note on scr_str_ar_take is why neither the
 * allocation nor the release path carries a lookup at all. The header lives
 * at the chunk base, so the carve region starts after it and no block can
 * ever alias the header.
 *
 * FOREIGN BLOCKS ARE REAL AND MUST NOT BE CHARGED. scr_str_ar_give is also
 * the sink for blocks the malloc fallback produced, which were never carved
 * from any chunk; a393's note names this as one of the two hazards, because a
 * 'live' count decremented for one of them would free a chunk that is still
 * handing blocks out. THE INDEX IS WHAT SEPARATES THEM: scr_str_ar_chunk_of
 * answers NULL for any address no chunk of ours covers, and the misses are
 * counted (sarchunkforeign) rather than silently dropped. The magic below is
 * NOT that test and never was. It is written at birth, cleared at death and
 * READ NOWHERE IN THE TREE -- which is why nothing observed the alignment it
 * was designed to validate going away. It is kept as a dead-chunk marker for
 * a debugger and for the census reader sketched in
 * tests/perf/heapcensus/OWNER-131079.md; if that stops being worth a word,
 * delete the field rather than invent a reader for it. */
#define SCR_STR_CHUNK_MAGIC 0x5343525f53545243ull /* "SCR_STRC" */

typedef struct ScrStrChunk {
  unsigned long long magic;
  struct ScrStrChunk *next;
  struct ScrStrChunk **prevp;
  unsigned long freeseen; /* scratch: blocks of this chunk found on the free
                           * lists during one drain. Equal to carved means
                           * every block it ever handed out is back. */
  unsigned long carved;   /* blocks ever carved from it */
} ScrStrChunk;

/* WHAT CARRIES BLOCK ALIGNMENT NOW THAT THE CHUNK IS NOT ALIGNED, and why
 * only one half of it is assertable.
 *
 * Blocks are handed out at k + sizeof(ScrStrChunk) + n*r with r a multiple of
 * SCR_POOL_GRAIN, so a block's alignment is the header's, and the header's is
 * malloc's. Both halves hold by LANGUAGE rule rather than by local care:
 * malloc must return storage aligned for every fundamental type, which is
 * >= 8 on every target this builds for; and sizeof(ScrStrChunk) is a multiple
 * of 8 because the struct holds list pointers, which force _Alignof 8, which
 * forces the size to a whole number of them. Neither is a fact about this
 * heap that could quietly change.
 *
 * SO THE OBVIOUS ASSERTION IS NOT WRITTEN HERE, DELIBERATELY. A
 * _Static_assert on sizeof(ScrStrChunk) % SCR_POOL_GRAIN was tried and it is
 * GREEN BY CONSTRUCTION: adding a trailing char to this struct takes it from
 * 32 bytes to 40 and the assertion does not fire, because the padding the
 * pointers already demand absorbs the skew. It can only fire for a struct
 * with no 8-byte-aligned member at all, which this one cannot become while
 * the sweep walks h->next and h->prevp. An assertion that cannot fail under
 * any edit a reader could make is not a guard; it is a comment that looks
 * like one, and it would be believed. The next one IS a guard.
 *
 * SCR_STR_ARENA_CHUNK is #ifndef-guarded, so a -D can set it to anything, and
 * a chunk limit that is not a whole number of grains would leave the last
 * carve of every chunk straddling the limit. That one is reachable and it is
 * checked: -DSCR_STR_ARENA_CHUNK=65535 fails this build. */
_Static_assert(SCR_STR_ARENA_CHUNK % SCR_POOL_GRAIN == 0,
               "the chunk limit must be a whole number of carve grains");

/* One list per SCR_POOL_GRAIN class. Index r / SCR_POOL_GRAIN, 1..CLASSES. */
static void *scr_str_ar_free[SCR_POOL_CLASSES + 1];
static unsigned char *scr_str_ar_cur;
static unsigned char *scr_str_ar_lim;
static ScrStrChunk *scr_str_ar_chunks;  /* every live chunk, for the sweep */
static ScrStrChunk *scr_str_ar_curchunk; /* the one scr_str_ar_cur carves from */

/* The block's chunk, or NULL when it belongs to none.
 *
 * A MASK WOULD HAVE TO DEREFERENCE WHAT IT FINDS, and that is why this is a
 * search. Rounding an arbitrary pointer down to 64 KiB and reading a magic
 * there is only safe if the result is mapped, and the blocks that reach here
 * include malloc-fallback blocks this arena never owned: nothing says the
 * address below one of those is readable. "Safe in practice on this heap" is
 * not good enough for a path whose failure mode is a wild read. The index
 * holds only addresses this file allocated, so a miss costs a comparison and
 * never a fault.
 *
 * The cost is paid where it does not matter: see the note on the drain, which
 * is the only caller. */
static ScrStrChunk **scr_str_ar_index; /* sorted ascending by address */
static size_t scr_str_ar_nindex, scr_str_ar_capindex;

static ScrStrChunk *scr_str_ar_chunk_of(const void *b) {
  size_t lo = 0, hi = scr_str_ar_nindex;
  const unsigned char *p = (const unsigned char *)b;
  while (lo < hi) {
    size_t mid = lo + (hi - lo) / 2u;
    const unsigned char *base = (const unsigned char *)(const void *)scr_str_ar_index[mid];
    if (p < base) { hi = mid; continue; }
    if (p >= base + SCR_STR_ARENA_CHUNK) { lo = mid + 1u; continue; }
    /* Inside a chunk this file allocated. The header zone is not a block. */
    if (p < base + sizeof(ScrStrChunk)) return NULL;
    return scr_str_ar_index[mid];
  }
  return NULL;
}

static int scr_str_ar_index_add(ScrStrChunk *h) {
  size_t i;
  if (scr_str_ar_nindex == scr_str_ar_capindex) {
    size_t cap = scr_str_ar_capindex ? scr_str_ar_capindex * 2u : 32u;
    ScrStrChunk **n = (ScrStrChunk **)realloc(scr_str_ar_index, cap * sizeof *n);
    if (n == NULL) return 0;
    scr_str_ar_index = n;
    scr_str_ar_capindex = cap;
  }
  for (i = scr_str_ar_nindex; i > 0 && scr_str_ar_index[i - 1u] > h; i--) {
    scr_str_ar_index[i] = scr_str_ar_index[i - 1u];
  }
  scr_str_ar_index[i] = h;
  scr_str_ar_nindex++;
  return 1;
}

static void scr_str_ar_index_del(ScrStrChunk *h) {
  size_t i;
  for (i = 0; i < scr_str_ar_nindex; i++) {
    if (scr_str_ar_index[i] != h) continue;
    for (; i + 1u < scr_str_ar_nindex; i++) scr_str_ar_index[i] = scr_str_ar_index[i + 1u];
    scr_str_ar_nindex--;
    return;
  }
}

/* PLAIN malloc, AND THE ALIGNMENT IT NO LONGER ASKS FOR IS THE POINT.
 *
 * These chunks were 64 KiB-ALIGNED, on both arms, for the masking design the
 * accounting note above used to claim. That design was replaced before it
 * ever ran and the alignment was left behind: scr_str_ar_chunk_of searches,
 * and h->magic -- the other half of it -- is written and cleared and read
 * nowhere. Nothing consumed the property.
 *
 * IT WAS NOT FREE. _aligned_malloc(s, a) forwards to malloc of
 * s + (a - 1) + sizeof(void *), so a 64 KiB chunk cost a 65,543-byte
 * request. Forty-six live chunks were 6,030,160 B of CRT heap with HALF of
 * it padding that held nothing; tests/perf/heapcensus/OWNER-131079.md
 * decomposes that row to the byte. Dropping the alignment releases
 * 3,014,768 B, 15.94% of that arm's busy heap, for a property no reader had.
 *
 * ONE ARM, NOT TWO, and that is a safety property and not tidiness. An
 * aligned block must be released by its own partner -- _aligned_free
 * recovers the original pointer from ((void **) p)[-1] -- so the old shape
 * could be made wrong by editing either branch alone, and a chunk returned
 * through the wrong one frees a wild pointer. With no branch there is
 * nothing left to keep in step. The POSIX arm went with it: posix_memalign
 * wasted little, but leaving it would have left this file still asserting an
 * alignment the Windows arm had stopped providing, and a half-held invariant
 * is how a dead design gets rebuilt.
 *
 * WHAT THE CARVE NEEDS IS EIGHT, NOT 65,536, and it is the C standard that
 * holds it -- malloc's alignment guarantee and the alignment this struct's
 * own list pointers force. The note beside ScrStrChunk gives both halves and
 * says why neither can usefully be asserted. */
static void *scr_str_chunk_alloc(void) { return malloc(SCR_STR_ARENA_CHUNK); }

static void scr_str_chunk_free(void *p) { free(p); }


static int scr_str_arena_on(void) {
  static int cached = -1;
  /* Armed HERE and not at the carve: this is called on every pool miss in
   * the class range whatever the knob answers, so an arm with the arena OFF
   * still writes a report -- and that report says STRING ARENA NEVER CARVED
   * rather than saying nothing at all. An instrument that is silent in the
   * arm it is supposed to refute is not an instrument. */
  SCR_CS_ARM();
  if (cached < 0) {
    const char *env = getenv("SCR_STRING_ARENA");
    cached = env != NULL ? (strtol(env, NULL, 10) != 0) : (SCR_STR_ARENA != 0);
  }
  return cached;
}

/* NULL when the chunk could not be had; the caller falls back to malloc, so
 * a failure here is a slower program and not a broken one. A block that
 * came from that fallback still reaches scr_str_ar_give at death — it is
 * never handed to free(), which is safe (it is reused from the free list
 * forever) and is the only shape in which the cap predicate can be wrong
 * about where a block came from. */
int scr_str_idle_drain(int *drained_out);

/* THE IDLENESS TEST, and it is a counter rather than a clock on purpose.
 *
 * The seam this drain hangs off is reached on every loop turn with no
 * runnable work, which between two requests of a busy server is every turn.
 * Draining there under load would pour the pool back into the arena and throw
 * away a 98.5% hit rate for nothing -- the same confusion of "the loop is
 * between jobs" with "the process is idle" that the SQLite tenant had to be
 * corrected for.
 *
 * A timestamp would mean calling scr_now_ms() from scr_str_ar_take, which
 * runs millions of times per session; that is a clock read on the hottest
 * allocation path in the runtime. A monotonic op counter costs one increment
 * of a static, and comparing it across a window answers a STRONGER question
 * than a timestamp does: not "was the last use recent" but "was there any
 * string allocation at all in the whole window". */
static unsigned long long scr_str_ar_ops;

static void *scr_str_ar_take(size_t r) {
  size_t c = r / SCR_POOL_GRAIN;
  scr_str_ar_ops++;
  void *b = scr_str_ar_free[c];
  SCR_CS_ARM();
  if (b != NULL) {
    /* NOTHING IS CHARGED HERE, deliberately. An earlier shape incremented a
     * per-chunk live count on every take and decremented on every give, which
     * put a chunk lookup on the allocation path -- and after a drain the pool
     * is empty, so EVERY allocation would have paid it. Emptiness is instead
     * derived once, at the drain, by counting how many of a chunk's carved
     * blocks are sitting on the free lists. Same answer, and the search moves
     * from the hot path to the idle one. */
    __builtin_memcpy(&scr_str_ar_free[c], b, sizeof(void *));
    SCR_CS_BUMP(sarhit);
    return b;
  }
  if ((size_t)(scr_str_ar_lim - scr_str_ar_cur) < r) {
    unsigned char *k = (unsigned char *)scr_str_chunk_alloc();
    ScrStrChunk *h;
    if (k == NULL) return NULL;
    h = (ScrStrChunk *)(void *)k;
    h->magic = SCR_STR_CHUNK_MAGIC;
    h->freeseen = 0;
    h->carved = 0;
    if (!scr_str_ar_index_add(h)) { scr_str_chunk_free(k); return NULL; }
    h->next = scr_str_ar_chunks;
    h->prevp = &scr_str_ar_chunks;
    if (h->next != NULL) h->next->prevp = &h->next;
    scr_str_ar_chunks = h;
    scr_str_ar_curchunk = h;
    /* NO HOOK IS INSTALLED HERE, and the reason is a link fact rather than a
     * runtime one. The first shape registered scr_str_idle_drain through
     * scr_loop_set_str_idle_drain, on the premise that "scr_async.c is always
     * linked". That is true of a whole program and FALSE of a library: the
     * per-library fragment archives this TU without scr_async.c, so every
     * library build failed at link with `undefined symbol:
     * scr_loop_set_str_idle_drain` — 60 tests across four shards, all one
     * cause. The dependency now runs the other way, which costs nothing
     * because scr_async.c already calls scr_str_new, scr_str_retain and
     * scr_str_release and so already cannot link without this unit.
     *
     * The property the hook was protecting is kept by the knob, not by the
     * pointer: scr_str_idle_drain_tick returns on `win == 0` BEFORE it would
     * call, so a default binary still pays exactly one integer compare per
     * seam whether or not a chunk was ever carved. */
    scr_str_ar_cur = k + sizeof(ScrStrChunk);
    scr_str_ar_lim = k + SCR_STR_ARENA_CHUNK;
    SCR_CS_BUMP(sarchunk);
  }
  b = scr_str_ar_cur;
  scr_str_ar_cur += r;
  if (scr_str_ar_curchunk != NULL) scr_str_ar_curchunk->carved++;
  SCR_CS_BUMP(sarcarve);
  return b;
}

static void scr_str_ar_give(void *b, size_t r) {
  size_t c = r / SCR_POOL_GRAIN;
  /* No lookup here either: a give is just a push, and which chunk the block
   * belongs to is answered at the drain where the search is free. */
  __builtin_memcpy(b, &scr_str_ar_free[c], sizeof(void *));
  scr_str_ar_free[c] = b;
  SCR_CS_BUMP(sargive);
}

/* ---- the idle drain -----------------------------------------------------
 *
 * Per-chunk accounting alone frees nothing, because nothing ever reaches the
 * arena to be charged: scr_str_release offers every dead block to
 * scr_str_blocks first and the pool always accepts, so scr_str_ar_give was
 * measured at ZERO gives across a full history sync. The pool is not holding
 * much -- its byte high-water is 614,880 B, 3.67% of its bound -- but it is
 * holding the ROUTE. Blocks cycle pool-to-pool forever and no chunk can learn
 * that it emptied.
 *
 * So at the idle seam the pool is poured back into the arena. That is what
 * turns "this block is dead" into "this chunk is dead", and it is the only
 * step that was missing: a391411df built the counters, the accounting above
 * builds the charge, and this builds the arrival.
 *
 * THE SWEEP IS NOT OPTIONAL AND IT IS WHY THE FREE LISTS ARE PURGED FIRST. A
 * chunk at live==0 still has all of its blocks sitting on the per-class free
 * lists, which are GLOBAL rather than chunk-local -- the one structural
 * difference from the cycle arena, whose list lives inside the chunk and dies
 * with it. Freeing the chunk without unlinking them would leave the lists
 * pointing into returned memory, which is a use-after-free that would surface
 * as a corrupted string much later. One pass over the lists before any free.
 *
 * Answers chunks freed; writes blocks moved out of the pool. */
int scr_str_idle_drain(int *drained_out) {
  static unsigned long long seen = 0;
  int freed = 0, drained = 0;
  size_t c;
  ScrStrChunk *h, *nx;
  if (scr_str_ar_ops != seen) {
    /* Allocation happened inside this window: not idle, and a drain here
     * would cost the pool's hit rate to recover nothing yet. -1 so the stat
     * can tell this apart from "ran and freed nothing", which is the
     * distinction that made the other tenants' zeros readable. */
    seen = scr_str_ar_ops;
    return -1;
  }
  for (c = 0; c < (size_t)SCR_POOL_CLASSES; c++) {
    size_t r = (c + 1u) * SCR_POOL_GRAIN;
    void *b = scr_str_blocks.head[c];
    while (b != NULL) {
      void *next;
      __builtin_memcpy(&next, b, sizeof next);
      scr_str_blocks.head[c] = next;
#if SCR_POOL_BUDGET
      scr_str_blocks.bytes -= r;
#else
      scr_str_blocks.n[c]--;
#endif
      scr_str_ar_give(b, r);
      drained++;
      b = next;
    }
  }
  /* TALLY: how many of each chunk's carved blocks are on the free lists.
   * This is where the chunk lookup happens, once per free block, at idle --
   * the reason neither the allocation nor the release path carries one. A
   * block the search does not place belongs to no chunk of ours: the
   * malloc-fallback case a391411df named, counted and left alone. */
  for (h = scr_str_ar_chunks; h != NULL; h = h->next) h->freeseen = 0;
  {
    /* HIGH-WATER, NOT A RUNNING TOTAL, and the difference is the whole
     * usefulness of these two. The tally re-walks the same free lists every
     * window, so incrementing per block would count one block once per window
     * and the figure would grow with uptime rather than with anything real --
     * a number nobody could compare against 'taken'. The peak of one window's
     * attribution is a magnitude that means something, and it is still
     * non-zero exactly when the accounting ran, which is the three-way
     * diagnosis a391411df defined these for. */
    unsigned long long tallied = 0, foreign = 0;
    for (c = 0; c <= (size_t)SCR_POOL_CLASSES; c++) {
      void *b = scr_str_ar_free[c];
      while (b != NULL) {
        ScrStrChunk *o = scr_str_ar_chunk_of(b);
        void *next;
        if (o != NULL) { o->freeseen++; tallied++; }
        else foreign++;
        __builtin_memcpy(&next, b, sizeof next);
        b = next;
      }
    }
    SCR_CS_MAX(sarchunkgive, tallied);
    SCR_CS_MAX(sarchunkforeign, foreign);
  }
  /* purge, THEN free -- see the note above */
  for (c = 0; c <= (size_t)SCR_POOL_CLASSES; c++) {
    void **link = &scr_str_ar_free[c];
    while (*link != NULL) {
      void *b = *link, *next;
      ScrStrChunk *o = scr_str_ar_chunk_of(b);
      __builtin_memcpy(&next, b, sizeof next);
      if (o != NULL && o->freeseen == o->carved) *link = next; /* chunk is going */
      else link = (void **)b;                                  /* keep: link is its first word */
    }
  }
  for (h = scr_str_ar_chunks; h != NULL; h = nx) {
    nx = h->next;
    if (h->freeseen != h->carved) continue;
    if (h == scr_str_ar_curchunk) {
      /* cur/lim point into it; a NULL pair reads as "no room" and the next
       * carve takes a fresh chunk. */
      scr_str_ar_cur = NULL;
      scr_str_ar_lim = NULL;
      scr_str_ar_curchunk = NULL;
    }
    *h->prevp = h->next;
    if (h->next != NULL) h->next->prevp = h->prevp;
    scr_str_ar_index_del(h);
    h->magic = 0;
    scr_str_chunk_free(h);
    freed++;
    SCR_CS_BUMP(sarchunkfree);
  }
  if (drained_out != NULL) *drained_out = drained;
  return freed;
}

#endif /* !SCR_RC_AUDIT */

#ifdef SCR_RC_AUDIT
/* THE SYMBOL MUST EXIST IN BOTH ARMS, and this stub is the whole reason the
 * audit lane gets one. scr_async.c calls scr_str_idle_drain unconditionally,
 * and it is linked beside this unit in every arm -- it already calls
 * scr_str_new/_retain/_release, so it can never be linked without us. But the
 * arena above is compiled out under SCR_RC_AUDIT, and the definition went with
 * it, so the audit flavor linked scr_async.o against nothing:
 *
 *     lld-link: error: undefined symbol: scr_str_idle_drain
 *     >>> referenced by scr_async.c:2693 (scr_str_idle_drain_tick)
 *
 * which is the mirror of the failure that moved this edge here in the first
 * place. An edge is only satisfiable if the providing unit provides it in
 * EVERY configuration it compiles in; a guard on one arm is a hole.
 *
 * -1 is the established "declined, nothing moved" answer, so the stat line in
 * this lane reads the same shape as a window that saw an allocation. */
int scr_str_idle_drain(int *drained_out) {
  if (drained_out != NULL) *drained_out = 0;
  return -1;
}
#endif /* SCR_RC_AUDIT */

static ScrStr *scr_str_alloc(size_t len, size_t cap) {
  if (__builtin_expect(cap - SCR_STR_HALF_BASE < SCR_STR_HALF_SPAN, 0)) cap = (size_t)SCR_STR_HALF_BASE + SCR_STR_HALF_SPAN; /* the mark range */
  /* The one fence every heap string passes through. len <= cap at every call
   * site, but checking both costs one predictable branch and makes the
   * invariant a property of this function rather than of its callers. */
  scr_str_size_check(len);
  scr_str_size_check(cap);
  scr_cyc_ext_alloc += cap & ~(size_t)4095; /* large strings only: the collector's growth test (scr_cycle.c) */
  size_t want = sizeof(ScrStr) + cap + 1;
  ScrStr *s = scr_pool_take(&scr_str_blocks, want);
  /* scr_pool_bytes, not want: a recycled block is a whole class wide and
   * the class is what give() will put it back into. */
  if (!s) {
    size_t r = scr_pool_bytes(want);
#ifndef SCR_RC_AUDIT
    if (r <= SCR_POOL_MAX && r != 0 && scr_str_arena_on()) {
      s = (ScrStr *)scr_str_ar_take(r);
      if (!s) SCR_CS_BUMP(sarmalloc);
    }
#endif
    if (!s) s = malloc(r);
  }
  if (!s) scr_oom();
  s->rc = 1;
  s->len = (uint32_t)len;
  s->cap = (uint32_t)cap;
#ifdef SCR_RC_AUDIT
  scr_live_strings++;
#endif
#ifdef SCR_STRCEN_ON
  scr_strcen_born(s, (long long)len, (long long)cap);
#endif
  return s;
}

#ifdef SCR_STRCEN_ON
#include "scr_str_census_walk.h"
#endif

static ScrStr *scr_str_ascii1_of(unsigned char c);
ScrStr *scr_str_new(const char *bytes, size_t len) {
  /* One ASCII byte is the shared immortal string (see scr_ascii1): 7,930 one-byte strings held 253 KB in the REST bench, each a 32-byte block for one byte,
   * and a string of rc == IMMORTAL is never mutated, grown or freed. */
  if (len == 1 && (unsigned char)bytes[0] < 0x80) return scr_str_ascii1_of((unsigned char)bytes[0]);
  ScrStr *s = scr_str_alloc(len, len);
  memcpy(s->data, bytes, len);
  s->data[len] = '\0';
  return s;
}

/* One-slot free-block cache for append loops: `s += x` compiles to
 * concat + release-of-the-old-string every iteration, so the block freed
 * on iteration n is (with the geometric slack below) big enough for the
 * allocation on iteration n+1 — the loop ping-pongs between two warm
 * blocks instead of paging in fresh zero-filled memory 40k times. Disabled
 * in the audit lane so ASan sees every logical free as a real free. */
#ifndef SCR_RC_AUDIT
static ScrStr *scr_str_spare;
#endif

/* A spare-block reuse must not waste grossly and only sizable blocks are worth stashing (>= 512). The old rule took any block up to FOUR times the need,
 * and the JSON builder hands its 32-64 KiB blocks to this slot: MEASURED on the REST bench, 14 SQL strings of ~11 KB sat in 32,768-byte blocks and 4 of
 * ~4.5 KB in 16,384 (~0.35 MB of slack, held for as long as the strings live). A block is now reused only when its slack is at most the string's own
 * length (cap <= 2x) or at most 1 KiB, so a big block waits for a builder that fills it. */
static ScrStr *scr_str_take_spare(size_t len) {
#ifndef SCR_RC_AUDIT
  ScrStr *s = scr_str_spare;
  if (s && s->cap >= len && ((size_t)s->cap - len <= len || (size_t)s->cap - len <= 1024)) {
    scr_str_spare = NULL;
    s->rc = 1;
    s->len = (uint32_t)len; /* keeps its larger cap; s->cap >= len was tested */
#ifdef SCR_STRCEN_ON
    scr_strcen_born(s, (long long)len, (long long)s->cap);
#endif
    return s;
  }
#else
  (void)len;
#endif
  return NULL;
}

/* Builder entry points (scr_json.c): raw block with undefined bytes, and
 * an rc==1-only grow. The spare block is worth trying first — a stringify
 * loop's previous output is usually the right size for the next one. */
ScrStr *scr_str_alloc_raw(size_t len, size_t cap) {
  scr_str_size_check(cap); /* the spare path skips scr_str_alloc's fence */
  ScrStr *s = scr_str_take_spare(cap);
  if (!s) return scr_str_alloc(len, cap);
  s->len = (uint32_t)len; /* keeps its (possibly larger) cap */
  return s;
}

/* ── EQUAL LONG CONCATENATIONS SHARE ONE BLOCK ─────────────────────────
 * A string has no identity, so two equal ones may be one object. A template literal or a `+` chain over long pieces builds the same text again at every call, and a program that queues its calls
 * keeps every copy: MEASURED on the zapo mysql bench with the application's pool, about 999 waiting queries held an 11 KB SQL text each (10 MB). The results of at least
 * SCR_STR_MEMO_MIN bytes are remembered in a small ring, and a concatenation whose pieces spell a remembered one answers it again: compared BEFORE anything is built, so a hit
 * allocates nothing. The entries are WEAK (no count, cleared when the block dies or moves), so no string lives longer and the in-place append (rc == 1) is never blocked. A hit
 * compares the entry's CURRENT bytes, so an entry appended to in place since is simply a different text.
 *
 * A MISS IS BOUNDED: a length compare per entry, then up to eight bytes at each end of every piece, and a full compare against at most ONE entry, the newest that passed. Without
 * that bound, texts of one length that differ late were compared in full against every entry, several times the cost of building them. Results above SCR_STR_MEMO_MAX are not
 * remembered, so very large ones cost nothing here.
 *
 * MAIN THREAD ONLY, like the spare block, the block pool and the intern table above: the worker pool's jobs touch raw bytes and never a string object (scr_pool.c). */
#ifndef SCR_STR_MEMO_MIN
#define SCR_STR_MEMO_MIN 1024
#endif
#define SCR_STR_MEMO_N 4
#ifndef SCR_STR_MEMO_MAX
#define SCR_STR_MEMO_MAX 65536
#endif
#define SCR_STR_MEMO_PROBE 8u
static ScrStr *scr_str_memo[SCR_STR_MEMO_N];
static unsigned scr_str_memo_at;

static inline void scr_str_memo_forget(const ScrStr *s) {
  if ((size_t)s->cap < SCR_STR_MEMO_MIN) return;
  for (unsigned i = 0; i < SCR_STR_MEMO_N; i++)
    if (scr_str_memo[i] == s) scr_str_memo[i] = NULL;
}

/* The first and the last bytes of every piece, where the candidate would have to hold them. */
static bool scr_str_memo_probe(const ScrStr *m, ScrStr *const *ops, size_t n) {
  size_t off = 0;
  for (size_t k = 0; k < n; off += ops[k++]->len) {
    const size_t len = ops[k]->len, head = len < SCR_STR_MEMO_PROBE ? len : SCR_STR_MEMO_PROBE;
    if (memcmp(m->data + off, ops[k]->data, head) != 0 || memcmp(m->data + off + len - head, ops[k]->data + len - head, head) != 0) return false;
  }
  return true;
}

static ScrStr *scr_str_memo_find(ScrStr *const *ops, size_t n, size_t total) {
  for (unsigned i = 1; i <= SCR_STR_MEMO_N; i++) {
    ScrStr *m = scr_str_memo[(scr_str_memo_at - i) % SCR_STR_MEMO_N]; /* newest first */
    if (m == NULL || (size_t)m->len != total || !scr_str_memo_probe(m, ops, n)) continue;
    size_t off = 0, k = 0;
    while (k < n && memcmp(m->data + off, ops[k]->data, ops[k]->len) == 0) off += ops[k++]->len;
    return k == n ? scr_str_retain(m) : NULL;
  }
  return NULL;
}

ScrStr *scr_str_regrow(ScrStr *s, size_t newcap) {
  scr_str_size_check(newcap); /* realloc, not scr_str_alloc: its own fence */
  /* THE rc == 1 CONTRACT, MACHINE-CHECKED IN THE AUDIT LANE. This function
   * is a realloc: it frees `s` and hands back a different address, so any
   * second holder of `s` is left with a dangling pointer. Its only caller
   * is scr_jb_grow over the JSON builder's own buffer, which comes from
   * scr_str_alloc_raw and is never published -- but "only caller" is a fact
   * about today's tree, and content interning makes the failure mode much
   * worse: the intern table would be left pointing at freed memory, and the
   * next hit on those bytes would hand a program a dangling string.
   *
   * An interned string always has rc >= 2 (the table's own reference plus
   * the caller's), so this fence is exactly the statement "the table can
   * never reach here", checked rather than reasoned. It is audit-lane only:
   * the shipping lane keeps the historical instruction stream, and the
   * lane that would catch a violation is the lane that runs under ASan.
   *
   * THAT ARGUMENT IS VOID UNDER WEAK ENTRIES, and silently so: a weak entry
   * holds no reference, so an interned string CAN arrive here at rc == 1
   * and the fence would wave through exactly the case it was written to
   * catch -- the realloc frees the block and the table keeps the address.
   * No caller does this today (scr_jb_grow's buffer comes from
   * scr_str_alloc_raw and is never interned), but "only caller" was already
   * flagged above as a fact about today's tree, and weak entries are what
   * make that fact load-bearing. The entry is therefore dropped before the
   * realloc: one table probe on a path already doing a realloc, and the
   * fence means what it says again on both paths. */
  if (scr_str_weak_live) scr_str_intern_forget(s);
  if (scr_str_hashed(s)) scr_str_untag(s);
#ifdef SCR_RC_AUDIT
  if (s->rc != 1) {
    scr_trap("scriptc: scr_str_regrow on a shared string\n");
  }
#endif
  /* A CARVED BLOCK CANNOT BE realloc'd — it did not come from the CRT. The
   * test is the same predicate the allocation used, over the same field, so
   * it cannot disagree with where the block came from. This is not a rare
   * path: scr_jb_grow's first buffer is `scr_jb_hint` bytes, 64 at startup,
   * which is squarely inside the arena's range, and it doubles from there.
   *
   * `s->cap + 1` bytes are copied, not `s->len`: the JSON builder holds its
   * own length and leaves ScrStr::len at 0 for the whole build, so a copy
   * sized from len would silently truncate every stringify. realloc copied
   * the whole block; so does this. */
#ifndef SCR_RC_AUDIT
  if (scr_str_arena_on() &&
      scr_pool_bytes(sizeof(ScrStr) + (size_t)s->cap + 1) <= SCR_POOL_MAX) {
    ScrStr *g = scr_str_alloc(s->len, newcap);
    size_t n = (size_t)s->cap < newcap ? (size_t)s->cap : newcap;
    memcpy(g->data, s->data, n + 1);
    /* Runs the sidx purge and both census hooks on its own; the contract is
     * rc == 1, so this is the free the realloc would have done. */
    scr_str_release(s);
    return g;
  }
#endif
  scr_sidx_purge(s); /* realloc may move; the old address may be recycled */
  scr_str_memo_forget(s);
#ifdef SCR_STRCEN_ON
  scr_strcen_died(s, (long long)s->len, (long long)s->cap);
#endif
  ScrStr *r = realloc(s, scr_pool_bytes(sizeof(ScrStr) + newcap + 1));
  if (!r) scr_oom();
  r->cap = (uint32_t)newcap;
#ifdef SCR_STRCEN_ON
  scr_strcen_born(r, (long long)r->len, (long long)newcap);
#endif
  return r;
}

/* The teardown of a string whose count just reached zero. Out of line so scr_str_release below is a leaf the compiler need not give a
 * register-saving prologue: the decrement that does not free, and the immortal and NULL early outs, are a handful of instructions. */
static __attribute__((noinline)) void scr_str_release_final(ScrStr *s) {
  {
    if (__builtin_expect(scr_str_halved(s), 0)) s->cap = s->len; /* a marked block holds exactly its bytes */
    /* A WEAK ENTRY MUST DIE WITH ITS STRING, AND IT MUST DIE HERE. Below
     * this point the block can go to the pool, to the spare slot or to
     * free(), and every one of those RECYCLES THE ADDRESS -- a stale entry
     * would then name a live block holding different bytes, and the next
     * lookup would memcmp against it and could hand the program a string
     * it never built. Not a leak: a wrong answer. */
    if (scr_str_weak_live) scr_str_intern_forget(s);
    if (scr_str_hashed(s)) scr_str_untag(s);
    scr_str_memo_forget(s);
    scr_sidx_purge(s); /* the address may be recycled by the next malloc */
#ifdef SCR_STRCEN_ON
    scr_strcen_died(s, (long long)s->len, (long long)s->cap);
#endif
#ifdef SCR_RC_AUDIT
    scr_live_strings--;
#endif
#ifndef SCR_RC_AUDIT
    /* The pool first: it covers the small end (mean 76 bytes), the spare
     * block below covers the large end (>= 512), and the two ranges do
     * not overlap, so neither can steal the other's blocks. */
    if (scr_pool_give(&scr_str_blocks, s, sizeof(ScrStr) + s->cap + 1)) return;
    /* The pool refused: either the block is out of its class range, or its
     * byte budget is full. In the SECOND case a carved block would reach
     * free() — so the arena's own list catches it first. The predicate is
     * `cap`, exactly as at birth. */
    if (scr_str_arena_on()) {
      size_t r = scr_pool_bytes(sizeof(ScrStr) + (size_t)s->cap + 1);
      if (r != 0 && r <= SCR_POOL_MAX) {
        scr_str_ar_give(s, r);
        return;
      }
    }
    if (s->cap >= 512) {
      ScrStr *old = scr_str_spare;
      scr_str_spare = s;
      if (!old) return;
      s = old; /* evict the previous spare */
    }
#endif
    free(s);
  }
}

/* noinline: the body is small enough that the compiler would copy it into every release site of this unit; one shared leaf keeps the
 * runtime (and every Windows size anchor) where it was. */
__attribute__((noinline)) void scr_str_release(ScrStr *s) {
  if (!s || s->rc == SCR_STR_IMMORTAL) return; /* NULL: an uninitialized `let` */
  if (--s->rc == 0) scr_str_release_final(s);
}

static ScrStr *scr_str_from_span(const char *bytes, size_t len);
static uint32_t scr_str_half_mark(int32_t head, int32_t tail) {
  return SCR_STR_HALF_BASE | (head >= 0 ? SCR_STR_HALF_HEAD | ((uint32_t)head & 0x3FFu) : 0u) |
         (tail >= 0 ? SCR_STR_HALF_TAIL | (((uint32_t)tail & 0x3FFu) << 10) : 0u);
}

ScrStr *scr_str_new_halved(const char *bytes, size_t len, int32_t head, int32_t tail) {
  ScrStr *s = scr_str_alloc(len, len);
  memcpy(s->data, bytes, len);
  s->data[len] = '\0';
  if (head >= 0 || tail >= 0) s->cap = scr_str_half_mark(head, tail);
  return s;
}

ScrStr *scr_str_half(uint32_t unit) {
  static ScrStr *halves[0x800];
  uint32_t at = unit - 0xD800u;
  ScrStr *s = halves[at];
  if (s != NULL) return s;
  s = (ScrStr *)malloc(sizeof(ScrStr) + 4);
  if (s == NULL) scr_oom();
  s->rc = SCR_STR_IMMORTAL;
  s->len = 3;
  s->cap = scr_str_half_mark(unit >= 0xDC00u ? (int32_t)unit : -1, unit < 0xDC00u ? (int32_t)unit : -1);
  memcpy(s->data, "\xEF\xBF\xBD", 4);
  halves[at] = s;
  return s;
}

ScrStr *scr_str_join_halves(ScrStr *const *ops, size_t n) {
  /* Sized first: a marked result's block must hold exactly its bytes, and each pair made is 4 bytes for the 6 of its two halves. */
  size_t total = 0;
  int32_t open = -1;
  for (size_t i = 0; i < n; i++) {
    const ScrStr *s = ops[i];
    if (s->len == 0) continue;
    total += (size_t)s->len;
    if (open >= 0 && scr_str_head_half(s) >= 0) total -= 2;
    open = scr_str_tail_half(s);
    scr_str_size_check(total);
  }
  ScrStr *r = scr_str_alloc(total, total);
  size_t off = 0;
  int32_t head = -1;
  open = -1;
  for (size_t i = 0; i < n; i++) {
    const ScrStr *s = ops[i];
    if (s->len == 0) continue;
    const char *p = s->data;
    size_t l = s->len;
    int32_t low = scr_str_head_half(s);
    if (open >= 0 && low >= 0) {
      uint32_t cp = 0x10000u + (((uint32_t)open - 0xD800u) << 10) + ((uint32_t)low - 0xDC00u);
      off -= 3;
      r->data[off++] = (char)(0xF0u | (cp >> 18));
      r->data[off++] = (char)(0x80u | ((cp >> 12) & 0x3Fu));
      r->data[off++] = (char)(0x80u | ((cp >> 6) & 0x3Fu));
      r->data[off++] = (char)(0x80u | (cp & 0x3Fu));
      p += 3;
      l -= 3;
    } else if (off == 0) {
      head = low;
    }
    memcpy(r->data + off, p, l);
    off += l;
    open = scr_str_tail_half(s);
  }
  r->data[off] = '\0';
  if (head >= 0 || open >= 0) r->cap = scr_str_half_mark(head, open);
  return r;
}

/* The bytes [b, e) of `s` as a string (+1), keeping the half at whichever edge of `s` they reach. */
static ScrStr *scr_str_part(const ScrStr *s, size_t b, size_t e) {
  if (__builtin_expect(scr_str_halved(s), 0) && b < e) {
    int32_t head = b == 0 ? scr_str_head_half(s) : -1;
    int32_t tail = e == s->len ? scr_str_tail_half(s) : -1;
    if (head >= 0 || tail >= 0) return scr_str_new_halved(s->data + b, e - b, head, tail);
  }
  return scr_str_from_span(s->data + b, e - b);
}

/* The lone half stored at byte offset `off` of `s`, else -1. */
static int32_t scr_str_half_at(const ScrStr *s, size_t off) {
  if (__builtin_expect(!scr_str_halved(s), 1)) return -1;
  if (off == 0 && scr_str_head_half(s) >= 0) return scr_str_head_half(s);
  return off + 3 == s->len ? scr_str_tail_half(s) : -1;
}

ScrStr *scr_str_concat(ScrStr *a, ScrStr *b) {
  /* The cast is on an OPERAND, not on the sum. With 32-bit lengths
   * `a->len + b->len` is evaluated in unsigned int and WRAPS before the
   * assignment widens it, so a guard written against the sum would be
   * checking a number that had already lost the overflow it exists to
   * catch. Same reason for every (size_t) below. */
  size_t newlen = (size_t)a->len + (size_t)b->len;
  scr_str_size_check(newlen);
  /* One compare on the normal path (a mark lives above every capacity); the arms below never see a marked operand. */
  if (__builtin_expect((a->cap | b->cap) >= SCR_STR_HALF_BASE, 0) && (scr_str_halved(a) || scr_str_halved(b))) {
    ScrStr *const ops[] = {a, b};
    return scr_str_join_halves(ops, 2);
  }
  /* An empty operand and one ASCII byte: the shared immortal one-byte string, not a fresh block (see scr_str_new). */
  if (newlen == 1) {
    unsigned char only = (unsigned char)(a->len != 0 ? a->data[0] : b->data[0]);
    if (only < 0x80) return scr_str_ascii1_of(only);
  }
  /* In-place append: a is uniquely owned by the caller's borrow (rc == 1 —
   * never an interned literal, those are SCR_STR_IMMORTAL) and has room. Fires on
   * concat chains (`a + b + c`, template literals), where each intermediate
   * result reaches the next concat as a sole-reference temp. Any string
   * with rc > 1 might be aliased and is copied, never mutated. */
  if (__builtin_expect(scr_str_hashed(a), 0) && a->rc == 1) scr_str_unhash(a);
  if (a->rc == 1 && a != b && a->cap >= newlen && a->cap < SCR_STR_HASH_BASE) {
    /* THE WEAK TABLE AND THIS ARM ARE THE ONE DANGEROUS PAIR IN THIS FILE.
     * With OWNING entries an interned string has rc >= 2, so this arm can
     * never fire on a table member and the two features cannot interact.
     * A weak entry holds no reference, so a table member reaches here at
     * rc == 1 and is about to have its BYTES AND LENGTH REWRITTEN, leaving
     * the table pointing at an entry filed under the hash of content it no
     * longer has. That is not merely a cold entry: the eviction at death
     * hashes the CURRENT bytes, looks in the wrong set, does not find it,
     * and leaves a dangling pointer behind. So the entry goes before the
     * mutation, while the old bytes are still there to hash. */
    if (scr_str_weak_live) scr_str_intern_forget(a);
    memcpy(a->data + a->len, b->data, b->len);
    a->len = (uint32_t)newlen;
    a->data[newlen] = '\0';
    /* The cached UTF-16 length of a (if any) is NOT touched: scr_sidx extends it by the appended tail on the next read, so an append costs nothing
     * extra here and a `.length` after it counts only the new bytes. */
    a->rc = 2; /* +1 for the returned reference, beside the caller's borrow */
    return a;
  }
  /* Copy path. Geometric slack keeps appenders amortized: a uniquely-owned
   * left side that outgrew its capacity is a concat chain, and any sizable
   * result is presumed an append loop's accumulator (`s += x` reaches here
   * with rc == 2 — the variable plus the emitted temp — every iteration;
   * the slack is what lets the free-block cache above satisfy the next
   * iteration's slightly-larger allocation). */
  /* The interning probe, BEFORE the allocation it would replace. A hit
   * returns a string that already holds these bytes, so the memcpy, the
   * block and the eventual free all do not happen. Compiled in under
   * SCR_RC_AUDIT as well -- see the header comment on the table. */
  unsigned islot = 0;
  int iwant = 0;
  if (newlen >= SCR_STR_INTERN_MINLEN && newlen <= SCR_STR_INTERN_MAXLEN &&
      scr_str_intern_on()) {
    ScrStr *hit = scr_str_intern_get(a->data, a->len, b->data, b->len, &islot);
    if (hit != NULL) return hit;
    iwant = 1;
  }
  size_t newcap = newlen;
  size_t gmin = scr_str_growth_min();
  if (a->rc == 1 && a->cap < SCR_STR_HASH_BASE && newlen >= gmin) {
    size_t grown = (size_t)a->cap + ((size_t)a->cap >> 1) + 16;
    if (grown > newcap) newcap = grown;
  } else if (newlen >= 512 && newlen <= SCR_STR_MAX_LEN / 2 && newlen >= gmin) {
    newcap = newlen + (newlen >> 1);
  }
#if SCR_STR_CHAIN_SLACK
  /* A SHARED left side (an array element, a variable, an interned literal)
     gets no slack from either arm above, so `a + b + c` with a shared `a`
     allocates twice: the first concat returns cap == len, and the second
     therefore cannot take the in-place arm even though its left side is a
     sole-reference temp. A small constant slack on short results is what
     lets it. The messaging profile's SEND group is exactly this shape
     (`members[m] + "|" + seq`). Measured, not assumed - see the ablation. */
  else if (newlen < 512) newcap = newlen + scr_str_slack();
#endif
  /* Slack is an optimisation and is never worth a trap: a result that fits
   * but whose SLACK would not is allocated exact. */
  if (newcap > SCR_STR_MAX_LEN) newcap = newlen;
  ScrStr *s = scr_str_take_spare(newlen);
  if (!s) s = scr_str_alloc(newlen, newcap);
  memcpy(s->data, a->data, a->len);
  memcpy(s->data + a->len, b->data, b->len);
  s->data[newlen] = '\0';
  if (iwant) scr_str_intern_put(islot, s);
  return s;
}

/* N-ARY CONCAT: `a + b + c + ...` in ONE expression (a template literal is one) reaches here as ONE call instead of a left fold of scr_str_concat.
 * The fold allocates every intermediate and, for any result of 512 bytes or more, sizes each one +50%, so the final string carried up to 5 KB of
 * capacity nothing ever filled (mysql bench: 1,029 SQL texts of 16,416 B holding 11.1 KB). Here the total is known before the first copy, so the
 * result is allocated EXACT and copied once. A result of at most SCR_STR_INTERN_MAXLEN bytes is joined once too (scr_str_concat_short below). A chain
 * whose sole-owner left operand has the room keeps the exact fold semantics, so the in-place append arm behaves as it did. The accumulator form
 * `s += x` is the BINARY scr_str_concat and is not touched. Operands are borrowed, the result is +1, like scr_str_concat. */
static ScrStr *scr_str_concat_fold(ScrStr *const *ops, size_t n) {
  ScrStr *acc = scr_str_concat(ops[0], ops[1]);
  for (size_t i = 2; i < n; i++) {
    ScrStr *next = scr_str_concat(acc, ops[i]);
    scr_str_release(acc);
    acc = next;
  }
  return acc;
}

/* A short chain (at most SCR_STR_INTERN_MAXLEN bytes, no lone surrogate): one probe of the intern table for the WHOLE text, one block, one copy of
 * each part. Folding it pairwise probed the table for every prefix nothing would ever ask for, rehashed each one to evict it before appending to it,
 * and left the final, appended-to string out of the table: a `${user}|${server}|${device}` row key was four concats. */
static ScrStr *scr_str_concat_short(ScrStr *const *ops, size_t n, size_t total) {
  /* One part holds all the bytes: a string has no identity, so that part is the answer. */
  for (size_t i = 0; i < n; i++)
    if ((size_t)ops[i]->len == total) return scr_str_retain(ops[i]);
  unsigned islot = 0;
  const bool iwant = total >= SCR_STR_INTERN_MINLEN && scr_str_intern_on();
  char joined[SCR_STR_INTERN_MAXLEN];
  size_t off = 0;
  for (size_t i = 0; i < n; i++) {
    memcpy(joined + off, ops[i]->data, ops[i]->len);
    off += ops[i]->len;
  }
  if (iwant) {
    ScrStr *hit = scr_str_intern_get(joined, total, NULL, 0, &islot);
    if (hit != NULL) return hit;
  }
  /* The slack the last concat of the fold gave, for a later `+` that appends to this result. */
  size_t newcap = total;
#if SCR_STR_CHAIN_SLACK
  newcap = total + scr_str_slack();
#endif
  ScrStr *s = scr_str_take_spare(total);
  if (!s) s = scr_str_alloc(total, newcap);
  memcpy(s->data, joined, total);
  s->data[total] = '\0';
  if (iwant) scr_str_intern_put(islot, s);
  return s;
}

static ScrStr *scr_str_concat_n(ScrStr *const *ops, size_t n) {
  size_t total = 0;
  uint32_t caps = 0;
  for (size_t i = 0; i < n; i++) {
    total += (size_t)ops[i]->len;
    caps |= ops[i]->cap;
    scr_str_size_check(total);
  }
  if (__builtin_expect(caps >= SCR_STR_HALF_BASE, 0)) {
    for (size_t i = 0; i < n; i++)
      if (scr_str_halved(ops[i])) return scr_str_join_halves(ops, n);
  }
  ScrStr *a = ops[0];
  if (__builtin_expect(scr_str_hashed(a), 0) && a->rc == 1) scr_str_unhash(a);
  if (a->rc == 1 && a->cap >= total && a->cap < SCR_STR_HASH_BASE) return scr_str_concat_fold(ops, n);
  if (total <= SCR_STR_INTERN_MAXLEN) return scr_str_concat_short(ops, n, total);
  const bool memo = total >= SCR_STR_MEMO_MIN && total <= SCR_STR_MEMO_MAX;
  if (memo) {
    ScrStr *m = scr_str_memo_find(ops, n, total);
    if (m != NULL) return m;
  }
  ScrStr *s = scr_str_take_spare(total);
  if (!s) s = scr_str_alloc(total, total);
  size_t off = 0;
  for (size_t i = 0; i < n; i++) {
    memcpy(s->data + off, ops[i]->data, ops[i]->len);
    off += ops[i]->len;
  }
  s->data[total] = '\0';
  if (memo) scr_str_memo[scr_str_memo_at++ % SCR_STR_MEMO_N] = s;
  return s;
}

ScrStr *scr_str_concat3(ScrStr *a, ScrStr *b, ScrStr *c) {
  ScrStr *const ops[] = {a, b, c};
  return scr_str_concat_n(ops, 3);
}
ScrStr *scr_str_concat4(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d) {
  ScrStr *const ops[] = {a, b, c, d};
  return scr_str_concat_n(ops, 4);
}
ScrStr *scr_str_concat5(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d, ScrStr *e) {
  ScrStr *const ops[] = {a, b, c, d, e};
  return scr_str_concat_n(ops, 5);
}
ScrStr *scr_str_concat6(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d, ScrStr *e, ScrStr *f) {
  ScrStr *const ops[] = {a, b, c, d, e, f};
  return scr_str_concat_n(ops, 6);
}
ScrStr *scr_str_concat7(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d, ScrStr *e, ScrStr *f, ScrStr *g) {
  ScrStr *const ops[] = {a, b, c, d, e, f, g};
  return scr_str_concat_n(ops, 7);
}
ScrStr *scr_str_concat8(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d, ScrStr *e, ScrStr *f, ScrStr *g, ScrStr *h) {
  ScrStr *const ops[] = {a, b, c, d, e, f, g, h};
  return scr_str_concat_n(ops, 8);
}

/* The absent marker (see "ABSENT-AWARE STRING OPERATIONS" below): Node's undefined held in a string slot, text "undefined", one immortal object. Defined here so
 * scr_str_eq can test its address inline. */
static const SCR_STR_LIT(10) scr_lit_absent = {SCR_STR_IMMORTAL, 9, 9, "undefined"};
const ScrKeyEnt *scr_keytab_find(const ScrStr *k, const uint16_t *slots, uint32_t mask, const uint16_t *disp, uint32_t rmask, const ScrKeyEnt *ent, const unsigned char *blob) {
  uint32_t h = 2166136261u; /* FNV-1a; keyed-table.ts computes the same */
  for (uint32_t i = 0; i < k->len; i++) h = (h ^ (unsigned char)k->data[i]) * 16777619u;
  uint32_t v = ((h >> 8) ^ (disp[h & rmask] * 0x9E3779B1u)) * 0x85ebca6bu;
  uint32_t at = slots[(v ^ (v >> 16)) & mask];
  if (at == 0) return NULL;
  const ScrKeyEnt *e = &ent[at - 1];
  return e->len == k->len && memcmp(blob + e->off, k->data, k->len) == 0 ? e : NULL;
}

bool scr_str_eq(ScrStr *a, ScrStr *b) {
  return a == b || (a->len == b->len && memcmp(a->data, b->data, a->len) == 0);
}


/* String ordering: ECMAScript's, UTF-16 code units, over well-formed UTF-8 (every relational operator on strings, the default sort, URLSearchParams.sort). The bytes of the two strings are equal up to the first differing byte k, so everything
 * before k compares equal and the order is decided AT k. UTF-8 byte order is code point order, and code point order equals code unit order except
 * between U+E000..U+FFFF (a 3-byte sequence whose lead is 0xEE or 0xEF) and a supplementary code point (a 4-byte sequence whose lead is 0xF0..0xF4,
 * whose first UTF-16 unit is a high surrogate 0xD800..0xDBFF): there the supplementary one sorts FIRST. A first difference inside a sequence is a
 * continuation byte on both sides (the leads were equal), and continuation bytes are below 0xC0, so the exception can only arise at a lead byte. When
 * one string is a prefix of the other the shorter sorts first. The scan is word-wise, then bytewise for the last difference. */
int scr_str_cmp(ScrStr *a, ScrStr *b) {
  const unsigned char *da = (const unsigned char *)a->data, *db = (const unsigned char *)b->data;
  size_t min = a->len < b->len ? a->len : b->len;
  size_t i = 0;
  while (i + 8 <= min) {
    uint64_t x, y;
    memcpy(&x, da + i, 8);
    memcpy(&y, db + i, 8);
    if (x != y) break;
    i += 8;
  }
  while (i < min && da[i] == db[i]) i++;
  if (i == min) return a->len < b->len ? -1 : (a->len > b->len ? 1 : 0);
  unsigned x = da[i], y = db[i];
  if (x >= 0xF0 && (y == 0xEE || y == 0xEF)) return -1;
  if (y >= 0xF0 && (x == 0xEE || x == 0xEF)) return 1;
  return x < y ? -1 : 1;
}

/* The same order under its older name (the default sort comparator and URLSearchParams.sort call it). */
int scr_str_cmp_u16(ScrStr *a, ScrStr *b) { return scr_str_cmp(a, b); }

/* ── interned strings ─────────────────────────────────────────────────
 * The empty string and every single-character ASCII string are immortal
 * statics (same layout the emitter uses for literals): charAt/slice churn
 * in tight loops returns these without allocating.
 */
typedef SCR_STR_LIT(2) ScrChar1;
#define SCR_A(c) {SCR_STR_IMMORTAL, 1, 1, {(char)(c), 0}}
#define SCR_A8(c) \
  SCR_A(c), SCR_A(c + 1), SCR_A(c + 2), SCR_A(c + 3), \
  SCR_A(c + 4), SCR_A(c + 5), SCR_A(c + 6), SCR_A(c + 7)
static const ScrChar1 scr_ascii1[128] = {
  SCR_A8(0),   SCR_A8(8),   SCR_A8(16),  SCR_A8(24),
  SCR_A8(32),  SCR_A8(40),  SCR_A8(48),  SCR_A8(56),
  SCR_A8(64),  SCR_A8(72),  SCR_A8(80),  SCR_A8(88),
  SCR_A8(96),  SCR_A8(104), SCR_A8(112), SCR_A8(120),
};
static ScrStr *scr_str_ascii1_of(unsigned char c) { return (ScrStr *)&scr_ascii1[c]; }
static const SCR_STR_LIT(1) scr_lit_empty = {SCR_STR_IMMORTAL, 0, 0, ""};

static ScrStr *scr_str_empty(void) { return (ScrStr *)&scr_lit_empty; }
/* The one immortal empty string, for a shared box that must never hold a counted (heap) string: see scr_union_new_str. */
ScrStr *scr_str_empty_obj(void) { return scr_str_empty(); }

/* Same bytes as the empty literal, a different object: see scr_str_absent in
 * the header. Non-static and written through the same SCR_STR_LIT shape. */
ScrStr *scr_str_absent(void) { return (ScrStr *)&scr_lit_absent; }
bool scr_str_is_absent(const ScrStr *s) { return s == (const ScrStr *)&scr_lit_absent; }
/* The same sentinel as data, for scr_arr_try_ref (no call on the hit path). */
const void *const scr_str_absent_sentinel = &scr_lit_absent;

/* ABSENT-AWARE STRING OPERATIONS.
 *
 * The absent marker (a regex capture group that did not participate: match/exec/matchAll rows, split captures) is Node's `undefined` held in a
 * string-typed slot. Its TEXT is "undefined" (length 9), so every operation that stringifies, concatenates, compares or looks up its operand
 * (`"p" + x`, a template hole, `x === ""`, Number(x), localeCompare, includes/indexOf, a Map key, an object key) already answers as for Node's
 * undefined with no check on the hot path. scr_str_eq tells the marker from the real string "undefined" (Map/Set keys, includes, ===). What
 * the text cannot say is carried by the entries below, selected per program by IrModule.absentStrings (Lowerer.absentStrRisk: a
 * match/exec/matchAll/split whose regex may leave a group unfilled): the relational operators (every one is false against undefined),
 * truthiness, the property key of a record, and the TypeError of a member use. An ordinary program keeps the plain entries. */

/* The real string "undefined", as the property key an absent marker stands for: `obj[x]` ToStrings its key, so the marker is the key "undefined"
 * (a Map, Set or array search keeps them apart: scr_str_eq). Emitted inline as a pointer select at the record key sites of an absent-aware program. */
static const SCR_STR_LIT(10) scr_lit_undefined_key = {SCR_STR_IMMORTAL, 9, 9, "undefined"};
const void *const scr_str_undefined_key = &scr_lit_undefined_key;

/* The relational operators over strings: an operand that is the absent marker is undefined, ToNumber gives NaN, and every comparison is false.
 * op: 0 <, 1 <=, 2 >, 3 >=. */
bool scr_str_rel_u(ScrStr *a, ScrStr *b, int op) {
  if (scr_str_is_absent(a) || scr_str_is_absent(b)) return false;
  int c = scr_str_cmp(a, b);
  return op == 0 ? c < 0 : op == 1 ? c <= 0 : op == 2 ? c > 0 : c >= 0;
}

/* A member read or call on the absent marker: Node's TypeError naming the property, as a pending exception (the emitter's pending check follows
 * the call). The emitted test is the inline pointer compare against scr_str_absent_sentinel. */
void scr_str_absent_member(const char *member) {
  char msg[96];
  int n = snprintf(msg, sizeof msg, "Cannot read properties of undefined (reading '%s')", member);
  scr_throw_error_named(scr_str_new("TypeError", 9), scr_str_new(msg, (size_t)n));
}

ScrStr *(*scr_dyn_str_case_hook)(const ScrStr *s, int to_lower) = NULL;
ScrDyn *(*scr_dyn_str_ext_hook)(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, bool *handled) = NULL;

/* Interned when the content is empty or one ASCII byte; fresh otherwise. */
static ScrStr *scr_str_from_span(const char *bytes, size_t len) {
  if (len == 0) return scr_str_empty();
  if (len == 1 && (unsigned char)bytes[0] < 0x80) {
    return (ScrStr *)&scr_ascii1[(unsigned char)bytes[0]];
  }
  return scr_str_new(bytes, len);
}

/* ── string methods: UTF-16 semantics over UTF-8 storage ──────────
 * All strings in the system are well-formed UTF-8 (the compiler replaces
 * lone surrogates in literals with U+FFFD), so the decode helpers below
 * may assume valid sequences and never validate.
 */

/* UTF-8 encoding of U+FFFD REPLACEMENT CHARACTER — stands in for the lone
 * surrogate JS would produce when charAt/slice split an astral pair. */
#define SCR_REPLACEMENT "\xEF\xBF\xBD"
#define SCR_REPLACEMENT_LEN ((size_t)3)

/* Byte length of the well-formed UTF-8 sequence starting at lead byte c. */
static size_t scr_utf8_seq_len(unsigned char c) {
  if (c < 0x80) return 1;
  if (c < 0xE0) return 2;
  if (c < 0xF0) return 3;
  return 4;
}

/* Decode the code point at p (well-formed UTF-8); *adv gets the byte
 * length of the sequence. */
static uint32_t scr_utf8_decode(const char *p, size_t *adv) {
  unsigned char c = (unsigned char)p[0];
  if (c < 0x80) {
    *adv = 1;
    return c;
  }
  if (c < 0xE0) {
    *adv = 2;
    return ((uint32_t)(c & 0x1F) << 6) | ((unsigned char)p[1] & 0x3F);
  }
  if (c < 0xF0) {
    *adv = 3;
    return ((uint32_t)(c & 0x0F) << 12) |
           ((uint32_t)((unsigned char)p[1] & 0x3F) << 6) |
           ((unsigned char)p[2] & 0x3F);
  }
  *adv = 4;
  return ((uint32_t)(c & 0x07) << 18) |
         ((uint32_t)((unsigned char)p[1] & 0x3F) << 12) |
         ((uint32_t)((unsigned char)p[2] & 0x3F) << 6) |
         ((unsigned char)p[3] & 0x3F);
}

/* Is every byte of [d, d+n) below 0x80? Then the string is pure ASCII, and
 * its UTF-16 length is n with no classification work at all.
 *
 * WHY THE SHORT CASES CARRY NO LOOP, measured rather than assumed. On the
 * string-build scenario scr_str_utf16_len costs 133.3 instructions per call
 * over strings whose mean length is 5.83 bytes — thirteen instructions per
 * byte. Callgrind, per instruction, puts 56.9 of them in ONE region: LLVM
 * autovectorises the trailing byte loop of scr_utf16_units below, and the
 * vector body it emits is ~40 SSE instructions to classify FOUR bytes. A
 * six-byte string enters that body once and leaves two bytes to the scalar
 * loop, which costs a further 20.4. The bytes are not the expense; the LOOP
 * is, and no amount of tuning inside it helps a string this short.
 *
 * So 0..16 bytes are answered by at most two OVERLAPPING unaligned loads and
 * no loop of any kind. Re-reading a few bytes is free and both loads stay
 * strictly inside the string, which matters: an ScrStr is allocated as
 * sizeof(ScrStr) + cap + 1 and an interned literal is a bare `char data[n]`,
 * so there is no padding to read into. Below four bytes, d[0], d[n/2] and
 * d[n-1] cover every byte of a 1-, 2- or 3-byte string exactly. Above
 * sixteen the trip count is large enough that a loop earns its prologue. */
static bool scr_utf8_all_ascii(const unsigned char *d, size_t n) {
  const uint64_t hibits = 0x8080808080808080ull;
  uint64_t a, b;
  if (n <= 16) {
    if (n >= 8) {
      memcpy(&a, d, 8);
      memcpy(&b, d + n - 8, 8);
      return ((a | b) & hibits) == 0;
    }
    if (n >= 4) {
      uint32_t x, y;
      memcpy(&x, d, 4);
      memcpy(&y, d + n - 4, 4);
      return ((x | y) & 0x80808080u) == 0;
    }
    if (n == 0) return true;
    return ((unsigned)d[0] | d[n >> 1] | d[n - 1]) < 0x80u;
  }
  {
    uint64_t acc = 0;
    size_t i = 0;
    for (; i + 8 <= n; i += 8) {
      memcpy(&a, d + i, 8);
      acc |= a;
    }
    memcpy(&b, d + n - 8, 8); /* n > 16, so this overlaps rather than overruns */
    return ((acc | b) & hibits) == 0;
  }
}

/* Number of UTF-16 code units in s (BMP char = 1, astral char = 2).
 * Byte-classification is position-independent (well-formed UTF-8):
 * units = #bytes - #continuation-bytes + #4-byte-leads, so the word-wise
 * loop counts eight bytes at a time — bits 10xxxxxx mark a continuation,
 * 11110xxx an astral lead — with an all-ASCII early out per word. */
static size_t scr_utf16_units(const ScrStr *s) {
  const unsigned char *d = (const unsigned char *)s->data;
  const uint64_t hibits = 0x8080808080808080ull;
  size_t units = 0, i = 0;
  /* Pure ASCII answers itself: every byte is one code unit, so units is the
   * byte length. Every population this project has censused is 100% ASCII,
   * and the classification below cannot be cheaper than not running. */
  if (scr_utf8_all_ascii(d, s->len)) return s->len;
  while (i + 8 <= s->len) {
    uint64_t w;
    memcpy(&w, d + i, 8);
    i += 8;
    if ((w & hibits) == 0) { /* all ASCII */
      units += 8;
      continue;
    }
    uint64_t cont = w & ~(w << 1) & hibits;
    uint64_t lead4 = w & (w << 1) & (w << 2) & (w << 3) & hibits;
    units += 8 - (size_t)__builtin_popcountll(cont) +
             (size_t)__builtin_popcountll(lead4);
  }
  while (i < s->len) {
    unsigned char c = d[i++];
    if ((c & 0xC0) == 0x80) continue;  /* continuation byte */
    units += c >= 0xF0 ? 2 : 1;
  }
  return units;
}

/* Cached UTF-16 length; computes and remembers on first use. Note that
 * u16len == byte len is exactly "all ASCII" — the walkers below use that
 * to answer conversions in O(1) without a cursor. */
static size_t scr_sidx_len(const ScrStr *s, ScrSidx *e) {
  if (e->u16len == SCR_U16_UNKNOWN) {
    e->u16len = scr_utf16_units(s);
    e->ub = s->len;
  }
  return e->u16len;
}

/* Step the cursor back one char (cb must be > 0 and on a boundary). */
static void scr_sidx_back(const ScrStr *s, size_t *cu, size_t *cb) {
  size_t p = *cb - 1;
  while (p > 0 && ((unsigned char)s->data[p] & 0xC0) == 0x80) p--;
  *cu -= scr_utf8_seq_len((unsigned char)s->data[p]) == 4 ? 2 : 1;
  *cb = p;
}

/* Convert a UTF-16 index to a byte offset, walking from the cached cursor
 * (either direction). If u16 addresses the second (low-surrogate) unit of
 * an astral char, *mid is set and the returned offset is the START of that
 * 4-byte sequence. u16 at or past the end returns s->len with *mid false.
 * Same contract as a from-scratch scan; O(distance from cursor). */
static size_t scr_u16_to_byte_c(const ScrStr *s, ScrSidx *e, size_t u16,
                                 bool *mid) {
  if (e->u16len == s->len) { /* all ASCII: identity mapping */
    *mid = false;
    return u16 < s->len ? u16 : s->len;
  }
  size_t cu = e->cu, cb = e->cb;
  /* Restart from whichever end is closer than the cursor. */
  if (u16 < cu && cu - u16 > u16) {
    cu = 0;
    cb = 0;
  }
  while (cu > u16) scr_sidx_back(s, &cu, &cb);
  bool m = false;
  while (cu < u16 && cb < s->len) {
    size_t seq = scr_utf8_seq_len((unsigned char)s->data[cb]);
    size_t w = seq == 4 ? 2 : 1;
    if (cu + w > u16) { /* u16 lands between the halves of an astral char */
      m = true;
      break;
    }
    cu += w;
    cb += seq;
  }
  e->cu = cu;
  e->cb = cb;
  *mid = m;
  return cb;
}

/* Convert a byte offset (must be a char boundary) to a UTF-16 index,
 * walking from the cached cursor. */
static size_t scr_byte_to_u16_c(const ScrStr *s, ScrSidx *e,
                                 size_t byte_off) {
  if (e->u16len == s->len) return byte_off; /* all ASCII */
  size_t cu = e->cu, cb = e->cb;
  if (byte_off < cb && cb - byte_off > byte_off) {
    cu = 0;
    cb = 0;
  }
  while (cb > byte_off) scr_sidx_back(s, &cu, &cb);
  while (cb < byte_off) {
    size_t seq = scr_utf8_seq_len((unsigned char)s->data[cb]);
    cu += seq == 4 ? 2 : 1;
    cb += seq;
  }
  e->cu = cu;
  e->cb = cb;
  return cu;
}

/* ECMA-262 ToIntegerOrInfinity for a double already known to be a Number:
 * NaN → +0, otherwise truncate toward zero, ±Infinity preserved. */
static double scr_to_integer_or_infinity(double x) {
  if (isnan(x)) return 0.0;
  return trunc(x);
}

/* Byte substring search (needle and hay are both well-formed UTF-8,
 * so any byte-level match starts on a char boundary — UTF-8 is
 * self-synchronizing). Empty needle matches at hay. */
static const char *scr_byte_find(const char *hay, size_t hay_len,
                                  const char *nee, size_t nee_len) {
  if (nee_len == 0) return hay;
  if (nee_len > hay_len) return NULL;
  /* The first byte is found with memchr (a vector scan in every libc this links), the rest with memcmp: the same first match as the
   * byte-by-byte walk it replaced, which measured ~500 Ir per call against ~145 on 60-120 byte haystacks (callgrind micro). A needle whose
   * first byte is everywhere keeps the old O(n*m) worst case. */
  if (nee_len == 1) return (const char *)memchr(hay, (unsigned char)nee[0], hay_len);
  const char *p = hay;
  const char *last = hay + (hay_len - nee_len); /* the last position a match can start */
  while (p <= last) {
    p = (const char *)memchr(p, (unsigned char)nee[0], (size_t)(last - p) + 1);
    if (p == NULL) return NULL;
    if (memcmp(p + 1, nee + 1, nee_len - 1) == 0) return p;
    p++;
  }
  return NULL;
}

double scr_str_utf16_len(ScrStr *s) {
#ifdef SCR_U16CEN_ON
  /* tests/perf/u16census/scr_u16_census.h. Inert -- the symbol is
   * undefined -- unless that header is -include'd, which is the only way
   * to answer "how often does the REAL program ask, and on what". */
  {
    int hit = 0, ascii = 1, i;
    size_t k;
    for (i = 0; i < SCR_SIDX_N; i++) {
      if (scr_sidx_tab[i].s == s && scr_sidx_tab[i].u16len != SCR_U16_UNKNOWN) {
        hit = 1;
        break;
      }
    }
    for (k = 0; k < s->len; k++) {
      if ((unsigned char)s->data[k] & 0x80u) { ascii = 0; break; }
    }
    scr_u16cen_call((long long)s->len, ascii, hit);
  }
#endif
  return (double)scr_sidx_len(s, scr_sidx(s));
}

double scr_str_ascii_span(ScrStr *s) {
  if (s == NULL || s == (ScrStr *)scr_str_absent_sentinel) return 0;
  ScrSidx *e = scr_sidx(s);
  return scr_sidx_len(s, e) == s->len ? (double)s->len : 0;
}

double scr_str_char_code_at(ScrStr *s, double i) {
  double idx = scr_to_integer_or_infinity(i);
  if (!(idx >= 0)) return NAN; /* negative or -Infinity */
  /* UTF-16 length <= byte length always, so this also fences the cast. */
  if (idx >= (double)s->len) return NAN;
  ScrSidx *e = scr_sidx(s);
  if (e->u16len == s->len) return (double)(unsigned char)s->data[(size_t)idx];
  bool mid;
  size_t off = scr_u16_to_byte_c(s, e, (size_t)idx, &mid);
  if (off >= s->len) return NAN; /* idx >= length */
  int32_t half = scr_str_half_at(s, off);
  if (half >= 0) return (double)half;
  size_t adv;
  uint32_t cp = scr_utf8_decode(s->data + off, &adv);
  if (cp < 0x10000) return (double)cp;
  uint32_t v = cp - 0x10000;
  return mid ? (double)(0xDC00 + (v & 0x3FF)) : (double)(0xD800 + (v >> 10));
}

double scr_str_index_of(ScrStr *s, ScrStr *needle, double fromIndex) {
  double pos = scr_to_integer_or_infinity(fromIndex);
  ScrSidx *e = scr_sidx(s);
  size_t len16 = scr_sidx_len(s, e);
  size_t start16 = pos <= 0             ? 0
                   : pos >= (double)len16 ? len16
                                          : (size_t)pos;
  /* Per spec, the empty needle is found at the clamped fromIndex itself —
   * even when that index is between the halves of an astral pair. */
  if (needle->len == 0) return (double)start16;
  bool mid;
  size_t start_b = scr_u16_to_byte_c(s, e, start16, &mid);
  /* A match can't begin on a low-surrogate half (needles are well-formed),
   * so resume at the next char boundary. */
  if (mid) start_b += 4;
  const char *found =
      scr_byte_find(s->data + start_b, s->len - start_b, needle->data,
                     needle->len);
  if (!found) return -1.0;
  return (double)scr_byte_to_u16_c(s, e, (size_t)(found - s->data));
}

/* substring: slice's clamp-and-swap sibling — ToIntegerOrInfinity both
 * boundaries (NaN → 0), clamp each to [0, len16] (negatives clamp to 0,
 * NOT relative like slice's), swap when start > end, then extract exactly
 * like slice (whose relative/negative handling is inert on the
 * already-clamped values — delegation is exact). */
ScrStr *scr_str_substring(ScrStr *s, double start, double end) {
  ScrSidx *e = scr_sidx(s);
  double len16 = (double)scr_sidx_len(s, e);
  double a = scr_to_integer_or_infinity(start);
  double b = scr_to_integer_or_infinity(end);
  double fa = a < 0 ? 0 : a > len16 ? len16 : a;
  double fb = b < 0 ? 0 : b > len16 ? len16 : b;
  return fa < fb ? scr_str_slice(s, fa, fb) : scr_str_slice(s, fb, fa);
}

/* substr (Annex B): ToIntegerOrInfinity start (negative counts from the end,
 * clamped into [0, len16]), then ToIntegerOrInfinity length (NaN -> 0; a
 * missing length arrives as +Infinity = to the end), clamped into
 * [0, len16 - start]; the window [start, start + length) is extracted like
 * slice. */
ScrStr *scr_str_substr(ScrStr *s, double start, double length) {
  ScrSidx *e = scr_sidx(s);
  double len16 = (double)scr_sidx_len(s, e);
  double a = scr_to_integer_or_infinity(start);
  double fa = a < 0 ? (len16 + a < 0 ? 0 : len16 + a) : (a > len16 ? len16 : a);
  double l = scr_to_integer_or_infinity(length);
  double room = len16 - fa;
  double fl = l < 0 ? 0 : (l > room ? room : l);
  if (fl <= 0) return scr_str_slice(s, 0, 0);
  return scr_str_slice(s, fa, fa + fl);
}

bool scr_str_includes(ScrStr *s, ScrStr *needle) {
  return scr_byte_find(s->data, s->len, needle->data, needle->len) != NULL;
}

bool scr_str_starts_with(ScrStr *s, ScrStr *needle) {
  return needle->len <= s->len &&
         memcmp(s->data, needle->data, needle->len) == 0;
}

/* startsWith WITH a position. The argument is a UTF-16 index, not a byte
 * offset, so this clamps and converts exactly the way scr_str_index_of
 * does rather than indexing s->data directly -- the two must agree, because
 * `startsWith(n, p)` and `indexOf(n, p) == p` are the same question and a
 * program can ask it both ways. */
bool scr_str_starts_with_at(ScrStr *s, ScrStr *needle, double position) {
  double pos = scr_to_integer_or_infinity(position);
  ScrSidx *e = scr_sidx(s);
  size_t len16 = scr_sidx_len(s, e);
  size_t start16 = pos <= 0               ? 0
                   : pos >= (double)len16 ? len16
                                          : (size_t)pos;
  bool mid;
  size_t start_b;
  /* Per spec the EMPTY needle matches at any clamped position, including a
   * position between the halves of an astral pair -- and including one past
   * the end, which is why the clamp happens first. `"abc".startsWith("", 5)`
   * is true in Node. */
  if (needle->len == 0) return true;
  start_b = scr_u16_to_byte_c(s, e, start16, &mid);
  /* Needles are well-formed, so a match cannot begin on a low-surrogate
   * half -- the same reasoning scr_str_index_of states at its own `mid`. */
  if (mid) return false;
  if (needle->len > s->len - start_b) return false;
  return memcmp(s->data + start_b, needle->data, needle->len) == 0;
}

bool scr_str_ends_with(ScrStr *s, ScrStr *needle) {
  return needle->len <= s->len &&
         memcmp(s->data + (s->len - needle->len), needle->data,
                needle->len) == 0;
}

/* Resolve one slice() boundary: negatives are relative to the end, then
 * clamp to [0, len16]. Handles ±Infinity (already through
 * ToIntegerOrInfinity). */
static size_t scr_slice_boundary(double v, size_t len16) {
  if (v < 0) {
    double t = v + (double)len16; /* -Infinity stays -Infinity */
    return t <= 0 ? 0 : (size_t)t;
  }
  return v >= (double)len16 ? len16 : (size_t)v;
}

ScrStr *scr_str_slice(ScrStr *s, double start, double end) {
  ScrSidx *e = scr_sidx(s);
  size_t len16 = scr_sidx_len(s, e);
  size_t from = scr_slice_boundary(scr_to_integer_or_infinity(start), len16);
  size_t to = scr_slice_boundary(scr_to_integer_or_infinity(end), len16);
  if (from >= to) return scr_str_empty();

  bool from_mid, to_mid;
  size_t from_b = scr_u16_to_byte_c(s, e, from, &from_mid);
  size_t to_b = scr_u16_to_byte_c(s, e, to, &to_mid);
  /* Both *_mid offsets point at the start of the split astral char; the
   * kept content is the whole chars strictly inside the boundaries. */
  size_t content_b = from_mid ? from_b + 4 : from_b;
  size_t content_len = to_b - content_b;

  if (!from_mid && !to_mid)
    return scr_str_part(s, from_b, from_b + content_len);

  /* A boundary inside a pair keeps the half on its side. */
  size_t adv;
  int32_t head = from_mid ? (int32_t)(0xDC00u + ((scr_utf8_decode(s->data + from_b, &adv) - 0x10000u) & 0x3FFu))
                 : from_b == 0 ? scr_str_head_half(s) : -1;
  int32_t tail = to_mid ? (int32_t)(0xD800u + ((scr_utf8_decode(s->data + to_b, &adv) - 0x10000u) >> 10))
                 : to_b == s->len ? scr_str_tail_half(s) : -1;
  size_t total = content_len + (from_mid ? SCR_REPLACEMENT_LEN : 0) +
                 (to_mid ? SCR_REPLACEMENT_LEN : 0);
  char *tmp = malloc(total);
  if (!tmp) scr_oom();
  size_t o = 0;
  if (from_mid) {
    memcpy(tmp + o, SCR_REPLACEMENT, SCR_REPLACEMENT_LEN);
    o += SCR_REPLACEMENT_LEN;
  }
  memcpy(tmp + o, s->data + content_b, content_len);
  o += content_len;
  if (to_mid) memcpy(tmp + o, SCR_REPLACEMENT, SCR_REPLACEMENT_LEN);
  ScrStr *r = scr_str_new_halved(tmp, total, head, tail);
  free(tmp);
  return r;
}

ScrStr *scr_str_repeat(ScrStr *s, double count) {
  double n = scr_to_integer_or_infinity(count);
  if (n < 0 || (isinf(n) && n > 0)) {
    scr_trap("scriptc: RangeError: Invalid count value\n");
  }
  if (n == 0 || s->len == 0) return scr_str_empty();
  /* n is a finite non-negative integer here. Reject sizes malloc could not
   * satisfy anyway before the double→size_t conversion can overflow. */
  if (n > (double)(SCR_STR_MAX_LEN / s->len)) scr_oom();
  if (__builtin_expect(scr_str_halved(s), 0)) { /* copies of a string that ends high and starts low make pairs */
    size_t k = (size_t)n;
    ScrStr **ops = (ScrStr **)malloc(k * sizeof *ops);
    if (ops == NULL) scr_oom();
    for (size_t i = 0; i < k; i++) ops[i] = s;
    ScrStr *joined = scr_str_join_halves(ops, k);
    free(ops);
    return joined;
  }
  size_t total = (size_t)n * s->len;
  ScrStr *r = scr_str_alloc(total, total);
  memcpy(r->data, s->data, s->len);
  size_t filled = s->len;
  while (filled < total) { /* doubling fill */
    size_t chunk = filled <= total - filled ? filled : total - filled;
    memcpy(r->data + filled, r->data, chunk);
    filled += chunk;
  }
  r->data[total] = '\0';
  return r;
}

/* Exact ECMA-262 WhiteSpace ∪ LineTerminator membership. */
static bool scr_is_js_whitespace(uint32_t cp) {
  switch (cp) {
    case 0x0009: case 0x000A: case 0x000B: case 0x000C: case 0x000D:
    case 0x0020: case 0x00A0: case 0x1680: case 0x2028: case 0x2029:
    case 0x202F: case 0x205F: case 0x3000: case 0xFEFF:
      return true;
    default:
      return cp >= 0x2000 && cp <= 0x200A;
  }
}

ScrStr *scr_str_trim(ScrStr *s) {
  size_t b = 0, e = s->len;
  while (b < e) {
    size_t adv;
    uint32_t cp = scr_utf8_decode(s->data + b, &adv);
    if (!scr_is_js_whitespace(cp)) break;
    b += adv;
  }
  while (e > b) {
    size_t cs = e - 1; /* back up to the lead byte of the last char */
    while (cs > b && ((unsigned char)s->data[cs] & 0xC0) == 0x80) cs--;
    size_t adv;
    uint32_t cp = scr_utf8_decode(s->data + cs, &adv);
    if (!scr_is_js_whitespace(cp)) break;
    e = cs;
  }
  return scr_str_from_span(s->data + b, e - b);
}

ScrStr *scr_str_char_at(ScrStr *s, double i) {
  double idx = scr_to_integer_or_infinity(i);
  if (!(idx >= 0)) return scr_str_empty();
  if (idx >= (double)s->len) return scr_str_empty(); /* len16 <= len */
  ScrSidx *e = scr_sidx(s);
  if (e->u16len == s->len) { /* all ASCII */
    return (ScrStr *)&scr_ascii1[(unsigned char)s->data[(size_t)idx]];
  }
  bool mid;
  size_t off = scr_u16_to_byte_c(s, e, (size_t)idx, &mid);
  if (off >= s->len) return scr_str_empty(); /* out of range */
  size_t adv;
  uint32_t cp = scr_utf8_decode(s->data + off, &adv);
  if (cp >= 0x10000) return scr_str_half(mid ? 0xDC00u + ((cp - 0x10000u) & 0x3FFu) : 0xD800u + ((cp - 0x10000u) >> 10));
  int32_t half = scr_str_half_at(s, off);
  if (half >= 0) return scr_str_half((uint32_t)half);
  return scr_str_from_span(s->data + off, adv);
}

/* trimStart()/trimEnd(): the one-sided halves of trim — same exact JS
 * WhiteSpace ∪ LineTerminator set, same scan loops. */
ScrStr *scr_str_trim_start(ScrStr *s) {
  size_t b = 0;
  while (b < s->len) {
    size_t adv;
    uint32_t cp = scr_utf8_decode(s->data + b, &adv);
    if (!scr_is_js_whitespace(cp)) break;
    b += adv;
  }
  return scr_str_from_span(s->data + b, s->len - b);
}

ScrStr *scr_str_trim_end(ScrStr *s) {
  size_t e = s->len;
  while (e > 0) {
    size_t cs = e - 1; /* back up to the lead byte of the last char */
    while (cs > 0 && ((unsigned char)s->data[cs] & 0xC0) == 0x80) cs--;
    size_t adv;
    uint32_t cp = scr_utf8_decode(s->data + cs, &adv);
    if (!scr_is_js_whitespace(cp)) break;
    e = cs;
  }
  return scr_str_from_span(s->data, e);
}

/* Immortal U+FFFD — the divergence-2 stand-in wherever JS would produce a
 * lone surrogate (empty-separator split of an astral char, a pad fill
 * truncated mid-pair). */
static const SCR_STR_LIT(4) scr_lit_fffd = {SCR_STR_IMMORTAL, 3, 3, "\xEF\xBF\xBD"};

/* split(separator) with a STRING separator, no limit (ECMA-262 22.1.3.23):
 * an empty separator splits into single UTF-16 code units ("".split("") is
 * [] — no probe matches nothing); a non-empty separator splits on every
 * byte-level occurrence (well-formed UTF-8 is self-synchronizing, so byte
 * matches are exactly code-point matches), keeping empty pieces at the
 * ends and between adjacent separators; an empty subject with a non-empty
 * separator is [""]. Where JS's per-unit split of an astral char would
 * yield the two lone surrogate halves, each half is U+FFFD here
 * (divergence 2 — the same substitution the island's boundary marshal
 * applied). Borrows both; returns a +1 string[]. */
ScrArr *scr_str_split(ScrStr *s, ScrStr *sep) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, 0);
  if (sep->len == 0) {
    size_t i = 0;
    while (i < s->len) {
      size_t adv;
      uint32_t cp = scr_utf8_decode(s->data + i, &adv);
      int32_t half = scr_str_half_at(s, i);
      if (cp >= 0x10000) { /* two units in JS: the two halves */
        scr_arr_push_ref(out, scr_str_half(0xD800u + ((cp - 0x10000u) >> 10)));
        scr_arr_push_ref(out, scr_str_half(0xDC00u + ((cp - 0x10000u) & 0x3FFu)));
      } else if (half >= 0) {
        scr_arr_push_ref(out, scr_str_half((uint32_t)half));
      } else {
        scr_arr_push_ref(out, scr_str_from_span(s->data + i, adv));
      }
      i += adv;
    }
    return out;
  }
  size_t start = 0;
  for (;;) {
    const char *found = scr_byte_find(s->data + start, s->len - start,
                                       sep->data, sep->len);
    if (!found) break;
    size_t at = (size_t)(found - s->data);
    scr_arr_push_ref(out, scr_str_part(s, start, at));
    start = at + sep->len;
  }
  scr_arr_push_ref(out, scr_str_part(s, start, s->len));
  return out;
}

/* StringPad (ECMA-262 22.1.3.16/17): target length in UTF-16 units, the
 * filler built from whole repetitions of `fill` plus a truncated prefix.
 * A target at or below the length (or an empty fill) returns the receiver
 * unchanged. A truncation that would split an astral char in the fill
 * emits U+FFFD for the kept half (one unit, like the lone surrogate JS
 * keeps — divergence 2). Sizes beyond what malloc can satisfy abort (the
 * repeat() policy; JS's RangeError fires around 2^29 units). Borrows both;
 * returns +1. */
static ScrStr *scr_pad_impl(ScrStr *s, double maxLength, ScrStr *fill,
                             bool at_start) {
  double target = scr_to_integer_or_infinity(maxLength);
  ScrSidx *e = scr_sidx(s);
  size_t len16 = scr_sidx_len(s, e);
  if (!(target > (double)len16) || fill->len == 0) return scr_str_retain(s);
  /* Reject pad sizes malloc could not satisfy before the double→size_t
   * conversion can overflow (each unit is at most 3 bytes here: BMP chars
   * and the U+FFFD stand-in; astral chars are 4 bytes for 2 units). */
  if (target > (double)(SCR_STR_MAX_LEN / 4)) scr_oom();
  size_t pad16 = (size_t)target - len16;
  if (__builtin_expect(scr_str_halved(s) || scr_str_halved(fill), 0)) {
    size_t unit = scr_sidx_len(fill, scr_sidx(fill));
    size_t k = pad16 / unit, rem = pad16 % unit;
    ScrStr **ops = (ScrStr **)malloc((k + 2) * sizeof *ops);
    if (ops == NULL) scr_oom();
    ScrStr *cut = scr_str_slice(fill, 0, (double)rem);
    size_t o = 0;
    if (!at_start) ops[o++] = s;
    for (size_t i = 0; i < k; i++) ops[o++] = fill;
    ops[o++] = cut;
    if (at_start) ops[o++] = s;
    ScrStr *joined = scr_str_join_halves(ops, o);
    scr_str_release(cut);
    free(ops);
    return joined;
  }
  size_t fill16 = scr_sidx_len(fill, scr_sidx(fill));
  size_t reps = pad16 / fill16, rem16 = pad16 % fill16;
  /* The truncated prefix of fill: whole chars while they fit in rem16
   * units; a final astral char that doesn't fit contributes U+FFFD. */
  size_t prefix_b = 0, prefix_units = 0;
  bool prefix_fffd = false;
  while (prefix_units < rem16) {
    size_t seq = scr_utf8_seq_len((unsigned char)fill->data[prefix_b]);
    size_t w = seq == 4 ? 2 : 1;
    if (prefix_units + w > rem16) { /* astral char split by the truncation */
      prefix_fffd = true;
      prefix_units += 1;
      break;
    }
    prefix_b += seq;
    prefix_units += w;
  }
  size_t pad_b = reps * fill->len + prefix_b +
                 (prefix_fffd ? SCR_REPLACEMENT_LEN : 0);
  if (pad_b > SCR_STR_MAX_LEN - s->len) scr_oom();
  size_t total = s->len + pad_b;
  ScrStr *r = scr_str_alloc(total, total);
  char *w = r->data + (at_start ? 0 : s->len);
  for (size_t i = 0; i < reps; i++) {
    memcpy(w, fill->data, fill->len);
    w += fill->len;
  }
  memcpy(w, fill->data, prefix_b);
  w += prefix_b;
  if (prefix_fffd) {
    memcpy(w, SCR_REPLACEMENT, SCR_REPLACEMENT_LEN);
    w += SCR_REPLACEMENT_LEN;
  }
  memcpy(at_start ? w : r->data, s->data, s->len);
  r->data[total] = '\0';
  return r;
}

ScrStr *scr_str_pad_start(ScrStr *s, double maxLength, ScrStr *fill) {
  return scr_pad_impl(s, maxLength, fill, true);
}

ScrStr *scr_str_pad_end(ScrStr *s, double maxLength, ScrStr *fill) {
  return scr_pad_impl(s, maxLength, fill, false);
}

/* ── parseInt: ECMA-262 19.2.5, exactly ───────────────────────────────
 * Skip JS whitespace, take an optional sign, resolve the radix through
 * ToInt32 (0 → 10 with a 0x/0X hex escape; 16 also strips the prefix;
 * outside 2..36 → NaN), scan the longest digit prefix, and round the
 * EXACT mathematical value to double. The fast path accumulates in u64
 * (u64→double conversion is correctly rounded); digit strings that
 * overflow 64 bits go through a small base-2^32 bignum and round-to-
 * nearest-even on the top 53 bits, so thousand-digit inputs in any radix
 * are Node-exact, Infinity overflow included. */

static double scr_to_int32_d(double d) {
  if (!isfinite(d) || d == 0) return 0;
  double m = fmod(trunc(d), 4294967296.0);
  if (m < 0) m += 4294967296.0;
  return m >= 2147483648.0 ? m - 4294967296.0 : m;
}

static int scr_digit_value(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'z') return c - 'a' + 10;
  if (c >= 'A' && c <= 'Z') return c - 'A' + 10;
  return 99;
}

/* Digit string → double (digits already validated against the radix,
 * leading zeros stripped, count >= 1). Node (V8) is the oracle, and V8 is
 * only EXACT where the spec requires it (radix 2, 4, 8, 10, 16, 32); for
 * every other radix it runs a 32-bit-chunked double accumulation whose
 * rounding error the spec explicitly permits ("mathInt may be an
 * implementation-dependent approximation"). Reproduce both behaviors
 * bit-exactly: the chunk loop for the approximate radixes, correct
 * rounding (u64 fast path, bignum beyond) for the exact ones. */
static double scr_digits_to_double(const char *p, size_t n, int radix) {
  if (radix != 10 && (radix & (radix - 1)) != 0) {
    /* V8's generic-radix loop (numbers/conversions.cc): consume the
     * longest digit run whose multiplier stays below 0xFFFFFFFF/36, then
     * fold with one double multiply-add per chunk — the rounding of each
     * fold IS the observable Node behavior. */
    const uint32_t kMaximumMultiplier = 0xFFFFFFFFu / 36u;
    double v = 0.0;
    size_t i = 0;
    bool done = false;
    do {
      uint32_t part = 0, multiplier = 1;
      for (;;) {
        if (i == n) {
          done = true;
          break;
        }
        uint32_t d = (uint32_t)scr_digit_value(p[i]);
        uint32_t m = multiplier * (uint32_t)radix;
        if (m > kMaximumMultiplier) break; /* digit starts the next chunk */
        part = part * (uint32_t)radix + d;
        multiplier = m;
        i++;
      }
      v = v * (double)multiplier + (double)part;
    } while (!done);
    return v;
  }
  /* u64 fast path: exact while the accumulator fits. */
  uint64_t acc = 0;
  size_t i = 0;
  for (; i < n; i++) {
    int dv = scr_digit_value(p[i]);
    if (acc > (UINT64_MAX - (uint64_t)dv) / (uint64_t)radix) break;
    acc = acc * (uint64_t)radix + (uint64_t)dv;
  }
  if (i == n) return (double)acc;
  /* Bignum path: base-2^32 limbs, little-endian, multiply-add per digit. */
  size_t cap = 4 + (n * 6) / 32; /* log2(36) < 6 bits per digit */
  uint32_t *limbs = malloc(cap * sizeof(uint32_t));
  if (!limbs) scr_oom();
  limbs[0] = (uint32_t)acc;
  limbs[1] = (uint32_t)(acc >> 32);
  size_t nl = limbs[1] ? 2 : 1;
  for (; i < n; i++) {
    uint64_t carry = (uint64_t)scr_digit_value(p[i]);
    for (size_t j = 0; j < nl; j++) {
      uint64_t t = (uint64_t)limbs[j] * (uint64_t)radix + carry;
      limbs[j] = (uint32_t)t;
      carry = t >> 32;
    }
    if (carry) {
      if (nl == cap) { /* unreachable by the cap bound; belt and braces */
        cap *= 2;
        limbs = realloc(limbs, cap * sizeof(uint32_t));
        if (!limbs) scr_oom();
      }
      limbs[nl++] = (uint32_t)carry;
    }
  }
  /* Round the bignum to double: top 53 bits, guard, sticky, half-even. */
  size_t topbits = 32 - (size_t)__builtin_clz(limbs[nl - 1]);
  size_t bitlen = 32 * (nl - 1) + topbits;
  /* bitlen > 64 here (the fast path overflowed), so shift > 0. */
  size_t shift = bitlen - 54; /* keep 53 mantissa bits + 1 guard bit */
  uint64_t top = 0;
  for (size_t k = 0; k < 54; k++) {
    size_t bit = shift + k;
    uint64_t b = (limbs[bit / 32] >> (bit % 32)) & 1u;
    top |= b << k;
  }
  bool sticky = false;
  for (size_t bit = 0; bit < shift && !sticky; bit++) {
    sticky = ((limbs[bit / 32] >> (bit % 32)) & 1u) != 0;
  }
  free(limbs);
  uint64_t mant = top >> 1;
  bool guard = (top & 1u) != 0;
  if (guard && (sticky || (mant & 1u))) mant++;
  int exp2 = (int)shift + 1;
  if (mant == (1ull << 53)) { /* rounding carried into a new bit */
    mant >>= 1;
    exp2++;
  }
  return ldexp((double)mant, exp2); /* overflow → HUGE_VAL, JS's Infinity */
}

double scr_parse_int(ScrStr *s, double radix) {
  double r32 = scr_to_int32_d(radix);
  const char *p = s->data;
  size_t n = s->len, i = 0;
  while (i < n) {
    size_t adv;
    uint32_t cp = scr_utf8_decode(p + i, &adv);
    if (!scr_is_js_whitespace(cp)) break;
    i += adv;
  }
  double sign = 1.0;
  if (i < n && (p[i] == '+' || p[i] == '-')) {
    if (p[i] == '-') sign = -1.0;
    i++;
  }
  int radix_i;
  bool strip_prefix = true;
  if (r32 != 0) {
    if (r32 < 2 || r32 > 36) return NAN;
    radix_i = (int)r32;
    if (radix_i != 16) strip_prefix = false;
  } else {
    radix_i = 10;
  }
  if (strip_prefix && i + 1 < n && p[i] == '0' &&
      (p[i + 1] == 'x' || p[i + 1] == 'X')) {
    i += 2;
    radix_i = 16;
  }
  size_t dig_start = i;
  while (i < n && scr_digit_value(p[i]) < radix_i) i++;
  if (i == dig_start) return NAN;
  while (dig_start < i && p[dig_start] == '0') dig_start++;
  if (dig_start == i) return sign * 0.0; /* all zeros; "-0" is -0 */
  return sign * scr_digits_to_double(p + dig_start, i - dig_start, radix_i);
}

/* ES parseFloat (ECMA-262 StrDecimalLiteral prefix over the trimmed
 * input): skip JS whitespace, then take the LONGEST decimal-literal
 * prefix — [+-]? (Infinity | digits [. digits*] | . digits) with an
 * optional [eE][+-]?digits exponent — and answer NaN when none exists.
 * Deliberately narrower than strtod's own grammar (no hex, no
 * "inf"/"nan" spellings, "Infinity" exact-case only), so the validated
 * span is COPIED before strtod sees it — handing strtod the raw tail
 * would let it claim "0x10" as hex where JS answers 0. strtod on the
 * validated span is correctly rounded (the JSON parser's precedent). */
double scr_parse_float(ScrStr *s) {
  const char *p = s->data;
  size_t n = s->len, i = 0;
  while (i < n) {
    size_t adv;
    uint32_t cp = scr_utf8_decode(p + i, &adv);
    if (!scr_is_js_whitespace(cp)) break;
    i += adv;
  }
  size_t start = i;
  double sign = 1.0;
  if (i < n && (p[i] == '+' || p[i] == '-')) {
    if (p[i] == '-') sign = -1.0;
    i++;
  }
  if (i + 8 <= n && memcmp(p + i, "Infinity", 8) == 0) {
    return sign * (double)INFINITY;
  }
  size_t int_digits = 0, frac_digits = 0;
  while (i < n && p[i] >= '0' && p[i] <= '9') {
    i++;
    int_digits++;
  }
  if (i < n && p[i] == '.') {
    size_t j = i + 1;
    while (j < n && p[j] >= '0' && p[j] <= '9') {
      j++;
      frac_digits++;
    }
    /* "." alone is not a literal; "1." is (trailing dot, no fraction). */
    if (int_digits > 0 || frac_digits > 0) i = j;
  }
  if (int_digits == 0 && frac_digits == 0) return NAN;
  size_t end = i;
  if (i < n && (p[i] == 'e' || p[i] == 'E')) {
    size_t j = i + 1;
    if (j < n && (p[j] == '+' || p[j] == '-')) j++;
    size_t ed = j;
    while (j < n && p[j] >= '0' && p[j] <= '9') j++;
    if (j > ed) end = j; /* exponent joins only with digits ("1e" is 1) */
  }
  size_t span = end - start;
  char buf[64];
  char *tmp = span < sizeof(buf) ? buf : malloc(span + 1);
  if (!tmp) scr_oom();
  memcpy(tmp, p + start, span);
  tmp[span] = '\0';
  double r = strtod(tmp, NULL);
  if (tmp != buf) free(tmp);
  return r;
}

/* ToNumber(string) — ECMA-262 7.1.4.1 StringToNumber, exactly. The
 * grammar (StringNumericLiteral) differs from parseFloat's in all three
 * directions: the WHOLE trimmed span must match (trailing garbage → NaN,
 * where parseFloat keeps the longest prefix), the non-decimal 0x/0o/0b
 * integer literals join (UNSIGNED only — a sign on them is NaN), and the
 * empty/whitespace-only string is +0 (parseFloat: NaN). Decimal spans
 * convert through strtod like parseFloat (copied first — strtod's own
 * grammar is wider — inheriting correct rounding, the JSON precedent);
 * 0x/0o/0b digits are the exact mathematical value rounded to nearest-
 * even via scr_digits_to_double (u64 fast path, bignum beyond 2^64 —
 * Node-exact for giant hex, Infinity overflow included: power-of-two
 * radixes take the exact path, never V8's approximate chunk loop). */
double scr_string_to_number(ScrStr *s) {
#ifdef SCR_ARRCEN_ON
  scr_arrcen_note(SCR_ARRCEN_STR2NUM, (long long)s->len);
#endif
  const char *p = s->data;
  size_t b = 0, e = s->len;
  while (b < e) {
    size_t adv;
    uint32_t cp = scr_utf8_decode(p + b, &adv);
    if (!scr_is_js_whitespace(cp)) break;
    b += adv;
  }
  while (e > b) {
    size_t cs = e - 1; /* back up to the lead byte of the last char */
    while (cs > b && ((unsigned char)p[cs] & 0xC0) == 0x80) cs--;
    size_t adv;
    uint32_t cp = scr_utf8_decode(p + cs, &adv);
    if (!scr_is_js_whitespace(cp)) break;
    e = cs;
  }
  if (b == e) return 0.0; /* empty or all StrWhiteSpace */
  p += b;
  size_t n = e - b;
  /* NonDecimalIntegerLiteral: 0x/0X, 0o/0O, 0b/0B — no sign admitted. */
  if (n >= 2 && p[0] == '0' &&
      (p[1] == 'x' || p[1] == 'X' || p[1] == 'o' || p[1] == 'O' ||
       p[1] == 'b' || p[1] == 'B')) {
    int radix = (p[1] == 'x' || p[1] == 'X') ? 16
              : (p[1] == 'o' || p[1] == 'O') ? 8
                                             : 2;
    size_t i = 2, dig_start = 2;
    while (i < n && scr_digit_value(p[i]) < radix) i++;
    if (i == dig_start || i != n) return NAN; /* no digits, or garbage */
    while (dig_start < i && p[dig_start] == '0') dig_start++;
    if (dig_start == i) return 0.0;
    return scr_digits_to_double(p + dig_start, i - dig_start, radix);
  }
  /* StrDecimalLiteral, whole-span: [+-]? (Infinity | digits [. digits*]
   * | . digits) ([eE][+-]?digits)? — nothing before, nothing after. */
  size_t i = 0;
  double sign = 1.0;
  if (p[0] == '+' || p[0] == '-') {
    if (p[0] == '-') sign = -1.0;
    i = 1;
  }
  if (n - i == 8 && memcmp(p + i, "Infinity", 8) == 0) {
    return sign * (double)INFINITY;
  }
  size_t int_digits = 0, frac_digits = 0;
  while (i < n && p[i] >= '0' && p[i] <= '9') {
    i++;
    int_digits++;
  }
  if (i < n && p[i] == '.') {
    i++;
    while (i < n && p[i] >= '0' && p[i] <= '9') {
      i++;
      frac_digits++;
    }
  }
  if (int_digits == 0 && frac_digits == 0) return NAN; /* ".", "+", "e5" */
  if (i < n && (p[i] == 'e' || p[i] == 'E')) {
    i++;
    if (i < n && (p[i] == '+' || p[i] == '-')) i++;
    size_t ed = i;
    while (i < n && p[i] >= '0' && p[i] <= '9') i++;
    if (i == ed) return NAN; /* "1e", "1e+" — exponent needs digits */
  }
  if (i != n) return NAN; /* trailing garbage ("1_000", "1.2.3", "12px") */
  char buf[64];
  char *tmp = n < sizeof(buf) ? buf : malloc(n + 1);
  if (!tmp) scr_oom();
  memcpy(tmp, p, n);
  tmp[n] = '\0';
  double r = strtod(tmp, NULL);
  if (tmp != buf) free(tmp);
  return r;
}

/* String(n) of a small non-negative integer is one immortal static: no allocation, no release, and every holder of the same number shares the
 * bytes. Static data only (file-backed, nothing runs at start-up). A consumer never mutates or frees a string of rc == IMMORTAL, the contract the
 * one-byte strings of scr_str_new already rely on. */
#define SCR_SMALLINT_MAX 1000
#define SCR_SI(s) {SCR_STR_IMMORTAL, sizeof(s) - 1, sizeof(s) - 1, s}
#define SCR_SI10(p) \
  SCR_SI(p "0"), SCR_SI(p "1"), SCR_SI(p "2"), SCR_SI(p "3"), SCR_SI(p "4"), SCR_SI(p "5"), SCR_SI(p "6"), SCR_SI(p "7"), SCR_SI(p "8"), SCR_SI(p "9")
#define SCR_SI100(p) \
  SCR_SI10(p "0"), SCR_SI10(p "1"), SCR_SI10(p "2"), SCR_SI10(p "3"), SCR_SI10(p "4"), SCR_SI10(p "5"), SCR_SI10(p "6"), SCR_SI10(p "7"), \
      SCR_SI10(p "8"), SCR_SI10(p "9")
static const SCR_STR_LIT(4) scr_smallint[] = {
    SCR_SI10(""),   SCR_SI10("1"),  SCR_SI10("2"),  SCR_SI10("3"),  SCR_SI10("4"),  SCR_SI10("5"),  SCR_SI10("6"),
    SCR_SI10("7"),  SCR_SI10("8"),  SCR_SI10("9"),  SCR_SI100("1"), SCR_SI100("2"), SCR_SI100("3"), SCR_SI100("4"),
    SCR_SI100("5"), SCR_SI100("6"), SCR_SI100("7"), SCR_SI100("8"), SCR_SI100("9")};
_Static_assert(sizeof scr_smallint / sizeof scr_smallint[0] == SCR_SMALLINT_MAX, "one entry per small integer, in order");

ScrStr *scr_f64_to_scrstr(double x) {
  /* -0 compares equal to 0 and prints as "0", as String(-0) does; NaN fails both tests. */
  if (x >= 0 && x < SCR_SMALLINT_MAX) {
    const uint32_t i = (uint32_t)x;
    if ((double)i == x) return (ScrStr *)&scr_smallint[i];
  }
  char buf[32];
  size_t len = scr_f64_to_str(x, buf);
  return scr_str_new(buf, len);
}

/* ── encodeURIComponent / encodeURI ───────────────────────────────────
 * ECMA-262 Encode() over the UTF-8 storage. The spec transcodes UTF-16
 * to UTF-8 and percent-encodes every byte outside the unescaped set —
 * storage here already IS well-formed UTF-8 (lone surrogates were
 * substituted with U+FFFD at their producers, SEMANTICS.md 2), so the
 * walk is byte-wise and the spec's URIError arm (unpaired surrogates)
 * is unreachable: the encoders are total. Unescaped sets are the
 * spec's: uriUnescaped = ALPHA / DIGIT / -_.!~*'() for
 * encodeURIComponent; encodeURI keeps uriReserved ;/?:@&=+$, and #
 * too. Hex digits are uppercase, per spec. Borrows s; result +1. */
static bool scr_uri_unescaped(unsigned char c, bool keep_reserved) {
  if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) return true;
  switch (c) {
    case '-': case '_': case '.': case '!': case '~': case '*': case '\'': case '(': case ')':
      return true;
    default:
      break;
  }
  if (!keep_reserved) return false;
  switch (c) {
    case ';': case '/': case '?': case ':': case '@': case '&': case '=':
    case '+': case '$': case ',': case '#':
      return true;
    default:
      return false;
  }
}

static ScrStr *scr_encode_uri_impl(ScrStr *s, bool keep_reserved) {
  const unsigned char *b = (const unsigned char *)s->data;
  size_t n = s->len, out_len = 0;
  for (size_t i = 0; i < n; i++) out_len += scr_uri_unescaped(b[i], keep_reserved) ? 1 : 3;
  if (out_len == n) return scr_str_retain(s); /* nothing escapes — share */
  ScrStr *out = scr_str_alloc_raw(out_len, out_len);
  static const char hex[] = "0123456789ABCDEF";
  char *w = out->data;
  for (size_t i = 0; i < n; i++) {
    if (scr_uri_unescaped(b[i], keep_reserved)) {
      *w++ = (char)b[i];
    } else {
      *w++ = '%';
      *w++ = hex[b[i] >> 4];
      *w++ = hex[b[i] & 0xF];
    }
  }
  out->len = (uint32_t)out_len;
  out->data[out_len] = '\0';
  return out;
}

ScrStr *scr_encode_uri_component(ScrStr *s) { return scr_encode_uri_impl(s, false); }

ScrStr *scr_encode_uri(ScrStr *s) { return scr_encode_uri_impl(s, true); }

/* ── isWellFormed / toWellFormed ──────────────────────────────────────
 * Storage here IS well-formed by invariant: every producer substitutes
 * the lone surrogates JS strings could carry with U+FFFD at creation
 * (SEMANTICS.md 2), so no string this runtime can hold is ill-formed.
 * isWellFormed answers the constant the invariant guarantees and
 * toWellFormed is the identity (per spec both are no-ops on well-formed
 * input). A program whose Node run would see `false` already diverged
 * at the string's creation, not here. */
bool scr_str_is_well_formed(ScrStr *s) {
  (void)s;
  return true;
}

ScrStr *scr_str_to_well_formed(ScrStr *s) { return scr_str_retain(s); }

/* Immortal interned booleans (same layout trick the emitter uses for
 * string literals). */
static const SCR_STR_LIT(5) scr_lit_true = {SCR_STR_IMMORTAL, 4, 4, "true"};
static const SCR_STR_LIT(6) scr_lit_false = {SCR_STR_IMMORTAL, 5, 5, "false"};

ScrStr *scr_bool_to_scrstr(bool b) {
  return b ? (ScrStr *)&scr_lit_true : (ScrStr *)&scr_lit_false;
}

/* The string iterator's step (for-of over strings): the full CHARACTER at
 * UTF-16 index i — one code POINT, so an astral char comes back as its
 * whole two-unit string where charAt would truncate to U+FFFD. The
 * iterating loop advances by the result's UTF-16 length, exactly JS's
 * String[Symbol.iterator] contract. Storage is valid UTF-8 by invariant
 * (literals canonicalized lone surrogates to U+FFFD at creation), so every
 * decode is a whole char; an i addressing the LOW half of an astral pair
 * (unreachable from the iterator, which only lands on char starts) answers
 * the containing char. Out of range → empty string. Borrows s; +1. */
ScrStr *scr_str_cp_at(ScrStr *s, double i) {
  double idx = scr_to_integer_or_infinity(i);
  if (!(idx >= 0)) return scr_str_empty();
  if (idx >= (double)s->len) return scr_str_empty(); /* len16 <= len */
  ScrSidx *e = scr_sidx(s);
  if (e->u16len == s->len) { /* all ASCII */
    return (ScrStr *)&scr_ascii1[(unsigned char)s->data[(size_t)idx]];
  }
  bool mid;
  size_t off = scr_u16_to_byte_c(s, e, (size_t)idx, &mid);
  if (off >= s->len) return scr_str_empty(); /* out of range */
  size_t adv;
  uint32_t cp = scr_utf8_decode(s->data + off, &adv);
  if (mid) return scr_str_half(0xDC00u + ((cp - 0x10000u) & 0x3FFu));
  int32_t half = scr_str_half_at(s, off);
  if (half >= 0) return scr_str_half((uint32_t)half);
  return scr_str_from_span(s->data + off, adv);
}


/* ── the URI component codecs (encodeURIComponent/decodeURIComponent) ──
 * ECMA-262 Encode/Decode with the component sets, byte-wise over the
 * runtime's UTF-8 storage: the spec percent-encodes each code point's
 * UTF-8 bytes, which over UTF-8 storage is exactly a byte scan, and
 * Decode's "octets must form a valid UTF-8 encoding" is a strict
 * validation of the assembled escape bytes (raw bytes copy through —
 * they are the already-valid encoding of code points the spec leaves
 * untouched). */

/* The component unreserved set: ALPHA / DIGIT / - _ . ! ~ * ' ( ). */
static bool scr_uri_unreserved(unsigned char c) {
  if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) return true;
  switch (c) {
    case '-': case '_': case '.': case '!': case '~':
    case '*': case '\'': case '(': case ')':
      return true;
    default:
      return false;
  }
}

ScrStr *scr_str_encode_uri_component(ScrStr *s) {
  size_t extra = 0;
  for (size_t i = 0; i < s->len; i++) {
    if (!scr_uri_unreserved((unsigned char)s->data[i])) extra += 2;
  }
  if (extra == 0) {
    scr_str_retain(s);
    return s;
  }
  static const char hex[] = "0123456789ABCDEF";
  ScrStr *out = scr_str_alloc_raw(s->len + extra, s->len + extra);
  char *w = out->data;
  for (size_t i = 0; i < s->len; i++) {
    unsigned char c = (unsigned char)s->data[i];
    if (scr_uri_unreserved(c)) {
      *w++ = (char)c;
    } else {
      *w++ = '%';
      *w++ = hex[c >> 4];
      *w++ = hex[c & 0xf];
    }
  }
  out->data[out->len] = '\0';
  return out;
}

static void scr_uri_malformed(void) {
  scr_throw_error_named(scr_str_new("URIError", 8),
                        scr_str_new("URI malformed", 13));
}

/* One %XX escape's byte, or -1 (bad hex / truncated). */
static int scr_uri_hex_byte(const char *p, size_t rem) {
  if (rem < 3 || p[0] != '%') return -1;
  int hi, lo;
  char a = p[1], b = p[2];
  if (a >= '0' && a <= '9') hi = a - '0';
  else if (a >= 'A' && a <= 'F') hi = a - 'A' + 10;
  else if (a >= 'a' && a <= 'f') hi = a - 'a' + 10;
  else return -1;
  if (b >= '0' && b <= '9') lo = b - '0';
  else if (b >= 'A' && b <= 'F') lo = b - 'A' + 10;
  else if (b >= 'a' && b <= 'f') lo = b - 'a' + 10;
  else return -1;
  return (hi << 4) | lo;
}

/* The non-throwing core of decodeURIComponent: NULL on malformed input
 * (bad hex, invalid UTF-8 octets) instead of the URIError — the
 * querystring unit's unescape needs exactly the try/catch shape Node's
 * qsUnescape wraps around decodeURIComponent (scr_qs.c), and the throwing
 * entry point below stays byte-identical by rethrowing over NULL. */
static ScrStr *scr_uri_decode_core(ScrStr *s, int keep_reserved);

ScrStr *scr_str_decode_uri_component_try(ScrStr *s) { return scr_uri_decode_core(s, 0); }

/* decodeURI: the same decoder, except that an escape of a character in the
 * reserved set `;/?:@&=+$,#` is left AS WRITTEN (the three bytes, case
 * included) instead of decoded. */
static ScrStr *scr_uri_decode_core(ScrStr *s, int keep_reserved) {
  /* Decoding only ever shrinks (%XX → 1 byte), so len is a safe cap. */
  ScrStr *out = scr_str_alloc_raw(0, s->len);
  size_t w = 0;
  const char *p = s->data;
  size_t n = s->len, i = 0;
  while (i < n) {
    if (p[i] != '%') {
      out->data[w++] = p[i++];
      continue;
    }
    int b0 = scr_uri_hex_byte(p + i, n - i);
    if (b0 < 0) goto malformed;
    i += 3;
    if (b0 < 0x80) {
      if (keep_reserved && b0 != 0 && strchr(";/?:@&=+$,#", b0) != NULL) {
        memcpy(out->data + w, p + i - 3, 3);
        w += 3;
        continue;
      }
      /* The empty component reserved set: every ASCII escape decodes. */
      out->data[w++] = (char)b0;
      continue;
    }
    /* Multibyte: the continuation bytes must ALSO be escapes (a raw byte
     * is its own code point in the spec's string, never a continuation),
     * and the whole sequence must be strictly valid UTF-8. */
    int need;                /* continuation count */
    int lo = 0x80, hi = 0xBF; /* first continuation's tightened range */
    if (b0 >= 0xC2 && b0 <= 0xDF) need = 1;
    else if (b0 == 0xE0) { need = 2; lo = 0xA0; }
    else if (b0 == 0xED) { need = 2; hi = 0x9F; } /* no surrogates */
    else if (b0 >= 0xE1 && b0 <= 0xEF) need = 2;
    else if (b0 == 0xF0) { need = 3; lo = 0x90; }
    else if (b0 == 0xF4) { need = 3; hi = 0x8F; } /* <= U+10FFFF */
    else if (b0 >= 0xF1 && b0 <= 0xF3) need = 3;
    else goto malformed; /* 0x80..0xC1, 0xF5..0xFF: never a leading byte */
    out->data[w++] = (char)b0;
    for (int k = 0; k < need; k++) {
      int bc = scr_uri_hex_byte(p + i, n - i);
      if (bc < 0) goto malformed;
      if (k == 0 ? (bc < lo || bc > hi) : (bc < 0x80 || bc > 0xBF)) goto malformed;
      i += 3;
      out->data[w++] = (char)bc;
    }
  }
  out->len = (uint32_t)w;
  out->data[w] = '\0';
  return out;
malformed:
  scr_str_release(out);
  return NULL;
}

ScrStr *scr_str_decode_uri_component(ScrStr *s) {
  ScrStr *out = scr_str_decode_uri_component_try(s);
  if (!out) {
    scr_uri_malformed();
    return NULL;
  }
  return out;
}

ScrStr *scr_str_decode_uri(ScrStr *s) {
  ScrStr *out = scr_uri_decode_core(s, 1);
  if (!out) {
    scr_uri_malformed();
    return NULL;
  }
  return out;
}

/* The next UTF-8 code point of p[i..n), advancing i; a malformed byte is its
 * own unit (the strings this runtime holds are valid UTF-8, so this is the
 * defensive arm). */
static uint32_t scr_esc_next_cp(const unsigned char *p, size_t n, size_t *i) {
  unsigned char c = p[*i];
  size_t need = c >= 0xF0 ? 3 : c >= 0xE0 ? 2 : c >= 0xC0 ? 1 : 0;
  if (need == 0 || *i + need >= n) {
    (*i)++;
    return c;
  }
  uint32_t cp = need == 1 ? (c & 0x1Fu) : need == 2 ? (c & 0x0Fu) : (c & 0x07u);
  for (size_t k = 1; k <= need; k++) cp = (cp << 6) | (p[*i + k] & 0x3Fu);
  *i += need + 1;
  return cp;
}

ScrStr *scr_str_escape(ScrStr *s) {
  static const char hex[] = "0123456789ABCDEF";
  const unsigned char *p = (const unsigned char *)s->data;
  size_t n = s->len, i = 0;
  ScrStr *out = scr_str_alloc_raw(0, n * 3 + 1);
  size_t w = 0;
  while (i < n) {
    uint32_t cp = scr_esc_next_cp(p, n, &i);
    uint32_t units[2];
    int nu = 1;
    if (cp >= 0x10000) {
      cp -= 0x10000;
      units[0] = 0xD800 + (cp >> 10);
      units[1] = 0xDC00 + (cp & 0x3FF);
      nu = 2;
    } else {
      units[0] = cp;
    }
    for (int k = 0; k < nu; k++) {
      uint32_t u = units[k];
      if ((u >= 'A' && u <= 'Z') || (u >= 'a' && u <= 'z') || (u >= '0' && u <= '9') ||
          u == '@' || u == '*' || u == '_' || u == '+' || u == '-' || u == '.' || u == '/') {
        out->data[w++] = (char)u;
      } else if (u < 256) {
        out->data[w++] = '%';
        out->data[w++] = hex[u >> 4];
        out->data[w++] = hex[u & 15];
      } else {
        out->data[w++] = '%';
        out->data[w++] = 'u';
        out->data[w++] = hex[(u >> 12) & 15];
        out->data[w++] = hex[(u >> 8) & 15];
        out->data[w++] = hex[(u >> 4) & 15];
        out->data[w++] = hex[u & 15];
      }
    }
  }
  out->len = (uint32_t)w;
  out->data[w] = '\0';
  return out;
}

static int scr_esc_hexval(unsigned char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

ScrStr *scr_str_unescape(ScrStr *s) {
  const unsigned char *p = (const unsigned char *)s->data;
  size_t n = s->len, i = 0, nu = 0;
  /* UTF-16 units: never more than one per input byte. */
  uint16_t *u = (uint16_t *)malloc((n + 1) * sizeof(uint16_t));
  if (!u) scr_oom();
  while (i < n) {
    if (p[i] == '%') {
      if (i + 5 < n && p[i + 1] == 'u') {
        int a = scr_esc_hexval(p[i + 2]), b = scr_esc_hexval(p[i + 3]);
        int c = scr_esc_hexval(p[i + 4]), d = scr_esc_hexval(p[i + 5]);
        if (a >= 0 && b >= 0 && c >= 0 && d >= 0) {
          u[nu++] = (uint16_t)((a << 12) | (b << 8) | (c << 4) | d);
          i += 6;
          continue;
        }
      }
      if (i + 2 < n) {
        int a = scr_esc_hexval(p[i + 1]), b = scr_esc_hexval(p[i + 2]);
        if (a >= 0 && b >= 0) {
          u[nu++] = (uint16_t)((a << 4) | b);
          i += 3;
          continue;
        }
      }
      u[nu++] = '%';
      i++;
      continue;
    }
    uint32_t cp = scr_esc_next_cp(p, n, &i);
    if (cp >= 0x10000) {
      cp -= 0x10000;
      u[nu++] = (uint16_t)(0xD800 + (cp >> 10));
      u[nu++] = (uint16_t)(0xDC00 + (cp & 0x3FF));
    } else {
      u[nu++] = (uint16_t)cp;
    }
  }
  ScrStr *out = scr_str_alloc_raw(0, nu * 3 + 1);
  size_t w = 0;
  for (size_t k = 0; k < nu; k++) {
    uint32_t cp = u[k];
    if (cp >= 0xD800 && cp <= 0xDBFF && k + 1 < nu && u[k + 1] >= 0xDC00 && u[k + 1] <= 0xDFFF) {
      cp = 0x10000 + ((cp - 0xD800) << 10) + (u[k + 1] - 0xDC00);
      k++;
    } else if (cp >= 0xD800 && cp <= 0xDFFF) {
      cp = 0xFFFD;
    }
    if (cp < 0x80) {
      out->data[w++] = (char)cp;
    } else if (cp < 0x800) {
      out->data[w++] = (char)(0xC0 | (cp >> 6));
      out->data[w++] = (char)(0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {
      out->data[w++] = (char)(0xE0 | (cp >> 12));
      out->data[w++] = (char)(0x80 | ((cp >> 6) & 0x3F));
      out->data[w++] = (char)(0x80 | (cp & 0x3F));
    } else {
      out->data[w++] = (char)(0xF0 | (cp >> 18));
      out->data[w++] = (char)(0x80 | ((cp >> 12) & 0x3F));
      out->data[w++] = (char)(0x80 | ((cp >> 6) & 0x3F));
      out->data[w++] = (char)(0x80 | (cp & 0x3F));
    }
  }
  free(u);
  out->len = (uint32_t)w;
  out->data[w] = '\0';
  return out;
}
