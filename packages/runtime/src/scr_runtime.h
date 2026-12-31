/* scriptc runtime — public API.
 * Every scriptc binary compiles these sources in; there is no shared library.
 *
 * Prefix conventions: the runtime owns "scr_" and "SCR_" macros/"Scr" type names.
 * Compiler-emitted symbols use "sc_f_" (functions), "sc_l_" (locals),
 * "sc_t" (temps) and never collide.
 */
#ifndef SCR_RUNTIME_H
#define SCR_RUNTIME_H

#include <math.h>    /* floor/trunc/ceil/copysign in the inline fast arms */
#include <stdarg.h>  /* va_list in the emitter listener adapters */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>    /* memcpy in the inline slot accessors */
#include <sys/types.h> /* ssize_t in the transport ops table */

/* Node v24's stream default (lib/internal/streams/state.js — 64 KiB
 * since nodejs/node#52037, EXCEPT win32, where the very same line keeps
 * the old 16 KiB: `process.platform === 'win32' ? 16 * 1024 : 64 * 1024`.
 * The triple decides at compile time, like the path/EOL bindings). */
#ifdef _WIN32
#define SCR_STREAM_DEFAULT_HWM 16384
#else
#define SCR_STREAM_DEFAULT_HWM 65536
#endif


/* ── win32 libc shims (scr_win.c; see the windows portability inventory) ──
 * The POSIX/BSD functions the runtime calls that mingw-w64's CRT does not
 * provide: stpcpy (POSIX.1-2008; scr_number.c's digit writer), the
 * arc4random_buf CSPRNG (Math.random and node:crypto; RtlGenRandom
 * underneath), gmtime_r (scr_http.c's Date header; the CRT's gmtime is
 * already per-thread), and strcasestr (scr_http.c's token scan).
 * scr_win.c — compiled into win32-target builds only (cc.ts) —
 * implements all of them. Declared here so every TU that calls them
 * through scr_runtime.h compiles unchanged; POSIX hosts never see
 * these. */
#ifdef _WIN32
#include <time.h> /* time_t / struct tm for the gmtime_r shim */
char *stpcpy(char *dst, const char *src);
void arc4random_buf(void *buf, size_t n);
struct tm *gmtime_r(const time_t *t, struct tm *out);
char *strcasestr(const char *hay, const char *needle);

/* ── MSVC-ABI-only gaps ─────────────────────────────────────────────────
 * Everything above this point is for BOTH win32 toolchains. mingw-w64's
 * CRT additionally ships its own POSIX-shaped <sys/types.h>, which is
 * where ssize_t comes from on that lane; MSVC's own headers have no such
 * typedef at all (BaseTsd.h's SSIZE_T is the closest equivalent). Guarded
 * on the compiler (_MSC_VER), not the OS (_WIN32), so the shipping
 * target — x86_64-windows-gnu via zig cc, where _MSC_VER is never
 * defined — never sees this block. */
#ifdef _MSC_VER
#include <BaseTsd.h> /* SSIZE_T */
typedef SSIZE_T ssize_t;

/* mode_t: same story. mingw-w64 gets it from its own <sys/types.h>
 * (pulled in by <sys/stat.h>); MSVC's <sys/stat.h> has only the bare
 * _S_IFxxx bit constants, no mode_t typedef. Used purely as a small
 * integer (cast at every call site, e.g. (mode_t)mode), so a plain
 * unsigned short is behaviour-identical to mingw's own typedef. */
typedef unsigned short mode_t;

/* S_ISREG/S_ISDIR/S_ISFIFO/S_ISCHR/S_ISBLK: mingw's <sys/stat.h> defines
 * these POSIX convenience macros over its own _S_IFMT bits; MSVC's
 * <sys/stat.h> only has the bare _S_IFxxx constants, no S_ISxxx macros.
 * (S_ISLNK/S_ISSOCK are deliberately left undefined here: mingw doesn't
 * define those two either, and the one call site that needs them
 * already guards itself with #ifdef S_ISLNK / #ifdef S_ISSOCK -- see
 * scr_lib.c. Adding them here would make that site diverge from the
 * mingw lane instead of matching it.) Windows' native stat() never
 * sets a block-device bit, so S_ISBLK below is unconditionally false --
 * the same answer mingw's own S_ISBLK gives in practice on this OS. */
#define S_ISREG(m)  (((m) & _S_IFMT) == _S_IFREG)
#define S_ISDIR(m)  (((m) & _S_IFMT) == _S_IFDIR)
#define S_ISFIFO(m) (((m) & _S_IFMT) == _S_IFIFO)
#define S_ISCHR(m)  (((m) & _S_IFMT) == _S_IFCHR)
#define S_ISBLK(m)  ((void)(m), 0)

/* clock_gettime / nanosleep: mingw-w64 ships both (its <time.h> pulls in pthread_time.h); the UCRT has neither. Declared here so every TU compiles
 * unchanged, and defined in scr_win.c under the same _MSC_VER guard, so the mingw lane keeps its own CRT's versions and links nothing new.
 * Directory enumeration is not a CRT call on Windows at all: scr_winfs.h walks it over FindFirstFileW. */
/* PATH_MAX: mingw-w64 defines it, the UCRT's <limits.h> does not (scr_lib.c
 * sizes its _fullpath buffers with it). MAX_PATH's value, which is what
 * _fullpath is bounded by. */
#include <limits.h>
#ifndef PATH_MAX
#define PATH_MAX 260
#endif

typedef int clockid_t;
#define CLOCK_REALTIME  0
#define CLOCK_MONOTONIC 1
int clock_gettime(clockid_t id, struct timespec *ts);
int nanosleep(const struct timespec *req, struct timespec *rem);

#endif
#endif

/* ── process ──────────────────────────────────────────────────────────── */

/* Called once at the top of main: private stdout formatter buffer,
 * flush-at-exit, RC audit registration (when built with -DSCR_RC_AUDIT).
 * JavaScript-visible writes flush before returning. */
void scr_init(void);

/* ── the trap funnel (scr_console.c; scr_library.c under -DSCR_LIB) ──────
 * Every unrecoverable runtime trap — OOM, semantic range traps, internal-
 * invariant failures — funnels through this pair instead of open-coded
 * fputs/fprintf + abort. Executable builds expand to exactly the historical
 * behavior (the message's bytes on stderr, then abort — the default lane
 * must not change by a byte). Library builds (-DSCR_LIB) route the message to
 * the host-registered panic sink and abort only as the last resort: before
 * registration, or if the sink returns (the ruled host-contract violation —
 * a conforming sink longjmps to a host frame BELOW the entry, never back
 * into library frames). Messages keep their trailing newline in both lanes;
 * the library funnel additionally assembles every DETECTED trap into the
 * structured trap-teaching form before delivery (a message that already
 * begins with the 0x01 marker passes verbatim) — see ScrLibSinkFn below. */
_Noreturn void scr_trap(const char *msg);
_Noreturn void scr_trap_fmt(const char *fmt, ...);

/* ── library mode (scr_library.c, linked only into library artifacts) ─────
 * A library artifact has no main, no event loop, no signal handlers, no
 * atexit registrations, and never touches host stdio modes or buffering:
 * initialization runs inside the profile-named init entry (re-runnable
 * deterministically), traps route to the sink above, and buffer-class
 * results live in a library-owned result arena. Everything here compiles only
 * under -DSCR_LIB; executable builds never contain it. */
#ifdef SCR_LIB
typedef struct ScrStr ScrStr;     /* full definitions below (C11 repeat) */
typedef struct ScrBytes ScrBytes;
/* The host's panic sink: msg is UTF-8, valid only for the duration of the
 * call; address is the trap site's return address (0 when the toolchain
 * cannot supply one); ctx is the registration's opaque pointer. The sink
 * must not call back into any library entry and must not unwind or longjmp
 * back into library frames.
 *
 * Message shape (the ratified structured trap-teaching encoding): a
 * BASELINE message is plain text whose first byte is printable (>= 0x20) —
 * no emitter path ever produces an unstructured message starting below
 * 0x20. A STRUCTURED message begins with the marker byte 0x01 followed by
 * the human teaching text and 0x1F-separated fields:
 *
 *   0x01  text  0x1F code  0x1F symbol  [ 0x1F remediation ]
 *
 * so msg_len > 0 && msg[0] == 0x01 is the one version test. Parse: split
 * the bytes after the marker on 0x1F — field 0 is the human text, 1 the
 * diagnostic code, 2 the trapping symbol as the host linked it, 3 the
 * remediation; a missing or empty field means none; ignore any field past
 * the fourth. Fields are (pointer, length) — never assume NUL termination.
 * A plain-text host may print the whole buffer: the teaching leads it.
 *
 * Every trap the runtime DETECTS arrives structured: the funnel assembles
 * the baseline human line into field 0 unchanged, a stable code for the
 * trap kind (the compiler registry's SC4013–SC4019 runtime family,
 * classified in scr_library.c), the entry symbol recorded by the trapping
 * entry's prologue, and the profile's remediation for that code when the
 * program TU's overlay table declares one (the whole fourth field is
 * absent otherwise). A message that already begins with the marker — a
 * facade-authored structured throw, or the wrapper's compile-time-
 * assembled SC4012 contract trap — passes through byte-for-byte. */
typedef void (*ScrLibSinkFn)(void *ctx, const uint8_t *msg, size_t msg_len,
                              uint64_t address);
void scr_library_set_sink(ScrLibSinkFn fn, void *ctx); /* latest wins */

/* Entry prologue: aborts deterministically when the library is poisoned (a
 * trap already fired — no profile entry may run again; recovery is process
 * restart). reset_arena additionally drops the result arena (the
 * auto-reset posture, and the reset/collect entries' shared body).
 * entry_symbol is the generated entry's external symbol exactly as the
 * host linked it (a static string in the program TU): the prologue records
 * it in the funnel's current-entry slot so a detected trap's structured
 * message can name the trapping entry — sound as a single static slot
 * because exactly one core is ever live and entries never nest. Init and
 * the mode entries (reset, collect) record theirs too; the identity
 * getters and sink registration touch no runtime and never trap. */
void scr_library_entry(bool reset_arena, const char *entry_symbol);
void scr_library_arena_reset(void);
/* The mode-provided collect entry's body: arena reset + a full cycle
 * collection (snapshot-invariant by construction — collection frees only
 * unreachable cycles). */
void scr_library_collect(void);

/* Full session reset, called by the generated init entry AFTER the program
 * TU released and zeroed its globals: pending-exception clear, arena
 * reset, the reset registry's drains (the units' repointed atexit halves),
 * the library's interned process values, a cycle collection, and — under
 * SCR_RC_AUDIT — the zero-live-heap assertion (a failure is a trap through
 * the sink, never _Exit). */
void scr_library_reset(void);
/* Where a unit would atexit() a lazy teardown, library builds register it
 * here instead (called on every scr_library_reset, registered once). */
void scr_library_register_reset(void (*fn)(void));
/* An escaped exception at an entry boundary: renders the same "Uncaught
 * ..." text the executable epilogue prints, releases the payload, and
 * routes the text through the trap funnel. No-op when nothing is pending.
 * The ratified verbatim rule: a thrown message that ALREADY begins with the
 * structured marker 0x01 (a thrown string, or an Error whose .message
 * starts with it) is delivered byte-for-byte — no "Uncaught " prefix, no
 * added newline — which is how facade-authored structured teachings ride
 * the throw channel to the sink. Defined in scr_exception.c (it owns the
 * cell). */
void scr_library_check_exc(void);

/* The length-taking funnel entry (library lane only): delivers exactly the
 * given bytes to the sink — the verbatim path above needs it because a
 * structured message is length-delimited, never NUL-scanned. */
_Noreturn void scr_trap_len(const char *msg, size_t len);

/* The runtime-trap overlay table, DEFINED by the generated program TU
 * (both emissions emit identical data) and consumed by the funnel when it
 * assembles a detected trap's structured message: flat triples of
 * (code, teaching-or-NULL, remediation-or-NULL), one per runtime trap code
 * (SC4013–SC4019 family) the profile declares text for; _len counts
 * triples. A declared teaching replaces the baseline human line as field 0;
 * a declared remediation becomes the optional fourth field. */
extern const char *const scr_library_trap_overlays[];
extern const size_t scr_library_trap_overlays_len;

/* Marshalling helpers the generated wrappers call (both emissions share
 * these bodies, which is how the two lanes stay identical by
 * construction). Inbound is borrowed-and-copied; outbound values MOVE into
 * the result arena and stay valid until the next arena reset. String
 * results are NUL-terminated after *out_len bytes (ScrStr's layout). */
ScrStr *scr_library_str_in(const uint8_t *p, size_t len);   /* +1 */
/* trap_msg is the wrapper's compiler-assembled host-contract trap message
 * (structured trap-teaching bytes naming this entry's symbol), delivered
 * through the funnel when len falls outside the marshalling class. */
ScrBytes *scr_library_bytes_in(const uint8_t *p, size_t len, const char *trap_msg); /* +1, u8 */
/* The inbound declared-integer edge (ask 4's i64/u64 parameter classes):
 * exact conversion for |v| <= 2^53-1, the host-contract trap (same
 * assembled SC4012 message shape as the bytes trap) past it — silent
 * rounding is a coercion the author never wrote. */
double scr_library_i64_in(int64_t v, const char *trap_msg);
double scr_library_u64_in(uint64_t v, const char *trap_msg);
void scr_library_str_out(ScrStr *s, const uint8_t **out, size_t *out_len);
void scr_library_bytes_out(ScrBytes *b, const uint8_t **out, size_t *out_len);

#define scr_atexit(fn) scr_library_register_reset(fn)
#else
#define scr_atexit(fn) atexit(fn)
#endif /* SCR_LIB */

/* ── cycle collection (scr_cycle.c) ───────────────────────────────────
 * Reference counting alone cannot free cycles, so every object that can
 * participate in one — capture boxes, heap closures, unions, promises, and
 * compiler-emitted class/record shapes with cycle-capable fields — is
 * allocated with a hidden header directly BEFORE the object: a trace
 * function (enumerates the object's cycle-capable children), a teardown
 * function (frees the object WITHOUT releasing traced children), and the
 * trial-deletion bookkeeping (color + candidate-root buffer state). Types
 * that can never be in a cycle — strings above all, plus arrays of scalar/
 * string/bytes elements, and shapes whose fields are all acyclic
 * (dyn values used to be on this list and are not: the checked-dynamic
 * tree is how a compiled program represents a JS-shaped object graph, its
 * members/[[Prototype]] links/accessor tables all point at further dyn
 * values, so one back-link makes a ring -- and every such ring was
 * uncollectable for as long as the node carried no header)
 * — keep the lean 1-word `rc` header and pay nothing. Arrays and maps are
 * cycle-capable exactly when their element/value type is (a record element
 * can point back at the array holding it).
 *
 * The collector is synchronous Bacon–Rajan trial deletion: a release that
 * leaves a candidate's rc above zero buffers it as a possible cycle root;
 * collection walks the buffer (markGray: trial-decrement internal edges;
 * scan: restore externally-referenced subgraphs; collectWhite: free the
 * dead cycle members, releasing only edges that LEAVE the white set).
 * Collection points: program exit (before the RC audit), event-loop
 * quiescence, and a root-buffer threshold (SCR_CYCLE_THRESHOLD env var,
 * default 256). There is no concurrent or incremental collection.
 *
 * Contract for trace/teardown pairs (the compiler emits them for shapes,
 * the runtime owns its own): trace(obj) visits exactly the strong
 * references to children that themselves carry a cycle header (visit
 * callbacks tolerate NULL and immortal children); the teardown releases
 * exactly the complement (strings, arrays, acyclic shapes), frees internal
 * buffers, and frees the block via scr_cyc_free. Every heap object's
 * FIRST member is `size_t rc`, which is what lets the collector adjust
 * counts generically.
 */
typedef void (*ScrTraceVisit)(void *child, void *ctx);
typedef void (*ScrTraceFn)(void *obj, ScrTraceVisit visit, void *ctx);
typedef void (*ScrCycFreeFn)(void *obj);

enum { SCR_CYC_BLACK = 0, SCR_CYC_PURPLE = 1, SCR_CYC_GRAY = 2, SCR_CYC_WHITE = 3 };

/* ── the small-block pool ─────────────────────────────────────────────
 * A size-class free list in front of malloc, for the two allocation
 * sites a compiled program spends most of its allocator time in.
 *
 * WHY, with the numbers that motivated it. A per-function cycle profile
 * of the messaging bench (the realistic axis) puts 7.4% of all run
 * cycles inside scr_str_alloc and 7.5% inside scr_str_release - and
 * those two functions are almost nothing BUT a malloc and a free, so
 * that is ~15% of the run spent in the C allocator on strings whose
 * mean size is 76 bytes. On the closure axis the same profile puts 5.2%
 * in scr_cyc_alloc (a calloc) and 5.4% in scr_cyc_free (a free). The
 * allocation COUNTS were already known - one line, scr_string.c:68, is
 * 85.6% of every allocation a messaging run makes - but a count is not
 * a cost until something times it.
 *
 * WHAT IT IS. Blocks are rounded up to a 16-byte grain; a freed block
 * goes on the list for its class instead of back to the CRT, and the
 * next request for that class pops it. Nothing else changes: the block
 * is still an ordinary malloc block, the pointer is still
 * max-aligned (every class is a multiple of 16 and the block IS the
 * malloc pointer), and a block never migrates between classes because
 * the size handed to give() is derived from the same field the size
 * handed to take() was.
 *
 * WHAT IT IS NOT. It is not an arena and it does not defer frees: a
 * pooled block is reusable immediately and the pool never walks. The
 * cap is what keeps it from becoming a memory leak with good manners -
 * peak RSS is one of the compiled binary's real wins (14-27x better than
 * Node) and an unbounded free list would spend it.
 *
 * WHICH CAP IS LIVE, because this passage named the wrong one. At
 * SCR_POOL_DEPTH 64 and 32 classes a pool's worst case is
 * 64 * (8 + 16 + ... + 256) = 270 KiB -- but that is the DEPTH arm, and
 * SCR_POOL_BUDGET now defaults to 16777216, so scr_pool_give compiles the
 * BYTE arm and the depth arm is the one that is off. The live worst case
 * per pool is therefore 16 MiB, not 270 KiB, and there are FOUR pools --
 * not the two this line said until the byte budget was measured:
 * scr_cyc_blocks (scr_cycle.c), scr_str_blocks (scr_string.c), and
 * scr_json_key_blocks and scr_dyn_ext_blocks (both scr_json.c). Up to
 * 64 MiB of blocks the program has dropped and this pool has kept.
 *
 * That is not a hypothetical bound. zapo's string arena carves 3.06 MiB
 * and its own freelist receives ZERO blocks, because scr_str_release
 * tries the pool first and reaches the arena's list only on a REFUSAL --
 * and a 16 MiB pool does not refuse. Measured, tests/perf/cycstat.
 *
 * THE GRAIN IS 8, NOT 16, AND THAT WAS MEASURED. 16 is the obvious
 * choice - it is malloc's own alignment - and it is 7% faster here
 * because coarser classes hit more often. It also costs 3.26 MB of peak
 * RSS on the messaging bench AT FIXED WORK, and peak RSS is one of this
 * binary's real wins. A control build with the pool switched off but the
 * rounding left in reproduced the whole 3.26 MB, which locates the cost
 * in the ROUNDING and not in the retention. An 8-byte grain measures
 * 36,720 KiB against the base's 36,688 - inside run-to-run noise - and
 * still takes 16% off CPU time. The depth was swept too, 8/16/32/64,
 * and moved peak RSS by 0.16%: the retention was never the term.
 *
 * THE DEPTH IS THE RIGHT BOUND FOR THE REAL WORKLOAD AND THE WRONG ONE
 * FOR THE BENCH, and both halves were measured rather than argued. The
 * miss that reaches malloc in scr_str_alloc was handed to a block as the
 * new allocation leader, 5.17M calls and "98.5% of all allocations". It
 * is 98.5% of the mallocs a messaging run still makes, which is not the
 * same claim: instrumented at the call, scr_str_alloc runs 22,462,180
 * times and the pool answers 18,056,662 of them - 80.4% - so the site is
 * the RESIDUE, not the allocator.
 *
 * THE "58 GIVES ON ZAPO" FIGURE BELONGS TO ONE POOL OF FOUR, AND THE
 * OTHER THREE ARE WHERE THE DEPTH CAP ACTUALLY BINDS. 44,577 calls /
 * 43,128 hits / 96.75% / 58 rejected gives in 46,884 is scr_str_blocks
 * and only scr_str_blocks. Counted per pool over one paired session
 * (76 of 76 stanzas, tests/perf/poolstat), the depth cap rejects:
 *                   gives     rejected      hit rate
 *     cyc          80,136    20,184  25.19%    39.69%
 *     jsonkey      17,946     1,192   6.64%    50.50%
 *     dynext        1,722        15   0.87%    63.00%
 *     str          35,521         0   0.00%    98.54%
 *     TOTAL       135,325    21,391  15.81%
 * -- 21,391 rejected gives on the real workload, not 58, and the
 * string pool (the one that was counted) is the ONLY one that never
 * saturates. The cycle pool's free lists want to be thousands deep:
 * its 64-byte class reaches 6,556 blocks under a budget against a cap
 * of 64.
 *
 * On the messaging bench there is, and it is one shape: a `store.clear()`
 * of 200,000 entries frees 200,000 blocks of one class at once, so the
 * class saturates at the first 64 and rejects the rest, and the 200,000
 * allocations that follow all miss. Swept at FIXED WORK (6,363,175
 * scr_str_alloc calls +/- 2 across every arm), pool hit rate:
 *     depth 64 (shipped)            52.21%
 *     depth 1024                    52.52%
 *     depth 8192                    80.35%
 *     depth unbounded               96.45%
 * Depth is the wrong knob because the burst is 200,000 wide. A BYTE
 * budget over all classes is the right shape and its knee is exactly the
 * burst: 4 MiB 61.84%, 6 MiB 68.89%, 8 MiB 75.94%, 12 MiB 90.04%,
 * 16 MiB 96.45% - 200,000 * 64 B is 12.8 MiB. Unbounded costs no peak
 * RSS on this bench (1.0000/1.0000/1.0031/1.0001 across the four
 * scenarios, spread 0.02-1.0%) because the blocks it holds are blocks
 * the process peaked at anyway; what it does not bound is the
 * cross-class fragmentation a different phase would pay for.
 *
 * IT IS SHIPPED NOW, at 16 MiB, and the depth cap is the fallback
 * (-DSCR_POOL_BUDGET=0). Three measurements moved it, all on zapo:
 *   * the budget is NEVER REACHED. Zero rejected gives on all four
 *     pools at 16 MiB, and zero at 1 MiB; the largest pool's byte
 *     high-water is 614,880 B, 3.67% of the bound. So on the workload
 *     this compiler exists for the bound is not a bound at all -- it
 *     is the depth cap coming off.
 *   * the depth cap DOES bind, 21,391 times (table above), and taking
 *     it off removes 21,391 free() calls and 11,976 misses (hit rate
 *     39.69% -> 46.90% on the cycle pool) from a 46-second session.
 *   * the peak-RSS price is ~50 KiB. Pool retention rises 41.0 KiB ->
 *     616.7 KiB, +575.7 KiB, and 12 paired ABBA runs of each arm move
 *     peak working set by +48 KiB of 27,906 KiB (+0.172%), against an
 *     A/A floor of +0.316% taken in the same session and a KNOWN
 *     +123 KiB image perturbation recovered as +124 KiB. About a
 *     TWELFTH of the retained bytes become resident pages, because the
 *     rest are pages the process had already faulted in -- which is
 *     the bench claim above, now measured on the deliverable.
 * Against that, the closure axis pays +0.760407% of closure-churn's
 * instructions and +0.617281% of closure-nocapture's, and messaging
 * gains -1.47%/-1.74%/-1.76% of instructions and -22.086% of cycles on
 * SEND group at +0.121% peak RSS (estado-cycalloc, inherited).
 *
 * The shipped struct also SHRINKS: unsigned n[32] is 128 bytes and
 * size_t bytes is 8, so each pool loses 120 bytes of BSS.
 *
 * DISABLED UNDER SCR_RC_AUDIT, exactly like scr_string.c's one-slot
 * spare block above it: the audit lane exists to prove every logical
 * free is a real free, and a pool that keeps blocks alive would hide
 * precisely the use-after-free the lane is built to catch. The gate is
 * inside take/give, so no caller can forget it.
 */
#ifndef SCR_POOL_GRAIN
#define SCR_POOL_GRAIN 8u
#endif
#ifndef SCR_POOL_MAX
#define SCR_POOL_MAX 256u
#endif
#define SCR_POOL_CLASSES ((int)(SCR_POOL_MAX / SCR_POOL_GRAIN))
/* Overridable at build time so the RSS/CPU trade can be swept without
 * editing the header (SCRIPTC_PROF_CFLAGS appends -D last). */
#ifndef SCR_POOL_DEPTH
#define SCR_POOL_DEPTH 64
#endif

/* SCR_POOL_BUDGET: the total PHYSICAL BYTES one pool may hold across all
 * classes, as an alternative bound to the per-class depth above.
 *
 * THE DEFAULT IS 16 MiB, AND HAS BEEN SINCE 7bd0e4ce3. This paragraph said
 * "0, the default, is the shipped behaviour" until that commit measured the
 * bound is never reached on zapo and turned it on -- and its own promise
 * that "every claim the measurement moved is rewritten in place" missed
 * this sentence. Three descriptions of this knob were stale at once: this
 * one, the worst-case note above, and tests/perf/poolstat's header.
 *
 * 0 restores the per-class depth cap. The depth field is not declared under
 * a budget and the budget field is not declared without one, so neither arm
 * carries the other's cost.
 *
 * The curve this exists to price is the block comment above: on the
 * messaging bench a `store.clear()` frees 200,000 blocks of ONE class at
 * once, the class saturates at the first SCR_POOL_DEPTH and every
 * allocation after the burst misses. Depth is the wrong knob because the
 * burst is 200,000 wide; a byte budget shared across classes is the right
 * shape and its knee is the burst itself. 200,000 * 64 B is 12.8 MiB and
 * the measured hit rate goes 52.21% at depth 64 to 96.45% at 16 MiB.
 *
 * It was declined twice, both times on numbers that turned out to be
 * about a different thing. The price -- "one add and one subtract on
 * take and on give" -- is zero instructions on take and one on give,
 * because the byte counter REPLACES the per-class depth counter rather
 * than adding to it (tests/perf/cycalloc/isa.mjs). The benefit -- "58
 * gives on zapo" -- is 21,391 gives on zapo, because 58 was one pool of
 * four (tests/perf/poolstat).
 *
 * 16777216 is 16 MiB per pool. It is chosen from the BENCH, not from
 * zapo: zapo is unchanged anywhere from 1 MiB upward (zero rejected
 * gives, 614,880 B high-water), so the bound is free to be whatever the
 * 200,000-block burst needs, and that is 12.8 MiB. A bound can only ever
 * hold blocks the program itself allocated and freed, so it cannot
 * exceed that program's own past live peak in the <= SCR_POOL_MAX size
 * classes; what it does not bound is cross-phase fragmentation.
 *
 * 0 restores the per-class depth cap, and the two are exclusive: the
 * depth counter is not declared under a budget and the byte counter is
 * not declared without one, so neither arm carries the other's field.
 *
 * NOT EXERCISED BY THE SANITIZED LANE. The whole pool is disabled under
 * SCR_RC_AUDIT (see scr_pool_take), so SCRIPTC_SAN=1 tests the arm with
 * no pool at all. The differential suites on the default lane are what
 * cover this. */
#ifndef SCR_POOL_BUDGET
#define SCR_POOL_BUDGET 16777216
#endif

typedef struct ScrPool {
  void *head[SCR_POOL_CLASSES];
#if SCR_POOL_BUDGET
  size_t bytes; /* physical bytes held, all classes */
#else
  unsigned n[SCR_POOL_CLASSES];
#endif
} ScrPool;

/* The physical size of the block backing a request of n bytes. Callers
 * MUST malloc/realloc this rather than n, or a recycled block would be
 * smaller than the class that hands it out. */
static inline size_t scr_pool_bytes(size_t n) {
  return (n + (SCR_POOL_GRAIN - 1)) & ~(size_t)(SCR_POOL_GRAIN - 1);
}

/* NULL when the class is empty, the size is out of range, or the audit
 * lane has turned the pool off. */
static inline __attribute__((always_inline)) void *scr_pool_take_at(ScrPool *p, size_t n, size_t link_off) {
#ifdef SCR_RC_AUDIT
  (void)p; (void)n;
  return NULL;
#else
  size_t r = scr_pool_bytes(n);
#ifdef SCR_POOLSTAT_ON
  scr_poolstat_take_call(p, r);
#endif
  if (r == 0 || r > SCR_POOL_MAX) return NULL;
  /* size_t rather than int, and that is worth five instructions here.
   * `int c` makes `p->head[c]` a SIGNED index, so clang must sign-extend
   * it before it can scale by 8 -- and because `r` is itself derived from
   * a shift it fuses the two into `shl $0x1d / movabs / add / sar $0x20`,
   * four instructions plus the shift, on the hottest path in the runtime.
   * Unsigned, the same index is `shr $0x3` and a decrement folded into the
   * addressing mode, and it CSEs with the `phys / SCR_POOL_GRAIN` the
   * caller needs for ScrCycHdr::blk. `r` is non-zero and a multiple of the
   * grain by the two lines above, so the subtraction cannot wrap.
   * Read out of scr_cyc_alloc's disassembly, tests/perf/cycalloc/isa.mjs. */
  size_t c = r / SCR_POOL_GRAIN - 1u;
  void *b = p->head[c];
  if (!b) return NULL;
  /* the free-list link lives in the block's first word; every class is
   * at least 16 bytes, so it always fits and is always aligned. */
  void *next;
  __builtin_memcpy(&next, (char *)b + link_off, sizeof next);
  p->head[c] = next;
#if SCR_POOL_BUDGET
  p->bytes -= r;
#else
  p->n[c]--;
#endif
#ifdef SCR_POOLSTAT_ON
  scr_poolstat_hit(p, r);
#endif
  return b;
#endif
}

/* true when the pool took the block: the caller must NOT free it then. */
static inline __attribute__((always_inline)) bool scr_pool_give_at(ScrPool *p, void *b, size_t n, size_t link_off) {
#ifdef SCR_RC_AUDIT
  (void)p; (void)b; (void)n;
  return false;
#else
  size_t r = scr_pool_bytes(n);
#ifdef SCR_POOLSTAT_ON
  scr_poolstat_give_call(p, r);
#endif
  if (r == 0 || r > SCR_POOL_MAX) return false;
  size_t c = r / SCR_POOL_GRAIN - 1u;  /* unsigned; see scr_pool_take */
#if SCR_POOL_BUDGET
  size_t held = p->bytes + r;
  if (held > (size_t)SCR_POOL_BUDGET) {
#ifdef SCR_POOLSTAT_ON
    scr_poolstat_reject(p);
#endif
    return false;
  }
#else
  if (p->n[c] >= SCR_POOL_DEPTH) {
#ifdef SCR_POOLSTAT_ON
    scr_poolstat_reject(p);
#endif
    return false;
  }
#endif
  __builtin_memcpy((char *)b + link_off, &p->head[c], sizeof(void *));
  p->head[c] = b;
#if SCR_POOL_BUDGET
  p->bytes = held;
#else
  p->n[c]++;
#endif
#ifdef SCR_POOLSTAT_ON
  scr_poolstat_accept(p, r);
#endif
  return true;
#endif
}

/* The link in the block's first word: every pool but the cycle-block pool (whose first word is the header). */
static inline void *scr_pool_take(ScrPool *p, size_t n) { return scr_pool_take_at(p, n, 0); }
static inline bool scr_pool_give(ScrPool *p, void *b, size_t n) { return scr_pool_give_at(p, b, n, 0); }

/* THE CYCLE HEADER, 8 BYTES (it was 16). Every cycle-headered object in a compiled program carries one, so each byte here is tens of thousands of bytes of heap:
 *
 *   byte 0   color      SCR_CYC_*; the inlined retain writes it with ONE byte store, so it keeps a byte of its own at a fixed distance in front of the object
 *                       (object - 8: the LLVM lane stores it by that offset, llvm/shapes.ts CYC_COLOR_OFF_FROM_OBJ)
 *   byte 1   pad        the arena block's offset from its chunk in 256-byte granules (the block->chunk map, 0 = not carved)
 *   byte 2   blk        the block's size class in the low six bits (0 = not pooled), the container bit 0x40 and the weak-key stamp 0x80 (object - 6)
 *   byte 3   kind_lo    the low byte of the KIND index (see below)
 *   bytes 4-7 w         buf_index in bits 0-26 (position in the candidate-root buffer, 134M roots; the largest seen on the benches is 65,024), `buffered` in
 *                       bit 27, and the high four bits of the kind index in bits 28-31
 *
 * THE KIND is a 12-bit index into scr_cyc_kind_tab, one row per distinct (trace, free) pair a program allocates (557-603 measured on mysql, redis and the
 * REST app; 4,095 is the limit and exceeding it aborts loudly). It replaces the two 4-byte RVAs the header used to carry. The row holds the two RVAs, so
 * scr_cyc_trace_of / scr_cyc_free_of cost one table load more than they did. Index 0 means "not assigned yet": each allocation site caches its index
 * (scr_cyc_kind_of is called once per site) and passes it to scr_cyc_alloc_k.
 *
 * THE FREE-LIST LINK LIVES IN THE PAYLOAD (SCR_CYC_LINK_OFF = 8), not in the first word of the block as it did when the header was 16 bytes: the old position was
 * the header itself, safe only because pad and blk sat past byte 8. Every cycle object has at least its 8-byte rc word of payload, and the allocation zeroes
 * the payload, which clears the link. */
typedef struct ScrCycHdr {
  uint8_t color;
  uint8_t pad;
  uint8_t blk;
  uint8_t kind_lo;
  uint32_t w;
} ScrCycHdr;
#define SCR_CYC_IDX_MASK 0x07ffffffu
#define SCR_CYC_BUF 0x08000000u
#define SCR_CYC_KINDHI_SHIFT 28
#define SCR_CYC_KIND_MAX 4096u
#define SCR_CYC_LINK_OFF 8u
/* Kinds 1 .. SCR_CYC_KIND_FIXED_END - 1 are RESERVED for the hottest runtime kinds (dyn nodes are the most frequent trace calls). A dynamically assigned kind
 * never has its LOW BYTE equal to SCR_CYC_KIND_DYN (scr_cyc_kind_of skips that index), so `kind_lo == SCR_CYC_KIND_DYN` alone identifies a dyn node: one byte compare. */
#define SCR_CYC_KIND_DYN 1u
#define SCR_CYC_KIND_CLOSURE 2u
#define SCR_CYC_KIND_BOX 3u
#define SCR_CYC_KIND_UNION 4u
#define SCR_CYC_KIND_FIXED_END 8u
/* `buffered` is bit 27 of w = bit 3 of the LAST byte of the header: byte-sized accesses, so the test and the clear are one instruction each (little-endian). */
#if !defined(__BYTE_ORDER__) || __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "the cycle header's single-byte tests of the buffered bit assume a little-endian target"
#endif
#define SCR_CYC_BUFFERED(h) (((const uint8_t *)(h))[7] & 0x08u)
#define SCR_CYC_CLR_BUFFERED(h) (((uint8_t *)(h))[7] &= 0xf7u)

/* ScrCycHdr::blk, split. The size class is the low bits; the top bit says
 * "this object is a WeakMap key, consult the registry before handing the
 * storage back" (see scr_cyc_free). Every read of the size class masks. */
#define SCR_CYC_WEAKKEY 0x80u
/* CONTAINER BIT (compiler ir/cbit.ts): set on an instance of a statically gated class the first time a NON-LEAF dyn value is stored into one of its fields. Clear =
 * every field holds a leaf (undefined, null, bool, number, string, bytes, array buffer, bigint), so the instance owns no edge the collector could follow and cannot
 * be on a cycle: its release does not buffer it as a possible root, and its trace visits nothing. It rides in the one blk bit the size class does not need
 * (the class index is at most 32, six bits) and is cleared by scr_cyc_stamp with the rest of the header on every recycled block. Never cleared afterwards. */
#define SCR_CYC_CBIT 0x40u
#define SCR_CYC_BLK_MASK 0x3fu
_Static_assert((SCR_POOL_MAX / SCR_POOL_GRAIN) <= SCR_CYC_BLK_MASK,
               "the pool's size-class index no longer fits under "
               "ScrCycHdr::blk's container and weak-key bits");

static inline ScrCycHdr *scr_cyc_hdr(void *obj) { return (ScrCycHdr *)obj - 1; }
/* The LLVM lane addresses color at object - 8 and blk (the container bit) at object - 6 (llvm/shapes.ts, llvm/classes.ts): pinned here. */
_Static_assert(sizeof(ScrCycHdr) == 8 && sizeof(ScrCycHdr) - offsetof(ScrCycHdr, color) == 8 && sizeof(ScrCycHdr) - offsetof(ScrCycHdr, blk) == 6,
               "llvm/shapes.ts and llvm/classes.ts address ScrCycHdr::color at object - 8 and ::blk at object - 6");

/* The header stores the two functions as SIGNED 32-bit offsets from one
 * anchor; these three inlines are the only places that convert.
 *
 * THE ANCHOR IS A FUNCTION IN THIS FILE'S OWN UNIT, NOT `__ImageBase`, AND
 * THE GATE IS WHY. __ImageBase is the obvious anchor on a PE target and it
 * is what this was written with; scriptc also cross-compiles, and
 * `cc-driver.test.ts` linked five ELF targets that have no such symbol —
 * `ld.lld: error: undefined symbol: __ImageBase`, five red cells, on a
 * change whose Windows lane was already MATCH on both backends.
 *
 * A function anchor needs no platform symbol at all, and it is exact for a
 * reason worth stating: `scr_cyc_off` and the two readers all call
 * `scr_cyc_base()`, so THE BASE CANCELS. It does not matter whether the
 * address of `scr_collect_cycles` resolves to the function or to a PLT
 * stub, only that it is the same value throughout one process — which it
 * is. The single requirement is that every trace/free_fn is within 2 GB of
 * it, and they are all in the same image's .text as the anchor.
 *
 * Signed, because a callee may sit BEFORE the anchor. */
void scr_collect_cycles(void); /* the anchor; declared again below with its
                                * own comment, which C permits */
static inline const char *scr_cyc_base(void) {
  return (const char *)(const void *)&scr_collect_cycles;
}
static inline int32_t scr_cyc_off(const void *fn) {
  return (int32_t)((const char *)fn - scr_cyc_base());
}
typedef struct ScrCycKindRow {
  int32_t trace_off;
  int32_t free_off;
} ScrCycKindRow;
extern ScrCycKindRow scr_cyc_kind_tab[SCR_CYC_KIND_MAX];
static inline uint32_t scr_cyc_kind(const ScrCycHdr *h) {
  return (uint32_t)h->kind_lo | ((h->w >> SCR_CYC_KINDHI_SHIFT) << 8);
}
/* The trace functions as ABSOLUTE pointers, one per kind index, written when the kind is assigned (scr_cyc_kind_of / scr_cyc_kind_fixed): the collector's call is one
 * index computation, one load and an indirect call, with no base arithmetic and no per-kind special case, and scr_cycle.c carries no link-time reference to the units
 * that own the reserved kinds' traces. The indices are dense from SCR_CYC_KIND_FIXED_END, so a program touches only the first few hundred bytes of it. */
extern ScrTraceFn scr_cyc_trace_abs[SCR_CYC_KIND_MAX];
static inline ScrTraceFn scr_cyc_trace_of(const ScrCycHdr *h) { return scr_cyc_trace_abs[scr_cyc_kind(h)]; }
static inline ScrCycFreeFn scr_cyc_free_of(const ScrCycHdr *h) {
  return (ScrCycFreeFn)(void *)(scr_cyc_base() + scr_cyc_kind_tab[scr_cyc_kind(h)].free_off);
}

/* The collector's call of an object's trace function. */
static inline void scr_cyc_trace_call(const ScrCycHdr *h, void *o, ScrTraceVisit visit, void *ctx) {
  scr_cyc_trace_of(h)(o, visit, ctx);
}

/* Zeroed allocation with a cycle header in front; returns the OBJECT
 * pointer (header at scr_cyc_hdr). Aborts on OOM. */
void *scr_cyc_alloc(size_t size, ScrTraceFn trace, ScrCycFreeFn free_fn);
/* The kind index of a (trace, free) pair, assigned on first use (1..4095; aborts past that). Out of line and not fast: every allocation site calls it ONCE and
 * caches the answer. scr_cyc_alloc_k is the allocation proper, taking the cached kind in place of the two functions. */
uint16_t scr_cyc_kind_of(ScrTraceFn trace, ScrCycFreeFn free_fn);
/* The same for a pair that owns a reserved index; scr_cyc_kind_of never hands those out. */
uint16_t scr_cyc_kind_fixed(uint32_t idx, ScrTraceFn trace, ScrCycFreeFn free_fn);
void *scr_cyc_alloc_k(size_t size, uint32_t kind);
/* The allocation of a site whose trace/free are compile-time constants: a function-local static caches the kind. */
#define SCR_CYC_ALLOC(size, trace, free_fn) \
  __extension__({ \
    static uint16_t scr_ck_; \
    if (__builtin_expect(scr_ck_ == 0, 0)) scr_ck_ = scr_cyc_kind_of((trace), (free_fn)); \
    scr_cyc_alloc_k((size), scr_ck_); \
  })
void scr_cyc_free(void *obj); /* frees the block, header included */
/* A module binding that is never assigned holds `obj` (NULL and immortals are ignored) until exit: the collector does not walk through it
 * (scr_cycle.c, "pinned nodes"). scr_cyc_unpin_all runs before the globals are released. */
void scr_cyc_pin(void *obj);
void scr_cyc_unpin_all(void);

/* RC hooks for cycle-headered types. on_release: rc was decremented and
 * stayed above zero — buffer the object as a possible cycle root (may run
 * a collection when the buffer crosses the threshold; the caller must not
 * touch the object afterwards). on_dead: rc hit zero — drop any buffer
 * entry BEFORE tearing the object down. mark_live: retain hook (a
 * re-retained candidate is certainly not garbage). */
void scr_cyc_on_release(void *obj);
extern size_t scr_cyc_ext_alloc; /* bytes of Buffer and large string storage ever allocated: part of the collector's growth test */
extern size_t scr_net_bytes_in;  /* bytes ever read from stream sockets: tells messages from keepalives (scr_async.c) */
extern size_t scr_cyc_backoff;   /* how many times longer the next pass waits; a closed socket puts it back to 1 */
void scr_cyc_on_dead(void *obj);
static inline void scr_cyc_mark_live(void *obj) {
  scr_cyc_hdr(obj)->color = SCR_CYC_BLACK;
}

/* Run one full trial-deletion pass over the buffered candidates now. */
void scr_collect_cycles(void);
/* Passes until no candidate is left: the exit hook's collection. */
void scr_collect_cycles_settled(void);
/* The event loop's between-turns collection point: a PACED pass (see
 * scr_cycle.c) rather than the unconditional one scr_collect_cycles is. */
void scr_collect_cycles_idle(void);
/* the pass of a loop that has been quiet for SCR_IDLE_COLLECT_MS (scr_cycle.c) */
bool scr_collect_cycles_quiet_wanted(void);
void scr_collect_cycles_quiet(void);
#if defined(__GLIBC__)
/* the pass for dead weight that few candidates hold, run some seconds into a silence (scr_cycle.c) */
bool scr_collect_cycles_weight_wanted(void);
void scr_collect_cycles_weight(void);
#endif

/* ── class hierarchies (single inheritance) ───────────────────────────
 * Classes in an `extends` hierarchy share a two-word object prefix: the
 * usual `size_t rc`, then a pointer to the class's static vtable (emitted
 * per class by the compiler; standalone classes carry no vtable word and
 * none of this applies). A derived class embeds its base's fields as a
 * layout PREFIX, so an upcast is a pointer reinterpret and base-field
 * offsets agree through any static type.
 *
 * The vtable begins with this header; the compiler-emitted concrete
 * per-hierarchy struct appends one member per virtual method slot (only
 * methods actually overridden somewhere get slots — never-overridden
 * methods keep direct static calls). `pre`/`post` are the class's preorder
 * interval in the whole-program class forest: `x instanceof C` is the O(1)
 * range check `C.pre <= x->vt->pre && x->vt->pre <= C.post`. `release` is
 * the class's own whole-object release: releasing through a base-typed
 * pointer must tear down the DERIVED object's fields, so the emitted
 * release of every hierarchy class dispatches through the stored vtable
 * (retain needs no dispatch — rc is at offset 0 in every layout). The
 * cycle collector needs no vtable involvement: a cycle-capable hierarchy
 * object's header trace/teardown are stamped with the concrete class's
 * functions at allocation, which already is dynamic dispatch. */
typedef struct ScrVt {
  size_t pre, post;
  void (*release)(void *obj);
  /* The class's JS-observable name (an interned immortal literal), stamped by
   * the emitter on user classes when the program reads `x.constructor.name`;
   * NULL elsewhere (the runtime-provided hierarchies answer from their own
   * tables — scr_object_ctor_name). */
  const struct ScrStr *name;
} ScrVt;

/* ── strings ──────────────────────────────────────────────────────────
 * UTF-8 bytes, refcounted, immutable. rc == SCR_STR_IMMORTAL marks an
 * immortal interned literal (emitted as a static object; retain/release are
 * no-ops). data is NUL-terminated for C convenience; len excludes the NUL.
 *
 * cap is the usable byte capacity of data[] excluding the NUL (allocation
 * is sizeof(ScrStr) + cap + 1); cap == len for interned literals and plain
 * allocations. Spare capacity (cap > len) exists only on concat results so
 * scr_str_concat can append in place when the left operand is uniquely
 * owned (rc == 1) — observable immutability is preserved: a string with
 * rc > 1 or rc == SCR_STR_IMMORTAL is never mutated.
 *
 * THE HEADER IS 12 BYTES AND EVERY ONE OF THE THREE FIELDS WAS 8. That is
 * not a tidiness change and it is not "8 bytes off every string": it is
 * MEASURED against the allocator's real bucket function and against a
 * measured length distribution, and both halves matter.
 *
 * The bucket function on x86_64-windows-gnu with zig 0.16.0's mingw CRT is
 * `roundup16(request + 8)` — an 8-byte block header and a 16-byte grain,
 * established by allocating 300,000 same-size blocks and reading the modal
 * pointer stride together with the working-set delta per block. Requests of
 * 40/44/48/56/64/72/80/88/89/96/104/112/128 cost 48/64/64/64/80/80/96/96/
 * 112/112/112/128/144. So the saving is not eight bytes a string: it is a
 * WHOLE 16-BYTE BUCKET on the capacities that cross a boundary and NOTHING
 * on the rest, and which of the two you get depends on the population.
 *
 * The population is measured too (tests/perf/dyncensus/scr_str_census.h,
 * which reports capacity EXACTLY per byte because an aggregate over "33-64"
 * cannot tell 63 from 64 and those differ by a bucket). On the messaging
 * bench's four scenarios the live string bytes at the peak fall from
 * 140,886,736 / 88,144,064 / 16,123,920 / 38,414,864 to
 * 115,342,912 / 70,612,384 / 12,921,456 / 32,056,160 - that is
 * -18.1% / -19.9% / -19.9% / -16.6%, measured on BOTH sides against a
 * projection the row table makes from the base population alone, which
 * the measurement matches to a tenth of a point.
 *
 * TWELVE, NOT SIXTEEN. `size_t rc; uint32_t len; uint32_t cap;` is the
 * obvious narrowing and it is worth exactly half of this on RECV 1:1: that
 * scenario retains 450,000 strings of capacity 10, where 24 and 16 both
 * cost 48 bytes and only 12 reaches 32. Sixteen is a local minimum that
 * looks like the answer.
 *
 * TWELVE, NOT EIGHT. Dropping `cap` and deriving it from the block's size
 * class is worth a further 0.02% on this population — every capacity that
 * a 12-byte header moves, an 8-byte one moves to the same bucket — and it
 * costs the in-place concat arm its capacity test. Measured, then not done.
 *
 * The lengths are UNSIGNED 32-BIT, so a string is capped at 4 GiB - 2, and
 * `rc` is too. Every write into a length field goes through
 * scr_str_size_check below, which TRAPS rather than truncating: a 5 GiB
 * string used to be an allocation failure and it must not become a silently
 * shortened string. `rc` has no such fence and needs none: four billion
 * simultaneous references to one string is 32 GB of pointers holding them.
 */
#define SCR_STR_IMMORTAL UINT32_MAX
/* One below the sentinel: a string of exactly this length would be
 * indistinguishable from an immortal literal in every rc test. */
#define SCR_STR_MAX_LEN (UINT32_MAX - 1u)

typedef struct ScrStr {
  uint32_t rc;
  uint32_t len;
  uint32_t cap;
  char data[];
} ScrStr;

/* A LONE SURROGATE HALF AT AN EDGE. Storage is UTF-8, so a half is stored as U+FFFD: the bytes stay well-formed and every byte sink writes what
 * Node writes. WHICH half it was travels in `cap`, a range no capacity takes (below the TextDecoder codec range at 0xFFFD0000): bits 0-9 the low
 * half the string STARTS with (bit 20 set), bits 10-19 the high half it ENDS with (bit 21 set). Every join of a tail-high with a head-low makes the
 * 4-byte pair, so `o += String.fromCharCode(hi); o += String.fromCharCode(lo)` is the character Node has. Anything that copies the bytes alone
 * drops the mark and keeps U+FFFD. A marked string's block holds exactly its bytes and is never interned or appended to in place. */
#define SCR_STR_HALF_BASE 0xF0000000u
#define SCR_STR_HALF_SPAN 0x00400000u
#define SCR_STR_HALF_HEAD 0x00100000u
#define SCR_STR_HALF_TAIL 0x00200000u
static inline bool scr_str_halved(const ScrStr *s) { return s->cap - SCR_STR_HALF_BASE < SCR_STR_HALF_SPAN; }
/* The code unit of the lone low half `s` starts with / the lone high half it ends with, else -1. */
static inline int32_t scr_str_head_half(const ScrStr *s) {
  return scr_str_halved(s) && (s->cap & SCR_STR_HALF_HEAD) != 0 ? (int32_t)(0xDC00u + (s->cap & 0x3FFu)) : -1;
}
static inline int32_t scr_str_tail_half(const ScrStr *s) {
  return scr_str_halved(s) && (s->cap & SCR_STR_HALF_TAIL) != 0 ? (int32_t)(0xD800u + ((s->cap >> 10) & 0x3FFu)) : -1;
}
/* The one-unit string of the half `unit` (0xD800-0xDFFF): immortal, one per unit. */
ScrStr *scr_str_half(uint32_t unit);
/* A fresh marked string of `len` bytes (+1); `head` / `tail` are units or -1, and their U+FFFD bytes are part of `bytes`. */
ScrStr *scr_str_new_halved(const char *bytes, size_t len, int32_t head, int32_t tail);
/* The concatenation of `ops` (borrowed, +1), halves meeting across an operand boundary joined. */
ScrStr *scr_str_join_halves(ScrStr *const *ops, size_t n);

/* The literal layout, spelled ONCE.
 *
 * An ScrStr has a flexible array member, so no immortal literal can be
 * declared with the type itself: every one of them is an anonymous struct of
 * the same shape, cast to `ScrStr *`. There are five in scr_string.c, three
 * in the runtime's C tests, one per string in every program the C backend
 * emits, and nothing in the language checks that any of them agrees with the
 * type. A field that changed width here and not there is a type pun that
 * compiles clean and reads every literal at the wrong offset.
 *
 * So the shape is a macro, the emitter emits the macro, and the static
 * asserts below make a disagreement a build failure instead of a wrong
 * answer. `n` is the array size INCLUDING the NUL. */
#define SCR_STR_LIT(n) \
  struct { uint32_t rc; uint32_t len; uint32_t cap; char data[n]; }

typedef SCR_STR_LIT(1) ScrStrLit0;
_Static_assert(sizeof(ScrStr) == 12, "ScrStr's header must stay 12 bytes");
_Static_assert(offsetof(ScrStr, data) == 12, "ScrStr.data must follow the header");
_Static_assert(offsetof(ScrStrLit0, data) == offsetof(ScrStr, data),
               "SCR_STR_LIT's data[] must land where ScrStr's does, or every "
               "interned literal in every compiled program is read at the "
               "wrong offset");
_Static_assert(offsetof(ScrStrLit0, len) == offsetof(ScrStr, len) &&
                   offsetof(ScrStrLit0, cap) == offsetof(ScrStr, cap),
               "SCR_STR_LIT's fields must land where ScrStr's do");
_Static_assert(sizeof(((ScrStrLit0 *)0)->rc) == sizeof(((ScrStr *)0)->rc),
               "SCR_STR_LIT's rc must be as wide as ScrStr's, or the "
               "immortal sentinel is written into the wrong bytes");

/* Every length that reaches a 32-bit field passes through here. It TRAPS
 * rather than truncating: the old fields were 64-bit, so a 5 GiB result was
 * an out-of-memory abort, and a narrowing must not turn a loud failure into
 * a string that quietly reports the wrong length. */
static inline void scr_str_size_check(size_t n) {
  if (n > SCR_STR_MAX_LEN) scr_trap("scriptc: string length exceeds 4 GiB\n");
}

ScrStr *scr_str_new(const char *bytes, size_t len); /* returns +1 */

/* The immortal "absent" string: an empty string object whose IDENTITY says
 * "this array slot is Node's undefined" (a split capture group that did not
 * participate). Every runtime string function reads it as "" (what join
 * wants); the compiler tests the identity at the consumers that tell the two
 * apart (index reads, util.inspect, JSON). Never freed, never mutated. */
ScrStr *scr_str_absent(void);
bool scr_str_is_absent(const ScrStr *s);
ScrStr *scr_str_empty_obj(void); /* the immortal empty string */

/* Internal allocators for buffer builders (scr_json.c): a +1 string with
 * UNINITIALIZED data (the builder fills bytes, then len and the NUL), and
 * an rc==1-only realloc that grows capacity in place. Both keep the RC
 * audit's live count exact. */
ScrStr *scr_str_alloc_raw(size_t len, size_t cap);
ScrStr *scr_str_regrow(ScrStr *s, size_t newcap);

static inline ScrStr *scr_str_retain(ScrStr *s) {
  if (s->rc != SCR_STR_IMMORTAL) s->rc++;
  return s;
}

void scr_str_release(ScrStr *s); /* NULL-tolerant (uninitialized locals) */

/* Drop every reference scr_string.c's content-intern table holds. The table
 * is a CACHE: an entry is byte-equal to whatever the next miss would build,
 * so draining it can change when a string is freed and can never change a
 * value. Two callers, and both are about being able to SEE the table:
 * scr_str_live_count (so the RC audit counts strings the program can reach,
 * not strings the cache is holding) and packages/runtime/test/test_intern.c
 * (which asserts the difference). */
void scr_str_intern_drain(void);

/* Borrow both args, return +1. */
ScrStr *scr_str_concat(ScrStr *a, ScrStr *b);
/* One call for a whole `a + b + c ...` chain of 3..8 operands: exact-size result, see scr_string.c. Borrow all, return +1. */
ScrStr *scr_str_concat3(ScrStr *a, ScrStr *b, ScrStr *c);
ScrStr *scr_str_concat4(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d);
ScrStr *scr_str_concat5(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d, ScrStr *e);
ScrStr *scr_str_concat6(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d, ScrStr *e, ScrStr *f);
ScrStr *scr_str_concat7(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d, ScrStr *e, ScrStr *f, ScrStr *g);
ScrStr *scr_str_concat8(ScrStr *a, ScrStr *b, ScrStr *c, ScrStr *d, ScrStr *e, ScrStr *f, ScrStr *g, ScrStr *h);

bool scr_str_eq(ScrStr *a, ScrStr *b);
/* Keyed reads of a large record (backend/keyed-table.ts builds the tables, constant data): the entry whose name is `k`, or NULL. One hash, one probe, one
 * compare. `off`/`len` are the name's bytes in `blob`, `field` the member's offset in the struct, `cls` which member type it is. */
typedef struct { uint32_t off; uint32_t field; uint16_t cls; uint16_t len; } ScrKeyEnt;
const ScrKeyEnt *scr_keytab_find(const ScrStr *k, const uint16_t *slots, uint32_t mask, const uint16_t *disp, uint32_t rmask, const ScrKeyEnt *ent, const unsigned char *blob);
/* Absent-aware twins (see scr_string.c "ABSENT-AWARE STRING OPERATIONS"): selected per program by IrModule.absentStrings. */
/* ===/switch over strings in an absent-aware program (IrModule.absentStrings): scr_str_eq (whose body callers inline, and which treats the absent marker as
 * the text "undefined") plus the identity test that keeps the marker apart from the real string "undefined". Pointer compares run only on equal text. */
extern const void *const scr_str_absent_sentinel;
static inline bool scr_str_eq_marker(ScrStr *a, ScrStr *b) {
  return scr_str_eq(a, b) && ((a == (ScrStr *)scr_str_absent_sentinel) == (b == (ScrStr *)scr_str_absent_sentinel));
}
/* The inline form of scr_str_eq_u for the keyed containers (scr_map.c, scr_array.c): equal text, and not the absent marker against the real string "undefined". */
extern const void *const scr_str_absent_sentinel;
static inline bool scr_str_eq_k(const ScrStr *a, const ScrStr *b) {
  return a == b || (a->len == b->len && memcmp(a->data, b->data, a->len) == 0 &&
                    (__builtin_expect(a->len != 9, 1) || (a != (const ScrStr *)scr_str_absent_sentinel && b != (const ScrStr *)scr_str_absent_sentinel)));
}
bool scr_str_rel_u(ScrStr *a, ScrStr *b, int op);
void scr_str_absent_member(const char *member);
extern const void *const scr_str_absent_sentinel;
extern const void *const scr_str_undefined_key;

/* ECMAScript string order (UTF-16 code units) over well-formed UTF-8: byte order except that a supplementary character sorts before
 * U+E000..U+FFFF. Returns <0, 0, >0. */
int scr_str_cmp(ScrStr *a, ScrStr *b);

/* ECMAScript string-list ordering: compare UTF-16 code units even though
 * ScrStr stores well-formed UTF-8. Returns <0, 0, >0. */
int scr_str_cmp_u16(ScrStr *a, ScrStr *b);

/* ── class objects (classes as first-class values) ────────────────────
 * The class STATIC side as a runtime value: one emitted IMMORTAL static
 * per class the program takes as a value (`const X = C`, class
 * expressions, constructor-typed slots). One struct type covers every
 * class — the fields are class-independent — so containers and casts
 * never need per-class knowledge. `pre`/`post` are the SAME preorder
 * numbering the vtables carry (compile-time constants in the emitted
 * initializer), so `x instanceof X` through a value is the usual O(1)
 * interval check with the interval loaded from the class object. `ctor`
 * is the emitted construct thunk — the class's own completed-constructor
 * ABI returning `void *` (the compiler's flow rules guarantee every value
 * in a slot shares one ABI); `name` is the JS-observable `.name` string
 * (an interned immortal literal). rc is always SIZE_MAX: retain/release
 * are no-ops (the regex-literal discipline), the object holds no
 * references, and it can never be part of a cycle (trace = NULL). */
typedef struct ScrClassObj {
  size_t rc; /* SIZE_MAX — every class object is an immortal static */
  size_t pre, post;
  void *ctor;
  const ScrStr *name;
} ScrClassObj;

static inline ScrClassObj *scr_classobj_retain(ScrClassObj *c) {
  if (c->rc != SIZE_MAX) c->rc++;
  return c;
}
static inline void scr_classobj_release(ScrClassObj *c) {
  (void)c; /* immortal (NULL-tolerant like every release) */
}
/* void*-signature RC adapters (container slots) — scr_object.c. */
void *scr_classobj_retain_v(void *c);
void scr_classobj_release_v(void *c);
/* `X.name` (+1 — a no-op retain on the interned immortal). */
ScrStr *scr_classobj_name(ScrClassObj *c);
/* `obj.constructor.name` for an instance of a vtable hierarchy (+1): the
 * vtable's stamped class name, or the runtime-provided class's own. */
ScrStr *scr_object_ctor_name(void *obj);
/* The keyed-write miss on a fixed-shape record: throws the catchable
 * TypeError naming the key (JS would add the property — the documented
 * monomorphic-struct divergence). scr_object.c. */
void scr_record_key_miss(ScrStr *k);

/* ── error objects (scr_error.c) ──────────────────────────────────────
 * `Error` and its lib subclasses (TypeError/RangeError/SyntaxError) are a
 * RUNTIME-PROVIDED hierarchy: ScrError lays out exactly like a compiler-
 * emitted hierarchy class (rc, vt, then the fields), so `class MyError
 * extends Error` compiles as an ordinary derived class whose struct embeds
 * this prefix, and every vtable mechanism (base-typed release, preorder-
 * interval instanceof) applies unchanged.
 *
 * The four builtin classes' vtables live HERE as mutable globals because
 * the runtime itself creates error instances (JSON/dynCheck/regex failures,
 * the island bridge) — but their preorder intervals depend on the whole
 * program's class forest, which only the compiler knows. Every emitted
 * main() stamps pre/post into these vtables before user code runs (the
 * defaults below only cover the moments before that), so runtime-made and
 * compiler-made error objects always agree on instanceof.
 *
 * Cycle capability is hierarchy-uniform and program-dependent (a user
 * subclass may hold closures): when the compiler's fixpoint marks the Error
 * hierarchy cycle-capable, main() also calls scr_error_set_traced() and
 * the runtime allocates its own error objects with collector headers. */
typedef struct ScrError {
  size_t rc;
  const ScrVt *vt;
  ScrStr *name;    /* "TypeError", or whatever the user assigned */
  ScrStr *message; /* "" when constructed without one, like Node */
  ScrStr *code;    /* NULL = absent (Node: no `code` property); fs/exec
                    * throw sites stamp the errno name ("ENOENT"). Part of
                    * the layout prefix: the compiler's %Error class defs
                    * carry a matching third field, so user subclasses
                    * embed the slot and release it NULL-guarded. */
  ScrStr *stack;   /* The `.stack` MEMO: NULL until the first read, then
                    * the header scr_error_to_string produced AT THAT
                    * MOMENT. V8 formats the stack once, at first access,
                    * and a later `e.name = "X"` or `e.message = "y"`
                    * cannot reach it -- measured on v22.18.0 and v25.9.0,
                    * both of which answer "Error: boom" from a second read
                    * after the rename, while recomputing answers
                    * "Renamed: boom". Both slots are writable from compiled
                    * code (they are %Error's two declared fields), so the
                    * divergence was reachable, not hypothetical. Fourth
                    * field of the layout prefix, like `code`: subclass
                    * structs embed it (calloc'd NULL) and their emitted
                    * teardown releases it NULL-guarded. */
  struct ScrDyn *props; /* The OWN EXPANDO properties a program attaches
                    * (`err.fatal = true`, `err.errno = 5`): a dyn object,
                    * NULL until the first write. Fifth field of the layout
                    * prefix (a DYN-typed `%props` in %Error's compiler def,
                    * so subclass structs embed it and release it
                    * NULL-guarded); the runtime-minted kinds drop it through
                    * a hook scr_json.c installs before any exists, which
                    * keeps this unit linkable without the checked-dynamic
                    * tree (the DOMException cause precedent). */
  bool own_name;    /* the program ASSIGNED `name` on this instance: an own property in Node even when it equals
                     * the canonical one (calloc'd false). Sixth/seventh slots of the layout prefix (BOOL
                     * `%ownName` / `%ownMessage` in %Error's compiler def). */
  bool own_message; /* a message was PROVIDED (or assigned): `new Error()` has no own `message`, `new Error("")` has. */
  /* Where `name` and `code` were CREATED among the own enumerable keys that are not declared fields: the index into the merged
   * list of expando keys (props) and these two cells, at the moment of creation (0 = first; code_at 0 with a code present is a
   * throw-site stamp, first by construction). Node lists own keys in creation order, which no value can state. Ninth to
   * eleventh slots of the layout prefix (six BOOL `%nameAt0/1` .. `%msgAt0/1` in %Error's compiler def; only the runtime reads them;
   * the stored value is the position PLUS ONE, 0 = unrecorded). These live in what was tail padding (two bools
   * and three uint16 fill the eighth word exactly): ScrError is the same size. */
  uint16_t name_at;
  uint16_t code_at;
  uint16_t msg_at;  /* `message` created by an ASSIGNMENT over an absent own one: an own ENUMERABLE property (the constructed one is not) */
} ScrError;

enum {
  SCR_ERR_ERROR = 0,
  SCR_ERR_TYPE = 1,
  SCR_ERR_RANGE = 2,
  SCR_ERR_SYNTAX = 3,
  SCR_ERR_DOMEX = 4, /* DOMException — ScrDomException, the wider layout */
  /* ReferenceError sits AFTER DOMException so DOMException keeps index 4:
   * every `kind == SCR_ERR_DOMEX` test, and scr_json.c's kind-4 rendering
   * special cases, stay index-stable across this addition. It is an
   * ordinary ScrError layout with no hidden slots, so `extends
   * ReferenceError` compiles the way the other four do and only
   * DOMException stays fenced. */
  SCR_ERR_REFERENCE = 5,
  /* AggregateError (autoSelectFamily's failed chain, and the class a user's
   * `instanceof AggregateError` tests). Appended after ReferenceError. */
  SCR_ERR_AGGREGATE = 6,
  /* One past the last kind — the bound every table and every scan over
   * them uses, so adding a kind is one line here and nowhere else. */
  SCR_ERR_KINDS = 7,
};

extern ScrVt scr_error_vts[SCR_ERR_KINDS]; /* indexed by SCR_ERR_*; main() stamps pre/post */

struct ScrDyn; /* full declaration below (the checked-dynamic tree section) */

/* DOMException: the ScrError prefix (identical member order — an upcast is
 * a pointer reinterpret) plus the WebIDL slots. The extra slots are HIDDEN
 * from the compiler's IR field list (user `extends DOMException` is fenced
 * so no subclass layout ever overlaps them); reads go through the
 * scr_domex_* accessors. */
typedef struct ScrDomException {
  size_t rc;
  const ScrVt *vt;
  ScrStr *name;    /* "Error" default, or the resolved WebIDL name */
  ScrStr *message; /* "" when constructed without one */
  ScrStr *code;    /* the Node string-code slot (stays NULL here) */
  ScrStr *stack;   /* the `.stack` memo -- MUST mirror ScrError's prefix:
                    * scr_domex_gcfree tears a DOMException down through
                    * scr_error_gcfree, which releases this slot. */
  struct ScrDyn *props; /* the own-expando bag -- MUST mirror ScrError's
                    * prefix (see there). */
  bool own_name;    /* mirrors ScrError's */
  bool own_message;
  uint16_t name_at; /* mirror ScrError's */
  uint16_t code_at;
  uint16_t msg_at;
  double dom_code; /* the WebIDL legacy code (0 when the name is off-table) */
  bool has_cause;  /* the options form carried a `cause` member */
  struct ScrDyn *cause; /* owned; NULL when has_cause is false */
} ScrDomException;

/* new DOMException(message?, nameOrOptions?) — both dyn args borrowed,
 * NULL-tolerant (NULL = absent = the dyn undefined). Returns +1. Never
 * throws (dyn ToString is total). Lives in scr_json.c (the args are dyn
 * values); the dyn-free half below stays in scr_error.c so the error
 * unit links without the checked-dynamic tree. */
ScrError *scr_domex_new(const struct ScrDyn *message, const struct ScrDyn *name_or_options);
/* scr_error.c's dyn-free DOMException half: the blank allocation the
 * constructors fill, the WebIDL name→legacy-code table, and the cause
 * teardown hook scr_json.c installs before any cause can exist. */
ScrError *scr_domex_alloc(void);
double scr_domex_code_of(const ScrStr *name);
void scr_domex_install_cause_drop(void (*fn)(void *obj));
double scr_domex_code(ScrError *e);           /* borrowed receiver */
bool scr_domex_has_cause(ScrError *e);        /* borrowed receiver */
struct ScrDyn *scr_domex_cause(ScrError *e);  /* +1 (dyn undefined when absent) */
/* structuredClone of a DOMException: WebIDL serialization — name/message
 * copy, the code re-derives, cause does not serialize. Borrowed receiver
 * and options (validated; throws on bad options / non-empty transfer).
 * +1, NULL after a throw. */
ScrError *scr_domex_clone(ScrError *e, const struct ScrDyn *options);
/* Throw a fresh DOMException through the exception cell (atob/btoa's
 * InvalidCharacterError sites). Copies both C strings; the _str form
 * takes ownership of the message. */
void scr_throw_domex(const char *name, const char *message);
void scr_throw_domex_str(const char *name, ScrStr *message);

/* Switch runtime-side error allocation to collector-headered (called from
 * main() when the compiler's cycle fixpoint marks the hierarchy). */
void scr_error_set_traced(void);
/* scr_json.c: errors get a cycle header, and a release that leaves a bagged error alive is reported (the error/dyn pair). */
void scr_error_install_ring(void (*fn)(struct ScrError *e));
bool scr_error_has_header(void);
void scr_error_pairing_init(void); /* scr_json.c */

/* Allocate + initialize (name = the kind's builtin name, message retained
 * from the borrowed argument; NULL means ""). Returns +1. */
ScrError *scr_error_new(int kind, ScrStr *message);
/* The kind's BUILTIN name ("Error", "TypeError", ...), and which kind an
 * error IS by vtable identity (-1 for a compiled `extends Error`
 * subclass). The dyn boundary asks both to decide whether `name` is a
 * PROTOTYPE property (Node keeps the constructor's own name off
 * Object.keys) or an ASSIGNED own enumerable one. Borrowed literal;
 * NULL out of range. */
const char *scr_error_kind_name(int kind);
int scr_error_kind_of(const ScrError *e);
/* Initialize the error prefix of an already-allocated (zeroed) object —
 * the super(message) call of a compiled `extends Error` constructor. Both
 * arguments are borrowed. */
void scr_error_init(void *obj, int kind, ScrStr *message);
/* ECMA Error.prototype.toString: "", name, message, or "name: message".
 * Borrows e, returns +1. */
ScrStr *scr_error_to_string(ScrError *e);
/* The header an uncaught / unhandled-rejection report prints for an Error (Node's improveStack of the stack header); +1. */
ScrStr *scr_error_report_header(ScrError *e);

/* `e.stack` -- the header a zero-frame capture produces, MEMOISED at the
 * first read the way V8 memoises its formatted stack. +1. */
ScrStr *scr_error_stack(ScrError *e);
extern const char *scr_error_builtin_frame;
/* Error.captureStackTrace(e): forget the memoised stack header (the next read re-formats it). */
void scr_error_capture_stack(ScrError *e);
/* `Error.stackTraceLimit`: the process-wide slot (default 10, as in Node). No frames are
 * captured, so it only has to hold what the program stored. */
double scr_error_stack_limit_get(void);
void scr_error_stack_limit_set(double v);
/* Own expando properties on an error object (scr_json.c): both borrow every
 * argument. set stores a +1 copy of `value` (key "stack" with a string value
 * replaces the `.stack` memo instead); get answers +1, the dyn undefined for
 * an absent property, falling back to the errno `code` slot and the stack
 * memo for those two names. */
void scr_error_install_props_drop(void (*fn)(void *obj));
void scr_error_install_props_count(size_t (*fn)(void *obj));
/* How many of a user subclass's own enumerable member rows (declared or inferred fields) exist on `e` right now: they are part of the key order
 * `name` / `code` are created into (a JS constructor assigns `this.name` before the fields it assigns next). Installed with the class registry. */
void scr_error_install_members_present(size_t (*fn)(const ScrError *e, size_t limit));
/* A recorded position that does not fit the 16-bit slot spills into the error's property table (a hidden entry, exact as a double). */
#define SCR_ERR_AT_SPILL 0xFFFFu
void scr_error_install_props_spill(void (*set)(void *obj, int which, size_t pos), size_t (*get)(const void *obj, int which),
                                   void (*sync)(void *obj, int which));
/* The recorded creation position of name (0) / code (1) / message (2); 0 when unrecorded. */
size_t scr_error_own_pos(const ScrError *e, int which);
/* An expando at merged index `m` was removed: everything recorded after it moves up one. */
void scr_error_own_pos_shift(ScrError *e, size_t m);
/* `name`/`code` of an Error was just ASSIGNED: set the own flag and record the creation position (which 0 = name, 1 = code, 2 = message). */
void scr_error_mark_own(ScrError *e, int which);
/* The lookup of a program-assigned `code` in the bag; installed with the props drop (see scr_json.c). */
void scr_error_install_props_code(bool (*fn)(struct ScrError *e, struct ScrStr **out));
void scr_error_prop_set(ScrError *e, ScrStr *key, struct ScrDyn *value);
void scr_error_bag_arm(void);
/* `new Error(m, { cause })` / `super(m, { cause })`: the error's own
 * NON-ENUMERABLE `cause` (hidden data in the bag; an assigned `e.cause = v`
 * is an ordinary enumerable property and goes through scr_error_prop_set).
 * Borrows both; stores a +1 copy. */
void scr_error_set_cause(ScrError *e, struct ScrDyn *value);
void scr_error_install_options(ScrError *e, struct ScrDyn *options);
void scr_error_install_required_cause(ScrError *e, struct ScrDyn *options);
/* AggregateError's non-enumerable `errors` (arr owned) */
void scr_error_set_errors(ScrError *e, struct ScrDyn *arr);
struct ScrDyn *scr_error_prop_get(ScrError *e, ScrStr *key);

ScrError *scr_error_retain(ScrError *e);
void scr_error_release(ScrError *e); /* dispatches through e->vt */
void *scr_error_retain_v(void *e);
void scr_error_release_v(void *e);
void scr_error_trace(void *e, ScrTraceVisit visit, void *ctx); /* visits the expando bag */
ScrTraceFn scr_error_trace_arg(void); /* &scr_error_trace when traced, else NULL */

/* True when a thrown hierarchy object (SCR_EXC_OBJ payload) is an Error —
 * its vtable's preorder lies inside Error's stamped interval. */
bool scr_error_is(const void *obj);

/* Throw a fresh builtin error through the exception cell. scr_throw_error
 * takes ownership of message; the _msg form copies the C string. The _named
 * form (island bridge) takes ownership of both strings and picks the
 * builtin vtable whose class name matches `name` (Error otherwise). */
void scr_throw_error(int kind, ScrStr *message);
void scr_throw_error_msg(int kind, const char *message, size_t len);
void scr_throw_error_named(ScrStr *name, ScrStr *message);

/* -- The stack-depth guard (the emitted function prologue's test) ----------
 *
 * Every emitted function opens with the SCR_STACK_LOW() test: it compares the frame
 * against the CURRENT stack's reservation floor and throws the catchable
 * RangeError Node throws when the floor is near.
 *
 * The floor is the TEB's DeallocationStack (x64: GS:[0x1478]), NOT StackLimit
 * (GS:[0x10]). StackLimit is the lowest COMMITTED byte and the OS moves it
 * DOWN as the stack grows -- measured 1 KiB to 14 KiB below sp at EVERY depth,
 * so `sp < StackLimit` is never true and a check against it never fires at
 * all. DeallocationStack is the reservation's base, constant for the life of
 * the stack (measured identical from depth 0 to depth 16000).
 *
 * Reading the TEB rather than caching a stack_top -- quickjs-ng's approach,
 * vendored in this tree -- is what makes this correct under FIBERS: Win32
 * swaps the TEB's stack fields on SwitchToFiber, so the floor is always the
 * running stack's own, while a cached top belongs to whichever stack recorded
 * it. Measured: a 1 MiB CreateFiberEx fiber reports its own floor and the
 * main thread's 16 MiB floor is restored on the way back.
 *
 * SCR_STACK_MARGIN is DERIVED, and the dominant term is not the one the
 * first derivation used. It must cover everything consumed between a check
 * passing and the RangeError being delivered:
 *
 *   18 KiB  the THROW PATH itself -- bisected: 17 KiB dies 0xC00000FD inside
 *           scr_throw_error_msg, 18 KiB delivers a catchable RangeError.
 *           This term was MISSING from the first derivation, which set 16 KiB
 *           off the frame distribution alone and still crashed.
 *    4 KiB  the checked function's own frame at its worst: MAX 4096 B over
 *           the 22,008 frames of a shipping zapo-rest binary (p50 40 B,
 *           p90 184 B, p99 504 B, p99.9 1464 B), corroborated independently
 *           by zero __chkstk calls in that binary -- the compiler emits a
 *           probe above one page and emitted none.
 *    4 KiB  one uninstrumented runtime helper frame under it, same bound.
 *   ------
 *   26 KiB  rounded up to 32 KiB, which is 3.1% of a 1 MiB fiber reserve.
 *
 * The constant is SPLIT so the KiB count can be token-pasted into a symbol
 * name (below). The integer is also what the LLVM backend parses: a plain
 * decimal match is robust where the previous one, which spelled out the
 * whole (32u * 1024u) expression, broke on any reformatting of this line. */
#define SCR_STACK_MARGIN_KIB 32
#define SCR_STACK_MARGIN (SCR_STACK_MARGIN_KIB * 1024u)

/* -- The two lanes must AGREE on the margin, enforced at LINK time -------
 *
 * The C lane expands SCR_STACK_MARGIN through the preprocessor, out of
 * whatever scr_runtime.h its include path delivered. The LLVM lane has no
 * preprocessor: it parses SCR_STACK_MARGIN_KIB out of the header it
 * resolves through require.resolve of @scriptc/runtime at EMIT time. Those
 * are two independent resolutions of the same header, and if they ever land
 * on different copies the lanes carry DIFFERENT margins while every static
 * check still passes -- the entry path selecting the dependency tree, a
 * class that has bitten this project before.
 *
 * Comparing PATHS would be a proxy that fails both ways: two identical
 * copies at different paths alarm for nothing, and one path read at two
 * different moments (the header edited between the emit and the C compile)
 * passes. So the VALUE is what gets compared, by carrying it in a SYMBOL
 * NAME. The runtime defines exactly one symbol, named from its OWN value;
 * every emitted module references the name built from the value THAT LANE
 * baked. Agreement resolves silently; disagreement fails the LINK, naming
 * the symbol nobody defined -- on every build of every program in both
 * lanes, so divergent margins mean the binary DOES NOT EXIST rather than
 * existing wrong. The cost is one pointer in rodata that is never read.
 *
 * The literal extern below is deliberate and MUST track the number: the
 * ABI guard (llvm-runtime-abi.test.ts) collects header symbols by literal
 * regex, so a token-pasted name is invisible to it. Changing the margin
 * without updating that line fails the C compile here (the macro expands to
 * an undeclared identifier) and fails that test loudly -- a second,
 * independent tripwire, already in the gate.
 *
 * SCOPE: this closes the RESOLUTION vector only. It does NOT make the C and
 * LLVM instruction sequences equivalent -- that remains supported by the
 * acceptance measurement (depth 149482 on C against 149495 on LLVM) and by
 * no assertion. */
#define SCR_STACK_MARGIN_SYM_(n) scr_stack_margin_is_##n##kib
#define SCR_STACK_MARGIN_SYM__(n) SCR_STACK_MARGIN_SYM_(n)
#define SCR_STACK_MARGIN_SYM SCR_STACK_MARGIN_SYM__(SCR_STACK_MARGIN_KIB)
extern const char scr_stack_margin_is_32kib[];
#if defined(__GNUC__) || defined(__clang__)
/* Forces the symbol to resolve at link from every TU that includes this
 * header -- which is every emitted C unit, so the C lane needs no emitter
 * support at all. `used` keeps it through -O2 and silences the unused
 * warning; `retain` keeps it through the linker's --gc-sections. Without
 * `retain` the link is built with -ffunction-sections -fdata-sections, the
 * pin lands in a section nothing references, the linker drops it, and the
 * undefined reference that IS the check goes with it: a margin mismatch then
 * links clean (measured: clang 19 and gcc 14, ld.bfd, with and without the
 * attribute). Compilers without `retain` also lack the section collector
 * that needs it, or (ld64's dead_strip, the PE linker) honour `used`. */
#if defined(__has_attribute)
#if __has_attribute(retain)
#define SCR_PIN_ATTR __attribute__((used, retain))
#endif
#endif
#ifndef SCR_PIN_ATTR
#define SCR_PIN_ATTR __attribute__((used))
#endif
SCR_PIN_ATTR static const char *const scr_stack_margin_pin =
    SCR_STACK_MARGIN_SYM;
#endif

/* Cold and never inlined: throws the RangeError. Separate so the prologue's
 * hot path stays a load, a compare and a never-taken forward branch. */
void scr_stack_exhausted(void);

#if defined(_WIN32) && defined(__x86_64__) && (defined(__GNUC__) || defined(__clang__))
static inline unsigned long long scr_stack_floor(void) {
  unsigned long long f;
  __asm__ volatile("movq %%gs:0x1478, %0" : "=r"(f));
  return f;
}
static inline unsigned long long scr_stack_sp(void) {
  unsigned long long s;
  __asm__ volatile("movq %%rsp, %0" : "=r"(s));
  return s;
}
/* The PREDICATE, not the whole check: the emitter puts scr_stack_exhausted()
 * and the function's own unwind in the cold arm, so the hot path stays a
 * stack read, a floor load, a compare and a never-taken forward branch. A
 * self-contained macro could not do that -- a throw in this runtime SETS the
 * exception cell and RETURNS, so a prologue that merely called the thrower
 * would fall straight into the body and recurse again. (Measured: it did,
 * and the program still died 0xC00000FD with the check in place.) */
#define SCR_STACK_LOW()                                                        \
  (scr_stack_sp() - (unsigned long long)SCR_STACK_MARGIN < scr_stack_floor())
#else
/* Every other target keeps the historic behaviour until its floor has been
 * MEASURED: no check rather than a check that cannot fire. */
#define SCR_STACK_LOW() (0)
#endif
/* A read of a declare-d const nothing defines: throws Node's catchable
 * ReferenceError "<name> is not defined". Borrows name; always throws. */
void scr_undef_global_read(ScrStr *name);
/* An ES module's `require` read: scr_undef_global_read, plus the suffix Node's
 * uncaught report appends to the message (borrowed; "" = none). */
void scr_undef_global_read_esm(ScrStr *name, ScrStr *suffix);
void scr_error_report_forget(const void *payload);
/* The pending exception's payload when it is an object, else NULL. */
void *scr_exc_pending_payload(void);
/* The decoration for a thrown object, or NULL (scr_exc_print_uncaught). */
ScrStr *scr_error_report_suffix(const void *payload);
/* The `code` slot (NodeJS.ErrnoException's .code): set stamps a fresh
 * string from the C literal (replacing any previous value); get answers
 * +1 or NULL when absent (the compiler's undefined arm). The _msg_code
 * thrower is scr_throw_error_msg with the code stamped on the payload. */
void scr_error_set_code(ScrError *e, const char *code);
void scr_error_set_errno(ScrError *e, double errno_value); /* an own `errno` property with no syscall (zlib) */
void scr_error_set_ext(ScrError *e, int err_no, const char *syscall, const char *path, const char *dest);
void scr_error_set_ext_dns(ScrError *e, double errno_val, const char *syscall, const char *hostname);
const ScrStr *scr_error_ext_hostname(const ScrError *e);
void scr_error_set_ext_net(ScrError *e, double errno_val, const char *syscall, const char *address, double port);
void scr_error_set_ext_sys(ScrError *e, int err_no, const char *syscall, const char *address, bool with_port, double port);
ScrStr *scr_error_ext_address(const ScrError *e);
bool scr_error_ext_port(const ScrError *e, double *port);
bool scr_error_ext_get(const ScrError *e, double *err_no, const ScrStr **syscall, const ScrStr **path,
                       const ScrStr **dest);
struct ScrDyn *scr_error_ext_dyn(ScrError *e, const ScrStr *key);
void scr_throw_errno_error(int err_no, const char *code, const char *message, size_t len, const char *syscall,
                           const char *path, const char *dest);
ScrStr *scr_error_code(ScrError *e);
void scr_throw_error_msg_code(int kind, const char *message, size_t len, const char *code);
void scr_throw_errno_error_raw(double errno_val, const char *code, const char *message, size_t len);
/* scr_trap_fmt's catchable twin (SC9003): vsnprintf's `fmt`/varargs into a
 * stack buffer, then scr_throw_error_msg_code with the result. Built for
 * the keyed-read-miss family (emit-walkers.ts recordKeyGetHelper, llvm/
 * emitter.ts keyedRecordReadDirectInto) -- the shared-helper plumbing
 * needs a RUNTIME format the way scr_trap_fmt's abort did, and this is
 * that same formatting landing in a throw instead. See scr_error.c. */
void scr_throw_error_fmt_code(int kind, const char *code, const char *fmt, ...);
/* The required-absent read's catchable TypeError (SC9005) for one member of a field-run loop: the text the unrolled read spells per member, from `key` and
 * the shape id. Borrows both; always throws. See scr_error.c. */
void scr_throw_absent_key(const ScrStr *key, const char *shape);
/* The compiler-resolved Node-parity throw (error.nodeThrow): builtin
 * error of `kind`, `code` stamped when non-empty. Borrows both. */
void scr_throw_node_coded(double kind, const ScrStr *code, const ScrStr *msg);

/* ── string methods ─────────────────────────────────────────────────
 * ECMA-262 observable semantics (UTF-16 code units) computed over the
 * UTF-8 storage by scanning — O(n) per call, correctness first. All double
 * index/count arguments go through ToIntegerOrInfinity (NaN → 0, trunc
 * toward zero, ±Infinity kept), exactly like JS. Every function borrows its
 * ScrStr arguments; functions returning ScrStr* return a +1 reference.
 *
 * One documented divergence (JS lone surrogates are unrepresentable in
 * well-formed UTF-8): where JS would produce a *lone surrogate* — charAt on
 * half of an astral pair, or a slice boundary that splits a pair — the
 * result contains U+FFFD (EF BF BD) in its place. Numeric results
 * (charCodeAt) are NOT affected: they return the exact surrogate code unit
 * value, computed from the code point.
 */

/* .length — number of UTF-16 code units (astral chars count as 2). */
double scr_str_utf16_len(ScrStr *s);

/* charCodeAt(i): the i-th UTF-16 code unit as a number; for astral chars
 * returns the high (0xD800+) or low (0xDC00+) surrogate value depending on
 * which half i addresses. NaN when ToIntegerOrInfinity(i) is outside
 * [0, length) — note charCodeAt(1.5) is index 1, matching Node. */
double scr_str_char_code_at(ScrStr *s, double i);
/* The length of an all-ASCII string, 0 for any other (and for NULL and the absent string). */
double scr_str_ascii_span(ScrStr *s);
/* charCodeAt against a span scr_str_ascii_span answered for this same string: the byte while 0 <= i < span (a fraction truncates, as
 * charCodeAt does), else the ordinary call. */
static inline double scr_str_code_in_span(ScrStr *s, double i, double span) {
  if (i >= 0 && i < span) return (double)(unsigned char)s->data[(size_t)i];
  return scr_str_char_code_at(s, i);
}

/* indexOf(needle, fromIndex): UTF-16 index of the first occurrence at or
 * after fromIndex (clamped to [0, length]), or -1. Empty needle returns the
 * clamped fromIndex per spec. */
double scr_str_index_of(ScrStr *s, ScrStr *needle, double fromIndex);

/* includes(needle) — no position argument. Empty needle → true. */
bool scr_str_includes(ScrStr *s, ScrStr *needle);

/* startsWith(needle) / endsWith(needle) — no position argument. */
bool scr_str_starts_with(ScrStr *s, ScrStr *needle);
bool scr_str_starts_with_at(ScrStr *s, ScrStr *needle, double position);
bool scr_str_ends_with(ScrStr *s, ScrStr *needle);

/* slice(start, end): UTF-16 indices, negatives count from length, clamped
 * to [0, length]; empty when start >= end. The frontend passes
 * end = Infinity for the one-argument form. Boundaries that split an astral
 * pair yield U+FFFD for the half character (divergence, see above).
 * Returns +1. */
ScrStr *scr_str_slice(ScrStr *s, double start, double end);
/* substring: clamp-and-swap (negatives clamp to 0, start > end swaps). */
ScrStr *scr_str_substring(ScrStr *s, double start, double end);
/* substr (Annex B): (start, length); a missing length is +Infinity. */
ScrStr *scr_str_substr(ScrStr *s, double start, double length);

/* repeat(count): count < 0 or Infinity is a JS RangeError; scriptc has no
 * exceptions, so it prints "scriptc: RangeError: Invalid count value" to
 * stderr and abort()s. Returns +1. */
ScrStr *scr_str_repeat(ScrStr *s, double count);

/* trim(): strips the exact JS WhiteSpace ∪ LineTerminator set from both
 * ends (U+0009-U+000D, U+0020, U+00A0, U+1680, U+2000..U+200A, U+2028,
 * U+2029, U+202F, U+205F, U+3000, U+FEFF). Returns +1. */
ScrStr *scr_str_trim(ScrStr *s);

/* toLowerCase()/toUpperCase(): ECMA-262 Default Case Conversion (final
 * sigma included) via libunicode's lre_case_conv — implemented in
 * scr_regex.c, so they link exactly into lre-using binaries (the compiler
 * sets the regex link flag for case-conversion sites). Borrow s; +1. */
ScrStr *scr_str_to_lower(const ScrStr *s);
ScrStr *scr_str_to_upper(const ScrStr *s);
/* Installed by scr_regex.c when it is linked: the dyn String arm of toUpperCase/toLowerCase (to_lower 0/1). NULL otherwise. */
extern ScrStr *(*scr_dyn_str_case_hook)(const ScrStr *s, int to_lower);

/* normalize(form): ECMA-262 String.prototype.normalize via libunicode's
 * unicode_normalize, in scr_regex.c with the case conversion (the lre link
 * flag). form is NFC/NFD/NFKC/NFKD; anything else throws Node's catchable RangeError
 * (exception cell) and answers NULL.
 * Borrow s and form; +1. */
ScrStr *scr_str_normalize(const ScrStr *s, const ScrStr *form);
/* toLocaleLowerCase(tag) / toLocaleUpperCase(tag) for one tag: +1, or NULL with the RangeError pending. */
ScrStr *scr_str_to_locale_case(const ScrStr *s, const ScrStr *tag, int to_lower);

/* charAt(i): 1-code-unit string; out of range → empty string. Half of an
 * astral pair → U+FFFD (divergence, see above). Returns +1. */
ScrStr *scr_str_char_at(ScrStr *s, double i);

/* The string iterator's step (for-of over strings): the full code-POINT
 * character starting at UTF-16 index i — astral chars come back whole
 * (two units); the consuming loop advances by the result's length.
 * Out of range → empty string. Returns +1. */
ScrStr *scr_str_cp_at(ScrStr *s, double i);

/* trimStart()/trimEnd(): the one-sided halves of trim. Returns +1. */
ScrStr *scr_str_trim_start(ScrStr *s);
ScrStr *scr_str_trim_end(ScrStr *s);

/* split(separator) with a STRING separator, no limit: empty separator
 * splits into single UTF-16 code units (each half of an astral char is
 * U+FFFD — divergence, see above); otherwise splits on every occurrence,
 * empty pieces kept. Borrows both; returns a +1 string[] (SCR_ELEM_STR). */
struct ScrArr;
struct ScrArr *scr_str_split(ScrStr *s, ScrStr *sep);

/* padStart(maxLength, fill)/padEnd — ECMA StringPad, UTF-16 unit counts.
 * Target at or below the length (or empty fill) returns the receiver
 * (retained). A truncated fill that would split an astral char emits
 * U+FFFD for the kept half. Oversized pads abort (the repeat() policy).
 * Borrow both; return +1. */
ScrStr *scr_str_pad_start(ScrStr *s, double maxLength, ScrStr *fill);
ScrStr *scr_str_pad_end(ScrStr *s, double maxLength, ScrStr *fill);

/* isWellFormed()/toWellFormed(): storage is well-formed by invariant
 * (lone surrogates became U+FFFD at their producers, SEMANTICS.md 2), so
 * isWellFormed is constant true and toWellFormed the identity (per spec
 * both are no-ops on well-formed input). Borrow s; toWellFormed +1. */
bool scr_str_is_well_formed(ScrStr *s);
/* String.prototype.localeCompare(that) in the default locale (the CLDR root collation, scr_collate.c): -1, 0 or 1. */
double scr_str_locale_compare(const ScrStr *a, const ScrStr *b);
/* localeCompare under a compile-time collator: mode = strength | caseLevel << 2 | caseFirst << 3 | numeric << 5 | ignorePunctuation << 6. */
double scr_str_locale_compare_mode(const ScrStr *a, const ScrStr *b, double mode);
ScrStr *scr_str_to_well_formed(ScrStr *s);

/* RegExp.escape(s) — ES2025 EncodeForRegExpEscape per code point: leading
 * ASCII alphanumeric hex-escapes, SyntaxCharacters and '/' take a
 * backslash, other punctuators/whitespace/line terminators hex-escape
 * (\xNN / \uNNNN, lowercase), the rest passes through. Total (the spec's
 * surrogate arm is unreachable over well-formed storage). Lives in
 * scr_regex.c (no engine needed — the placement keeps the always-linked
 * string TU out of hello-world's size class); use sites flip the regex
 * link switch (moduleUsesRegex). Borrows; +1. */
ScrStr *scr_regexp_escape(ScrStr *s);

/* parseInt(s, radix) — ECMA-262 19.2.5 exactly: JS whitespace skip, sign,
 * ToInt32 radix (0 → 10 with the 0x hex escape; outside 2..36 → NaN),
 * longest digit prefix, exact value correctly rounded (overflow →
 * ±Infinity). The frontend completes an omitted radix to 0. Borrows s. */
double scr_parse_int(ScrStr *s, double radix);
double scr_parse_float(ScrStr *s);

/* ToNumber(string) — ECMA-262 7.1.4.1 StringToNumber exactly: trim
 * StrWhiteSpace (the JS set, line terminators included) from both ends,
 * empty/whitespace-only → +0, then the WHOLE remaining span must be one
 * StrNumericLiteral — a signed decimal literal ("Infinity" exact-case
 * included, correctly rounded via strtod over the validated span) or an
 * UNSIGNED 0x/0o/0b integer literal (exact value rounded to nearest-even;
 * a sign on those is NaN, per grammar). Any trailing garbage → NaN.
 * Borrows s; never throws. */
double scr_string_to_number(ScrStr *s);

/* encodeURIComponent — ECMA-262 Encode with the component unreserved set
 * (ALPHA/DIGIT/- _ . ! ~ * ' ( )): every other byte of the UTF-8 string
 * percent-encodes as uppercase %XX (the spec's per-code-point UTF-8
 * encoding IS a byte scan over UTF-8 storage). Never throws — the spec's
 * URIError is the unpaired surrogate, which well-formed UTF-8 cannot
 * hold. Borrows s; result +1. */
ScrStr *scr_str_encode_uri_component(ScrStr *s);

/* decodeURIComponent — ECMA-262 Decode with the empty reserved set: %XX
 * escapes decode bytewise (raw non-escape bytes copy through) and escaped
 * multibyte sequences must be strictly valid UTF-8 (overlong forms,
 * surrogates, >U+10FFFF refused — UTF8-decode without replacement). Bad
 * hex or an invalid sequence THROWS the spec's catchable URIError ("URI
 * malformed") and returns NULL. Borrows s; result +1. */
ScrStr *scr_str_decode_uri_component(ScrStr *s);
ScrStr *scr_str_decode_uri(ScrStr *s);
/* The Annex B escape / unescape globals (see the IrLibFn doc): total,
 * borrow s, result +1. */
ScrStr *scr_str_escape(ScrStr *s);
ScrStr *scr_str_unescape(ScrStr *s);

/* The non-throwing core of decodeURIComponent: NULL on malformed input
 * instead of the URIError — the try/catch shape node:querystring's
 * unescape wraps around decodeURIComponent (scr_qs.c's strict pass). */
ScrStr *scr_str_decode_uri_component_try(ScrStr *s);

/* ── node:querystring (scr_qs.c — LINK-GATED by moduleUsesQs; the
 * scr_url_params.c precedent: pure data transforms, no loop hooks).
 * querystring.escape needs no entry here: Node's qsEscape encodes exactly
 * the component unreserved set, so the frontend lowers it to
 * scr_str_encode_uri_component (always linked; a program using only
 * escape never pulls this unit). */

/* querystring.unescape — Node's qsUnescape: strict decodeURIComponent
 * first, and on failure the lenient legacy unescapeBuffer(s).toString()
 * (valid %XX escapes decode to their byte, malformed escapes copy
 * literally, every non-escape UTF-16 CODE UNIT truncates to its low byte
 * — Node's Buffer element write — and the byte buffer decodes as UTF-8
 * with U+FFFD replacement per maximal subpart, Buffer.toString's rule).
 * Borrows s; result +1; never throws. */
ScrStr *scr_qs_unescape(const ScrStr *s);

/* querystring.parse — Node v24's scan state machine, byte-wise over the
 * UTF-8 storage (equivalent to the code-unit scan for well-formed input:
 * the machine compares sep/eq sequences positionally and treats '%'/'+'/
 * hex as ASCII, and multibyte alignment is preserved). Decoded pairs land
 * in `out` — the PURE-index-signature Dict record's overflow map (the
 * emitters pass rec->sc_ovf) — grouped like Node's addKeyVal: a first
 * value stores the `str_tag` union arm, a repeat REPLACES it with a
 * two-element string[] wrapped in `arr_tag`, later repeats push. sep/eq
 * fall back to "&"/"=" when empty (Node's falsy rule; the frontend
 * completes omitted/null arguments to the defaults). max_keys is Node's
 * rule exactly: > 0 caps the PAIR count (empty skipped segments count,
 * like Node's --pairs), anything else (0, negatives, NaN) is unlimited;
 * the frontend completes the omitted option to 1000. Only the DEFAULT
 * decoder runs (custom decodeURIComponent options fence at compile time),
 * so '+' means ' ' and segments decode with scr_qs_unescape's semantics
 * only when they carry a full valid %XX triple (Node's encodeCheck).
 * Borrows everything; never throws. */
typedef struct ScrMap ScrMap; /* full definition below (C11 repeat) */
void scr_qs_parse_into(ScrMap *out, const ScrStr *qs, const ScrStr *sep,
                       const ScrStr *eq, double max_keys, uint32_t str_tag,
                       uint32_t arr_tag);

/* querystring.stringify — Node's stringify over a borrowed dyn value (the
 * frontend dynFroms the typed record; JS-world dyn values pass straight
 * through). Non-object dyn values answer "" like Node; object keys iterate in
 * JS own-key order (scr_dyn_obj_keys — array-index keys ascending first,
 * then insertion order, Node's ObjectKeys). Values serialize per Node's
 * encodeStringified: strings escape, finite numbers render shortest-
 * roundtrip then escape ('1e+21' → '1e%2B21'), booleans are bare
 * true/false, arrays expand to repeated keys (empty arrays emit NOTHING,
 * key included), and everything else (null, undefined, nested objects/
 * arrays, functions) is the empty value — key and eq still emitted.
 * sep/eq fall back to "&"/"=" when empty (Node's `sep ||= '&'`). Result
 * +1; never throws. */
ScrStr *scr_qs_stringify(const struct ScrDyn *obj, const ScrStr *sep,
                         const ScrStr *eq);

/* encodeURI — the same ECMA-262 Encode() with the reserved set and '#'
 * kept unescaped (scr_encode_uri_impl's keep_reserved arm). Total by the
 * well-formed-UTF-8 invariant. Borrows s; result +1. */
ScrStr *scr_encode_uri(ScrStr *s);
/* atob/btoa — the WHATWG base64 globals (Node globals since v16). The
 * argument is a borrowed dyn value: WebIDL ToString runs here over the
 * dyn kind (Node's atob(null) decodes "null"). scr_atob decodes
 * forgiving-base64 (ASCII whitespace stripped, %4==0 strips up to two
 * '=', %4==1 refuses, leftover bits discarded) into the latin1 code
 * points as a UTF-8 string; malformed input THROWS the catchable
 * DOMException InvalidCharacterError ("The string to be decoded is not
 * correctly encoded.") and returns NULL. scr_btoa encodes the string's
 * code points (any over U+00FF throws InvalidCharacterError "Invalid
 * character"). scr_b64_missing_arg is the zero-argument call of either:
 * always throws Node's TypeError [ERR_MISSING_ARGS] and returns NULL.
 * Results +1. */
ScrStr *scr_atob(const struct ScrDyn *data);
ScrStr *scr_btoa(const struct ScrDyn *data);
ScrStr *scr_b64_missing_arg(void);

/* ── arrays ─────────────────────────────────────────────────────────
 * Monomorphic, growable, refcounted. Elements live in 8-byte slots
 * (doubles/bools/pointers via memcpy and casts); `elem` records what the
 * slots hold so the array can release its own reference elements — ScrStr's
 * layout is untouched (interned-literal statics depend on it), so the
 * element kind lives here instead of in a shared object header.
 *
 * Index arguments are doubles (JS numbers). A valid index is a non-negative
 * integer; reads must be < len, writes may also be == len (append — JS
 * would create a hole past the end; scriptc traps instead, see
 * SEMANTICS.md). Anything else prints
 *   scriptc: RangeError: array index <i> out of bounds (length <n>)
 * to stderr and abort()s. pop() on an empty array likewise traps (JS
 * returns undefined — unrepresentable here).
 *
 * Ownership: _get_ref returns +1 (retains before returning); _set_ref and
 * _push_ref take ownership of the new element (and _set_ref releases the
 * old one); _pop_ref transfers the element's reference out to the caller.
 */

typedef enum {
  SCR_ELEM_F64,
  SCR_ELEM_BOOL,
  SCR_ELEM_STR, /* slots are ScrStr* — released with the array */
  SCR_ELEM_ARR, /* slots are ScrArr* — released recursively */
  SCR_ELEM_BYTES, /* slots are ScrBytes* — released with the array */
  /* Slots are void* to values the runtime cannot lay out itself — records,
   * class instances, unions, and cycle-capable inner arrays. The element
   * type's RC entry points arrive at construction (scr_arr_new_ref) and are
   * stored ONCE per array, the SCR_BOX_OBJ / map-value technique; every
   * array is still monomorphic (one element type, one set of entry points). */
  SCR_ELEM_REF,
} ScrElemKind;

#define SCR_ARR_TOMB 1u
#define SCR_ARR_FROZEN 2u
typedef struct ScrArr {
  size_t rc; /* SIZE_MAX = immortal (unused for arrays; kept per convention) */
  size_t len;
  size_t cap;
  ScrElemKind elem;
  /* Set once this array has been used as a WeakMap key, never cleared.
   * Rides the padding between `elem` and the 8-byte-aligned pointers
   * below, so sizeof(ScrArr) is unchanged -- the same trick
   * ScrBytes::weakkey uses. Only scr_arr_release reads it.
   *
   * ONLY AN UNTRACED ARRAY CAN EVER CARRY THIS. A traced array is a cycle
   * node whose death can come from the collector without passing through
   * scr_arr_release; it is an admitted weak key too, but its stamp is
   * SCR_CYC_WEAKKEY in the cycle header and its hook is in scr_cyc_free.
   * The compiler picks between the two stamps from the real trace
   * fixpoint, so exactly one fires. See docs/estado-weakmap-cycle-keys.md. */
  uint8_t weakkey;
  /* 1 = `data` is a VirtualAlloc/mmap RESERVATION rather than a heap block,
   * so the free path must release the reservation and the grow path commits
   * instead of realloc'ing. Rides the same padding `weakkey` does, between
   * `elem` and the 8-byte-aligned pointers below, so sizeof(ScrArr) is
   * unchanged at 64 bytes -- which matters, because 1,254,966 of these
   * headers are allocated per history sync and they are monomorphic in the
   * 64-byte size class. See the note above scr_arr_grow. */
  uint8_t vmbacked;
  /* 1 = this array is a regex match result whose `.index` lives in scr_regex.c's
   * side table; scr_arr_release tells the table when the array dies. Rides the
   * same padding as the two bytes above, so sizeof(ScrArr) is unchanged. */
  uint8_t execidx;
  /* 1 = a slot was written NULL by the TOMBSTONE idiom `a[i] = null as unknown as T`
   * (scr_arr_tombstone). That NULL is Node's explicit `null`, NOT a hole, and the
   * hole-aware consumers (in, forEach, keys, inspect ...) must not read it as one: they
   * refuse loudly on such an array instead of answering "hole". Rides the padding after
   * execidx, so sizeof(ScrArr) is unchanged. */
  uint8_t flags; /* SCR_ARR_TOMB | SCR_ARR_FROZEN: the tombstone bit above, and the Object.freeze bit (read ONLY by the guards the compiler inserts in programs that
                  * freeze an array of this type -- the hot stores carry no check). Same byte as the old `tomb`, so sizeof(ScrArr) is unchanged. */
  /* SCR_ELEM_REF only; NULL for every other element kind. elem_trace is
   * non-NULL exactly when the element type carries a cycle header: such
   * arrays are CYCLE-CAPABLE (an element can point back at the array that
   * owns it) and allocate with the hidden collector header — their trace
   * visits every element, and the collector teardown frees only the slot
   * storage (all elements are traced children). Arrays of acyclic ref
   * elements and the historic element kinds keep the lean 1-word header. */
  void *(*elem_retain)(void *);
  void (*elem_release)(void *);
  ScrTraceFn elem_trace;
  uint64_t *data;
} ScrArr;

/* A cleared (tombstoned) slot met by a hole-aware consumer: refuses loudly (see ScrArr::tomb). */
_Noreturn void scr_arr_trap_tombstone(const ScrArr *a, size_t i);
/* Room for exactly len + src->len + after slots before a spread copies `src` into a literal. */
void scr_arr_reserve_spread(ScrArr *a, const ScrArr *src, uint32_t after);
ScrArr *scr_arr_new(ScrElemKind elem, size_t initial_cap); /* returns +1 */
ScrArr *scr_arr_new_zeros(double n); /* returns +1: a number[] of n (an already validated length) zeros */
void scr_arr_set_holes(ScrArr *a, double n); /* a fresh empty ref array takes n holes (an already validated length) */

/* SCR_ELEM_REF construction: retain/release must be non-NULL (the compiler
 * passes the element type's `_v` adapters); trace is non-NULL iff the
 * element type carries a cycle header (the array then allocates with the
 * collector header — see the struct comment). Returns +1. */
ScrArr *scr_arr_new_ref(void *(*elem_retain)(void *),
                         void (*elem_release)(void *),
                         ScrTraceFn elem_trace, size_t initial_cap);

/* OWNXFER TRIPWIRE (audit builds only). A typed-array local whose crossing into a dynamic value the compiler declared its LAST use
 * (ir/dead-source.ts, srcDead) is replaced, once nothing else holds the array, by this immortal tombstone; retaining it (every
 * IR-level read of a local array retains) means the program used the array after the compiler said it was dead, which would have been a
 * silently lost write in a plain build. Plain builds have neither the tombstone nor the check. */
#ifdef SCR_RC_AUDIT
extern ScrArr scr_ownxfer_tomb;
void scr_ownxfer_dead_abort(void);
#endif
/* After a dead-source crossing: in an audit build, free the array now and leave the tombstone in the local; a no-op otherwise. */
void scr_ownxfer_poison(ScrArr **slot);
static inline ScrArr *scr_arr_retain(ScrArr *a) {
#ifdef SCR_RC_AUDIT
  if (__builtin_expect(a == &scr_ownxfer_tomb, 0)) scr_ownxfer_dead_abort();
#endif
  if (a->rc != SIZE_MAX) {
    a->rc++;
    if (a->elem_trace) scr_cyc_mark_live(a);
  }
  return a;
}

/* Releases ref elements (SCR_ELEM_STR/ARR/BYTES/REF) recursively at rc == 0.
 * NULL-tolerant (uninitialized locals). Cycle-capable arrays (elem_trace
 * non-NULL) feed the candidate-root buffer like every headered type. */
void scr_arr_release(ScrArr *a);

/* Trace entry point for cycle-capable arrays — stored in their collector
 * header and passed wherever a container stores an ARRAY payload's RC entry
 * points and the array type is cycle-capable (boxes, union arms, map
 * values, promise payloads), exactly like scr_map_trace_v. */
void scr_arr_trace_v(void *a, ScrTraceVisit visit, void *ctx);

double scr_arr_len(ScrArr *a);
/* Math.max(...xs) / Math.min(...xs) over an f64-element array: the JS
 * fold (NaN poisons, ±0 by the JS preferences, empty → ∓Infinity). */
double scr_math_max_arr(ScrArr *a);
double scr_math_min_arr(ScrArr *a);
/* The scalar Math statics (scr_lib.c): min/max are the ECMA two-argument
 * folds (NaN poisons; max prefers +0, min prefers -0 — NOT C's fmin/fmax);
 * random is a uniform [0,1) double at 53-bit granularity from
 * arc4random_buf (SEMANTICS.md 62: Node's distribution, not its sequence). */
double scr_math_min(double a, double b);
double scr_math_round(double x);
double scr_math_max(double a, double b);
double scr_math_random(void);
/* Math.pow AND the `**` operator (one spec operation, ECMA-262
 * Number::exponentiate). NOT C pow(): pow(1, NaN) and pow(-1, ±Infinity)
 * are 1.0 in C where JS answers NaN. */
double scr_math_pow(double x, double y);
/* Math.clz32 — leading zeros of ToUint32(x); 32 for zero. */
double scr_math_clz32(double x);
/* Math.imul — ToInt32(ToUint32(a) * ToUint32(b)), the 32-bit product. */
double scr_math_imul(double a, double b);
/* Math.fround — the nearest binary32 value (ties to even), as a double. */
double scr_math_fround(double x);

/* ── the integer-domain fast arms ───────────────────────────────────────
 *
 * Third and fourth instances of one idea: where a double is known to sit in
 * a range an integer type covers exactly, the integer domain answers the
 * same question without a library call. scr_array.c did it for an array
 * index in 39b8bcd9 and scr_bytes.c for a typed-array index in 92a76290;
 * below are Math.floor/trunc/ceil and the typed-array element accessors.
 *
 * WHAT IS SHARED IS THE WINDOW, NOT A KNOB, and that is a measurement and
 * not a preference. The two landed arms sit inside out-of-line functions,
 * where an env-var check is a byte load amortised over a whole call; these
 * two are INLINED AT THE CALL SITE, where the same check is paid per
 * operation and cannot be hoisted (the flag is a global, and the fall-back
 * arm is a call that could in principle write it). Measured with an exact
 * executed-instruction counter on the shipping toolchain, a runtime knob
 * costs 4.6 of the 12.4 instructions a rounding call saves -- 37% of the
 * change -- and 4.1 of the 20.1 an element read saves.
 *
 * Both arms are also EMITTER changes: the emitted C says scr_floor(x) where
 * it used to say floor(x), and scr_bytes_get_inl where it said
 * scr_bytes_get. So the two arms of an A/B were never going to be one
 * binary whatever the runtime did, and the evidence for both is the
 * instruction delta, measured, with an A/A control of exactly zero.
 *
 * -DSCR_NO_FASTARM restores the previous code for every arm below, and it
 * is a better A/B than branch-against-main because the emitted program text
 * is then IDENTICAL between the two builds: only this header differs.
 * SCRIPTC_PROF_CFLAGS carries it, and it lands in the build-cache key like
 * any other flag, so the two never share an entry.
 *
 * The int64 window. (int64_t)x is UNDEFINED outside it, which is the only
 * reason these bounds are checked at all -- NaN and both infinities fail
 * both comparisons and fall to the library call, which is what they need
 * anyway. 2^63 is exactly representable, and -2^63 IS a valid int64.
 * SCR_FAST_INT_MAX is the other window, 2^53, above which no double has a
 * fractional part for an index check to reject. */
#define SCR_FAST_I64_LO (-9223372036854775808.0)
#define SCR_FAST_I64_HI (9223372036854775808.0)
#define SCR_FAST_INT_MAX (9007199254740992.0)

/* Math.floor / Math.trunc / Math.ceil.
 *
 * WHY THESE ARE NOT FREE TODAY. The shipping target is baseline x86-64 with
 * no SSE4.1, so clang cannot lower any of the three to one `roundsd` and
 * emits a call. On x86_64-windows-gnu that call does NOT reach ucrtbase's
 * one-instruction implementation -- the binary's only math import is
 * __setusermatherr, everything else is mingw-w64's own statically linked
 * software routine. Measured on the shipping toolchain with an exact
 * executed-instruction counter, on a faithful model of zapo's feMul carry
 * chain (sixteen Math.floor(t/65536) in one straight line over sixteen live
 * doubles -- src/crypto/math/fe.ts, the shape that puts `floor` at 4.3-5.7%
 * of the send_group phase):
 *
 *   feMul carry chain   681 -> 483 executed instructions   -29.07%
 *   feCarry loop        724 -> 528                         -27.07%
 *
 * That is 12.4 instructions per call, A/A control exactly 0.
 *
 * WHY THEY ARE ALL THREE DIFFERENT FUNCTIONS. floor, trunc and ceil differ
 * on negatives and a fast path that is wrong on -0.5 is strictly worse than
 * the call it replaces. For 0 < |x| < 2^63 the int64 cast truncates toward
 * zero exactly, so trunc IS the cast, floor is the cast minus one when the
 * cast overshot, and ceil is the cast plus one when it undershot.
 *
 * The -0 rule is the whole reason copysign is here. JS answers -0 for
 * Math.trunc(-0.5), Math.ceil(-0.5), and all three of Math.floor(-0),
 * Math.trunc(-0), Math.ceil(-0); the int64 cast answers +0 for every one of
 * them. copysign(r, x) fixes exactly that and is a no-op everywhere else,
 * because for all three operations a nonzero result always carries x's own
 * sign -- floor(x) <= x < 0 and ceil(x) >= x > 0. It compiles to andpd/
 * andpd/orpd, no call.
 *
 * Checked against the library functions on 44,100,904 doubles -- every
 * named edge, 64 nextafter steps either side of each, a dense fractional
 * sweep, and 20M random bit patterns -- comparing BITS, so a +0 answered
 * where -0 was due is a failure. Zero mismatches, with a positive control
 * proving the comparator sees a -0 error when one is there. */
/* A translation unit compiled for SSE4.1 (every x86-64 program and runtime object is: cc.ts compiles at -march=x86-64-v2) takes libm's floor, ceil
 * and trunc, which clang lowers to ONE roundsd: exact for every input, -0 and NaN included, and shorter than the magic-number sequence below (feMul
 * micro, 800k calls, Haswell: 1,368 M -> 771 M instructions, 8M calls 2.50 s -> 1.60 s). The sequence below is for builds without SSE4.1 (aarch64
 * and any foreign compiler setup). */
#if defined(SCR_NO_FASTARM) || defined(__SSE4_1__)
static inline double scr_trunc(double x) { return trunc(x); }
static inline double scr_floor(double x) { return floor(x); }
static inline double scr_ceil(double x) { return ceil(x); }
#else
static inline double scr_trunc(double x) {
  if (x >= SCR_FAST_I64_LO && x < SCR_FAST_I64_HI)
    return copysign((double)(int64_t)x, x);
  return trunc(x);
}

/* floor and ceil go through the ROUND-TO-NEAREST magic number instead of an int64 cast: for |x| < 2^51, x + 1.5*2^52 lands in [2^52, 2^53), where
 * doubles are the integers, so the sum rounds x to the nearest integer (ties to even) and subtracting the constant back is exact. floor backs off by one
 * when that rounding went up, ceil steps up by one when it went down. Both are add, sub, compare, and-mask, add/sub: no int<->float conversion, which is
 * the longest link of feMul's serial carry chain (`c = floor(t / 65536); t -= c * 65536; next += c`, 32 links per multiply): measured 1.42 s -> 1.27 s on
 * the 4M-feMul micro, same answers. copysign restores the -0 of floor(-0) (the rounding gives +0 there) and of ceil(-0.5). For |x| >= 2^51 (and NaN, and the
 * infinities, which fail the compare) the libm call answers. */
static inline double scr_floor(double x) {
  if (fabs(x) < 2251799813685248.0) {
    double r = (x + 6755399441055744.0) - 6755399441055744.0;
    if (r > x) r -= 1.0;
    return copysign(r, x);
  }
  return floor(x);
}

static inline double scr_ceil(double x) {
  if (fabs(x) < 2251799813685248.0) {
    double r = (x + 6755399441055744.0) - 6755399441055744.0;
    if (r < x) r += 1.0;
    return copysign(r, x);
  }
  return ceil(x);
}
#endif

/* The same three under the LIBCALL convention, for the LLVM lane, which
 * cannot inline a diamond at an expression site and can only call. That is
 * NOT a consolation prize: measured on the same chain, a call to a leaf
 * holding the fast arm is 681 -> 536, -21.29%, because mingw's floor is a
 * software routine and this one is not. */
double scr_math_floor(double x);
double scr_math_trunc(double x);
double scr_math_ceil(double x);

double scr_arr_get_f64(ScrArr *a, double i); /* trap OOB */
double scr_arr_get_f64_nan(ScrArr *a, double i); /* NaN on a miss */
/* STEP 2a flagged number[] reads: a hole or a miss is the marker (Node: undefined). */
double scr_arr_get_f64_hole(ScrArr *a, double i);
/* STEP 2a flagged number[] write: past the end fills the gap with holes. */
void scr_arr_set_f64_hole(ScrArr *a, double i, double v);
bool scr_arr_get_bool(ScrArr *a, double i);  /* trap OOB */
/* `a[i]` names an element: an integer index in [0, len). Inline and branch-
 * predicted for the HIT: the miss (Node's undefined) is the cold side of
 * every consumer. Holes are not asked here - the read that follows traps an
 * absent slot exactly as an unguarded read does. */
static inline bool scr_arr_has_index(const ScrArr *a, double i) {
  bool ok = false;
  if (i >= 0.0 && i < 9007199254740992.0) {
    int64_t n = (int64_t)i;
    ok = (double)n == i && (uint64_t)n < (uint64_t)a->len;
  }
#if defined(__GNUC__) || defined(__clang__)
  return __builtin_expect(ok, 1);
#else
  return ok;
#endif
}
/* The reference-element twin: the slot must also be non-NULL (a hole reads
 * undefined in Node; the checked read would refuse it). One more load of the
 * slot the read that follows needs anyway. */
static inline bool scr_arr_has_index_ref(const ScrArr *a, double i) {
  bool ok = false;
  if (i >= 0.0 && i < 9007199254740992.0) {
    int64_t n = (int64_t)i;
    ok = (double)n == i && (uint64_t)n < (uint64_t)a->len && a->data[n] != 0;
    if (!ok && (a->flags & SCR_ARR_TOMB) && (double)n == i && (uint64_t)n < (uint64_t)a->len) scr_arr_trap_tombstone(a, (size_t)n);
  }
#if defined(__GNUC__) || defined(__clang__)
  return __builtin_expect(ok, 1);
#else
  return ok;
#endif
}
/* The reads behind a proven scr_arr_has_index: no bounds check, no call. */
static inline double scr_arr_nochk_f64(const ScrArr *a, double i) {
  uint64_t b = a->data[(size_t)i];
  if (b == 0x7FFC00000000DE02ULL) b = 0x7FFC00000000DE01ULL; /* a HOLE reads as the undefined marker (see scr_num_unhole) */
  double v;
  memcpy(&v, &b, sizeof v);
  return v;
}
static inline bool scr_arr_nochk_bool(const ScrArr *a, double i) { return a->data[(size_t)i] != 0; }
void *scr_arr_get_ref(ScrArr *a, double i);  /* trap OOB/ABSENT; returns +1 */
void *scr_arr_try_ref(ScrArr *a, double i);  /* NULL on OOB/ABSENT; else +1 */
/* get_ref's copy twin: an ABSENT slot copies through as absent instead of
 * trapping. Only the emitters' spread / pushSpread loops use it. +1. */
void *scr_arr_copy_ref(ScrArr *a, double i);

/* i == len appends; the _ref variant releases the old element (when
 * replacing) and takes ownership of the new one. */
void scr_arr_set_f64(ScrArr *a, double i, double v);
void scr_arr_set_bool(ScrArr *a, double i, bool v);
void scr_arr_set_ref(ScrArr *a, double i, void *v);
/* length = n, the validity gate: throws Node's catchable
 * RangeError("Invalid array length") for a negative, fractional, NaN or
 * >= 2^32 length, before anything moves. */
void scr_arr_length_gate(double n);
/* Object.freeze over a typed array: sets the frozen bit and answers the receiver (+1). Borrows a. */
ScrArr *scr_arr_freeze(ScrArr *a);
bool scr_arr_is_frozen(const ScrArr *a);
/* The mutation `op` JS is about to run on the array `a`: a no-op unless `a` is FROZEN, in which case it throws the TypeError V8 throws at the FIRST write the spec algorithm would make
 * (ops: 1 push(x=item count) 2 pop 3 shift 4 unshift(x=item count) 5 reverse 6 fill(x=start, y=end) 7 copyWithin(x=target, y=start, z=end)
 * 8 splice(x=start, y=delete count, z=item count) 9 element write(x=index) 10 length write 11 element clear(x=index) 12 element delete(x=index) -- the writes from 9 on
 * are the writes a sloppy-mode caller silently ignores, so only a strict caller reaches this). Returns normally when the operation would
 * write nothing (an empty fill range, reverse of one element), so the caller may go on to run it. */
void scr_arr_frozen_fail(ScrArr *a, double op, double x, double y, double z);
/* The guarded stores/pushes of a program that freezes an array of the receiver's type: `_fz` strict (throws on a frozen array), `_fzs` sloppy (ignores
 * the write). Same arguments and ownership as the plain entry points; the strict ones answer true when they refused (push: -1), exception pending. */
bool scr_arr_set_f64_fz(ScrArr *a, double i, double v);
void scr_arr_set_f64_fzs(ScrArr *a, double i, double v);
double scr_arr_push_f64_fz(ScrArr *a, double v);
bool scr_arr_set_bool_fz(ScrArr *a, double i, bool v);
void scr_arr_set_bool_fzs(ScrArr *a, double i, bool v);
double scr_arr_push_bool_fz(ScrArr *a, bool v);
bool scr_arr_set_ref_fz(ScrArr *a, double i, void * v);
void scr_arr_set_ref_fzs(ScrArr *a, double i, void * v);
double scr_arr_push_ref_fz(ScrArr *a, void * v);
bool scr_arr_set_f64_hole_fz(ScrArr *a, double i, double v);
void scr_arr_set_f64_hole_fzs(ScrArr *a, double i, double v);
bool scr_arr_tombstone_fz(ScrArr *a, double i);
void scr_arr_tombstone_fzs(ScrArr *a, double i);
/* The same decision over a bare length (a FROZEN dyn array's methods and writes call it; see scr_dyn_arr_freeze). */
void scr_frozen_fail_len(size_t len, double op, double x, double y, double z);
/* length = n, shrink half: drops elements from index n on, releasing
 * refcounted ones. Growing is the emitter's (it knows the absent value). */
void scr_arr_truncate(ScrArr *a, double n);
/* fill(value[, start[, end]]): writes the value over the clamped range
 * and answers the receiver (+1). The ref form borrows  and takes its
 * own +1 per slot. */
ScrArr *scr_arr_fill_f64(ScrArr *a, double v, double start, double end);
ScrArr *scr_arr_fill_bool(ScrArr *a, bool v, double start, double end);
ScrArr *scr_arr_fill_ref(ScrArr *a, void *v, double start, double end);

/* slice(start?, end?): a fresh +1 shallow copy of the index range —
 * ToIntegerOrInfinity indices, negatives from the end, clamping; ref
 * elements retain into the copy. Borrows a. */
ScrArr *scr_arr_slice(ScrArr *a, double start, double end);

/* ES2023 copying methods. All borrow their inputs and return fresh +1
 * shallow copies. with() raises Node's catchable RangeError for an invalid
 * relative index; the ref variant retains the borrowed replacement. */
ScrArr *scr_arr_to_reversed(const ScrArr *a);
ScrArr *scr_arr_to_spliced(const ScrArr *a, double start,
                           double delete_count, const ScrArr *items);
ScrArr *scr_arr_with_f64(ScrArr *a, double index, double value);
ScrArr *scr_arr_with_bool(ScrArr *a, double index, bool value);
ScrArr *scr_arr_with_ref(ScrArr *a, double index, void *value);

/* push returns the new length (JS-exact); _ref takes ownership. */
double scr_arr_push_f64(ScrArr *a, double v);
double scr_arr_push_bool(ScrArr *a, bool v);
double scr_arr_push_ref(ScrArr *a, void *v);

/* unshift: push's mirror at the front — the tail slides up, the new
 * element takes index 0, the new length comes back; _ref takes ownership
 * like push. The variadic form is the emitter's (arguments evaluate left
 * to right, then unshift right to left). */
double scr_arr_unshift_f64(ScrArr *a, double v);
double scr_arr_unshift_bool(ScrArr *a, bool v);
double scr_arr_unshift_ref(ScrArr *a, void *v);

/* reverse: in place, then the RECEIVER back (+1) for chaining. Slots only
 * swap positions, so no element's reference count changes. */
ScrArr *scr_arr_reverse(ScrArr *a);

/* copyWithin(target, start, end): copies the [start, end) run over the
 * slots at target in place (the length never changes) and answers the
 * receiver (+1). Splice's index ladder; an omitted end arrives as
 * +Infinity. Overlapping runs are safe — ref elements retain into scratch
 * before any overwritten slot is released. */
ScrArr *scr_arr_copy_within(ScrArr *a, double target, double start,
                            double end);

/* pop traps on an empty array; _ref transfers ownership out (+1 to the
 * caller, no release). */
double scr_arr_pop_f64(ScrArr *a);
bool scr_arr_pop_bool(ScrArr *a);
void *scr_arr_pop_ref(ScrArr *a);

/* shift: the first element out, tail sliding down. The emitter guards the
 * empty array (JS's undefined — the `elem | undefined` union), so empty
 * here is an internal error; _ref transfers ownership out like pop. */
double scr_arr_shift_f64(ScrArr *a);
bool scr_arr_shift_bool(ScrArr *a);
void *scr_arr_shift_ref(ScrArr *a);

/* splice(start, deleteCount) — the REMOVAL forms: Node-exact
 * relative/clamped start, count clamped to [0, len - start] (+Infinity =
 * to the end). Returns the removed elements in order as a fresh +1 array,
 * ownership MOVED out of the receiver. Borrows a. */
ScrArr *scr_arr_splice(ScrArr *a, double start, double deleteCount);
/* splice with inserted items: items is a borrowed array of the same element kind. */
ScrArr *scr_arr_splice_ins(ScrArr *a, double start, double deleteCount, ScrArr *items);

void *scr_arr_pop_dyn(ScrArr *a);
void *scr_arr_shift_dyn(ScrArr *a);
/* sort() / toSorted() over DYN-element arrays with no comparator (see scr_array.c). */
ScrArr *scr_arr_sort_dyn(ScrArr *a, bool copy);
ScrArr *scr_arr_sort_dyn_inplace(ScrArr *a);
ScrArr *scr_arr_to_sorted_dyn(ScrArr *a);

/* indexOf: first index whose element strictly equals (JS ===) the needle,
 * or -1. Per element kind: f64 by value (NaN never matches — NaN !== NaN;
 * -0 matches 0), bool by value, SCR_ELEM_STR by CONTENT (JS strings are
 * primitives), SCR_ELEM_ARR/SCR_ELEM_REF by reference identity (JS object
 * equality; the compiler fences union-element arrays, whose boxes are
 * compiler artifacts pointer identity would misjudge). The _ref variants
 * BORROW the needle (no ownership change). */
double scr_arr_index_of_f64(ScrArr *a, double v);
double scr_arr_index_of_bool(ScrArr *a, bool v);
double scr_arr_index_of_ref(ScrArr *a, void *v);

/* includes: SameValueZero — exactly indexOf's equality EXCEPT NaN matches
 * NaN (JS: [NaN].indexOf(NaN) === -1 but [NaN].includes(NaN) === true). */
bool scr_arr_includes_f64(ScrArr *a, double v);
bool scr_arr_includes_bool(ScrArr *a, bool v);
bool scr_arr_includes_ref(ScrArr *a, void *v);

/* join(sep): elements stringified exactly like JS String(x) — numbers via
 * scr_f64_to_str (shortest roundtrip), booleans "true"/"false", strings
 * verbatim — with sep between. f64/bool/str element kinds only (the
 * compiler rejects the rest). Borrows both args; returns +1. */
ScrStr *scr_arr_join(ScrArr *a, ScrStr *sep);
/* join over DYN-element arrays (ref slots of ScrDyn*): NULL with the
 * exception pending when an element's toString throws. Borrows; +1. */
ScrStr *scr_arr_join_dyn(ScrArr *a, ScrStr *sep);
/* String.raw over the raw literals and pre-stringified substitutions
 * (both SCR_ELEM_STR): the spec's interleave — extra substitutions drop,
 * missing ones skip. Borrows both; +1 result; never throws. */
ScrStr *scr_str_raw(ScrArr *raw, ScrArr *subs);

/* ── regular expressions (scr_regex.c — linked ONLY when the program
 * contains a regex literal; see cc.ts) ────────────────────────────────
 * The engine is quickjs-ng's libregexp (the same bytecode interpreter the
 * dynamic island uses), compiled standalone. A ScrRegex is today ALWAYS an
 * immortal interned literal: the compiler emits one static per distinct
 * (pattern, flags) pair, exactly like string literals, and the bytecode is
 * compiled lazily on first use (cached on the struct, freed at exit).
 * Subjects are matched as UTF-16 (converted per call from the UTF-8
 * storage), so all observable index behavior is UTF-16-exact like Node.
 *
 * Statefulness fence: /g and /y regexes carry mutable lastIndex in JS.
 * Supported only where iteration is internal (replace/replaceAll/split);
 * test() on a g/y-flagged regex aborts with a clear message.
 *
 * Ownership: subjects/replacements are BORROWED; string/array results
 * return +1. replace_all without /g and split on a pattern with capture
 * groups THROW catchable TypeErrors (callers are compiler-emitted pending
 * checks); every other failure mode aborts.
 */
typedef struct ScrRegex {
  size_t rc;      /* SIZE_MAX = immortal (every regex literal) */
  ScrStr *source; /* pattern text between the slashes */
  ScrStr *flags;  /* flags text, source order (alphabet fenced to gimsuy) */
  uint8_t *bc;    /* lazily compiled libregexp bytecode; NULL until first use */
  /* RegExp.prototype.lastIndex, the one piece of mutable state. Only a /g or
   * /y regex consults it (exec/test); a regex literal with either flag is
   * CLONED per evaluation (scr_regex_clone), so two evaluations never share
   * it, and an unflagged literal stays one immortal immutable static. Stored
   * as the raw JS number (a write of 1.5 reads back 1.5); ToLength runs when
   * exec reads it. */
  double last_index;
  /* Non-NULL for a clone: the immortal static whose compiled bytecode it
   * borrows (retained for the clone's life). */
  struct ScrRegex *proto;
} ScrRegex;

static inline ScrRegex *scr_regex_retain(ScrRegex *re) {
  if (re->rc != SIZE_MAX) re->rc++;
  return re;
}

void scr_regex_release(ScrRegex *re); /* NULL-tolerant */
void *scr_regex_retain_v(void *re);
void scr_regex_release_v(void *re);

/* new RegExp(pattern, flags): a heap ScrRegex over the same engine. The
 * pattern compiles EAGERLY — an invalid pattern or flag throws Node's
 * catchable SyntaxError at construction (detail text is libregexp's,
 * approximate fidelity; e.name exact). An empty pattern stores the
 * spec's "(?:)" source. Borrows both; +1, NULL after a throw. */
ScrRegex *scr_regex_new(ScrStr *pattern, ScrStr *flags);

/* A fresh +1 heap regex over the immortal literal `proto`: same source, flags
 * and compiled bytecode, its own lastIndex (0). Emitted for every evaluation
 * of a /g or /y regex literal, as JS builds a new RegExp object each time. */
ScrRegex *scr_regex_clone(ScrRegex *proto);
/* re.exec(s): the honest string[] of [whole, ...captures] or NULL. A /g or /y
 * regex starts at lastIndex (ToLength) and updates it (end of match, or 0 on
 * failure or when lastIndex > length); an unflagged regex starts at 0 and
 * never touches it. Records the match's UTF-16 start in
 * scr_regex_last_exec_index (-1 on no match), read immediately after the
 * call by the .index binding. Never throws. */
ScrArr *scr_regex_exec(ScrStr *s, ScrRegex *re);
double scr_regex_last_exec_index(void);
/* `.index` of a match result: the UTF-16 start recorded when exec/match/matchAll built the
 * array (NaN for an array no regex built). Borrowed. */
double scr_regex_index_of(ScrArr *m);
/* Did capture group `i` of a match row not participate (the row holds "" there; Node: undefined)? False for an
 * index outside the row or an array no regex built. Borrowed; never throws. */
bool scr_regex_row_absent(ScrArr *m, double i);
ScrStr *scr_regex_row_input_new(ScrArr *m);
double scr_regex_get_last_index(ScrRegex *re);
void scr_regex_set_last_index(ScrRegex *re, double v);
bool scr_regex_test(ScrRegex *re, ScrStr *s); /* /g or /y: stateful through lastIndex like exec */
/* s.match(re): +1 string[] of [whole, ...captures] (nonparticipating
 * captures hold "" — SEMANTICS.md), or NULL for no match. Aborts on /g
 * or /y like test(). Borrows both. */
ScrArr *scr_regex_match(ScrStr *s, ScrRegex *re);
/* s.search(re): the first match's UTF-16 index, or -1 — a fresh exec from
 * position 0 (Symbol.search never touches lastIndex, so no flag fence:
 * /g is irrelevant, /y anchors at 0). Borrows both; never throws. */
double scr_regex_search(ScrStr *s, ScrRegex *re);
ScrStr *scr_regex_source(ScrRegex *re);       /* +1 */
ScrStr *scr_regex_flags(ScrRegex *re);        /* +1 */
/* replace: first match without /g, every match with it. */
ScrStr *scr_regex_replace(ScrStr *s, ScrRegex *re, ScrStr *rep);
/* replaceAll: throws Node's TypeError when /g is missing (may-throw). */
ScrStr *scr_regex_replace_all(ScrStr *s, ScrRegex *re, ScrStr *rep);
/* split: capture-free patterns only — capture groups throw (may-throw). */
ScrArr *scr_regex_split(ScrStr *s, ScrRegex *re);
/* matchAll drained eagerly: +1 string[][] of honest match slices; throws
 * Node's TypeError on a non-global regex (catchable). */
ScrArr *scr_regex_match_all(ScrStr *s, ScrRegex *re);
/* matchAll + the companion-index drain: also pushes each match's UTF-16
 * start index (f64) onto `indices` — the .index the for-of-over-matchAll
 * desugar reads. Same throw/result contract as scr_regex_match_all. */
ScrArr *scr_regex_match_all_into(ScrStr *s, ScrRegex *re, ScrArr *indices);
ScrArr *scr_regex_replace_rows_into(ScrStr *s, ScrRegex *re, ScrArr *indices);

/* Registers the RegExp handle-dispatch ops (SCR_DYNH_REGEX) so a regex
 * can cross into the checked-dynamic tree BY REFERENCE — the emitted
 * main() calls this exactly when scr_regex.c is linked (the same
 * moduleUsesRegex switch cc.ts gates the unit on, so the symbol and the
 * call appear together or not at all). A regex is an immutable
 * pattern+flags pair here (no lastIndex state is modeled), so boxing it
 * is a retain and nothing else. */
void scr_regex_dyn_install(void);
/* Installs RegExp.prototype.exec for dynamic receivers (scr_regex.c): emitted
 * into main() only for a program that links the regex unit AND the dyn
 * dispatch unit, the one caller. */
void scr_regex_dyn_exec_install(void);

/* The Symbol handle-dispatch ops (SCR_DYNH_SYMBOL), registered by the emitted
 * main() exactly when scr_symbol.c is linked (moduleUsesSymbol, the switch
 * cc.ts links it by). A symbol is immutable and crosses the checked-dynamic
 * tree BY REFERENCE: identity survives the round trip, nothing is copied. */
void scr_sym_dyn_install(void);

/* ── maps (scr_map.c) ───────────────────────────────────────────────
 * ES Map<K, V> with the compact-dict layout: a dense, insertion-ordered
 * entries array (deletions become tombstones; compaction happens on growth,
 * and NEVER while an iteration is active) plus an open-addressing bucket
 * table of entry indices. That is what gives JS's observable semantics for
 * free: forEach visits in insertion order, entries added during iteration
 * are visited (they append), deleted entries are skipped (tombstones), and
 * a delete + re-add moves the key to the end (Node-verified).
 *
 * Keys are string (content) or number with SameValueZero: NaN equals NaN
 * (canonicalized before hashing) and -0 is normalized to +0 at insertion,
 * exactly like JS (a stored -0 key reads back as +0). Hash is FNV-1a over
 * the string bytes / the canonicalized f64 bit pattern.
 *
 * Values are one uniform kind per map (like ScrArr elements): f64, bool, or
 * a refcounted pointer whose RC entry points arrive as function pointers at
 * construction (the SCR_BOX_OBJ technique — the runtime cannot know
 * per-class/per-record layouts). val_trace is non-NULL exactly when the
 * value type carries a cycle header: such maps are CYCLE-CAPABLE (a record/
 * object value can point back at the map holding it) and allocate with the
 * hidden collector header — their trace visits every live value, and the
 * collector teardown releases the complement (keys). Scalar-, string- and
 * array-valued maps keep the lean 1-word header (none of those can point
 * back at an owner).
 *
 * Ownership: set BORROWS the key (the map retains string keys it stores)
 * and OWNS the value (+1 moves in; replacing releases the old value).
 * get/has/delete borrow the key; get returns +1 on ref values (NULL = not
 * found) or fills an out-param and returns a found flag for scalars.
 * delete releases the entry's key and value. iter_key_str and iter_val_ref
 * return +1. iter_enter/iter_exit bracket a forEach loop: while the depth
 * is nonzero, growth keeps tombstones (indices stay stable) and clear only
 * tombstones entries — live-iteration semantics stay exact.
 */

/* SCR_MAP_KEY_REF: refcounted-pointer keys hashed and compared by IDENTITY
 * (the pointer bits) — SameValueZero for JS objects IS reference identity,
 * so a Set of handle values (Set<http.Server>, the portless auxiliary-
 * server registry) is honest hashed storage. REF keys carry their own
 * retain/release adapters (scr_set_new_ref); only SETS use the kind so
 * far — the Map-key surface stays f64/string. */
/* SCR_MAP_KEY_UNION: a Set whose element is a union. Keys are ScrUnion
 * boxes under the REF key API (retain/release adapters, borrowed probes),
 * but hashed and compared by the VALUE the box carries (scr_set_new_union). */
/* SCR_MAP_KEY_DYN: a Map/Set of untyped JavaScript. Keys are retained ScrDyn
 * boxes (REF key API, retain/release adapters) hashed and compared by the
 * VALUE the box carries -- SameValueZero, arm for arm as scr_dyn_strict_eq
 * decides === (scr_map_new_dynkey / scr_set_new_dynkey). Appended LAST: the
 * LLVM backend hardcodes the key-kind numbers. */
typedef enum { SCR_MAP_KEY_F64, SCR_MAP_KEY_STR, SCR_MAP_KEY_REF, SCR_MAP_KEY_UNION, SCR_MAP_KEY_DYN } ScrMapKeyKind;
typedef enum { SCR_MAP_VAL_F64, SCR_MAP_VAL_BOOL, SCR_MAP_VAL_REF } ScrMapValKind;

/* Exactly two 8-byte slots and NO padding. The liveness bit used to sit
 * here as a `bool`, which alignment rounded to a third slot: 24 bytes to
 * carry 16 of payload and one bit. It lives in ScrMap::live below, a
 * parallel byte array indexed the same way, so the dense array a lookup
 * walks is a third smaller and the cache lines it touches carry a third
 * more entries. */
typedef struct {
  uint64_t key; /* double bits (normalized), ScrStr* (owned), or ref ptr (owned) */
  uint64_t val; /* double bits, bool, or owned pointer */
} ScrMapEntry;

typedef struct ScrMap {
  size_t rc; /* SIZE_MAX = immortal (unused for maps; kept per convention) */
  ScrMapKeyKind key_kind;
  ScrMapValKind val_kind;
  /* SCR_MAP_VAL_REF only; val_trace non-NULL iff the value type carries a
   * cycle header (which is also the map's own headered-allocation flag). */
  void *(*val_retain)(void *);
  void (*val_release)(void *);
  ScrTraceFn val_trace;
  /* SCR_MAP_KEY_REF only (scr_set_new_ref); NULL otherwise. */
  void *(*key_retain)(void *);
  void (*key_release)(void *);
  /* SCR_MAP_KEY_REF with CYCLE-CAPABLE elements: a Set stores elements as
   * keys, so an element that can point back at the set closes a cycle the
   * value-only trace cannot see. Non-NULL makes the map headered (like
   * val_trace does) and moves its keys from the teardown's release list
   * into the trace -- the two must agree or the keys are freed twice. */
  ScrTraceFn key_trace;
  /* SCR_MAP_KEY_UNION only: one class byte per union arm (see scr_map.c). */
  const ScrStr *key_classes;
  /* SCR_MAP_KEY_DYN only: the hash and equality of a stored/probe key, the
   * dyn layer's own (scr_json.c installs them). The typed map core calls
   * through these and names no dyn symbol. */
  uint64_t (*key_hash)(void *key);
  bool (*key_eq)(void *a, void *b);
  size_t nentries; /* dense entries used, tombstones included */
  size_t nlive;    /* live entries (Map.size) */
  size_t ecap;     /* entries capacity */
  ScrMapEntry *entries;
  /* Liveness, one byte per entry slot, allocated and grown with
   * `entries` and indexed by the same dense index. 0 = tombstone (key
   * and value already released). Split out of ScrMapEntry so that
   * struct is exactly 16 bytes; see the note there. */
  uint8_t *live;
  size_t nbuckets;  /* power of two; >= 2 * ecap so probes terminate */
  /* Entry indices, SCR_MAP_BUCKET_EMPTY = empty. uint32_t, not size_t:
   * this is the LARGEST allocation a big map owns (nbuckets is at least
   * twice ecap, so it outnumbers the entries two to one) and half of
   * every size_t slot was zero. The index it holds is bounded by
   * nentries, which scr_map_reserve_append caps below UINT32_MAX -- a
   * map that many entries deep needs tens of gigabytes of keys and
   * values before the index type is what stops it. */
  uint32_t *buckets;
#ifdef SCR_RC_AUDIT
  /* The overflow map of a view record whose snapshot was not taken (scr_dyn_view_lazy): every read of it is a
   * compiler defect, since a view's keys are answered by its object. */
  bool unfilled;
#endif
  size_t iter_depth; /* > 0: an iteration is active — no compaction */
  /* Idle-shrink worklist links (scr_map.c). NOT a registry of live
   * maps: a map is on this list only while it is a shrink candidate,
   * i.e. a delete or a clear left it sparse and the between-turns pass
   * has not visited it yet. Doubly linked so a free unlinks in O(1)
   * rather than scanning; no retain is taken, because retaining would
   * mark a garbage map live to the collector. */
  struct ScrMap *sh_prev;
  struct ScrMap *sh_next;
  uint8_t sh_queued;
  /* A symbol-keyed expando property was stored on this map or set (`m[sym] = v`): its table lives in a side table keyed by
   * this map's identity (scr_symbol.c), so the flag costs no size (it fills the padding) and a map that never carried one
   * pays one byte test at teardown. */
  uint8_t has_symx;
  /* No entry below this index is live (scr_map_iter_first). Fills padding; compaction and a full reset zero it. */
  uint32_t head;
} ScrMap;

/* retain/release/trace are NULL for scalar value kinds; retain/release are
 * required for SCR_MAP_VAL_REF; trace is non-NULL iff the value type is
 * cycle-capable (the map then allocates with the collector header). */
ScrMap *scr_map_new(ScrMapKeyKind key_kind, ScrMapValKind val_kind,
                     void *(*val_retain)(void *), void (*val_release)(void *),
                     ScrTraceFn val_trace); /* returns +1 */
ScrMap *scr_map_retain(ScrMap *m);
void scr_map_release(ScrMap *m); /* NULL-tolerant */
#ifdef SCR_SYMTAB
/* Installed by scr_symbol.c: drop (release=true: the refcount path; false: the collector's, whose trace already accounted the
 * values) and trace the symbol table a map's has_symx flag says it carries. */
extern void (*scr_map_symx_drop)(ScrMap *m, bool release);
extern void (*scr_map_symx_trace)(ScrMap *m, ScrTraceVisit visit, void *ctx);
/* The symbol table of a map that carries one (has_symx), else NULL; borrowed. */
const struct ScrDynSymTab *scr_map_symx_table(const ScrMap *m);
extern const struct ScrDynSymTab *(*scr_map_symx_table_hook)(const ScrMap *m);
#endif
void *scr_map_retain_v(void *m);
void scr_map_release_v(void *m);
void scr_map_trace_v(void *m, ScrTraceVisit visit, void *ctx);

double scr_map_size(const ScrMap *m); /* live entries (Map.size) */

/* Give sparse maps' tables back, at the event loop's BETWEEN-TURNS point.
 * scr_map_compact densifies in place and never lowers ecap; this lowers it
 * and reallocs entries/live/buckets down. Called from scr_collect_cycles_idle
 * BEFORE its pace gate -- it is not a collection and must not be paced by the
 * cycle-root count. Skips any map with an iteration in flight: compaction
 * renumbers entry indices, and an async iteration holds iter_depth across
 * exactly this point. */
void scr_map_idle_shrink(void);

/* The collector calls the shrink through THIS, not by name: scr_cycle.c is
 * linked by unit TUs that do not link scr_map.c, and a hard edge from the
 * collector to the map is an undefined symbol in those builds. scr_map.c
 * installs it when the first map becomes a shrink candidate. */
extern void (*scr_cyc_idle_hook)(void);
extern void (*scr_cyc_idle_trim_hook)(void);
/* Run by the loop just before the last heap trim of a quiet period: free lists give back what a burst left on them. True when they did. */
extern bool (*scr_idle_drain_hook)(void);
void scr_map_clear(ScrMap *m);

bool scr_map_has_f64(const ScrMap *m, double key);
bool scr_map_has_str(const ScrMap *m, const ScrStr *key);
/* The word-at-a-time bucket hash of a byte string (scr_map.c); the dyn Map/Set keys use it too. */
uint64_t scr_map_hash_bytes(const unsigned char *bytes, size_t n);
bool scr_map_has_ref(const ScrMap *m, const void *key);
bool scr_map_delete_f64(ScrMap *m, double key);
bool scr_map_delete_str(ScrMap *m, const ScrStr *key);
bool scr_map_delete_ref(ScrMap *m, const void *key);

/* set: key borrowed (string keys are retained when stored), value moves in
 * for _ref (replacing releases the old value; the stored key is kept, like
 * JS — only the value changes on overwrite). */
void scr_map_set_f64_f64(ScrMap *m, double key, double v);
void scr_map_set_f64_bool(ScrMap *m, double key, bool v);
void scr_map_set_f64_ref(ScrMap *m, double key, void *v);
void scr_map_set_str_f64(ScrMap *m, ScrStr *key, double v);
void scr_map_set_str_bool(ScrMap *m, ScrStr *key, bool v);
void scr_map_set_str_ref(ScrMap *m, ScrStr *key, void *v);
void scr_map_set_ref_f64(ScrMap *m, void *key, double v); /* REF-key sets */
void scr_map_set_ref_bool(ScrMap *m, void *key, bool v);
void scr_map_set_ref_ref(ScrMap *m, void *key, void *v);
bool scr_map_get_ref_f64(const ScrMap *m, const void *key, double *out);
bool scr_map_get_ref_bool(const ScrMap *m, const void *key, bool *out);
void *scr_map_get_ref_ref(const ScrMap *m, const void *key);
/* A Map whose KEYS are refcounted pointers compared by identity — JS object
 * keys. scr_set_new_ref's twin, with a real value side. */
ScrMap *scr_map_new_ref(ScrMapValKind val_kind, void *(*key_retain)(void *),
                        void (*key_release)(void *), void *(*val_retain)(void *),
                        void (*val_release)(void *), ScrTraceFn val_trace);

/* A Map whose KEYS are UNION boxes: scr_set_new_union's twin with a value
 * side. `classes` is the per-arm class string the compiler interns. */
ScrMap *scr_map_new_union(ScrMapValKind val_kind, void *(*key_retain)(void *),
                          void (*key_release)(void *), void *(*val_retain)(void *),
                          void (*val_release)(void *), ScrTraceFn val_trace,
                          const ScrStr *classes);

/* get: scalar variants fill *out and return the found flag; ref variants
 * return +1 or NULL (values are never NULL, so NULL means "absent"). The
 * compiler wraps the result into the `V | undefined` union type-directedly
 * (the runtime knows no tags). */
bool scr_map_get_f64_f64(const ScrMap *m, double key, double *out);
bool scr_map_get_f64_bool(const ScrMap *m, double key, bool *out);
void *scr_map_get_f64_ref(const ScrMap *m, double key);
bool scr_map_get_str_f64(const ScrMap *m, const ScrStr *key, double *out);
bool scr_map_get_str_bool(const ScrMap *m, const ScrStr *key, bool *out);
void *scr_map_get_str_ref(const ScrMap *m, const ScrStr *key);

/* Iteration primitives behind the compiler's forEach desugar: an index loop
 * over the dense entries array, re-reading iter_count every pass (appends
 * during iteration are visited) and skipping tombstones via iter_live.
 * iter_key/iter_val on an out-of-range or dead index abort (the desugar
 * guards with iter_live first — reaching one is a compiler bug). */
double scr_map_iter_count(const ScrMap *m); /* entries incl. tombstones */
/* Where a walk starts: the first live entry, or the count. Remembered, so a map evicted from its front is not rescanned. */
double scr_map_iter_first(ScrMap *m);
bool scr_map_iter_live(const ScrMap *m, double i);
double scr_map_iter_key_f64(const ScrMap *m, double i);
ScrStr *scr_map_iter_key_str(const ScrMap *m, double i); /* +1 */
void *scr_map_iter_key_ref(const ScrMap *m, double i);     /* +1 */
double scr_map_iter_val_f64(const ScrMap *m, double i);
bool scr_map_iter_val_bool(const ScrMap *m, double i);
void *scr_map_iter_val_ref(const ScrMap *m, double i); /* +1 */
/* SLOT-LEVEL access, for a caller that holds the key and value as the raw
 * 8-byte slots the map stores (the type-erased dyn-side dispatch). An f64 key
 * arrives as its double's bits and is normalized here (-0 is +0, one NaN); a
 * string or ref key is the borrowed pointer (a NEW entry retains it); a
 * value slot is the double's bits, 0/1, or the pointer that MOVES into the
 * map on set. get answers a BORROWED value slot. */
bool scr_map_has_slot(const ScrMap *m, uint64_t key);
bool scr_map_delete_slot(ScrMap *m, uint64_t key);
bool scr_map_get_slot(const ScrMap *m, uint64_t key, uint64_t *val);
void scr_map_set_slot(ScrMap *m, uint64_t key, uint64_t val);
uint64_t scr_map_iter_key_slot(const ScrMap *m, double i); /* borrowed */
uint64_t scr_map_iter_val_slot(const ScrMap *m, double i); /* borrowed */
void scr_map_iter_enter(ScrMap *m);
void scr_map_iter_exit(ScrMap *m);

/* Seeded Set construction (`new Set(values)`): add() every element of one
 * borrowed T[] in order — duplicates keep their first insertion position
 * (SameValueZero, exactly JS). `set` is a set-shaped map (f64 value kind,
 * stored values 0); the array's element kind matches the set's key kind. */
void scr_set_add_all(ScrMap *set, ScrArr *values);

/* `[...set]` (scr_lib.c): the live entries drained into a fresh +1 elem[]
 * in insertion order. Borrows the set; string elements retained in. */
ScrArr *scr_set_to_arr_f64(const ScrMap *s);
ScrArr *scr_set_to_arr_str(const ScrMap *s);
ScrArr *scr_set_to_arr_ref(const ScrMap *s);

/* REF-element Set construction: a set-shaped map whose keys are refcounted
 * pointers under identity hashing (see SCR_MAP_KEY_REF above). The element
 * type's `_v` adapters arrive once, the scr_arr_new_ref technique. */
ScrMap *scr_set_new_ref(void *(*elem_retain)(void *), void (*elem_release)(void *));
/* The CYCLE-CAPABLE twin: elements that carry a collector header (arrays,
 * records, closures, promises) can hold the set right back, so the set
 * has to be headered too and its trace has to visit the elements. */
ScrMap *scr_set_new_ref_traced(void *(*elem_retain)(void *), void (*elem_release)(void *),
                               ScrTraceFn elem_trace);
/* A Set whose element is a UNION (SCR_MAP_KEY_UNION): the boxes are
 * compared by the value they carry. `classes` is the per-arm class string
 * the compiler interns (see scr_map.c); elem_trace is NULL unless an
 * element can point back at the set. */
ScrMap *scr_set_new_union(void *(*elem_retain)(void *), void (*elem_release)(void *),
                          ScrTraceFn elem_trace, const ScrStr *classes);

/* The live STRING keys of a map in JS OWN-KEY ORDER (Object.keys/values/
 * entries over an index-signature record's overflow): canonical array
 * indices first in ascending numeric order, then the rest in insertion
 * order. Fresh ScrStr* array (+1); the map is borrowed. */
ScrArr *scr_map_keys_js_order(const ScrMap *m);
/* The same walk INCLUDING symbol-spelled keys (`__@name@id`): the record-to-dyn converter alone asks, to carry them as hidden members. */
ScrArr *scr_map_keys_js_order_all(const ScrMap *m);
/* True when the overflow store of a record carries the order markers of a reshape: its keys are then listed by the
 * record-to-dyn conversion, which replays them. */
bool scr_map_has_order_marks(const ScrMap *m);
/* An object spread into a record's overflow store (scr_map.c, scr_json.c). */
void scr_map_spread_str(ScrMap *dst, const ScrMap *src, const char *skip, void *mark);
void scr_dyn_ovf_mark(ScrMap *dst, ScrStr *marker);
void scr_dyn_ovf_spread(ScrMap *dst, const ScrMap *src, const char *skip);

/* The same enumeration as SLOT INDICES (f64) rather than keys: each index
 * addresses one LIVE entry through the scr_map_iter_* accessors, so a
 * caller reads the key and the value out of the SAME entry and never looks
 * a key back up. That is what makes a generated record walker's read
 * non-failing by construction instead of unreachable by argument. Fresh
 * f64 array (+1); the map is borrowed. */
ScrArr *scr_map_slots_js_order(const ScrMap *m);

#ifdef SCR_RC_AUDIT
long scr_map_live_count(void);
#endif

/* ── closures ───────────────────────────────────────────────────────
 * A closure is a function pointer plus the boxes of its captured bindings.
 * A box is one shared, refcounted variable cell: every function that
 * captures a binding (and the function that declared it) reads and writes
 * the same box, which is what makes mutation through a closure visible
 * everywhere (JS shared-binding semantics).
 *
 * The compiler emits the callee's C signature as (ScrClosure *env, params…);
 * the callee borrows env->caps[] (the closure owns them). rc == SIZE_MAX
 * marks an immortal closure (the compiler interns one per top-level
 * function referenced as a value, so `f === f` is true like in JS).
 *
 * Ownership: box _get_ref returns +1; _set_ref releases the old value and
 * takes ownership of the new one; releasing a box releases its contents;
 * releasing a closure releases its boxes.
 */

typedef enum {
  SCR_BOX_F64,
  SCR_BOX_BOOL,
  SCR_BOX_STR,
  SCR_BOX_ARR,
  SCR_BOX_FUNC,
  SCR_BOX_OBJ, /* class instance: retain/release via the fn ptrs below */
} ScrBoxKind;

/* The per-TYPE entry points of a SCR_BOX_OBJ payload or a ref-armed union, shared by every instance. A box or union used to carry
 * them as three 8-byte pointers each (24 of its 48 bytes) although they are facts of the payload type. They now live in one
 * constant ScrArmVt per distinct (retain, release) pair, emitted by the compiler (a static const at each call site in C, a
 * deduplicated global in the LLVM lane), and the instance holds a 32-bit offset to it from the cycle anchor:
 *
 *   vt = (int32 offset of the descriptor from scr_cyc_base()) | has_trace      (bit 0; descriptors are 8-aligned)
 *   vt == 0: no payload entry points (a scalar arm, an immortal unit arm, or a non-OBJ box)
 *
 * has_trace is "the payload type carries a cycle header" (the old `trace != NULL`); the trace FUNCTION itself was only ever
 * tested for non-NULL, never called, so one bit is all of it. */
typedef struct ScrArmVt {
  void *(*retain)(void *);
  void (*release)(void *);
} ScrArmVt;

static inline uint32_t scr_armvt_enc(const ScrArmVt *vt, bool trace) {
  return (uint32_t)(int32_t)((const char *)vt - scr_cyc_base()) | (trace ? 1u : 0u);
}
static inline const ScrArmVt *scr_armvt_dec(uint32_t e) {
  return (const ScrArmVt *)(const void *)(scr_cyc_base() + (int32_t)(e & ~1u));
}

typedef struct ScrBox {
  size_t rc;
  ScrBoxKind kind;
  /* SCR_BOX_OBJ only (0 for every other kind): the payload's ScrArmVt, encoded as above. Class instances are per-class C structs
   * the runtime knows nothing about, so the compiler supplies their RC entry points. Bit 0 is non-zero exactly when the payload
   * type carries a cycle header (the box's own trace then visits the payload; clear means the payload is acyclic and the box
   * releases it itself at teardown). */
  uint32_t vt;
  uint64_t slot; /* double/bool/pointer via memcpy and casts */
} ScrBox;

ScrBox *scr_box_new(ScrBoxKind kind); /* returns +1, slot zeroed */
const ScrArmVt *scr_armvt_rt_intern(void *(*retain)(void *), void (*release)(void *));
ScrBox *scr_box_new_obj(void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace); /* the function; emitted C calls the macro below */
ScrBox *scr_box_new_objd(const ScrArmVt *vt, bool trace);
/* The general form, for a caller whose entry points are not link-time constants (the descriptor is interned in a small static
 * table, so it is slower than the macro below). */
ScrBox *scr_box_new_obj_rt(void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);
/* The emitted form: one constant descriptor per call site, the trace flag folded at compile time. `retain` and `release` must
 * be address constants (a function name or &function). */
#define scr_box_new_obj(retain, release, trace)                                                    \
  ({                                                                                               \
    static const ScrArmVt scr_vt_ = {(retain), (release)};                                         \
    scr_box_new_objd(&scr_vt_, (void *)(trace) != NULL);                                           \
  })

/* The box of a checked-dynamic value. A dyn node is a collector node, so its holder must visit it: a box created
 * without the trace keeps every cycle through it alive for ever. The only constructor the runtime uses for one. */
#define scr_box_new_dyn() scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v)

static inline ScrBox *scr_box_retain(ScrBox *b) {
  if (b->rc != SIZE_MAX) {
    b->rc++;
    scr_cyc_mark_live(b);
  }
  return b;
}

void scr_box_release(ScrBox *b); /* releases ref contents by kind; NULL-tolerant */

double scr_box_get_f64(ScrBox *b);
bool scr_box_get_bool(ScrBox *b);
void *scr_box_get_ref(ScrBox *b); /* returns +1 */
void scr_box_set_f64(ScrBox *b, double v);
void scr_box_set_bool(ScrBox *b, bool v);
void scr_box_set_ref(ScrBox *b, void *v); /* releases old, owns new */
ScrStr *scr_box_str_unshare(ScrBox *b, ScrStr *acc); /* captured `s += x`: give up the box's own ref when it still holds acc */

/* The RARE members of a closure, behind ONE word (see ScrClosure::meta). Nearly every closure has neither an own-property table nor a
 * minted prototype, so they used to cost two words on each (16 of its 40 bytes before the captures). Allocated on first need by
 * scr_closure_ext, freed with the closure. The accessors below are the only way to reach them. */
typedef struct ScrClosureExt {
  size_t ncaps; /* the capture count when it does not fit the closure's own byte (>= 255); otherwise unused */
  /* The function's OWN-PROPERTY table: a box whose payload is an OBJ
   * ScrDyn (owned; lazily allocated by Object.defineProperties —
   * test/common copying name/length onto the mustCall wrapper), NULL
   * until first defined. It lives on the CLOSURE, not the dyn box:
   * boxing the same function value twice (the declaration's box, the
   * return's box) yields distinct boxes sharing one closure, and JS has
   * ONE function object — property writes must be visible through every
   * box. A ScrBox so this unit stays dyn-free (the payload's release
   * rides the box, like every capture). TRACED by the cycle collector
   * — scr_closure_trace visits it, because the commonest ring in real
   * JavaScript runs through it (`Foo.create = () => new Foo()`). The
   * sentence that stood here until the RC-audit lane was read — "untraced
   * by the cycle collector (like the dyn→closure edge): a cycle through
   * it is merely never collected" — had drifted from the code on BOTH
   * halves: scr_dyn_trace visits a FUNC node's closure too. */
  ScrBox *props;
  /* The IMPLICIT prototype object this function value minted, OWNED (+1)
   * and opaque here (an OBJ ScrDyn — this unit stays dyn-free). NULL until
   * scr_dyn_fn_prototype mints one.
   *
   * It is the closure's OWN edge rather than a second reference through
   * `props` because the props table's `prototype` member can be REPLACED
   * (`F.prototype = Object.create(P)`) while instances built before the
   * replacement still inherit from the minted object — and that object is
   * the key the `constructor` registry is indexed by, so it must stay
   * addressable and un-recycled for exactly as long as this closure can
   * still be named. Dropped by scr_closure_ctor_unlink at teardown, which
   * is what keeps the registry's borrowed closure pointer from dangling.
   *
   * TRACED, since the RC-audit lane was read. The prototype is reachable
   * TWICE — from the props table's `prototype` member, which is traced,
   * and from here — so while this edge was untraced it left one
   * un-decremented +1 on the prototype through every trial deletion,
   * scan() read that as "externally referenced" and re-blackened the whole
   * subgraph, and every ring through a function's OWN prototype object
   * survived collection. `N.prototype.constructor = N` is that ring.
   * The teardown complement moves with the edge: the COLLECTOR's path
   * erases the registry entry WITHOUT releasing the prototype. */
  void *implicit_proto;
} ScrClosureExt;

/* ScrClosure is FOUR words before the captures, and its first two words are the first two words of a ScrDyn: a closure IS a dyn FUNC value.
 * Boxing a function (scr_dyn_new_func*) used to allocate a 48-byte SCR_DYN_FUNC node that pointed at the closure and at an interned
 * ScrFnDesc; now it hands back the closure itself, tagged `isdyn`, with the descriptor cached in `w`. One object, one refcount, one
 * cycle header. A box whose descriptor differs from the one the closure already carries (the same function boxed at another static type) is
 * still a stand-alone node pointing at the closure, so every reader asks scr_dyn_fn_clo / scr_dyn_fn_desc, never the node's fields.
 *   rc     the refcount (SIZE_MAX = immortal, an interned top-level function value); ScrDyn::rc
 *   kind   SCR_DYN_FUNC, always;                                                  ScrDyn::kind    (offset 8)
 *   isdyn  1: this object is a dyn FUNC value;                                    ScrDyn::buffer  (offset 12; false on a node)
 *   ncaps8 the capture count, or 255 = it is in the ext;                          ScrDyn::null_proto (offset 13, an OBJ/ARR flag)
 *   pad    0 -- the ScrDyn::static_copy / module_ns bytes, which the weak-key checks read on any kind
 *   fn     the entry
 *   w      the cached ScrFnDesc * (0 until the first boxing), with bit 0 set once the rare members exist (the ext itself is found in a side
 *          table keyed by the closure, scr_closure_ext_lookup: almost no closure ever has one). Interned descriptors are 8-aligned, so bit 0
 *          is free. A stand-alone FUNC node keeps its descriptor at the same offset, so the descriptor read needs no representation test.
 * With the 16-byte cycle header that is a 48-byte object where a 40-byte closure plus a 48-byte FUNC node stood. The LLVM lane declares the
 * same four-word type (backend/closure-layout.ts) and indexes the captures as element 1 past the struct. */
typedef struct ScrClosure {
  size_t rc;
  uint32_t kind;
  uint8_t isdyn;
  uint8_t ncaps8;
  uint8_t pad[2];
  void *fn;
  uintptr_t w;
  ScrBox *caps[];
} ScrClosure;

/* The initial w of a closure with no descriptor and no ext: what every emitted or runtime-static (immortal) closure literal starts as. */
#define SCR_CLO_W_STATIC ((uintptr_t)0)
/* An immortal function-value closure literal, as the runtime's own static ones are written. SCR_CLO_KIND_FUNC is the dyn kind code of a function. */
#define SCR_CLO_KIND_FUNC 8u /* SCR_DYN_FUNC; the assert after the enum pins it (the enum cannot be named here) */
#define SCR_CLO_STATIC(f) {SIZE_MAX, SCR_CLO_KIND_FUNC, 1, 0, {0, 0}, (void *)(f), SCR_CLO_W_STATIC}

_Static_assert(sizeof(ScrClosure) == 32 && offsetof(ScrClosure, kind) == 8 && offsetof(ScrClosure, isdyn) == 12 && offsetof(ScrClosure, ncaps8) == 13 &&
                   offsetof(ScrClosure, fn) == 16 && offsetof(ScrClosure, w) == 24 && offsetof(ScrClosure, caps) == 32,
               "ScrClosure layout: backend/closure-layout.ts and the LLVM %ScrClosure type mirror it");

ScrClosureExt *scr_closure_ext_lookup(const ScrClosure *c);
static inline ScrClosureExt *scr_closure_ext_of(const ScrClosure *c) { return (c->w & 1u) ? scr_closure_ext_lookup(c) : NULL; }
/* w bit 1: this closure is a dyn-boundary ADAPTER (scr_dyn_fn_share_props) whose own-property table IS the table of the closure it
 * wraps, found in caps[0] (a FUNC box holding the wrapped closure). Nothing is allocated for the sharing at the adapter: the table is
 * looked up (and, on the first write, created) on the root, so a function value that is never given a property never pays for one.
 * Interned descriptors are 8-aligned, so bits 0 and 1 of w are free. */
#define SCR_CLO_W_ALIAS 2u
ScrClosure *scr_closure_alias_origin(const ScrClosure *c);
/* The walk to the root and the alias read are out of line: a loop inlined into every property reader cost ~10 Ir per read on closures that
 * are no alias. */
ScrClosure *scr_closure_alias_root(const ScrClosure *c);
ScrBox *scr_closure_alias_props(const ScrClosure *c);
static inline size_t scr_closure_ncaps(const ScrClosure *c) { return c->ncaps8 != 255 ? (size_t)c->ncaps8 : scr_closure_ext_of(c)->ncaps; }
static inline ScrBox *scr_closure_props(const ScrClosure *c) {
  if ((c->w & (SCR_CLO_W_ALIAS | 1u)) == 0) return NULL; /* neither an ext nor an alias: one test, as before the alias existed */
  if (__builtin_expect((c->w & SCR_CLO_W_ALIAS) != 0, 0)) return scr_closure_alias_props(c);
  const ScrClosureExt *x = scr_closure_ext_lookup(c); /* bit 0 is the only one left set */
  return x ? x->props : NULL;
}
static inline void *scr_closure_proto(const ScrClosure *c) { const ScrClosureExt *x = scr_closure_ext_of(c); return x ? x->implicit_proto : NULL; }
/* The descriptor this closure's embedded dyn identity carries (NULL until the first boxing), and its setter. */
static inline const void *scr_closure_desc(const ScrClosure *c) { return (const void *)(c->w & ~(uintptr_t)3); }
/* The ext of `c`, made on first need. Aborts on exhaustion like every runtime allocation. */
ScrClosureExt *scr_closure_ext(ScrClosure *c);
static inline void scr_closure_set_desc(ScrClosure *c, const void *d) { c->w = (uintptr_t)d | (c->w & 3u); }
static inline void scr_closure_set_props(ScrClosure *c, ScrBox *b) {
  if (__builtin_expect((c->w & SCR_CLO_W_ALIAS) != 0, 0)) c = scr_closure_alias_root(c);
  scr_closure_ext(c)->props = b;
}
static inline void scr_closure_set_proto(ScrClosure *c, void *p) { scr_closure_ext(c)->implicit_proto = p; }


/* Installed by the dyn unit the first time it mints an implicit prototype
 * (scr_dyn_fn_prototype), NULL in a program that never does. Called from
 * BOTH closure teardown paths — the refcount one and the cycle
 * collector's — before `props` is released, and only when
 * `implicit_proto` is non-NULL, so a closure that never had one pays a
 * single pointer test. It always erases the closure's `constructor`
 * registry entry; it releases the prototype object only when `release`
 * is true.
 *
 * `release` is false on exactly one path: the CYCLE COLLECTOR's free_fn,
 * which must not release a TRACED child — markGray already accounted
 * that edge, so the release belongs to the collector. (MEASURED, because
 * the obvious claim is stronger than the evidence: a control build that
 * releases anyway is clean under ASan+LSan on gcc 15.2.1 and exits 0. It
 * is benign for an ugly reason — the prototype's rc is already 0 there,
 * so `--rc` wraps to SIZE_MAX, which is this tree's IMMORTAL sentinel, and
 * the release returns without freeing while the white-set loop frees the
 * node anyway. Landing on that sentinel by unsigned underflow is not a
 * contract.) The ERASE still runs there, and is
 * still correct: it compares the key by ADDRESS and never dereferences
 * it, so it does not care whether the collector already freed the
 * prototype earlier in the same white-set teardown loop.
 *
 * A function pointer rather than a direct call because this unit is
 * deliberately dyn-free (the ScrBox `props` story above), the same shape
 * the island ops use to keep the always-linked core off the gated unit. */
extern void (*scr_closure_ctor_unlink)(ScrClosure *c, bool release);

/* Exit teardown for an INTERNED (immortal, rc == SIZE_MAX) function-value
 * closure: an emitted static literal that neither release path can reach,
 * so its two lazily-created owned edges — the own-property table and the
 * minted implicit prototype — are dropped here or the RC audit sees them
 * live at exit. Idempotent and NULL-tolerant; the emitters call exactly
 * this, so an edge added to ScrClosure later needs no backend edit. */
void scr_closure_static_teardown(ScrClosure *c);

ScrClosure *scr_closure_new(void *fn, size_t ncaps); /* +1; caller fills caps with +1 box refs */
#ifdef SCR_CALLREUSE
#define SCR_CR_BORN 64u
extern uint64_t scr_cr_births; /* closures made so far, and the latest of them (scr_callreuse.c) */
extern const ScrClosure *scr_cr_born[SCR_CR_BORN];
#endif

/* A capture slot normally holds a counted ScrBox. A RUNTIME-made closure whose capture is one promise may hold the promise itself instead,
 * with bit 0 of the slot set (every promise is at least 8-byte aligned): the closure owns that +1 and drops it through the hook. Only the
 * closure teardown and trace read slots generically, and both honour the tag; code that reads a slot as a box must know the closure is its
 * own. The hook is installed by the first constructor that stores one, so a program that makes none links nothing of the promise unit
 * into the closure core. */
#define SCR_CAP_RAW(p) ((ScrBox *)((uintptr_t)(p) | (uintptr_t)1))
static inline bool scr_cap_is_raw(const ScrBox *b) { return ((uintptr_t)b & (uintptr_t)1) != 0; }
static inline void *scr_cap_raw_ptr(const ScrBox *b) { return (void *)((uintptr_t)b & (uintptr_t)0x0000FFFFFFFFFFF8ull); }
extern void (*scr_cap_raw_release)(void *p);

/* A COMPILED closure may hold a captured local BY VALUE (the compiler's capture-by-value pass: a local written once, by its declaration, needs
 * no shared cell). The slot then carries a counted pointer to the value itself, tagged in its low three bits (every pointer stored is at least
 * 8-byte aligned): 001 a promise (above), 011 a dyn value, 101 a closure. Teardown drops the counted reference by tag, and the cycle collector
 * visits the pointer like any child. A dyn value is released through a hook the dyn unit installs when the first one is stored, for the reason
 * the promise is: this unit stays free of the dyn core. */
#define SCR_CAP_TAG_DYN ((uintptr_t)3)
#define SCR_CAP_TAG_CLO ((uintptr_t)5)
#define SCR_CAP_TAG_OBJ ((uintptr_t)7)
/* 111: a counted pointer to a per-class payload (a class instance). Bits 48..: (index into the runtime arm-descriptor table << 1) | has-trace, so the
 * slot needs no second word to say how to release it, and the collector visits the pointer only when has-trace is set (an acyclic payload has no
 * cycle header to visit). The 48-bit pointer is what every 64-bit user address space of the supported targets fits. */
static inline bool scr_cap_obj_traced(const ScrBox *b) { return (((uintptr_t)b >> 48) & 1u) != 0; }
static inline unsigned scr_cap_tag(const ScrBox *b) { return (unsigned)((uintptr_t)b & (uintptr_t)7); }
extern void (*scr_cap_dyn_release)(void *p);

static inline ScrClosure *scr_closure_retain(ScrClosure *c) {
  if (c->rc != SIZE_MAX) {
    c->rc++;
    scr_cyc_mark_live(c);
  }
  return c;
}

/* A runtime cache that hands out a closure WITHOUT owning it (the class value of an evaluated class, scr_dyn_class.c). Closures whose
 * entry is scr_closure_weak_fn report to the hook: `dying` when the count reached zero or the collector frees it (the cache forgets it
 * before anything else runs), and otherwise when the closure gets its first rare member -- state that belongs to the function object
 * itself, so the cache must start owning it. In a program with no such cache the entry is an address no closure holds. */
extern const void *scr_closure_weak_fn;
extern void (*scr_closure_weak_hook)(ScrClosure *c, bool dying);
void scr_closure_release(ScrClosure *c); /* releases the boxes; NULL-tolerant */
bool scr_closure_may_cycle_x(const ScrClosure *c); /* the predicate that admits a closure to the cycle-root buffer */
void scr_closure_free_dead(ScrClosure *c); /* the teardown once the count reached zero (scr_dyn_release reaches it too) */

/* The slot of a by-value capture of a closure (SCR_CAP_TAG_CLO): retains (NULL-tolerant) and tags. Out of line, so both emitters call the same symbol. */
ScrBox *scr_cap_from_closure(ScrClosure *c);
/* The slot of a by-value capture of a class instance (SCR_CAP_TAG_OBJ): `p` is already retained for the closure. `retain`/`release` are the type's
 * void*-thunks (the pair a SCR_BOX_OBJ box would carry), `traced` whether the type carries a cycle header. */
ScrBox *scr_cap_from_obj(void *p, void *(*retain)(void *), void (*release)(void *), bool traced);

/* ── unions ─────────────────────────────────────────────────────────
 * A union value (`A | B`) is an IMMUTABLE tagged box: a refcounted header,
 * the arm's tag (its index in the compiler's canonical arm order), and one
 * 8-byte payload slot (double/bool/pointer via memcpy, like ScrBox and
 * ScrArr slots). Reassigning a union-typed variable constructs a NEW box —
 * immutability keeps the RC story trivial.
 *
 * Scalar arms (f64/bool) live in the slot with NULL RC entry points. Ref
 * arms OWN their payload (+1 moves in at construction) and carry the arm's
 * retain/release as function pointers, exactly like SCR_BOX_OBJ: the
 * runtime cannot know per-class/per-record struct layouts, so the compiler
 * supplies its emitted `_v` adapters (and the runtime provides `_v`
 * adapters for its own refcounted kinds below).
 *
 * Ownership: _new_ref takes ownership of the payload; scr_union_peek
 * BORROWS the payload pointer (the compiler retains through the arm's
 * concrete helper when it needs +1); releasing the union releases the
 * payload through the stored fn ptr.
 */

typedef struct ScrUnion {
  size_t rc; /* SIZE_MAX = immortal (unused for unions; kept per convention) */
  uint32_t tag;
  /* Ref arms: the payload's ScrArmVt (release entry point), encoded as scr_armvt_enc, bit 0 = the arm type carries a cycle header
   * (like ScrBox: the union's trace then visits the payload). 0 for a SCALAR arm (f64, bool) and for the emitted immortal unit
   * instances: nothing to release, nothing to trace. The retain entry point is never used through a union box (it is retained as
   * a box), so only `release` is read from the descriptor. */
  uint32_t vt;
  uint64_t slot; /* double/bool/pointer via memcpy and casts */
} ScrUnion;

ScrUnion *scr_union_new_f64(uint32_t tag, double v);  /* returns +1 */
ScrUnion *scr_union_new_bool(uint32_t tag, bool v);   /* returns +1 */
/* Takes ownership of v (+1 moves in); retain/release must be non-NULL;
 * trace is non-NULL iff the arm type carries a cycle header. */
ScrUnion *scr_union_new_ref(uint32_t tag, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace); /* the function; emitted C calls the macro below */
ScrUnion *scr_union_new_refd(uint32_t tag, void *v, const ScrArmVt *vt, bool trace);
/* General form for callers whose entry points are not link-time constants. */
ScrUnion *scr_union_new_ref_rt(uint32_t tag, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);
ScrUnion *scr_union_new_str(uint32_t tag, ScrStr *s); /* a string arm; the empty string is a shared box */
/* The emitted form: one constant descriptor per call site, the trace flag folded at compile time (see scr_box_new_obj). A call whose release
 * entry is the string arm's goes to scr_union_new_str instead; in emitted code that test compares two address constants, so it folds away. */
#define scr_union_new_ref(tag, v, retain, release, trace)                                          \
  ((release) == &scr_str_release_v                                                                 \
       ? scr_union_new_str((tag), (ScrStr *)(v))                                                   \
       : ({                                                                                        \
           static const ScrArmVt scr_vt_ = {(retain), (release)};                                  \
           scr_union_new_refd((tag), (v), &scr_vt_, (void *)(trace) != NULL);                      \
         }))

static inline ScrUnion *scr_union_retain(ScrUnion *u) {
  if (u->rc != SIZE_MAX) {
    u->rc++;
    scr_cyc_mark_live(u);
  }
  return u;
}

void scr_union_release(ScrUnion *u); /* releases a ref payload; NULL-tolerant */

double scr_union_get_f64(ScrUnion *u);
bool scr_union_get_bool(ScrUnion *u);

/* BORROWED payload pointer of a ref arm (no ownership change). */
static inline void *scr_union_peek(const ScrUnion *u) {
  void *p;
  memcpy(&p, &u->slot, sizeof p);
  return p;
}

/* void*-signature RC adapters for the runtime's own refcounted kinds —
 * stored in ScrUnion (ref arms) and ScrBox (SCR_BOX_OBJ-style union boxes)
 * alongside the compiler's emitted per-class/per-record `_v` adapters. */
void *scr_str_retain_v(void *s);
void scr_str_release_v(void *s);
void *scr_arr_retain_v(void *a);
void scr_arr_release_v(void *a);
void *scr_closure_retain_v(void *c);
void scr_closure_release_v(void *c);
void *scr_union_retain_v(void *u);
void scr_union_release_v(void *u);

/* Trace entry points for the runtime's cycle-headered kinds — passed
 * wherever a container stores a payload's RC entry points (ScrBox obj
 * slots, union ref arms, promise payloads, the exception cell) and the
 * payload type is one of these. The compiler passes its emitted per-shape
 * trace for cycle-capable classes/records, and NULL for acyclic types. */
void scr_closure_trace_v(void *c, ScrTraceVisit visit, void *ctx);

/* ── node:events EventEmitter (scr_events_emitter.c, link-gated) ──────
 * The runtime-provided emitter base class — the ScrError precedent:
 * ScrEmitter lays out exactly like a compiler-emitted hierarchy class
 * (rc, vt, then the prefix fields), so `class My extends EventEmitter`
 * compiles as an ordinary derived class whose struct embeds this prefix
 * (`ScrEeReg *` then `const char *`, stamped by the emitted allocation),
 * and every vtable mechanism applies unchanged. The vtable of BARE
 * emitters lives here as a mutable global; the emitted main() stamps its
 * preorder interval (the scr_error_vts story). The emitter hierarchy is
 * UNCONDITIONALLY cycle-capable — the registry owns listener closures —
 * so bare instances always allocate collector-headered and emitted
 * subclasses are always in the traced set.
 *
 * Dispatch: listeners are invoked through compiler-emitted va_list
 * adapters; scr_emitter_emit's variadic tail carries the event's typed
 * argument tuple (frontend-unified per event name), every argument
 * BORROWED — each adapter retains the +1 its callee owns. emit and
 * emit_error may leave an exception pending (a listener threw; an
 * unhandled 'error' throws its payload). */
typedef struct ScrEeReg ScrEeReg; /* the listener registry (lazy) */
typedef void (*ScrEeInvoke)(ScrClosure *cb, va_list ap);
/* The argument count of the emit in flight: SCR_EE_ARGC_ALL unless a typed emit site stored its count in scr_ee_pending_argc just
 * before calling scr_emitter_emit. Invokers of listeners with dyn parameters read slot i only when i < scr_ee_cur_argc. */
#define SCR_EE_ARGC_ALL ((size_t)-1)
extern size_t scr_ee_pending_argc;
extern size_t scr_ee_cur_argc;

typedef struct ScrEmitter {
  size_t rc;
  const ScrVt *vt;
  ScrEeReg *reg;   /* NULL until the first listener/setMaxListeners */
  const char *cls; /* display name for the leak warning ("EventEmitter") */
} ScrEmitter;

extern ScrVt scr_emitter_vt; /* main() stamps pre/post */
extern double scr_emitter_default_max;

ScrEmitter *scr_emitter_new(void); /* +1, collector-headered */
/* A clone's emitter: the same listener table, its own copy of _eventsCount / _maxListeners (+1). Only under
 * SCR_EE_SHARED, which the compiler sets for a program that clones an emitter. */
ScrEmitter *scr_emitter_fork(ScrEmitter *src);
void scr_emitter_init(void *obj);  /* super() into the prefix (no-op today) */
ScrEmitter *scr_emitter_retain(ScrEmitter *em);
void scr_emitter_release(ScrEmitter *em); /* dispatches through em->vt */
void *scr_emitter_retain_v(void *em);
void scr_emitter_release_v(void *em);
void scr_emitter_trace(void *obj, ScrTraceVisit visit, void *ctx);

/* The emitted-subclass prefix helpers (the compiler's direct release /
 * trace / collector teardown call these for the embedded registry). */
void scr_emitter_reg_drop(ScrEeReg *reg);
void scr_emitter_reg_trace(ScrEeReg *reg, ScrTraceVisit visit, void *ctx);
void scr_emitter_reg_gcfree(ScrEeReg *reg);

/* on/once/prependListener/prependOnceListener: cb MOVES, name borrowed;
 * returns em +1 (the `return this` chaining value). 'newListener' fires
 * BEFORE the add; the leak warning prints at the crossing add. */
ScrEmitter *scr_emitter_on(ScrEmitter *em, ScrStr *name, ScrClosure *cb /*moves*/,
                            ScrEeInvoke inv, bool once, bool prepend);
/* The dyn-adapted registration family (JS-lane checked-dynamic
 * listeners). check_listener throws Node's ERR_INVALID_ARG_TYPE TypeError
 * (catchable, pending on return) when cb is not a function value; the
 * emitted registration helper calls it FIRST, so on_dyn/off_dyn take the
 * SCR_DYN_FUNC kind as given. on_dyn registers the compiler-built adapter
 * (what emit invokes — it boxes the tuple to dyn and calls the original
 * through the checked-dynamic machinery) and keeps the original (the dyn
 * box's underlying closure) as the entry's IDENTITY: off/removeListener
 * match it, listenerCount(name, fn) counts it, listeners() answers it.
 * cb is borrowed, adapter MOVES; both return em +1 (chaining). */
typedef struct ScrDyn ScrDyn; /* full definition below (C11 repeat) */
void scr_emitter_check_listener(const ScrDyn *cb);
ScrEmitter *scr_emitter_on_dyn(ScrEmitter *em, ScrStr *name, const ScrDyn *cb,
                                ScrClosure *adapter /*moves*/,
                                ScrEeInvoke inv, bool once, bool prepend);
ScrEmitter *scr_emitter_off_dyn(ScrEmitter *em, ScrStr *name, const ScrDyn *cb);
/* The adapter-mediated registration (the LLVM backend's listeners): the
 * ADAPTER closure is what emit invokes, the ORIGINAL closure is the
 * entry's identity (the on_dyn split, with a plain-closure identity).
 * Both MOVE in; returns em +1 (chaining). */
ScrEmitter *scr_emitter_on_via(ScrEmitter *em, ScrStr *name, ScrClosure *orig /*moves*/,
                                ScrClosure *adapter /*moves*/,
                                ScrEeInvoke inv, bool once, bool prepend);
/* Fixed-arity invoke shims for backends that cannot read a va_list
 * (LLVM textual IR is not va_arg-portable): shim k reads k POINTER-SIZE
 * slots off the emit tuple and calls cb->fn behind the fixed signature
 * `void (ScrClosure *, void * ×k)` — the fixed-signature adapter the
 * backend provides. Such backends pass every user tuple argument
 * pointer-classed at the emit site (f64 as its i64 bit pattern, bool
 * zero-extended); the runtime's own emits (data/error/pipe/meta) carry
 * pointers only, so the shims read every tuple either lane produces.
 * SCR_EE_FIXED_MAX is the registry's audited arity ceiling — backends
 * refuse listeners past it rather than guess. */
#define SCR_EE_FIXED_MAX 4
void scr_ee_inv_fixed0(ScrClosure *cb, va_list ap);
void scr_ee_inv_fixed1(ScrClosure *cb, va_list ap);
void scr_ee_inv_fixed2(ScrClosure *cb, va_list ap);
void scr_ee_inv_fixed3(ScrClosure *cb, va_list ap);
void scr_ee_inv_fixed4(ScrClosure *cb, va_list ap);
/* removeListener/off (LAST matching occurrence, Node's search order) and
 * removeAllListeners; both return em +1. 'removeListener' fires after
 * each removal when listened for. */
ScrEmitter *scr_emitter_off(ScrEmitter *em, ScrStr *name, ScrClosure *cb /*borrowed*/);
ScrEmitter *scr_emitter_remove_all(ScrEmitter *em, ScrStr *name, bool all);
/* emit: snapshot dispatch in listener order (once entries leave before
 * running); returns whether the event had listeners. The _error form is
 * emit('error', err): no listener ⇒ THROWS err (borrowed; +1 taken). */
bool scr_emitter_emit(ScrEmitter *em, ScrStr *name, ...);
bool scr_emitter_emit_error(ScrEmitter *em, ScrStr *name, ScrError *err);
/* emit.apply(this, arr): arr[0] is the event name (JS ToPropertyKey), arr[1..]
 * the listener arguments. Only for a receiver whose listeners of the event
 * are ALL checked-dynamic (the frontend fences the rest): each listener's
 * original dyn function is called with the full list. arr borrowed; true
 * when the event had listeners. */
bool scr_emitter_emit_dyn_array(ScrEmitter *em, ScrDyn *arr);
/* emit over a borrowed dyn vector (items[0] the event name); `self` (nullable) is `this` for each listener. */
bool scr_emitter_emit_dyn_list(ScrEmitter *em, ScrDyn *self, ScrDyn *const *items, size_t total);
void scr_dyn_ee_install(void);
/* The unhandled-'error' text hook (Node's ERR_UNHANDLED_ERROR for a non-Error payload); the emitted main
 * points it at scr_insp_unhandled_nonerr in a module whose emitters can be reached through a dyn value. */
typedef ScrError *(*ScrNonerrUnhandledFn)(const ScrDyn *payload);
extern ScrNonerrUnhandledFn scr_nonerr_unhandled_fn;
ScrError *scr_insp_unhandled_nonerr(const ScrDyn *payload);
ScrEmitter *scr_dyn_emitter_of(const ScrDyn *d); /* +1 emitter of a dyn-boxed emitter instance, or NULL */
/* The emitterApi test of lowerDynEmitterReceiverCall: the box is a class instance inside [pre, post]
 * (a subclass of the runtime emitter) OR a class grafted with the emitter API, and its class table
 * declares no member of that name (a user override keeps the call on the dynamic path). */
bool scr_dyn_objinst_emitter_api(const ScrDyn *d, size_t pre, size_t post, const char *member, size_t mlen);
ScrEmitter *scr_emitter_on_boxed(ScrEmitter *em, ScrStr *name, ScrClosure *cb /*moves*/, const ScrDyn *proto,
                                 ScrEeInvoke inv, bool once, bool prepend);
ScrEmitter *scr_emitter_on_via_boxed(ScrEmitter *em, ScrStr *name, ScrClosure *orig /*moves*/,
                                     ScrClosure *adapter /*moves*/, const ScrDyn *proto,
                                     ScrEeInvoke inv, bool once, bool prepend);
ScrEmitter *scr_emitter_on_twin(ScrEmitter *em, ScrStr *name, ScrClosure *cb /*moves*/, ScrClosure *twin /*moves*/,
                                const ScrDyn *proto, const ScrDyn *ident, ScrEeInvoke inv, bool once, bool prepend);
ScrEmitter *scr_emitter_on_via_twin(ScrEmitter *em, ScrStr *name, ScrClosure *orig /*moves*/,
                                    ScrClosure *adapter /*moves*/, ScrClosure *twin /*moves*/,
                                    const ScrDyn *proto, const ScrDyn *ident, ScrEeInvoke inv, bool once, bool prepend);
double scr_emitter_listener_count(ScrEmitter *em, ScrStr *name);
ScrDyn *scr_emitter_listener_boxes(ScrEmitter *em, ScrStr *name); /* +1 */
double scr_emitter_events_count(ScrEmitter *em);                  /* _eventsCount */
ScrDyn *scr_emitter_max_value(ScrEmitter *em);                    /* +1: _maxListeners */
ScrDyn *scr_emitter_events_view(ScrDyn *recv, ScrEmitter *em);   /* _events */
double scr_emitter_listener_count_fn(ScrEmitter *em, ScrStr *name, ScrClosure *fn);
ScrArr *scr_emitter_event_names(ScrEmitter *em);          /* +1 string[] */
/* Pre-create a name's eventNames() rank with no listener (Node's stream
 * classes pre-create their known _events keys; empty = absent for every
 * other read). The stream constructors call this. */
void scr_emitter_reserve(ScrEmitter *em, const char *name);
ScrArr *scr_emitter_listeners(ScrEmitter *em, ScrStr *name); /* +1 closures */
ScrEmitter *scr_emitter_set_max(ScrEmitter *em, double n);   /* returns em +1 */
double scr_emitter_get_max(ScrEmitter *em);
void scr_emitter_set_default_max(double n);
double scr_emitter_get_default_max(void);
/* True when the emitter has at least one listener for `name` — the
 * stream unit's registration probe (and anyone else's). */
bool scr_emitter_has(ScrEmitter *em, const char *name);
/* Post-registration hook (one registrant: scr_stream_install) — called at
 * the END of scr_emitter_on with the emitter and the event name, so the
 * stream unit can start flowing on the first 'data' listener. NULL when
 * the stream unit is not linked; emitter behavior is byte-identical. */
extern void (*scr_emitter_on_hook)(ScrEmitter *em, ScrStr *name);

/* ── node:stream (scr_stream.c, link-gated by moduleUsesStream) ───────
 * The runtime-provided stream classes (Readable/Writable/Duplex/
 * Transform/PassThrough) behind the options-object constructor forms.
 * ONE layout for all five: the ScrEmitter prefix (so every emitter
 * mechanism — listener registry, emit dispatch, upcasts — applies
 * unchanged) plus a lazily-detailed state block. User `extends` of these
 * classes compiles (phase 2): the emitted subclass struct embeds this
 * full prefix (one extra slot over an emitter subclass — the state
 * pointer), allocation stamps the SUBCLASS vtable and display name and
 * leaves st NULL, and the constructor's super(options) call lands on a
 * scr_stream_init_* entry below. Stream identity for such instances is
 * preorder-interval membership under a runtime stream vtable (main()
 * stamps the intervals, the emitter-vt story).
 *
 * Event timing: Node defers most stream emissions by a process.nextTick.
 * Here those deferrals ride a dedicated TICK QUEUE drained at the top of
 * every loop turn (before the events/net/timer stations — the closest
 * station to nextTick; SEMANTICS.md documents the microtask-order
 * divergence), registered via scr_loop_set_stream at install. Emits run
 * user code synchronously on the dispatching stack and may leave an
 * exception pending, exactly like scr_emitter_emit — an unhandled
 * 'error' event throws its payload (Node's crash).
 *
 * Ownership: constructors take their option callbacks +1 (moves);
 * chunks are BORROWED at push/write (the buffer retains its copy);
 * chaining forms return the receiver +1; read()/errored answer +1 or
 * NULL. The *_done completion entries take err/data +1 (moves) — they
 * are called by compiler-emitted completion-callback closures. */
typedef struct ScrStreamState ScrStreamState;
typedef struct ScrBytes ScrBytes; /* full definition below (C11 repeat) */

typedef struct ScrStream {
  size_t rc;
  const ScrVt *vt;
  ScrEeReg *reg;   /* ScrEmitter prefix */
  const char *cls; /* ScrEmitter prefix (display name) */
  ScrStreamState *st;
} ScrStream;

extern ScrVt scr_readable_vt, scr_writable_vt, scr_duplex_vt,
    scr_transform_vt, scr_passthrough_vt; /* main() stamps pre/post */

/* Compiler-emitted option-callback invoke adapters (the leading-`this`
 * closures): the runtime calls the user's read/write/final/destroy/
 * transform/flush through these. */
typedef void (*ScrStreamReadInv)(ScrClosure *cb, ScrStream *s, double size);
typedef void (*ScrStreamChunkInv)(ScrClosure *cb, ScrStream *s, ScrBytes *chunk);
typedef void (*ScrStreamPlainInv)(ScrClosure *cb, ScrStream *s);
typedef void (*ScrStreamErrInv)(ScrClosure *cb, ScrStream *s, ScrError *err);

/* Constructors (+1 result; option callbacks MOVE; NULL = absent). hwm < 0
 * means the byte default (65536 — Node 24's getDefaultHighWaterMark). */
ScrStream *scr_stream_new_readable(double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
ScrStream *scr_stream_new_writable(double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
ScrStream *scr_stream_new_duplex(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
/* The GENERIC native backing on a stream's state: an opaque pointer the
 * constructing unit owns plus its destructor, run on BOTH teardown paths.
 * scr_stream.c never inspects the payload -- node:zlib's streaming
 * inflaters (scr_zlib_stream.c) hang their persistent z_stream here, so
 * the stream unit names no zlib symbol and a gunzipSync-only program
 * keeps its exact link line. */
void scr_stream_set_ext(ScrStream *s, void *ext, void (*drop)(void *ext));
void *scr_stream_ext(const ScrStream *s);
/* Stamp the display name (a borrowed string literal) over the one the
 * constructor set -- "Unzip" on a Transform, the way Node names it. */
void scr_stream_set_cls(ScrStream *s, const char *cls);
/* Members a native backing adds to its stream (zlib's flush/reset/close), reached through a BOXED stream. */
typedef struct ScrStreamNativeOps {
  struct ScrDyn *(*invoke)(ScrStream *s, struct ScrDyn *self, const char *method, struct ScrDyn *const *args, size_t argc,
                           bool *handled);
  struct ScrDyn *(*get)(ScrStream *s, const char *key, size_t len); /* +1, or NULL when not one of its members */
  /* The writable side finishes without waiting for the flush to complete. */
  bool detached_flush;
} ScrStreamNativeOps;
void scr_stream_set_native(ScrStream *s, const ScrStreamNativeOps *ops);
const ScrStreamNativeOps *scr_stream_native(const ScrStream *s);
/* What the stream unit adds to a boxed emitter that is a stream. NULL until scr_stream_install. */
typedef struct ScrDynStreamHooks {
  /* The BORROWED table object the stream's symbol-keyed properties live in; NULL when the emitter is no stream, or
   * nothing was stored and `create` is false. */
  struct ScrDyn *(*sym_bag)(void *emitter, bool create);
  struct ScrDyn *(*invoke)(void *emitter, struct ScrDyn *self, const char *method, struct ScrDyn *const *args, size_t argc,
                           bool *handled);
  struct ScrDyn *(*get)(void *emitter, const char *key, size_t len);
  /* `invoke` without the own-property check, for a method read as a value. */
  struct ScrDyn *(*builtin)(void *emitter, struct ScrDyn *self, const char *method, struct ScrDyn *const *args, size_t argc,
                            bool *handled);
  /* A property write the class table did not take; false when the emitter is no stream or the name is its own state. */
  bool (*set)(void *emitter, const char *key, size_t len, const struct ScrDyn *value);
  /* `key in stream` for a member or own property of a runtime stream. */
  bool (*has)(void *emitter, const char *key, size_t len);
  /* `for await` over the boxed stream: whether the emitter is a readable stream, and its next chunk. */
  bool (*readable)(void *emitter);
  struct ScrPromise *(*next_chunk)(void *emitter);
} ScrDynStreamHooks;
/* `key in v` for the members of a native socket or a runtime stream (scr_json.c). */
bool scr_dyn_native_has(const struct ScrDyn *d, const char *key, size_t key_len);
/* Set once a program assigns a property onto a runtime stream: reads ask the stream for every name from then on. */
extern bool scr_dyn_stream_has_own;
/* A socket or stream method as a value: one function per name, `this` taken at the call. +1. */
struct ScrDyn *scr_dyn_method_value(const char *name);
/* A live view over `owner` (moved: released with the view) answering one of its state objects. +1. */
struct ScrDyn *scr_dyn_state_view(void *owner, void (*release)(void *), struct ScrDyn *(*read)(void *owner, bool writable, const char *key),
                                  bool writable);
extern const ScrDynStreamHooks *scr_dyn_stream_hooks;
/* `u instanceof <runtime class>` on an unknown value (the lowering's stream.dynInstanceOf;
 * lower-exprs.ts RT_CLASS_CODE gives `which`): Stream, Readable, Writable, Duplex,
 * Transform, PassThrough, EventEmitter, net.Socket, net.Server. Borrowed; never throws. */
bool scr_stream_dyn_instanceof(const ScrDyn *d, double which);

ScrStream *scr_stream_new_transform(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
ScrStream *scr_stream_new_passthrough(double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);

/* Subclass initialization (the emitted super(options) call over an
 * ALREADY-ALLOCATED subclass struct — same tails as the constructors;
 * receiver borrowed, callbacks move). Overridden underscore methods
 * (_read/_write/...) arrive as compiler-synthesized wrapper closures
 * that dispatch through the receiver's vtable. */
void scr_stream_init_readable(ScrStream *s, double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
void scr_stream_init_writable(ScrStream *s, double hwm, bool auto_destroy, bool emit_close,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
void scr_stream_init_duplex(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *read, ScrStreamReadInv read_inv,
    ScrClosure *write, ScrStreamChunkInv write_inv,
    ScrClosure *final_cb, ScrStreamPlainInv final_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
void scr_stream_init_transform(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);
void scr_stream_init_passthrough(ScrStream *s, double rhwm, double whwm, bool auto_destroy,
    bool emit_close, bool allow_half_open, bool readable_side, bool writable_side,
    ScrClosure *transform, ScrStreamChunkInv transform_inv,
    ScrClosure *flush, ScrStreamPlainInv flush_inv,
    ScrClosure *destroy, ScrStreamErrInv destroy_inv);

/* The dyn-options twins (a checked-dynamic options record at
 * construction — `super(options)` forwarding a JS-lane parameter, `new
 * Readable(dynVar)`): the option walk runs at runtime with Node's own
 * reading rules (unknown keys ignored; consumed-but-unlowered options
 * throw the loud unsupported Error — MAY THROW, NULL result / no init
 * with the exception pending). opts is BORROWED; the fallback closures
 * (a subclass's overridden underscore-method wrappers, shadowed by
 * options callbacks per Node's instance-property rule) MOVE. */
ScrStream *scr_stream_new_readable_dyn(struct ScrDyn *opts);
ScrStream *scr_stream_new_writable_dyn(struct ScrDyn *opts);
ScrStream *scr_stream_new_duplex_dyn(struct ScrDyn *opts);
/* `s._write = f` where the program also calls `s._write(…)`: the call by name runs f with s as `this`. Both borrowed. */
void scr_stream_hook_own(ScrStream *s, ScrStr *name, struct ScrDyn *fn);
ScrStream *scr_stream_set_dyn_this(ScrStream *s, struct ScrDyn *self); /* self borrowed; answers s +1 */
ScrStream *scr_stream_new_transform_dyn(struct ScrDyn *opts);
ScrStream *scr_stream_new_passthrough_dyn(struct ScrDyn *opts);
void scr_stream_init_readable_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *read_fb, ScrStreamReadInv read_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);
void scr_stream_init_writable_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *write_fb, ScrStreamChunkInv write_fb_inv,
    ScrClosure *final_fb, ScrStreamPlainInv final_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);
void scr_stream_init_duplex_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *read_fb, ScrStreamReadInv read_fb_inv,
    ScrClosure *write_fb, ScrStreamChunkInv write_fb_inv,
    ScrClosure *final_fb, ScrStreamPlainInv final_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);
void scr_stream_init_transform_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *transform_fb, ScrStreamChunkInv transform_fb_inv,
    ScrClosure *flush_fb, ScrStreamPlainInv flush_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);
void scr_stream_init_passthrough_dyn(ScrStream *s, struct ScrDyn *opts,
    ScrClosure *transform_fb, ScrStreamChunkInv transform_fb_inv,
    ScrClosure *flush_fb, ScrStreamPlainInv flush_fb_inv,
    ScrClosure *destroy_fb, ScrStreamErrInv destroy_fb_inv);

/* stream.finished(s, cb) — the callback form: cb fires once at the
 * stream's terminal point (right after 'close'; asynchronously when
 * already closed) through the ErrInv ABI with the finish status (NULL /
 * the error / ERR_STREAM_PREMATURE_CLOSE). Returns the +1 CLEANUP
 * closure (a () => void unhooking the callback). cb MOVES. A registered
 * watcher marks lifecycle errors handled (no unhandled-'error' crash —
 * Node's eos registers listeners). */
ScrClosure *scr_stream_finished(ScrStream *s, ScrClosure *cb, ScrStreamErrInv inv);
/* The dyn-valued finished/pipeline callback inv (a mustCall wrapper in
 * the slot): success calls with NO arguments, errors box through the
 * boundary encoding. cb's cap boxes the dyn callable. */
void scr_stream_finished_dyn_inv(ScrClosure *cb, ScrStream *s, ScrError *err);
/* stream.pipeline(s1..sn, cb) — the callback form over stream arguments:
 * chains pipes (end: true), destroys every other stream with the first
 * error (Node's destroyer, pipeline order), and calls cb once after the
 * LAST 'close' with that error (or NULL). Streams borrowed; cb MOVES;
 * answers the destination +1 (pipeline's return value). */
ScrStream *scr_stream_pipeline(double n, ScrStream **streams, ScrClosure *cb, ScrStreamErrInv inv);
/* The dyn-valued twins (the callback as a checked-dynamic value —
 * mustCall wrappers; borrowed). */
ScrClosure *scr_stream_finished_dyn(ScrStream *s, struct ScrDyn *cb);
ScrStream *scr_stream_pipeline_dyn(double n, ScrStream **streams, struct ScrDyn *cb);

/* Emitted subclass RC/trace delegates for the state block (NULL-safe —
 * an exception before super(options) leaves st unset). The registry
 * slot rides scr_emitter_reg_* like any emitter subclass. */
void scr_stream_st_release(ScrStreamState *st);
void scr_stream_st_gcfree(ScrStreamState *st);
void scr_stream_st_trace(ScrStreamState *st, ScrTraceVisit visit, void *ctx);

/* The dyn-flavored completion-callback glues (the JS lane's implicitly-
 * any option callbacks / underscore methods): the emitted invoke thunks
 * mint a callable dyn (scr_dyn_new_func) over a 1-cap closure boxing the
 * retained stream, with the kind's glue — arguments arrive as dyn
 * values (error: null/undefined, a {message} object, or a string;
 * transform/flush data: bytes, a string, or absent). */
typedef struct ScrDyn ScrDyn; /* full declaration below (C11 repeat) */
ScrDyn *scr_stream_done_dyn_w(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_dyn_f(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_dyn_d(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_dyn_t(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_dyn_l(ScrClosure *clo, ScrDyn *const *args, size_t argc);
ScrDyn *scr_stream_done_pack_w(ScrClosure *clo, ScrDyn *pack);
ScrDyn *scr_stream_done_pack_f(ScrClosure *clo, ScrDyn *pack);
ScrDyn *scr_stream_done_pack_d(ScrClosure *clo, ScrDyn *pack);
ScrDyn *scr_stream_done_pack_t(ScrClosure *clo, ScrDyn *pack);
ScrDyn *scr_stream_done_pack_l(ScrClosure *clo, ScrDyn *pack);

/* The readable surface. push/unshift borrow their chunk (strings convert
 * utf8, Node's decodeStrings default); push answers the below-hwm bool. */
bool scr_stream_push(ScrStream *s, ScrBytes *chunk);
bool scr_stream_push_str(ScrStream *s, ScrStr *str);
/* push(chunk, enc): the per-call literal encoding (canonical); overrides
 * the stream's defaultEncoding. Borrows both. */
bool scr_stream_push_str_enc(ScrStream *s, ScrStr *str, ScrStr *enc);
/* The defaultEncoding option's push side: how push(string) decodes chunks
 * (Buffer.from(chunk, enc)). Canonical literal, never "utf8". Receiver
 * answers +1 (the setEncoding chaining shape). */
ScrStream *scr_stream_set_push_encoding(ScrStream *s, ScrStr *enc);
bool scr_stream_push_null(ScrStream *s);
void scr_stream_unshift(ScrStream *s, ScrBytes *chunk);
void scr_stream_unshift_str(ScrStream *s, ScrStr *str);
ScrDyn *scr_stream_read_dyn(ScrStream *s, double size); /* +1: the next objectMode value, or the byte/string chunk boxed; null at EOF/empty */
ScrStream *scr_stream_set_objmode(ScrStream *s, double explicit_hwm); /* readable objectMode: dyn entries, hwm 16 unless explicit (<0 = none); chains the receiver */
ScrStream *scr_stream_destroy_dyn(ScrStream *s, ScrDyn *d); /* destroy(dyn): falsy -> plain, Error -> its ScrError, other truthy -> non-Error wrapper (scr_inspect.c) */
ScrDyn *scr_stream_data_dyn_cur(void); /* BORROWED objectMode payload of the 'data' emission in flight, else NULL */
ScrBytes *scr_stream_read(ScrStream *s, double size); /* +1 or NULL; size < 0 = all/first; throws once encoded (the static type is Buffer|null) */
/* setEncoding(enc): string-chunk mode — pushes decode through the
 * StringDecoder, 'data' delivers strings (the emit ABI carries both
 * payload slots; see scr_stream_emit_data), lengths count JS string
 * units. Borrows the canonical encoding name; receiver +1. */
ScrStream *scr_stream_set_encoding(ScrStream *s, ScrStr *enc);
typedef struct ScrPromise ScrPromise; /* full declaration below (C11 repeat) */
/* for-await: a +1 promise of the next chunk — buffered content (one
 * whole entry in Readable.from mode, the whole buffer otherwise —
 * Node's iterator read()), the EOF sentinel (an empty Buffer / dyn
 * undefined), or a rejection with the stream's error. The _dyn twin
 * boxes by runtime tag (the JS lane; encoded chunks arrive as dyn
 * strings); the typed form throws on encoded streams (chunks are
 * Buffers in typed code). At most one parked waiter (the loop awaits
 * each chunk before asking again). */
bool scr_stream_push_dyn(ScrStream *s, const ScrDyn *d);       /* borrows d; tag dispatch */
bool scr_stream_write_dyn(ScrStream *s, const ScrDyn *d, ScrClosure *cb); /* cb moves */
ScrPromise *scr_stream_next_chunk(ScrStream *s);
ScrPromise *scr_stream_next_chunk_dyn(ScrStream *s);
/* node:stream/promises — the promise forms over the finished/pipeline
 * machinery above: a pending void promise the terminal watcher settles
 * (fulfilled on a clean finish, rejected with the finish status
 * otherwise — the stream's error or ERR_STREAM_PREMATURE_CLOSE).
 * Streams borrowed; +1 promises. */
ScrPromise *scr_sp_finished(ScrStream *s);
ScrPromise *scr_sp_pipeline(double n, ScrStream **streams);
/* node:stream/consumers — the promise consumers over the readable
 * machinery: accumulate every chunk (string chunks as their utf8 bytes)
 * and settle at the terminal point (right after 'close', the eos timing
 * Node's consumers share) — text answers the utf8 decode, json parses
 * the text (malformed input rejects with the parse's SyntaxError; the
 * result is a +1 dyn tree), buffer the concatenated bytes. Stream
 * errors reject; an early close rejects ERR_STREAM_PREMATURE_CLOSE; a
 * stream with no readable side rejects Node's async-iterable TypeError.
 * Streams borrowed; +1 promises. */
ScrPromise *scr_sc_text(ScrStream *s);
ScrPromise *scr_sc_json(ScrStream *s);
ScrPromise *scr_sc_buffer(ScrStream *s);
/* Readable.from(array): +1 fully-seeded object-entry stream (one WHOLE
 * chunk per element — strings or Buffers per the flag; hwm 1, already
 * EOF'd). Borrows arr. */
ScrStream *scr_stream_from_arr(ScrArr *arr, bool strings);
/* Readable.from(asyncGenerator): +1 object-entry stream (hwm 1) that
 * pulls ONE entry per _read from `g` and pushes null when the generator
 * completes -- Node's from() wrapper, back-pressure included. `strings`
 * says the yield type is string rather than bytes. Borrows g (the stream
 * takes its own reference); the generator is closed on destroy(). The
 * pump is the native consumer described with scr_agen_next_native. */
typedef struct ScrGen ScrGen; /* the generator section below (C11 repeat) */
ScrStream *scr_stream_from_agen(ScrGen *g, bool strings);
ScrStream *scr_stream_pause(ScrStream *s);            /* recv +1 */
ScrStream *scr_stream_resume(ScrStream *s);           /* recv +1 */
bool scr_stream_is_paused(ScrStream *s);
double scr_stream_flowing(ScrStream *s); /* -1 = null, 0 = false, 1 = true */
ScrStream *scr_stream_pipe(ScrStream *src, ScrStream *dst, bool end); /* dst +1 */
ScrStream *scr_stream_unpipe(ScrStream *src, ScrStream *dst /*NULL = all*/); /* recv +1 */

/* The writable surface. write borrows its chunk; cb (when non-NULL)
 * MOVES and fires after the chunk's user write completes. */
bool scr_stream_write(ScrStream *s, ScrBytes *chunk, ScrClosure *cb /*moves*/);
bool scr_stream_write_str(ScrStream *s, ScrStr *str, ScrClosure *cb /*moves*/);
bool scr_stream_write_null(ScrStream *s); /* throws ERR_STREAM_NULL_VALUES */
ScrStream *scr_stream_end(ScrStream *s, ScrBytes *chunk_b, ScrStr *chunk_s,
                           ScrClosure *cb /*moves*/); /* recv +1 */
void scr_stream_cork(ScrStream *s);
void scr_stream_uncork(ScrStream *s);

/* Shared lifecycle. destroy's err is BORROWED (may be NULL). */
ScrStream *scr_stream_destroy(ScrStream *s, ScrError *err); /* recv +1 */
double scr_stream_prop(ScrStream *s, const char *name);
ScrError *scr_stream_errored(ScrStream *s); /* +1 or NULL */

/* The underscore-method assignment surface (`r._read = fn` after
 * construction — Node's own-property shadow of the prototype method):
 * the option-callback slot swaps its closure (+1 moves in, the old one
 * releases) and its compiler-emitted invoke thunk; the next dispatch
 * uses the new callback, Node's timing. */
void scr_stream_set_read(ScrStream *s, ScrClosure *cb, ScrStreamReadInv inv);
void scr_stream_set_write(ScrStream *s, ScrClosure *cb, ScrStreamChunkInv inv);
void scr_stream_set_final(ScrStream *s, ScrClosure *cb, ScrStreamPlainInv inv);
void scr_stream_set_destroy(ScrStream *s, ScrClosure *cb, ScrStreamErrInv inv);
void scr_stream_set_transform(ScrStream *s, ScrClosure *cb, ScrStreamChunkInv inv);
void scr_stream_set_flush(ScrStream *s, ScrClosure *cb, ScrStreamPlainInv inv);

/* Completion entries for the compiler-emitted done closures (err/data
 * MOVE; NULLs = absent). */
void scr_stream_write_done(ScrStream *s, ScrError *err);
void scr_stream_final_done(ScrStream *s, ScrError *err);
void scr_stream_destroy_done(ScrStream *s, ScrError *err);
void scr_stream_transform_done(ScrStream *s, ScrError *err, ScrBytes *data, ScrStr *data_str);
void scr_stream_flush_done(ScrStream *s, ScrError *err, ScrBytes *data, ScrStr *data_str);

/* fs.createReadStream(path) / fs.createWriteStream(path) — a file source
 * and a file sink UNDER the machinery above: ordinary Readable/Writable
 * values whose _read/_write/_destroy are supplied natively, so pipe,
 * pipeline, for-await, backpressure, and the whole event order are the
 * shared implementation. Every syscall is deferred by one tick and runs
 * on the loop, so an open(2) failure arrives as an 'error' EVENT (never a
 * throw at this call) and the writable side really accumulates past its
 * highWaterMark. autoClose is on: _destroy closes the fd, and so does
 * the state drop if the value is released without ever being destroyed.
 * The open(2) is deferred the same way, so a file is neither created nor
 * truncated on the calling turn (`createWriteStream(p); existsSync(p)` is
 * false in Node and false here). Path BORROWED; result +1. Options (start/end/encoding/
 * highWaterMark/flags/fd/autoClose) are NOT part of this surface — the
 * compiler keeps its argument-validation fence for every call that
 * passes them. */
ScrStream *scr_fs_read_stream(ScrStr *path);
ScrStream *scr_fs_write_stream(ScrStr *path);
/* `present` is a BITMASK of the members the program wrote (1 start,
 * 2 end, 4 highWaterMark, 8 mode, 16 flags) — a value sentinel cannot
 * carry that, because NaN and "" are things a program can legally write
 * and Node rejects both by name. */
ScrStream *scr_fs_read_stream_opts(ScrStr *path, ScrStr *flags, ScrStr *enc,
                                   double start, double end, double hwm, double mode,
                                   double present, bool auto_close, bool emit_close);
ScrStream *scr_fs_write_stream_opts(ScrStr *path, ScrStr *flags, ScrStr *enc,
                                    double start, double end, double hwm, double mode,
                                    double present, bool auto_close, bool emit_close);

/* RC / trace / install (the emitter-unit shapes). */
ScrStream *scr_stream_retain(ScrStream *s);
void scr_stream_release(ScrStream *s);
void *scr_stream_retain_v(void *s);
void scr_stream_release_v(void *s);
void scr_stream_trace(void *obj, ScrTraceVisit visit, void *ctx);
void scr_stream_install(void);

/* The loop's stream hook (scr_async.c): `pending` keeps the loop alive
 * while deferred ticks exist; `dispatch` drains them at every turn top —
 * the FIRST station (nextTick-most). Stream-free builds keep both NULL
 * and the loop is byte-identical. */
void scr_loop_set_stream(bool (*pending)(void), void (*dispatch)(void));
void scr_union_trace_v(void *u, ScrTraceVisit visit, void *ctx);
void scr_promise_trace_v(void *p, ScrTraceVisit visit, void *ctx);

/* ── exceptions ─────────────────────────────────────────────────────
 * One in-flight exception cell per execution context — the main stack plus
 * one per fiber (scr_async.c swaps the active cell on fiber switches).
 * `throw` stores the thrown value (taking ownership of refcounted payloads)
 * and sets the pending flag; the COMPILER emits a pending check after every call that can throw
 * and unwinds by releasing its frames/scopes and returning a dummy value —
 * no setjmp/longjmp (longjmp would skip the emitted RC releases). A `catch`
 * takes the exception by clearing the cell (the supported catch form is
 * bindingless, so the payload is released, not read); an exception still
 * pending when the entry function returns is uncaught: main prints it to
 * stderr and exits 1 (Node's uncaught exit code).
 *
 * Ref payloads carry their RC entry points as function pointers, exactly
 * like ScrUnion/SCR_BOX_OBJ: the runtime cannot know per-class/per-record
 * struct layouts. A throw while an exception is already pending REPLACES it
 * (the old payload is released) — that is JS's behavior for a throw inside
 * a `finally` running on the exception path.
 *
 * Ownership: scr_throw_str/_ref take ownership (+1 moves into the cell);
 * scr_exc_clear and scr_exc_print_uncaught release the payload, so a
 * pending exception never survives them (the RC audit stays meaningful).
 */

typedef enum {
  SCR_EXC_NONE = 0,
  SCR_EXC_F64,
  SCR_EXC_BOOL,
  SCR_EXC_STR,
  SCR_EXC_REF, /* array/closure/standalone object/record/union: RC via the fn ptrs */
  /* A HIERARCHY-class instance (the payload carries a vtable word after
   * rc): RC exactly like REF, but the dynamic class is inspectable — catch
   * bindings run instanceof against the payload's preorder interval, and
   * the uncaught/unhandled printers render Error instances as
   * "name: message" instead of "[object]". */
  SCR_EXC_OBJ,
  /* The generator-return sentinel (`gen.return(v)` injected at a suspended
   * yield): PENDING like an exception — the emitted pending checks unwind
   * through finally blocks — but it is a RETURN completion, not a throw:
   * catch handlers in generator bodies re-unwind on it (the emitted
   * sentinel prologue), and the generator trampoline consumes it (clears
   * the cell, promotes the parked return value to the completion value).
   * Carries NO payload (the value rides the generator's ret slot), so
   * scr_exc_clear/reset need no arm. Never escapes a generator fiber. */
  SCR_EXC_GENRET,
} ScrExcKind;

/* One cell per fiber (JS has one exception in flight per execution
 * context); scr_async.c swaps the active cell on fiber switches. */
typedef struct ScrExcCell {
  ScrExcKind kind;
  double f64;
  bool b;
  void *payload;
  void *(*retain_fn)(void *);
  void (*release_fn)(void *);
  /* Non-NULL iff the REF payload type carries a cycle header — carried
   * along so a rejection moving the payload into a promise keeps the
   * promise's payload edge traceable. */
  ScrTraceFn trace_fn;
} ScrExcCell;

/* Runtime-internal (fiber machinery in scr_async.c) — never emitted. */
ScrExcCell *scr_exc_swap_cell(ScrExcCell *cell); /* NULL = main's cell */
ScrExcCell *scr_exc_current_cell(void);          /* the ACTIVE cell */

bool scr_exc_pending(void);
/* The pending test is on the hot path of every may-throw call site, so it is read INLINE: the active cell's
 * kind. (An out-of-line call here measured +40% on a recursive scalar function.) The cell pointer is the one
 * scr_exc_swap_cell maintains. */
extern ScrExcCell *scr_exc_cur_cell;
#define scr_exc_pending() (scr_exc_cur_cell->kind != SCR_EXC_NONE)

void scr_throw_f64(double v);
void scr_throw_bool(bool v);
void scr_throw_str(ScrStr *v); /* takes ownership */
/* Takes ownership of v; retain/release must be non-NULL (the compiler
 * passes the payload type's `_v` adapters, like scr_union_new_ref); trace
 * is non-NULL iff the payload type carries a cycle header. */
/* THE DYN-THROW HOOK.
 *
 * scr_exception.c is linked into every program and into every runtime
 * unit test; the dyn tree (scr_json.c) is linked into neither of the
 * latter.  Unwrapping a thrown dyn needs the dyn LAYOUT and the error
 * identity cache, both of which live in the optional unit, so the
 * mandatory unit cannot name them: doing so broke the link of four
 * runtime unit tests.  It holds this pointer instead; the dyn unit
 * fills it the first time it allocates a dyn value, and a link with no
 * dyn tree leaves it NULL and keeps the historical REF arm -- correct by
 * construction, since with no dyn tree no dyn can be thrown.
 *
 * Answers true when it CONSUMED v and set the exception cell. */
typedef bool (*ScrThrowDynHook)(void *v, void *(*retain)(void *),
                                void (*release)(void *));
extern ScrThrowDynHook scr_throw_dyn_hook;
/* THROWING A DYN.  Lives in the dyn unit, and is named by the emitter
 * only where a dyn is actually thrown, so a program with no dyn tree
 * never references it and never pays for it -- the static hello-world
 * size class is the test that enforces that.  Takes ownership of v.
 *
 * It unwraps to the arm the value came from: a boxed runtime error to
 * the OBJ arm (identity preserved through scr_dyn_from_error's cache),
 * the scalars to theirs, everything else to the historical REF arm. */
void scr_throw_dyn(ScrDyn *v);
void scr_throw_ref(void *v, void *(*retain)(void *), void (*release)(void *),
                    ScrTraceFn trace);
/* Same ownership contract as scr_throw_ref; the payload must be a
 * hierarchy-class instance (vtable word present) — see SCR_EXC_OBJ. */
void scr_throw_obj(void *v, void *(*retain)(void *), void (*release)(void *),
                    ScrTraceFn trace);

/* Catch: discard the in-flight exception (releases a refcounted payload). */
void scr_exc_clear(void);

/* ── catch bindings ───────────────────────────────────────────────────
 * `catch (e)` binds the in-flight exception as a refcounted SNAPSHOT box:
 * entering the catch MOVES the cell's payload into a fresh ScrCaught (the
 * pending flag clears), the binding releases with its scope like any
 * refcounted local, and every runtime question a catch body may ask —
 * typeof-style kind tests (emitted as direct kind reads), instanceof over
 * hierarchy payloads, payload extraction, rethrow — reads the box. The box
 * itself carries no collector header: bindings live only in frames (the
 * frontend rejects captures), so no cycle can pass through it, and its
 * payload reference simply counts as an external edge — trial deletion
 * restores it on scan. */
typedef struct ScrCaught {
  size_t rc;
  ScrExcKind kind; /* never SCR_EXC_NONE */
  double f64;
  bool b;
  void *payload;
  void *(*retain_fn)(void *);
  void (*release_fn)(void *);
  ScrTraceFn trace_fn;
} ScrCaught;
/* String(e) of a thrown REF payload the dyn unit can render (null/undefined); NULL until the dyn unit throws one. */
extern ScrStr *(*scr_caught_ref_str_hook)(const ScrCaught *c);

/* Throw-site registration of the typed-payload to dyn converter (keyed by the payload's retain adapter), and the lookup; see scr_exception.c. */
void scr_exc_todyn_register(void *(*retain)(void *), void *fn);
void *scr_exc_todyn_find(void *(*retain)(void *));
/* The converted dyn (+1) of a caught typed payload whose throw site registered a converter, or NULL. */
ScrDyn *scr_caught_to_dyn_reg(const ScrCaught *c);

ScrCaught *scr_exc_take(void); /* moves the pending cell into a fresh box (+1) */
ScrCaught *scr_caught_retain(ScrCaught *c);
void scr_caught_release(ScrCaught *c); /* NULL-tolerant */
/* Borrows the box; re-raises the saved exception exactly (payload RETAINED
 * — the binding stays live until its scope exits). */
void scr_rethrow(const ScrCaught *c);
/* `e instanceof C` on a catch binding: an OBJ payload whose vtable preorder
 * lies inside C's interval. False for every other payload kind. */
bool scr_caught_instanceof(const ScrCaught *c, size_t pre, size_t post);
/* `String(e)` / `${e}` on a catch binding: JS's String() over the snapshot
 * — numbers/booleans/strings by value, Error payloads via
 * scr_error_to_string ("name: message" — String(e) carries no stack in
 * Node either), every other ref payload "[object Object]" (exact for
 * records and toString-less class instances; a documented approximation
 * for thrown arrays/closures/union boxes). Borrows the box; returns +1. */
ScrStr *scr_caught_to_string(const ScrCaught *c);
/* `e as C` on a catch binding (scr_lib.c): an OBJ payload inside C's
 * preorder interval extracts (retained, +1); every other payload THROWS a
 * catchable TypeError naming `cls`. Callers are compiler-emitted pending
 * checks. */
void *scr_caught_check_obj(const ScrCaught *c, size_t pre, size_t post,
                            const char *cls);
/* The snapshot as a dyn value (scr_json.c): identity-preserving for dyn
 * payloads and %Error instances, scalars by value, the type-erased empty
 * object for the rest (SEMANTICS.md 67). Borrows the box; +1. */
typedef struct ScrDyn ScrDyn; /* full definition below (C11 repeat) */
ScrDyn *scr_caught_to_dyn(const ScrCaught *c);

/* Uncaught path (called by main before exiting 1): flushes stdout, prints
 * "Uncaught <value>" to stderr (strings raw, numbers JS-exact, booleans
 * true/false, ref payloads as "[object]"), and releases the payload. */
void scr_exc_print_uncaught(void);
/* The 'uncaughtException' seam (scr_exception.c / scr_async_dyn.c). */
extern void (*scr_uncaught_listener_fn)(void);
void scr_uncaught_dispatch(void);
void scr_entry_throw_jobs(void);
extern const char *scr_uncaught_origin;
void scr_uncaught_dispatch_rejection(void);
void scr_process_on_uncaught_exception(ScrDyn *fn, bool once);
void scr_process_off_uncaught_exception(ScrDyn *fn);

/* ── standard library: process + node:fs (scr_lib.c) ─────────────────
 * Called once at the top of main, right after scr_init: stashes argc/argv
 * (the interned process.argv array is built lazily on first read) and
 * registers an atexit cleanup that releases the library's interned values
 * BEFORE the RC audit runs (atexit is LIFO; scr_init registered the audit
 * earlier). scriptc argv shape: ["scriptc", argv[0], argv[1], ...] so
 * positions and length line up with Node's [node-path, script-path, ...args]
 * — the argv[0]/argv[1] VALUES diverge (see SEMANTICS.md).
 */
void scr_lib_init(int argc, char **argv);

/* +1 on the ONE interned argv array (identity and mutation semantics match
 * Node's stable process.argv). */
ScrArr *scr_process_argv(void);
/* Raw argv accessors — the island's process shim builds the same
 * ["scriptc", argv[0], ...] shape from the same stash. */
int scr_lib_arg_count(void);
const char *scr_lib_arg(int i);
ScrStr *scr_process_platform(void); /* +1 interned ("darwin", "linux", ...) */
ScrStr *scr_process_cwd(void);      /* +1 fresh (getcwd) */
/* Submit one raw chunk to fd 1/2 and flush it before returning. Used by all
 * JavaScript-visible console/process/readline/island output paths so the
 * internal stdio formatting buffer never delays live output. */
void scr_stdio_write(int fd, const void *data, size_t len);
/* process.stdout/.stderr .write — raw bytes (no newline or formatting; data
 * borrowed), promptly visible and ordered with console output. Constantly
 * true (the synchronous runtime never queues backpressure). */
bool scr_process_stdout_write(const ScrStr *data);
bool scr_process_stderr_write(const ScrStr *data);
/* The first-class WritableStream write: fd is the stream value itself
 * (1 = stdout, 2 = stderr — process.stdout/stderr reads mint it). */
bool scr_proc_stream_write(double fd, const ScrStr *data);
/* getenv(3) behind process.env.<NAME>: +1 fresh string when the variable is
 * set, NULL when absent. The compiler wraps the result into the interned
 * `string | undefined` union type-directedly (the runtime knows no tags);
 * the name is borrowed. Never throws. */
ScrStr *scr_env_get(const ScrStr *name);
/* setenv(3) behind process.env.NAME = v: later env reads and spawned
 * children observe the write, like Node. Both borrowed. Never throws. */
void scr_env_set(const ScrStr *name, const ScrStr *value);
void scr_env_unset(const ScrStr *name); /* delete process.env.NAME */
/* The whole environment as alternating [k, v, k, v, ...] strings in
 * environ order — the compiler's process.env snapshot builds its record
 * from this. +1 fresh array. Never throws. */
ScrArr *scr_env_pairs(void);
/* getpid(2) / getuid(2) — POSIX-only target, always answer. */
double scr_process_pid(void);
double scr_process_getuid(void);
double scr_process_getgid(void);
/* process.execPath: the running binary's own resolved absolute path
 * (_NSGetExecutablePath/readlink(/proc/self/exe) + realpath), interned on
 * first read; +1 per read. Node's value is the node executable's path —
 * SEMANTICS.md divergence 12 documents the difference. */
ScrStr *scr_process_exec_path(void);
/* process.arch: the binary's OWN architecture ("arm64", "x64") — Node's
 * answer for its own build on the same machine. +1 interned. */
ScrStr *scr_process_arch(void);
/* process.versions.node: the runtime's Node COMPATIBILITY TARGET — no
 * Node exists under a compiled binary, so this reports the version whose
 * semantics the runtime implements (SEMANTICS.md divergence 60). +1
 * interned. */
ScrStr *scr_process_versions_node(void);
ScrStr *scr_process_version(void);
ScrStr *scr_process_versions_openssl(void);
/* process.kill with Node's exact semantics: int32 pid validation (the
 * ERR_INVALID_ARG_TYPE TypeError text), Node's signal-name table for the
 * named form (unknown names throw the ERR_UNKNOWN_SIGNAL TypeError),
 * signal 0 probes, kill(2) failure throws Node's `kill ESRCH`/`kill
 * EPERM` Error. Both return Node's constant true; the signal string is
 * borrowed. */
bool scr_process_kill(double pid, double signum);
bool scr_process_kill_named(double pid, const ScrStr *signal);
/* fflush stdout, then _Exit((int)code): no atexit handlers run — the RC
 * audit is deliberately skipped (exiting mid-program leaves live values). */
void scr_process_exit(double code);
/* process.exit() with no argument: ends with process.exitCode (or 0). */
void scr_process_exit_default(void);
/* process.exit(v) over a dyn value: undefined = no argument, else the
 * exitCode setter's validation (a bad value throws, nothing exits). */
void scr_process_exit_dyn(const ScrDyn *v);
/* process.exitCode (scr_lib.c). The setter validates like Node's (null and
 * undefined clear it; an integer-valued numeric string converts; other
 * strings and non-numbers throw ERR_INVALID_ARG_TYPE, a non-integer or
 * non-finite number ERR_OUT_OF_RANGE) and stores ToInt32. The getter answers
 * a +1 dyn: the stored number, or undefined while unset. */
void scr_process_exitcode_set(const ScrDyn *v);
void scr_process_exitcode_set_f64(double n);
struct ScrDyn *scr_process_exitcode_get(void);
struct ScrDyn *scr_process_dep_flag_get(double which); /* 0 noDeprecation, 1 throwDeprecation, 2 traceDeprecation */
void scr_process_dep_flag_set(double which, struct ScrDyn *v);
bool scr_process_dep_flag_truthy(int which);
bool scr_process_no_deprecation_is_true(void);
double scr_process_exitcode_effective(void);
bool scr_process_exitcode_is_set(void);
void scr_exitcode_at_exit(void);
/* process._exiting: true once the exit sequence began (process.exit or
 * the exit-listener runner set the flag). Never throws. */
extern bool scr_process_in_exit;
bool scr_process_exiting(void);
/* umask(2): mask < 0 reads without setting; otherwise sets and answers
 * the previous mask. Never throws. */
double scr_process_umask(double mask);
/* The process introspection statics (scr_lib.c; Node's units). uptime:
 * fractional seconds since the binary's load-time anchor. The CPU clocks
 * answer microseconds; the *_diff forms subtract a prior sample, and
 * scr_cpu_prev_validate throws Node's ERR_INVALID_ARG_VALUE RangeError
 * (user first, then system) for negative/non-finite prev fields.
 * rusage(idx) answers one resourceUsage() field by canonical index.
 * available/constrained memory are libuv's numbers (0 where the platform
 * has no answer). scr_active_resources (scr_async.c) walks the loop's
 * own bookkeeping — 'Timeout'/'Immediate' strings, +1. */
double scr_process_uptime(void);
/* perf_hooks performance.now(): fractional ms since process start (the
 * uptime anchor — Node's timeOrigin for a compiled program). */
double scr_perf_now(void);
double scr_cpu_user(void);
double scr_cpu_system(void);
double scr_cpu_user_diff(double prev);
double scr_cpu_system_diff(double prev);
double scr_thread_cpu_user(void);
double scr_thread_cpu_system(void);
double scr_thread_cpu_user_diff(double prev);
double scr_thread_cpu_system_diff(double prev);
void scr_cpu_prev_validate(double user, double system);
double scr_process_rusage(double idx);
/* process.memoryUsage.rss(): the resident set in bytes, from the same
   place uv_resident_set_memory reads it. The RECORD form of
   memoryUsage() is refused at the frontend — the four V8 heap fields
   have nothing behind them in a binary with no JavaScript heap. */
double scr_process_rss(void);
double scr_available_memory(void);
double scr_constrained_memory(void);
ScrArr *scr_active_resources(void);
/* chdir(2) — throws Node's fs-shaped error on failure (syscall "chdir"). */
void scr_process_chdir(ScrStr *dir);
/* net's process-wide happy-eyeballs attempt budget (default 250ms) — in
 * the core unit so the knob never links scr_net.c. Never throw. */
double scr_net_get_autosel_timeout(void);
ScrStr *scr_navigator_user_agent(void);
ScrStr *scr_navigator_platform(void);
double scr_navigator_hardware_concurrency(void);
bool scr_netaddr_is_ipv4(ScrStr *s);
bool scr_netaddr_is_ipv6(ScrStr *s);
double scr_netaddr_is_ip(ScrStr *s);
void scr_net_set_autosel_timeout(double ms);

/* Synchronous fs, utf8-only (paths and contents are ScrStr bytes). All
 * ScrStr arguments are BORROWED; string/array results return +1. On
 * failure every function except scr_fs_exists THROWS through the exception
 * cell (scr_throw_str) a CATCHABLE string formatted like Node's common
 * error messages ("ENOENT: no such file or directory, open 'x'") and
 * returns a dummy (false/NULL) — callers are compiler-emitted pending
 * checks. scr_fs_exists mirrors Node's existsSync: errors become false,
 * never a throw. */
ScrStr *scr_fs_read_file(ScrStr *path);
/* realpath(3) (+1 fresh); failures throw with Node's realpathSync
 * spelling (syscall "lstat"). */
ScrStr *scr_fs_realpath(ScrStr *path);
/* fs.realpathSync.native: the OS answer (GetFinalPathNameByHandleW on
 * Windows: expands 8.3 names); failures spell syscall "realpath". */
ScrStr *scr_fs_realpath_native(ScrStr *path);
void scr_fs_write_file(ScrStr *path, ScrStr *data);
void scr_fs_append_file(ScrStr *path, ScrStr *data);
bool scr_fs_exists(ScrStr *path);
void scr_fs_mkdir(ScrStr *path);
/* Files only, like Node's rmSync without `recursive` (a directory throws an
 * EISDIR-coded error; use scr_fs_rmdir for empty directories). */
void scr_fs_rm(ScrStr *path);
void scr_fs_rmdir(ScrStr *path);
ScrArr *scr_fs_readdir(ScrStr *path); /* names, OS order, no "."/".." */

/* The fs option forms (same throw discipline). mkdir_recursive is Node's
 * recursive algorithm (existing-dir target is a no-op; errors report
 * Node's errno at Node's path). rm_opts is rmSync with the recursive/
 * force booleans: force swallows ENOENT, recursive removes trees
 * post-order, a directory without recursive keeps the EISDIR wording
 * divergence. mkdtemp appends the six X's and returns the created path
 * (+1). access takes the F_OK/R_OK/W_OK/X_OK bits. read_fd is a read(2)
 * loop to EOF (Node's readFileSync(fd) shape — the stdin pattern);
 * failures throw Node's no-path message ("EBADF: bad file descriptor,
 * read"). */
void scr_fs_mkdir_recursive(ScrStr *path);
void scr_fs_rm_opts(ScrStr *path, bool recursive, bool force);
/* The maxRetries/retryDelay form: retries EBUSY/EMFILE/ENFILE/ENOTEMPTY/
 * EPERM failures up to maxRetries times with Node's linear backoff
 * (retryDelay ms longer per try); everything else throws immediately. */
void scr_fs_rm_opts_retry(ScrStr *path, bool recursive, bool force, double max_retries, double retry_delay);
ScrStr *scr_fs_mkdtemp(ScrStr *prefix);
void scr_fs_access(ScrStr *path, double mode);
ScrStr *scr_fs_read_fd(double fd);

/* The wider sync fs slice (same throw discipline; `.code` stamped like
 * the rest). unlink/chmod/chown wrap the syscalls 1:1. copyfile copies
 * contents into a created-or-truncated destination carrying the SOURCE's
 * mode; its errors quote both paths ("copyfile 'src' -> 'dest'", Node's
 * shape). write_file_mode is writeFileSync(p, data, { mode }) — the mode
 * applies at creation only. The mkdir *_mode twins take mkdirSync's
 * explicit mode (the recursive walk passes it to every directory it
 * creates). */
void scr_fs_unlink(ScrStr *path);
void scr_fs_chmod(ScrStr *path, double mode);
void scr_fs_chown(ScrStr *path, double uid, double gid);
void scr_fs_copyfile(ScrStr *src, ScrStr *dest);
void scr_fs_rename(ScrStr *oldpath, ScrStr *newpath);
void scr_fs_write_file_mode(ScrStr *path, ScrStr *data, double mode);
void scr_fs_mkdir_mode(ScrStr *path, double mode);
void scr_fs_mkdir_recursive_mode(ScrStr *path, double mode);
/* mkdir({ recursive: true }) answering the first directory created (+1),
 * NULL when none was created (the exception is pending on failure). */
ScrStr *scr_fs_mkdir_recursive_first(ScrStr *path, double mode);

/* Atomics.wait(int32Array, idx, expected, timeoutMs): "not-equal" when
 * the element differs from expected, else a real nanosleep for the
 * timeout and "timed-out" (+1 string either way). scriptc has no
 * threads, so nothing can ever notify — for every compilable program
 * this IS the spec's behavior and "ok" is unreachable (the compiler
 * requires the timeout argument; an infinite wait would be a certain
 * deadlock). Out-of-range indices trap like every bytes access. */
typedef struct ScrBytes ScrBytes; /* full definition below (C11 repeat) */
ScrStr *scr_atomics_wait(ScrBytes *arr, double idx, double expected, double timeout_ms);

/* isatty(3) over an fd (0/1/2): a real boolean — false where Node's
 * non-TTY streams expose undefined (SEMANTICS.md). stdin_destroy is a
 * documented no-op. */
bool scr_process_is_tty(double fd);
bool scr_process_stdio_is_duplex(double fd);
void scr_process_stdin_destroy(void);
void scr_process_stdin_set_raw_mode(bool raw);

/* Terminal width for process.stdout/stderr.columns (fd 1/2):
 * ioctl(TIOCGWINSZ), -1 when the fd is not a TTY or the ioctl refuses —
 * the emitter wraps a non-negative width into the `number | undefined`
 * union's number arm and -1 into its undefined arm (Node's non-TTY
 * `.columns` is undefined). Never throws. */
double scr_process_columns(double fd);

/* Stats values (statSync / fs.promises.stat): an immutable snapshot of
 * stat(2) — follows symlinks, like Node's stat family. scr_fs_stat
 * THROWS like the other sync calls. */
typedef struct ScrStats ScrStats;
typedef struct ScrPromise ScrPromise; /* full section further down */

ScrStats *scr_fs_stat(ScrStr *path);  /* +1, or throws */
ScrStats *scr_fs_lstat(ScrStr *path); /* +1, or throws; NO follow (lstat) */
ScrStats *scr_stats_retain(ScrStats *s);
void scr_stats_release(ScrStats *s);
void *scr_stats_retain_v(void *p);
void scr_stats_release_v(void *p);
bool scr_stats_is_file(ScrStats *s);
bool scr_stats_is_dir(ScrStats *s);
bool scr_stats_is_symlink(ScrStats *s); /* lstat snapshots only */
double scr_stats_size(ScrStats *s);
double scr_stats_mtime_ms(ScrStats *s); /* ms with the ns fraction */
double scr_stats_mode(ScrStats *s);     /* st_mode, file-type bits included */
/* Node's Stats fields by index (the static reads; the table is STATS_FIELD_INDEX in
 * ir/nodes.ts) and the is* predicates by index (STATS_TYPE_INDEX). */
double scr_stats_field(ScrStats *s, double idx);
bool scr_stats_is_type(ScrStats *s, double idx);
ScrStats *scr_fs_stat_try(const ScrStr *path, ScrError **err); /* +1 or NULL + err (+1) */

/* FileHandle (fs/promises.open): an OWNED, refcounted descriptor — NOT
 * the raw fd. The distinction is load-bearing rather than cosmetic: the
 * OS recycles descriptor numbers, so a bare fd that has been closed and
 * reopened elsewhere reads the OTHER file's bytes with no error at all.
 * The handle remembers that it was closed and answers Node's rejection
 * (code EBADF, message "file closed") instead. Closing is idempotent
 * (Node's second close() resolves), and a handle released while still
 * open closes its fd rather than leaking it.
 *
 * scr_fh_open_raw / scr_fh_read_into / scr_fh_close_raw leave a PENDING
 * exception on failure and return a dummy; they are deliberately OUTSIDE
 * MAY_THROW_LIB_FNS, so the emitted code runs no pending check and the
 * settled-promise constructor converts the pending cell into the
 * rejection — the scr_fsp_* invariant, one statement wider. */
typedef struct ScrFileHandle ScrFileHandle;

ScrFileHandle *scr_fh_open_raw(ScrStr *path, ScrStr *flags); /* +1, or NULL + pending */
ScrFileHandle *scr_fh_retain(ScrFileHandle *h);
void scr_fh_release(ScrFileHandle *h);
void *scr_fh_retain_v(void *p);
void scr_fh_release_v(void *p);
/* The fd the handle owns, or -1 once closed (Node's filehandle.fd). */
double scr_fh_fd(ScrFileHandle *h);
/* read(buffer, offset, length, position) — the POSITIONED form: the file
 * position is left unchanged (Node/pread). Returns bytesRead. */
double scr_fh_read_into(ScrFileHandle *h, ScrBytes *buf, double offset, double length, double position);
/* The position:null form — reads from, and advances, the file position. */
double scr_fh_read_cur(ScrFileHandle *h, ScrBytes *buf, double offset, double length);
void scr_fh_close_raw(ScrFileHandle *h);
/* The promise forms (scr_async.c, beside the other fsp wrappers). */
ScrPromise *scr_fsp_open(ScrStr *path, ScrStr *flags);
ScrPromise *scr_fh_close(ScrFileHandle *h);

/* fs/promises: the SAME sync operations, minting an already-settled
 * promise — success fulfills, failure REJECTS with the would-be thrown
 * error (catchable at the await, like Node). The syscall blocks the loop:
 * I/O never interleaves with timers/other fibers (SEMANTICS.md). Implemented in
 * scr_async.c beside the promise machinery (the runtime unit tests link
 * scr_lib.c without the fiber slice). */
ScrPromise *scr_fsp_read_file(ScrStr *path);
ScrPromise *scr_fsp_write_file(ScrStr *path, ScrStr *data);
ScrPromise *scr_fsp_mkdir(ScrStr *path);
ScrPromise *scr_fsp_mkdir_mode(ScrStr *path, double mode);
ScrPromise *scr_fsp_mkdir_recursive(ScrStr *path);
ScrPromise *scr_fsp_mkdir_recursive_mode(ScrStr *path, double mode);
ScrPromise *scr_fsp_unlink(ScrStr *path);
ScrPromise *scr_fsp_rename(ScrStr *oldpath, ScrStr *newpath);
ScrPromise *scr_fsp_chmod(ScrStr *path, double mode);
ScrPromise *scr_fsp_readdir(ScrStr *path);
ScrPromise *scr_fsp_rm(ScrStr *path);
ScrPromise *scr_fsp_rm_opts(ScrStr *path, bool recursive, bool force);
ScrPromise *scr_fsp_stat(ScrStr *path);
/* fs.stat(path, cb): the stat runs now; cb(err, stats) fires on the next
 * loop turn. cb moves in; fn is the per-shape adapter the emitter writes
 * (it builds the Error | null union and calls the typed closure). */
typedef void (*ScrFsStatFn)(ScrClosure *cb, ScrError *err, ScrStats *st);
void scr_fs_stat_cb(ScrStr *path, ScrClosure *cb /*moves*/, ScrFsStatFn fn);

/* ── node:timers/promises (scr_async.c) ──────────────────────────────
 * The promisified pair: a PENDING void promise a one-shot heap timer /
 * the immediate queue fulfills (the armed entry keeps the loop alive
 * until it fires, like Node). Results +1; neither throws. */
ScrPromise *scr_tp_set_timeout(double ms);
ScrPromise *scr_tp_set_immediate(void);

/* ── node:diagnostics_channel (scr_dc.c — linked when the IR carries
 * dc.* libCalls) ─────────────────────────────────────────────────────
 * A process-global name→channel registry; channel handles are 1-based
 * f64 indexes into it (Node's channels are process-lived too, its
 * WeakRef machinery aside — the registry tears down atexit before the
 * RC audit). Subscribers are dyn FUNCTION values, identity-matched by
 * unsubscribe (the underlying closure, so re-boxings of one function
 * still match — JS has ONE function object). publish calls each
 * subscriber of a SNAPSHOT with (message, name); a subscriber's throw
 * propagates out (MAY THROW — the documented divergence from Node's
 * triggerUncaughtException). subscribe/unsubscribe throw Node's
 * ERR_INVALID_ARG_TYPE TypeError for non-function subscribers (MAY
 * THROW). Names and subscriber args are BORROWED; chanName's result +1. */
double scr_dc_channel(ScrStr *name);
/* Checked-dynamic channel handles (scr_dc.c): a box holds the registry id by
 * identity; unbox answers the id (wrong tag: the path-annotated TypeError). */
ScrDyn *scr_dc_channel_dyn(ScrStr *name);
ScrDyn *scr_dc_tracing_channel_dyn(ScrStr *name);
ScrDyn *scr_dc_box_chan(double h);
ScrDyn *scr_dc_box_tc(double h);
double scr_dc_unbox_chan(const ScrDyn *d);
double scr_dc_unbox_tc(const ScrDyn *d);
void scr_dc_dyn_install(void);
void scr_dc_subscribe(ScrStr *name, ScrDyn *cb);
bool scr_dc_unsubscribe(ScrStr *name, ScrDyn *cb);
bool scr_dc_has_subscribers(ScrStr *name);
void scr_dc_publish(double handle, ScrDyn *message);
void scr_dc_chan_subscribe(double handle, ScrDyn *cb);
bool scr_dc_chan_unsubscribe(double handle, ScrDyn *cb);
bool scr_dc_chan_has_subscribers(double handle);
ScrStr *scr_dc_chan_name(double handle);

/* TracingChannel (dc.tracingChannel): a registry entry of the five event
 * channels (tracing:<name>:start|end|asyncStart|asyncEnd|error), handled
 * as a 1-based f64 exactly like Channel. subscribe/unsubscribe walk the
 * handlers object's five event keys (truthy slots route to the per-channel
 * add/remove — a non-function slot throws there, Node's order);
 * unsubscribe answers Node's all-found conjunction. traceSync/traceCallback
 * mirror Node's publish choreography over the checked-dynamic tree: ctx must be an OBJ (the
 * lowering builds the default `{}`), fn/thisArg/args are dyn values (args
 * an ARR of the call arguments); the traced call binds thisArg as the
 * ambient receiver; result/error stamp onto ctx before end/error publish;
 * a traced throw and a subscriber throw both propagate (MAY THROW). All
 * arguments BORROWED; trace results +1 (or NULL with the exception
 * pending). traceCallback wraps args[position] (JS-style negative
 * indexing) in a native wrapper publishing error/result + asyncStart/
 * asyncEnd around the original callback, throwing Node's
 * ERR_INVALID_ARG_TYPE when the slot is not a function. */
double scr_dc_tracing_channel(ScrStr *name);
double scr_dc_tracing_channel_of(double start, double end, double async_start,
                                  double async_end, double error);
double scr_dc_tc_channel(double h, double idx); /* 0=start..4=error */
bool scr_dc_tc_has_subscribers(double h);
void scr_dc_tc_subscribe(double h, ScrDyn *handlers);
bool scr_dc_tc_unsubscribe(double h, ScrDyn *handlers);
ScrDyn *scr_dc_tc_trace_sync(double h, ScrDyn *fn, ScrDyn *ctx, ScrDyn *this_arg, ScrDyn *args);
ScrDyn *scr_dc_tc_trace_callback(double h, ScrDyn *fn, double position, ScrDyn *ctx,
                                  ScrDyn *this_arg, ScrDyn *args);
/* bindStore / runStores (the AsyncLocalStorage integration): per-store
 * SET semantics (a re-bind replaces the transform; a non-function
 * transform means identity); runStores enters every bound store with
 * transform(data), publishes inside the entered contexts, runs fn with
 * thisArg bound and arguments forwarded, and restores in reverse. The
 * tracing choreography enters the start channel's stores around
 * traceSync/traceCallback/tracePromise bodies and the asyncStart
 * channel's around traceCallback's wrapped callback. */
void scr_dc_chan_bind_store(double handle, double als_id, ScrDyn *transform);
bool scr_dc_chan_unbind_store(double handle, double als_id);
ScrDyn *scr_dc_chan_run_stores(double handle, ScrDyn *data, ScrDyn *fn, ScrDyn *this_arg,
                               ScrDyn *args);
/* tracePromise: publishes start, runs fn (throw → error + end + rethrow,
 * NULL result with the exception pending), wraps a non-promise result,
 * publishes end, and returns the REACTION promise (+1) — a fiber that
 * awaits the traced promise, stamps ctx.result/ctx.error, publishes
 * asyncStart/asyncEnd (plus error first on rejection), and settles the
 * result with the passed-through outcome. No-subscriber calls skip the
 * choreography (Node's early exit) but still answer a promise. */
ScrPromise *scr_dc_tc_trace_promise(double h, ScrDyn *fn, ScrDyn *ctx, ScrDyn *this_arg,
                                     ScrDyn *args);

/* ── child_process (scr_child.c) ─────────────────────────────────────
 * The synchronous slice: spawnSync as posix_spawnp + piped utf8 capture +
 * waitpid — blocks until the child is reaped (no zombie can outlive the
 * call). NEVER throws: spawn failure (nonexistent binary, EACCES) is data
 * — has_status false and empty outputs — like Node's `error` property
 * (Node types stdout/stderr null there; divergence in SEMANTICS.md).
 * A signal-killed child also has no status (Node's status: null). */
typedef struct ScrSpawnRes ScrSpawnRes;

ScrSpawnRes *scr_spawn_sync(ScrStr *cmd, ScrArr *args); /* +1, never throws */
/* The options form (cp.spawnSyncOpts): timeout_ms > 0 sends killsignal
 * (a signal NAME; "" = SIGTERM) at the deadline and the result carries
 * error: ETIMEDOUT + the signal — never a throw. stdio modes: stdin 0 =
 * /dev/null, 2 = inherit; stdout/stderr 0 = capture, 1 = ignore, 2 =
 * inherit (non-captured outputs read "" — the documented stance). */
ScrSpawnRes *scr_spawn_sync_opts(ScrStr *cmd, ScrArr *args, double timeout_ms,
                                  ScrStr *killsignal, double in_mode,
                                  double out_mode, double err_mode);
/* The runtime-string stdio entry: the compiler proved the value is
 * "pipe" | "ignore" | "inherit" by type; the mode mapping happens here. */
ScrSpawnRes *scr_spawn_sync_stdio_str(ScrStr *cmd, ScrArr *args, double timeout_ms,
                                       ScrStr *killsignal, ScrStr *stdio);
/* execFileSync/execSync behind one entry: posix_spawn(p) + piped utf8
 * capture + waitpid with Node's exact error shapes — non-zero exit or
 * signal death throws Error("Command failed: <cmd>[\n<stderr>]"), spawn
 * failure throws "spawnSync <file> ENOENT", a timeout SIGTERMs the child
 * and throws "spawnSync <file> ETIMEDOUT" (messages only — Node's
 * status/stdout/stderr error properties don't exist, SEMANTICS.md).
 * shell=true runs /bin/sh -c (args must be ["-c", cmd]); has_input false
 * means the input option is ABSENT (stdin from /dev/null — Node's model
 * for an undefined member), true feeds the bytes to a stdin pipe ("" is
 * the pipe with immediate EOF); cwd "" inherits; has_env false inherits
 * environ, true REPLACES it with the [k,v,...] pairs; timeout_ms <= 0
 * disables; stdout_mode 1 captures / 0 ignores / 2 inherits the parent's
 * fd, plus bit 4 = the CHILD'S STDIN inherits (stdio "inherit"; the
 * flag rides stdout_mode because the signature predates it); stderr_mode
 * 0 captures AND echoes to the parent stderr after completion (Node's
 * no-stdio-option default), 1 captures only, 2 ignores, 3 inherits.
 * Result is the captured utf8 stdout (+1) — "" when nothing captures
 * (Node answers null there; discarded results cannot tell). All args
 * borrowed. */
ScrStr *scr_exec_sync(ScrStr *cmd, ScrArr *args, bool shell, ScrStr *input,
                       bool has_input, ScrStr *cwd, bool has_env, ScrArr *env_pairs,
                       double timeout_ms, double stdout_mode, double stderr_mode);
/* The promisified-execFile capture (cp.execCapture): the same core in the
 * async shape — both streams captured (no echo), Node's ASYNC error
 * messages on the throw paths ("Command failed: <cmd>\n<stderr>" with the
 * unconditional newline, "spawn <file> <ERR>" with .code, timeouts as
 * ordinary SIGTERM command failures). +1 ScrSpawnRes on success (stdout +
 * stderr; status unused). All args borrowed. */
ScrSpawnRes *scr_exec_capture(ScrStr *cmd, ScrArr *args, ScrStr *cwd,
                               bool has_env, ScrArr *env_pairs, double timeout_ms);
ScrSpawnRes *scr_spawn_res_retain(ScrSpawnRes *r);
void scr_spawn_res_release(ScrSpawnRes *r);
void *scr_spawn_res_retain_v(void *p);
void scr_spawn_res_release_v(void *p);
bool scr_spawn_res_has_status(ScrSpawnRes *r);
double scr_spawn_res_status(ScrSpawnRes *r);
ScrStr *scr_spawn_res_stdout(ScrSpawnRes *r); /* +1 */
ScrStr *scr_spawn_res_stderr(ScrSpawnRes *r); /* +1 */
/* Node's `result.output !== null` — false exactly when the spawn itself
 * failed, where v25 derives the streams as `output?.[1]` / `?.[2]` and
 * both therefore read UNDEFINED. The two getters above still hand back
 * "" in that state (every existing reader keeps a valid string); this is
 * the predicate the undefined-armed read consults. */
bool scr_spawn_res_has_output(ScrSpawnRes *r);
/* result.signal — the termination signal's name when a signal killed the
 * child (a timeout's killSignal included), the null arm otherwise; the
 * emitter wraps type-directedly over the has/get pair like status. */
bool scr_spawn_res_has_signal(ScrSpawnRes *r);
ScrStr *scr_spawn_res_signal(ScrSpawnRes *r); /* +1; has_signal only */
/* Node's `error` property: +1 %Error ("spawnSync <file> ENOENT", `code`
 * stamped) when the spawn itself failed, NULL otherwise (the undefined
 * arm — the emitter wraps type-directedly, the envGet convention). */
ScrError *scr_spawn_res_error(ScrSpawnRes *r);

/* argv construction shared by spawnSync and spawn: a NULL-terminated
 * vector borrowing the strings (alive while cmd/args are); free() the
 * vector only. */
char **scr_child_argv(ScrStr *cmd, ScrArr *args);

/* The asynchronous child: spawn starts it immediately (stdio all on
 * /dev/null — the compiler fences everything but { stdio: "ignore" })
 * and registers it with the event loop, which sweeps waitpid(WNOHANG) at
 * quiescence (scr_children_poll) and fires listeners at reap; between
 * turns the loop's sleep waits on a kqueue PROC filter, so an exit wakes
 * it immediately (scr_children_wait; ~1ms polling is the fallback). "exit"
 * fires once with the code (or none — signal death → the null arm);
 * "error" fires ONLY for spawn failure, and with no listener registered
 * it prints the error and exits 1 (Node's unhandled-'error' behavior).
 * Listener callbacks MOVE in and are released when the child settles; a
 * listener registered after settling is released and never fires. The
 * adapters bridge the runtime's fixed firing ABI to the callback's
 * compiled shape: exit_thunk0/err_thunk0 ignore the payload (zero-param
 * listeners), err_thunk_error constructs the %Error instance, and the
 * `(code: number | null)` shape is compiler-emitted (union tags are
 * program data). */
typedef struct ScrChild ScrChild;
/* A piped child-output stream (child.stdout / child.stderr — stdio mode
 * 3): refcounted like the child; 'data' fires one Buffer chunk per
 * read(2) (≤64KB, consumer-driven — no listener, no read: the pipe is
 * the buffer), 'end' fires once at EOF and always BEFORE the child's
 * own 'exit' (Node's pinned ordering; the settle path drains first). A
 * flowing stream (data consumer, not yet EOF) keeps the loop alive. */
typedef struct ScrChildStream ScrChildStream;
/* The data adapter: the chunk arrives BORROWED (multiple listeners see
 * the same chunk); adapters retain what they keep. */
typedef void (*ScrChildStreamDataFn)(ScrClosure *cb, ScrBytes *chunk);
/* signal_name: the termination signal's name (static storage) when a
 * signal killed the child, NULL otherwise — Node's second exit-listener
 * parameter; zero/one-param adapters ignore it. */
typedef void (*ScrChildExitFn)(ScrClosure *cb, bool has_code, double code,
                               const char *signal_name);
typedef void (*ScrChildErrFn)(ScrClosure *cb, ScrStr *msg);

ScrChild *scr_spawn(ScrStr *cmd, ScrArr *args); /* +1, never throws */
/* The options form (cp.spawnOpts): PER-SLOT stdio modes — 0 = ignore
 * (/dev/null), 1 = inherit, 2 = fd (out/err only: out_fd/err_fd dup2
 * into the child's slot, the openSync daemon-log idiom), 3 = pipe
 * (out/err only: the read end becomes the child.stdout/stderr stream);
 * detached = POSIX_SPAWN_SETSID (own session/process group); env
 * REPLACES the child environment when has_env ([k,v,...] pairs); cwd ""
 * = inherit. */
ScrChild *scr_spawn_opts(ScrStr *cmd, ScrArr *args, double in_mode,
                          double out_mode, double err_mode, double out_fd,
                          double err_fd, bool detached, bool has_env,
                          ScrArr *env_pairs, ScrStr *cwd);
ScrChild *scr_child_retain(ScrChild *c);
void scr_child_release(ScrChild *c);
void *scr_child_retain_v(void *p);
void scr_child_release_v(void *p);
void scr_child_on_exit(ScrChild *c, ScrClosure *cb /*moves*/, ScrChildExitFn fn);
void scr_child_on_error(ScrChild *c, ScrClosure *cb /*moves*/, ScrChildErrFn fn);
void scr_child_exit_thunk0(ScrClosure *cb, bool has_code, double code,
                            const char *signal_name);
void scr_child_err_thunk0(ScrClosure *cb, ScrStr *msg);
void scr_child_err_thunk_error(ScrClosure *cb, ScrStr *msg);
/* The stream surface: child.stdout/stderr answer +1 handles (NULL when
 * the slot was not piped — Node's null); listeners MOVE in and release
 * at EOF/exit-cleanup (post-'end' registrations release immediately and
 * never fire, the stdin rule). The runtime-provided data adapters cover
 * the zero-param and (chunk: Buffer) shapes; union-param listeners get
 * compiler-emitted adapters (tags are program data). */
ScrChildStream *scr_child_stream_retain(ScrChildStream *s);
void scr_child_stream_release(ScrChildStream *s);
void *scr_child_stream_retain_v(void *p);
void scr_child_stream_release_v(void *p);
ScrChildStream *scr_child_stdout(ScrChild *c); /* +1, or NULL */
ScrChildStream *scr_child_stderr(ScrChild *c); /* +1, or NULL */
void scr_child_stream_on_data(ScrChildStream *s, ScrClosure *cb /*moves*/,
                               ScrChildStreamDataFn fn, bool once);
void scr_child_stream_on_end(ScrChildStream *s, ScrClosure *cb /*moves*/, bool once);
/* A view of a FOREIGN stream object behind a ReadableStream-typed value: a net.Socket is a stream.Duplex is a stream.Readable, so a
 * socket flowing into a parameter typed ReadableStream is accepted as itself (scr_stream_view.c supplies the ops; the child unit
 * names no socket symbol). The view forwards on/once data and end to the object and keeps it +1. */
typedef struct ScrChildStreamForeign {
  void *(*retain)(void *obj);
  void (*release)(void *obj);
  void (*on_data)(void *obj, ScrClosure *cb /*moves*/, ScrChildStreamDataFn fn, bool once);
  void (*on_end)(void *obj, ScrClosure *cb /*moves*/, bool once);
} ScrChildStreamForeign;
ScrChildStream *scr_child_stream_foreign_new(void *obj, const ScrChildStreamForeign *ops); /* +1, retains obj */
void *scr_child_stream_foreign_obj(const ScrChildStream *s); /* borrowed; NULL for a real child pipe */
/* Registered (constructor) by scr_stream_view.c, linked exactly when the program holds both a socket and a ReadableStream-typed
 * slot. adopt: a dyn handle that is a Readable in Node's hierarchy -> a +1 ScrChildStream view, or NULL. unadopt: a view -> the
 * +1 dyn box of the ORIGINAL object (identity survives the round trip), or NULL for a real child stream. */
extern void *(*scr_dyn_readable_adopt)(const ScrDyn *d);
extern ScrDyn *(*scr_dyn_readable_unadopt)(void *view);
void scr_child_stream_thunk0(ScrClosure *cb, ScrBytes *chunk);
void scr_child_stream_thunk_bytes(ScrClosure *cb, ScrBytes *chunk);
/* Registers the child-stdio handle-dispatch ops (SCR_DYNH_CHILD_STREAM)
 * so a `child.stdout` crossing into `unknown` can be boxed and its
 * on/once("data" | "end") dispatched — emitted main() calls this exactly
 * when the child unit is linked, the scr_net_install story. */
void scr_child_stream_dyn_install(void);
/* The lifecycle members, Node's exact shapes (pinned by the corpus):
 * pid is undefined (has_pid false) exactly on spawn failure; exitCode is
 * null while running / after a signal death, the code after a normal
 * exit, -errno once a spawn failure settled; killed flips on any
 * successful kill() send (signal 0 included); kill answers false after
 * the reap or on spawn failure and throws the Unknown-signal TypeError
 * on bad names (may-throw); unref() drops the child from the loop's
 * keep-alive set (reffed_pending is the loop's liveness half; teardown
 * releases whatever the loop never reaped so the RC audit stays clean). */
bool scr_child_has_pid(ScrChild *c);
double scr_child_pid(ScrChild *c);
bool scr_child_has_exit_code(ScrChild *c);
double scr_child_exit_code(ScrChild *c);
bool scr_child_killed(ScrChild *c);
bool scr_child_kill(ScrChild *c, const ScrStr *signal);
bool scr_child_kill_num(ScrChild *c, double signum);
void scr_child_unref(ScrChild *c);
bool scr_children_reffed_pending(void);
void scr_children_teardown(void);
#ifdef SCR_RC_AUDIT
/* scr_async.c: arms the fatal-exit release of abandoned loop handles (timers,
 * immediates, ticks, children) for the RC audit. Shipping builds: no-op. */
void scr_abandon_arm(void);
#else
#define scr_abandon_arm() ((void)0)
#endif
/* Node's signal-name table (scr_lib.c), shared with child.kill: the
 * resolved signal number, or -1 for names outside the table. */
int scr_signal_from_name(const ScrStr *signal);
/* The reverse walk (spawnSync's result.signal): Node's spelling for the
 * host number, NULL outside the table. Static storage. */
const char *scr_signal_name(int sig);
/* The loop's half: pending() joins the exhaustion test (a live child
 * keeps the process alive, like Node); poll() reaps and fires. wait()
 * takes the loop's quiescent sleep while children are pending — it blocks
 * on the child watch (kqueue on BSD, pidfd epoll on Linux) up to
 * max_wait_ms (the next timer deadline), so a
 * child's NOTE_EXIT wakes the loop immediately; it returns false (and the
 * loop falls back to the ~1ms polling cap) when it can't wake for every
 * pending child: non-kqueue platforms, spawn failures awaiting their
 * first-pass settle, or a child whose exit filter could not be armed. */
bool scr_children_pending(void);
bool scr_children_failed_pending(void);
void scr_children_poll(void);
bool scr_children_wait(double max_wait_ms);

/* ── node:crypto (scr_lib.c) ─────────────────────────────────────────
 * The string-producing slice (Buffers aren't representable): randomUUID
 * (v4, lowercase) and the composed randomBytes(n).toString(enc) — enc is
 * "hex" or "base64" (compiler-fenced). random_string THROWS Node's
 * RangeError on out-of-range sizes; both draw from arc4random_buf. */
ScrStr *scr_crypto_random_uuid(void);
/* ── asymmetric keys (X25519 / Ed25519) ─────────────── */
/* Node's KeyObject for these curves is one 32-byte scalar or point plus
 * which of the two it is; the PEM/DER framing is derived at the export
 * surfaces. Refcounted, and the secret is wiped on the last release.
 * Primitives come from the vendored Monocypher (scr_asym.c). */
#define SCR_CURVE_X25519 0
#define SCR_CURVE_ED25519 1
/* ML-KEM (FIPS 203). Their material is too long for `raw`: a public key keeps
 * the encapsulation key in `secret`, a private one the 64-byte seed (absent
 * when it was imported expanded-only) followed by the decapsulation key. */
#define SCR_CURVE_MLKEM512 3
#define SCR_CURVE_MLKEM768 4
#define SCR_CURVE_MLKEM1024 5
/* Not a curve: a SYMMETRIC secret (createSecretKey). Node's KeyObject
 * spans both, with `type` reading 'secret' instead of 'private'/'public',
 * so one struct spans both here too — the alternative would be a second
 * value-model kind that @types/node gives no way to tell apart (both
 * spellings are just `KeyObject`). The secret is arbitrary-length, so it
 * lives in `secret`/`secret_len` rather than in `raw`, and every
 * asymmetric entry point REFUSES it by curve — the same refusal Node
 * raises (ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE). */
#define SCR_KEY_SECRET 2

typedef struct ScrKeyObject {
  size_t rc;
  int curve;
  bool is_private;
  /* Private asymmetric keys only: `pub` holds the public point. Written only
   * from our own derivation of `raw`, never from input: Ed25519 signing with a
   * point that does not belong to the seed leaks the private key. */
  bool has_pub;
  unsigned char raw[32];
  unsigned char pub[32];
  /* SCR_KEY_SECRET only; NULL otherwise. Wiped on the last release. */
  unsigned char *secret;
  size_t secret_len;
} ScrKeyObject;

ScrKeyObject *scr_keyobj_new(int curve, bool is_private, const unsigned char raw[32]);
ScrKeyObject *scr_keyobj_retain(ScrKeyObject *k);
void scr_keyobj_release(ScrKeyObject *k);
/* The FIXED-LENGTH PKCS#8 (48 byte) and SPKI (44 byte) framings these two
 * curves use; anything else throws Node's TypeError. */
ScrKeyObject *scr_keyobj_from_pkcs8(const unsigned char *der, size_t len);
ScrKeyObject *scr_keyobj_from_spki(const unsigned char *der, size_t len);
void scr_asym_keypair(int curve, unsigned char priv[32], unsigned char pub[32]);
/* False when the peer sent a low-order point (an all-zero secret) — Node
 * throws for that. */
bool scr_asym_dh(unsigned char out[32], const ScrKeyObject *priv, const ScrKeyObject *pub);
void scr_asym_sign(unsigned char sig[64], const ScrKeyObject *key, const unsigned char *msg,
                   size_t n);
bool scr_asym_verify(const unsigned char sig[64], const ScrKeyObject *key,
                     const unsigned char *msg, size_t n);
void scr_asym_public_of(unsigned char pub[32], const ScrKeyObject *key);
void scr_asym_raw_of(unsigned char raw[32], const ScrKeyObject *key);
int scr_asym_curve_of(const ScrKeyObject *key);
bool scr_asym_is_private(const ScrKeyObject *key);
void *scr_keyobj_retain_v(void *k);
void scr_keyobj_release_v(void *k);
/* The scriptc-value layer (libCall targets): borrowed in, +1 out. */
ScrKeyObject *scr_key_from_pkcs8(const ScrBytes *der);
ScrKeyObject *scr_key_from_spki(const ScrBytes *der);
/* ── crypto.publicEncrypt (scr_rsa_pubenc.c) ───────────────────────────
 * One runtime entry for every object-form publicEncrypt call the compiler
 * lowers: `key` and `data` (and `label`, NULL when oaepLabel is absent) are
 * checked-dynamic values, so a PEM string, a Buffer, or an untyped value
 * that holds either, all reach the same code. `padding` is Node's
 * crypto.constants value (1 PKCS1 v1.5, 3 NO_PADDING, 4 OAEP) and `hash`
 * the oaepHash code (1 sha1, 2 sha256, 3 sha384, 4 sha512).
 * NOT a KeyObject: one-shot and stateless, so the key is parsed, used and
 * freed inside the call. Borrowed in, +1 out, NULL + pending on failure;
 * every failure is a catchable Error carrying Node's own message and code. */
ScrBytes *scr_rsa_public_encrypt(const struct ScrDyn *key, const struct ScrDyn *data, double padding, double hash, const struct ScrDyn *label);
/* ── the Cipher / Decipher handle (scr_cipher_value.c) ────────────────
 * OPAQUE: the struct lives in its own unit so the AES primitive beside it
 * (scr_cipher.c) stays free of every runtime type and can be compiled
 * alone against the published vectors. Refcounted; the key schedule and
 * chaining state are wiped on the last release. Args borrowed, results
 * +1. update/final/setAAD/get+setAuthTag all raise Node's own errors for
 * the states Node refuses. */
typedef struct ScrCipher ScrCipher;
ScrCipher *scr_cipher_new_raw(ScrStr *alg, const unsigned char *key, size_t keylen,
                              const unsigned char *iv, size_t ivlen, bool decrypt);
ScrCipher *scr_cipher_new_bytes(ScrStr *alg, ScrBytes *key, ScrBytes *iv, bool decrypt);
/* Keyed by a SECRET KeyObject; lives in scr_asym.c for the same reason
 * scr_hmac_new_key does — it reads ScrKeyObject, and that unit is linked
 * exactly when a keyobj value reaches the IR. */
ScrCipher *scr_cipher_new_key(ScrStr *alg, ScrKeyObject *key, ScrBytes *iv, bool decrypt);
ScrCipher *scr_cipher_retain(ScrCipher *c);
void scr_cipher_release(ScrCipher *c);
void *scr_cipher_retain_v(void *c);
void scr_cipher_release_v(void *c);
ScrCipher *scr_cipher_set_aad(ScrCipher *c, ScrBytes *aad);
ScrBytes *scr_cipher_update(ScrCipher *c, ScrBytes *data);
ScrBytes *scr_cipher_final(ScrCipher *c);
ScrBytes *scr_cipher_get_auth_tag(ScrCipher *c);
ScrCipher *scr_cipher_set_auth_tag(ScrCipher *c, ScrBytes *tag);

/* createSecretKey(bytes | string): a symmetric KeyObject over a COPY of
 * the material (Node reads the buffer once; the caller may overwrite it
 * afterwards). Every length is legal, zero included — Node accepts that. */
ScrKeyObject *scr_key_secret_bytes(const ScrBytes *key);
ScrKeyObject *scr_key_secret_str(const ScrStr *key);
/* Which half a KeyObject is — the POINTER below cannot answer it, since a
 * zero-length secret key has a NULL `secret` too. */
bool scr_keyobj_is_secret(const ScrKeyObject *k);
/* The secret's bytes and length — symmetricKeySize, and what the keyed
 * primitives read. NULL/0 for an asymmetric key. */
const unsigned char *scr_keyobj_secret(const ScrKeyObject *k, size_t *len);
double scr_key_secret_size(const ScrKeyObject *k);
ScrBytes *scr_key_dh(const ScrKeyObject *priv, const ScrKeyObject *pub);
ScrBytes *scr_key_sign(const ScrBytes *msg, const ScrKeyObject *key);
bool scr_key_verify(const ScrBytes *msg, const ScrKeyObject *key, const ScrBytes *sig);
ScrBytes *scr_key_pub_raw(const ScrKeyObject *key);
ScrBytes *scr_key_raw(const ScrKeyObject *key);
ScrKeyObject *scr_key_gen(double curve, bool want_private);
ScrStr *scr_key_jwk_x(const ScrKeyObject *key);
ScrStr *scr_key_jwk_d(const ScrKeyObject *key);
bool scr_key_is_priv(const ScrKeyObject *key);
ScrStr *scr_key_crv(const ScrKeyObject *key);
/* export({ format: "der", type }): `spki` selects SubjectPublicKeyInfo (public
 * keys), otherwise PKCS#8 (private keys). */
ScrBytes *scr_key_export_der(const ScrKeyObject *key, bool spki);
/* The SCR_CURVE_* number of a generateKeyPair type name held in a variable. */
double scr_key_curve_named(const ScrStr *name);
/* crypto.encapsulate: the two halves of ONE encapsulation, the shared key
 * asked first and the ciphertext second (the key.gen invariant). */
ScrBytes *scr_key_encap(const ScrKeyObject *key, bool want_ciphertext);
ScrBytes *scr_key_decap(const ScrKeyObject *key, const ScrBytes *ciphertext);
ScrPromise *scr_key_sign_async(const ScrBytes *msg, const ScrKeyObject *key);
ScrPromise *scr_key_verify_async(const ScrBytes *msg, const ScrKeyObject *key,
                                 const ScrBytes *sig);
ScrPromise *scr_key_gen_async(double curve, bool want_private);
ScrStr *scr_crypto_random_string(double n, ScrStr *enc); /* +1, or throws */
/* The composed createHash(alg).update(data).digest(enc) chain, fused by
 * the compiler (no Hash handle exists). alg is "sha256" | "sha512" |
 * "sha1" and enc "hex" | "base64" — compile-time literals,
 * frontend-fenced (sha1 exists for the RFC 6455 Sec-WebSocket-Accept
 * hash, sha512 for the Noise handshake). Strings hash their UTF-8 bytes
 * (Node's default input encoding; ScrStr storage IS utf8), the bytes form
 * a Buffer/typed array's raw bytes. Borrowed; +1 string. Never throw. */
ScrStr *scr_crypto_hash_digest_str(ScrStr *alg, ScrStr *data, ScrStr *enc);
ScrStr *scr_crypto_hash_digest_bytes(ScrStr *alg, ScrBytes *data, ScrStr *enc);
ScrBytes *scr_crypto_hash_digest_str_raw(ScrStr *alg, ScrStr *data);
ScrBytes *scr_crypto_update_str_enc(const ScrStr *data, const ScrStr *enc);
ScrBytes *scr_crypto_update_bytes_enc(const ScrBytes *data, const ScrStr *enc);
ScrBytes *scr_crypto_hash_digest_bytes_raw(ScrStr *alg, ScrBytes *data);

/* The MATERIALIZED Hash handle — what a program gets when the chain above
 * is broken up (the handle bound to a variable, handed to a function,
 * updated in a loop, returned). Refcounted, MUTABLE: update() appends to
 * the message, digest() hashes what accumulated. Holding the message
 * rather than a compression state is deliberate — it reuses the one-shot
 * digests verbatim, and every input a compiled program hashes is already
 * in memory. update() answers the SAME handle (Node returns `this`), +1
 * for the chained value. Args borrowed; results +1. Never throw except on
 * allocation failure (which traps). */
typedef struct ScrHash {
  size_t rc;
  int alg; /* SCR_HASH_SHA256 | SCR_HASH_SHA512 | SCR_HASH_SHA1 | SCR_HASH_MD5 */
  unsigned char *msg;
  size_t len, cap;
} ScrHash;
#define SCR_HASH_SHA256 0
#define SCR_HASH_SHA512 1
#define SCR_HASH_SHA1 2
/* md5 is a legacy DIGEST, not a security primitive — it is here because
 * wire formats still specify it (WhatsApp's client payload derives its
 * build hash with it). The core already existed for the island crypto
 * shim's one-shot bridge; these handles reach the same function. */
#define SCR_HASH_MD5 3
ScrHash *scr_hash_new(ScrStr *alg);
ScrHash *scr_hash_retain(ScrHash *h);
void scr_hash_release(ScrHash *h);
void *scr_hash_retain_v(void *h);
void scr_hash_release_v(void *h);
ScrHash *scr_hash_update_str(ScrHash *h, ScrStr *data);
ScrHash *scr_hash_update_bytes(ScrHash *h, ScrBytes *data);
ScrBytes *scr_hash_digest_raw_buf(ScrHash *h);
ScrStr *scr_hash_digest_enc(ScrHash *h, ScrStr *enc);

/* Hash's twin for createHmac (RFC 2104): the same accumulate-then-compute
 * handle with a key beside the message. The key is COPIED at construction
 * and WIPED on the last release. Block size is the hash's own — 64 for
 * sha1/sha256, 128 for sha512. */
typedef struct ScrHmac {
  size_t rc;
  int alg;
  unsigned char *msg;
  size_t len, cap;
  unsigned char *key;
  size_t keylen;
} ScrHmac;
ScrHmac *scr_hmac_new_raw(ScrStr *alg, const unsigned char *key, size_t keylen);
ScrHmac *scr_hmac_new_bytes(ScrStr *alg, ScrBytes *key);
ScrHmac *scr_hmac_new_str(ScrStr *alg, ScrStr *key);
/* Keyed by a SECRET KeyObject (createSecretKey); an asymmetric one throws
 * Node's TypeError. Declared here, defined in scr_lib.c — the ScrKeyObject
 * it reads lives in scr_asym.c, which cc.ts links whenever a keyobj value
 * reaches the IR, and this call is only emitted when one does. */
ScrHmac *scr_hmac_new_key(ScrStr *alg, ScrKeyObject *key);
ScrHmac *scr_hmac_retain(ScrHmac *h);
void scr_hmac_release(ScrHmac *h);
void *scr_hmac_retain_v(void *h);
void scr_hmac_release_v(void *h);
ScrHmac *scr_hmac_update_str(ScrHmac *h, ScrStr *data);
ScrHmac *scr_hmac_update_bytes(ScrHmac *h, ScrBytes *data);
ScrBytes *scr_hmac_digest_raw_buf(ScrHmac *h);
ScrStr *scr_hmac_digest_enc(ScrHmac *h, ScrStr *enc);
/* One-shot raw digest/HMAC by algorithm name ("md5" | "sha1" | "sha256")
 * — the island crypto shim's bridge (scr_island.c host hooks). Digest
 * bytes into out (≥32); returns the digest length, 0 for an unknown
 * algorithm. */
size_t scr_crypto_digest_raw(const char *alg, const unsigned char *data, size_t len,
                             unsigned char out[32]);
size_t scr_crypto_hmac_raw(const char *alg, const unsigned char *key, size_t keylen,
                           const unsigned char *data, size_t len, unsigned char out[32]);
/* The composed `new crypto.X509Certificate(data).fingerprint` read (the
 * handle never materializes): the SHA-1 of the DER, uppercase
 * colon-separated — PEM or raw-DER input; anything else throws Node's
 * ERR_OSSL_PEM_NO_START_LINE Error. Borrowed; +1 (may throw). */
ScrStr *scr_crypto_x509_fingerprint(ScrBytes *data);
ScrStr *scr_crypto_x509_fingerprint_str(ScrStr *pem);
/* The Validity window in Node's ASN1_TIME_print shape ("Jul  1 00:00:00
 * 2026 GMT"); same PEM contract as the fingerprint pair. */
ScrStr *scr_crypto_x509_valid_from(ScrBytes *data);
ScrStr *scr_crypto_x509_valid_from_str(ScrStr *pem);
ScrStr *scr_crypto_x509_valid_to(ScrBytes *data);
ScrStr *scr_crypto_x509_valid_to_str(ScrStr *pem);

/* ── node:path (scr_path.c) ──────────────────────────────────────────
 * BOTH of Node's implementations, ported exactly: the scr_path_* family
 * is posix, the scr_path_win32_* family is Node v24's path.win32 (the
 * compiler binds the bare module by TARGET; the path.posix/path.win32
 * namespaces bind their family anywhere). All arguments are BORROWED;
 * every string result is fresh (+1). Nothing throws. join/resolve take
 * the call's variadic arguments packed into ONE string[] (the compiler
 * builds the array literal); the resolves consult getcwd like Node
 * (failure aborts, like process.cwd), the win32 one after the per-drive
 * "=X:" env vars and the posix one through Node's posixCwd() rewrite — on
 * a win32 TARGET that drops the drive indicator, so posix.resolve("a") is
 * "/a" under a `G:\` cwd exactly as it is under "/" (the path.posix
 * namespace is live on every target, so the rule has to be too).
 * basename always receives a suffix — "" (a Node no-op)
 * when the call omitted it. */
ScrStr *scr_path_join(ScrArr *parts);
ScrStr *scr_path_resolve(ScrArr *parts);
ScrStr *scr_path_normalize(ScrStr *path);
ScrStr *scr_path_dirname(ScrStr *path);
ScrStr *scr_path_basename(ScrStr *path, ScrStr *suffix);
ScrStr *scr_path_extname(ScrStr *path);
bool scr_path_is_absolute(ScrStr *path);
ScrStr *scr_path_relative(ScrStr *from, ScrStr *to);
/* posix.toNamespacedPath — the identity (Node: "Non-op on posix
 * systems"). +1 via retain. */
ScrStr *scr_path_to_namespaced_path(ScrStr *path);
/* path.win32.* — Node v24's win32 implementation ported byte-for-byte
 * (backslash output, both slashes on input, UNC/device/drive-letter
 * roots, the reserved device names, the CVE-2024-36139 normalize
 * hardening); join/resolve keep the packed-string[] ABI. On win32
 * TARGETS these back the bare `path` module (Node on Windows IS
 * path.win32); everywhere they are the path.win32 namespace. resolve
 * consults the per-drive "=X:" env vars then the cwd, like Node's.
 * Same borrow/+1 contract as the posix set; nothing throws. */
ScrStr *scr_path_win32_join(ScrArr *parts);
ScrStr *scr_path_win32_resolve(ScrArr *parts);
ScrStr *scr_path_win32_normalize(ScrStr *path);
ScrStr *scr_path_win32_dirname(ScrStr *path);
ScrStr *scr_path_win32_basename(ScrStr *path, ScrStr *suffix);
ScrStr *scr_path_win32_extname(ScrStr *path);
bool scr_path_win32_is_absolute(ScrStr *path);
ScrStr *scr_path_win32_relative(ScrStr *from, ScrStr *to);
ScrStr *scr_path_win32_to_namespaced_path(ScrStr *path);

/* fs.openSync(path, flags) → the raw fd as f64 (Node's string flag
 * grammar; unknown flags throw Node's ERR_INVALID_ARG_VALUE TypeError
 * text, open(2) failures the Node fs error shape), and fs.closeSync(fd)
 * (failure throws the path-less "EBADF: bad file descriptor, close").
 * The pair behind spawn's fd-stdio form. */
/* Node's string flag grammar as open(2) bits; -1 for a flag Node rejects. */
int scr_fs_flag_bits(const ScrStr *flags);
double scr_fs_open(ScrStr *path, ScrStr *flags);
double scr_fs_read_sync(double fd, ScrBytes *buf, double offset, double length);
/* fs.read's positioned read (position < 0: from the current position). */
double scr_fs_read_at(double fd, ScrBytes *buf, double offset, double length, double position);
void scr_fs_close(double fd);

/* The fs error SHAPE, shared with the link-gated fs streams. An fs stream
 * delivers an open(2)/read(2)/write(2) failure as an 'error' EVENT on a
 * later turn, never as a throw, so it needs scr_fs_throw's exact message
 * and `code` as a value — and a second copy of the errno tables is how
 * two spellings of one errno drift apart. scr_fs_err_msg answers a
 * malloc'd message the caller frees and points `code` at the errno name
 * (into `namebuf`, or a literal); `e` must already be translated.
 * scr_fs_errno_xlate is that translation (Windows maps EACCES to Node's
 * EPERM). Borrows path. */
const char *scr_errno_name(int e, char *fallback, size_t cap);
const char *scr_errno_text(int e);
const char *scr_fs_err_path(const ScrStr *path, char *buf /* PATH_MAX */);

/* ── WHATWG URL (scr_url.c) ──────────────────────────────────────────
 * An immutable, refcounted URL value, parsed once at construction. The
 * parser covers the WHATWG algorithm's common ground exactly (see
 * scr_url.c's header comment for the covered surface and the documented
 * divergences: no IDNA, no IPv6, opaque paths verbatim).
 *
 * scr_url_new THROWS a catchable TypeError ("Invalid URL") through the
 * exception cell on unparsable input and returns NULL; the getters never
 * throw (borrowed receiver, +1 string). scr_url_to_path / _str_to_path
 * throw Node's fileURLToPath TypeErrors (non-file scheme, encoded '/',
 * non-empty host); scr_url_from_path resolves against the cwd and never
 * throws. Compiler-emitted pending checks follow every throwing call. */
typedef struct ScrUrl ScrUrl;
void scr_url_dyn_install(void); /* scr_url_dyn.c: the dynamic URL and URLSearchParams handles */

ScrUrl *scr_url_new(ScrStr *input); /* +1, or throws */
ScrUrl *scr_url_new_rel(ScrStr *input, ScrUrl *base); /* +1, or throws */
ScrUrl *scr_url_retain(ScrUrl *u);
void scr_url_release(ScrUrl *u);
void *scr_url_retain_v(void *p);
void scr_url_release_v(void *p);
ScrStr *scr_url_protocol(ScrUrl *u); /* +1 "https:" */
ScrStr *scr_url_host(ScrUrl *u);     /* +1 "host[:port]" (defaults stripped) */
ScrStr *scr_url_hostname(ScrUrl *u); /* +1 port-less host ("" when none) */
ScrStr *scr_url_origin(ScrUrl *u);   /* +1 scheme://host[:port], blob: inner origin, else "null" */
ScrStr *scr_url_pathname(ScrUrl *u); /* +1 */
ScrStr *scr_url_href(ScrUrl *u);     /* +1; also toString() */
ScrStr *scr_url_to_path(ScrUrl *u);      /* +1, or throws */
ScrStr *scr_url_str_to_path(ScrStr *s);  /* +1, or throws */
ScrUrl *scr_url_from_path(ScrStr *path); /* +1; throws on win32 UNC malformations only */
/* Both of the bridge pair's arms as direct entry points (the public pair
 * selects by TARGET at compile time — Node's isWindows): the host-side
 * differential tests exercise either behavior from any platform, like
 * Node's { windows: true } / { windows: false } options on
 * fileURLToPath/pathToFileURL. Reaching for one arm through the PUBLIC
 * pair only works on the host whose target it happens to be. */
ScrStr *scr_url_to_path_w32(ScrUrl *u);        /* +1, or throws */
ScrUrl *scr_url_from_path_w32(ScrStr *path);   /* +1, or throws */
ScrStr *scr_url_to_path_posix(ScrUrl *u);      /* +1, or throws */
ScrUrl *scr_url_from_path_posix(ScrStr *path); /* +1; never throws */

/* ── URLSearchParams (scr_url.c) ─────────────────────────────────────
 * A refcounted, MUTABLE ordered list of decoded (name, value) pairs —
 * the WHATWG application/x-www-form-urlencoded surface. Standalone
 * (scr_sp_new/parse/copy/from_pairs) or the LIVE view of a URL's query
 * (scr_url_search_params — cached on the URL so every read answers the
 * same identity, and every list mutation re-serializes into the URL's
 * query: href reflects immediately; an emptied list drops the '?').
 * Parsing/serialization match Node byte-for-byte: '+' is space, %XX
 * decodes (malformed escapes verbatim, decoded bytes UTF-8-scrubbed to
 * U+FFFD), serialization keeps [A-Za-z0-9*\-._], space → '+', uppercase
 * %XX otherwise. sort() is stable, by UTF-16 code units. Only
 * scr_sp_from_pairs throws (ERR_INVALID_TUPLE on a non-[name, value]
 * row); everything else never does. */
typedef struct ScrSearchParams ScrSearchParams;

ScrSearchParams *scr_sp_new(void);              /* +1 empty list */
ScrSearchParams *scr_sp_parse(ScrStr *init);    /* +1; strips ONE leading '?' */
ScrSearchParams *scr_sp_copy(ScrSearchParams *src); /* +1 snapshot */
ScrSearchParams *scr_sp_from_pairs(ScrArr *pairs);
ScrSearchParams *scr_sp_from_dyn(const ScrDyn *d);   /* +1 from a checked-dynamic init, or NULL with the exception pending */  /* +1, or throws (string[][] rows) */
/* The record-literal init desugar: append (name, value), answer sp +1. */
ScrSearchParams *scr_sp_with(ScrSearchParams *sp, ScrStr *name, ScrStr *value);
ScrSearchParams *scr_sp_retain(ScrSearchParams *sp);
void scr_sp_release(ScrSearchParams *sp);
void *scr_sp_retain_v(void *p);
void scr_sp_release_v(void *p);
ScrSearchParams *scr_url_search_params(ScrUrl *u); /* +1 live cached view */
ScrStr *scr_url_search(ScrUrl *u);                 /* +1 "?..." or "" */
ScrStr *scr_url_hash(ScrUrl *u);                   /* +1 "#..." or "" */
ScrStr *scr_url_port(ScrUrl *u);                   /* +1 digits or "" */
ScrStr *scr_url_username(ScrUrl *u);               /* +1 */
ScrStr *scr_url_password(ScrUrl *u);               /* +1 */
void scr_url_set_protocol(ScrUrl *u, ScrStr *value); /* WHATWG protocol setter */
void scr_url_set_part(ScrUrl *u, double part, ScrStr *value); /* the other setters: 0 pathname 1 search 2 hash 3 port 4 hostname 5 host 6 username 7 password 8 href; href throws */
void scr_sp_append(ScrSearchParams *sp, ScrStr *name, ScrStr *value);
void scr_sp_set(ScrSearchParams *sp, ScrStr *name, ScrStr *value);
void scr_sp_delete(ScrSearchParams *sp, ScrStr *name);
void scr_sp_delete_value(ScrSearchParams *sp, ScrStr *name, ScrStr *value);
ScrStr *scr_sp_get(ScrSearchParams *sp, ScrStr *name);     /* +1 first value, or NULL */
ScrArr *scr_sp_get_all(ScrSearchParams *sp, ScrStr *name); /* +1 string[] */
bool scr_sp_has(ScrSearchParams *sp, ScrStr *name);
bool scr_sp_has_value(ScrSearchParams *sp, ScrStr *name, ScrStr *value);
void scr_sp_sort(ScrSearchParams *sp);
double scr_sp_size(ScrSearchParams *sp);
ScrStr *scr_sp_to_string(ScrSearchParams *sp); /* +1 urlencoded serialization */
/* Index-walk iteration (the compiler's for-of/forEach desugar re-reads
 * scr_sp_size each pass — live, like the spec's index-based iterator). */
ScrStr *scr_sp_key_at(ScrSearchParams *sp, double i); /* +1; "" out of range */
ScrStr *scr_sp_val_at(ScrSearchParams *sp, double i); /* +1; "" out of range */

/* ── ES Symbol values (scr_symbol.c — linked only when the IR uses the
 * symbol surface) ─────────────────────────────────────────────────────
 * A symbol is a runtime-unique IDENTITY: the pointer IS the identity
 * (`===` is a pointer compare; every scr_sym_new allocation is a distinct
 * symbol even for equal descriptions — JS exactly). Heap, refcounted,
 * IMMUTABLE; holds at most two strings (description + registry key), so
 * never part of a cycle, no trace. Symbol.for's global registry interns
 * per KEY (byte equality) and is spec-permanent — entries are never
 * evicted; an atexit cleanup (registered at first use, so LIFO runs it
 * BEFORE scr_init's RC audit) releases the chain so audited string counts
 * stay exact. None of these throw. */
typedef struct ScrSym ScrSym;

ScrSym *scr_sym_new(ScrStr *desc); /* borrows desc (NULL = no description); +1 fresh identity */
ScrSym *scr_sym_new_tagged(ScrStr *desc, ScrStr *site); /* as scr_sym_new, remembering the creation site */
ScrSym *scr_sym_new_anon_tagged(ScrStr *site);
const ScrStr *scr_sym_site(const ScrSym *s); /* the creation site, or NULL when untagged */
ScrSym *scr_sym_for(ScrStr *key);  /* borrows key; +1 on the interned per-key symbol */
ScrSym *scr_sym_wellknown(ScrStr *name);  /* borrows name ("dispose", "iterator", ...); the immortal well-known symbol Symbol.<name>, +1 */
const char *scr_sym_wellknown_of(const ScrSym *s);  /* the well-known name of s, or NULL */
ScrSym *scr_sym_retain(ScrSym *s);
void scr_sym_release(ScrSym *s);
void *scr_sym_retain_v(void *p);
void scr_sym_release_v(void *p);
ScrStr *scr_sym_desc(ScrSym *s);      /* +1 description, or NULL when absent */
ScrStr *scr_sym_key_for(ScrSym *s);   /* +1 registry key, or NULL (not registered) */
ScrStr *scr_sym_to_string(ScrSym *s); /* +1 "Symbol(desc)" ("Symbol()" when absent) */

/* ── node:os (scr_lib.c) ─────────────────────────────────────────────
 * os.platform() lowers to scr_process_platform. homedir is $HOME else
 * getpwuid(3) (failure aborts); tmpdir is Node's $TMPDIR/$TMP/$TEMP
 * cascade else /tmp, one trailing slash trimmed. Both +1 fresh. */
ScrStr *scr_os_homedir(void);
ScrStr *scr_os_tmpdir(void);
ScrStr *scr_os_release(void); /* uname(2) release — +1 fresh */
ScrStr *scr_os_type(void);    /* uname(2) sysname — +1 fresh */
double scr_os_totalmem(void); /* total physical memory, bytes */
/* os.userInfo()'s field trio (pw_name / pw_shell / pw_dir — the passwd
 * home, not the $HOME cascade). +1 fresh; abort on lookup failure. */
ScrStr *scr_os_user_name(void);
/* os.userInfo()'s uid/gid. NOT process.getuid/getgid: those two are
 * ABSENT from Node's process object on Windows, so calling them is a
 * TypeError there — while os.userInfo() answers -1 for both and returns
 * a complete record. Sharing one entry point made every os.userInfo()
 * call on Windows throw. POSIX answers getuid(2)/getgid(2), which is
 * what the shared entry point already answered. */
double scr_os_user_uid(void);
double scr_os_user_gid(void);
/* True where Node's os.userInfo().shell is null rather than a string:
 * uv_os_get_passwd leaves pw_shell unset on Windows. The HOST decides,
 * not the build — the compiler cross-compiles, so the record's shell arm
 * is selected by a branch on this and not by a build-time constant. */
bool scr_os_user_shell_null(void);
ScrStr *scr_os_user_shell(void);
ScrStr *scr_os_user_homedir(void);

/* fs.readdirSync(path, { withFileTypes: true }): one readdir pass
 * snapshotting name + entry kind (scr_lib.c) — the emitter walks it to
 * assemble the typed Dirent record rows inline. Entry kinds use libuv's
 * UV_DIRENT encoding (1 file, 2 dir, 3 link, 4 fifo, 5 socket, 6 char,
 * 7 block, 0 unknown); a DT_UNKNOWN d_type falls back to lstat(2) —
 * Node's own getDirents rule. OS order, no "."/"..". scr_fs_scandir
 * throws Node's scandir errno error and answers NULL then; the name
 * accessor returns +1. */
typedef struct ScrScandir ScrScandir;
ScrScandir *scr_fs_scandir(ScrStr *path); /* or throws (NULL) */
size_t scr_fs_scandir_count(const ScrScandir *s);
ScrStr *scr_fs_scandir_name(const ScrScandir *s, size_t i); /* +1 */
double scr_fs_scandir_type(const ScrScandir *s, size_t i);
void scr_fs_scandir_free(ScrScandir *s);

/* os.networkInterfaces(): a getifaddrs(3) snapshot (scr_lib.c) the emitter
 * walks to build the typed Dict<NetworkInterfaceInfo[]> record inline. Row
 * selection and fields follow libuv/Node (IFF_UP && IFF_RUNNING,
 * AF_INET/AF_INET6; internal = IFF_LOOPBACK; MAC from the link-level
 * sibling entry, zeros when absent; cidr = address/<netmask prefix>, NULL
 * for a split netmask — Node's null). String accessors return +1; a
 * getifaddrs failure yields an empty snapshot. */
typedef struct ScrIfaddrs ScrIfaddrs;
ScrIfaddrs *scr_os_ifaddrs(void);
size_t scr_os_ifaddrs_count(const ScrIfaddrs *s);
ScrStr *scr_os_ifaddrs_name(const ScrIfaddrs *s, size_t i);
ScrStr *scr_os_ifaddrs_address(const ScrIfaddrs *s, size_t i);
ScrStr *scr_os_ifaddrs_netmask(const ScrIfaddrs *s, size_t i);
ScrStr *scr_os_ifaddrs_family(const ScrIfaddrs *s, size_t i); /* "IPv4"/"IPv6" */
ScrStr *scr_os_ifaddrs_mac(const ScrIfaddrs *s, size_t i);
bool scr_os_ifaddrs_internal(const ScrIfaddrs *s, size_t i);
bool scr_os_ifaddrs_ipv6(const ScrIfaddrs *s, size_t i);
ScrStr *scr_os_ifaddrs_cidr(const ScrIfaddrs *s, size_t i); /* +1 or NULL */
double scr_os_ifaddrs_scopeid(const ScrIfaddrs *s, size_t i);
void scr_os_ifaddrs_free(ScrIfaddrs *s);

/* ── JSON + dynamic values (scr_json.c) ─────────────────────────────
 * A dyn value — the compiled form of `unknown` — is a refcounted JSON dyn
 * tree: the result of JSON.parse, inert until a CHECKED CAST validates it
 * against a static type. The compiler emits the validation walkers
 * (sc_dc_* builders / sc_dm_* match predicates) and the type-directed
 * stringify serializers (sc_jw_*) per program; this runtime slice provides
 * the checked-dynamic tree itself, the RFC 8259 parser, the shared failure path
 * (scr_dyn_check_fail), and the output buffer the serializers append to.
 *
 * Ownership: the checked-dynamic tree owns its children (strings, items, entry keys+values);
 * releasing the root releases the tree recursively. scr_json_parse borrows
 * the text and returns +1 — or THROWS a catchable string shaped like Node's
 * V8 messages ("Unexpected end of JSON input"; approximate fidelity, see
 * SEMANTICS.md) and returns NULL. scr_dyn_obj_get returns a BORROWED
 * member (the compiler's builders retain what they extract themselves).
 */

/* The bigint payload a SCR_DYN_BIG box carries (full definition far
 * below — the C11 repeated typedef this file already uses for the
 * DataView setter). Declared HERE because ScrDyn names it. */
typedef struct ScrBigInt ScrBigInt;

typedef enum {
  SCR_DYN_NULL,
  SCR_DYN_BOOL,
  SCR_DYN_NUM,
  SCR_DYN_STR,
  SCR_DYN_ARR,
  SCR_DYN_OBJ,
  /* The undefined VALUE. Never produced by the parser (JSON text has no
   * undefined) — it enters the checked-dynamic tree through index-signature overflow reads
   * (a missing key), optional-chain unit paths on dyn results, and the
   * compiler's static→dyn converters (an undefined-armed union's unit
   * arm). One immortal instance (scr_dyn_undefined); JSON serialization
   * drops object members holding it and prints null for array slots,
   * exactly Node. dynCheck matches it against exactly the undefined arm. */
  SCR_DYN_UNDEF,
  /* A Uint8Array/Buffer VALUE. Never produced by the parser — it enters
   * the checked-dynamic tree through the compiler's static→dyn converters (a bytes<u8>
   * value flowing into an `unknown` slot: stdin chunks passed to
   * unknown-typed helpers). Holds a RETAINED ScrBytes payload — the SAME
   * one the static side holds (scr_dyn_new_bytes_ref): typed arrays are
   * the one composite whose two representations are the same refcounted
   * object, so the boundary shares instead of copying and an element
   * write through the dyn value lands on the caller's buffer, exactly
   * Node. (Arrays and records cannot do this — different representations
   * — so those copy and carry `static_copy` instead.) An element WRITE
   * goes through scr_dyn_key_set's bytes arm: an in-range canonical index
   * stores through the width's own coercion, an out-of-range one is JS's
   * silent no-op. typeof answers "object" (kind tests all miss), String()
   * joins the elements ("1,2,3" — Uint8Array.prototype.toString), JSON
   * serializes the index-keyed object form ({"0":1}), and dynCheck
   * extracts a fresh copy against a Uint8Array target (the one direction
   * that still copies — declared in estado-aliasing.md). */
  SCR_DYN_BYTES,
  /* A FUNCTION value. Never produced by the parser — it enters the checked-dynamic tree
   * through the compiler's static→dyn converters (a typed closure flowing
   * into an `unknown` slot: `mustCall(fn)`-style untyped JS helpers). Owns
   * a ScrClosure plus a compiler-emitted CALL THUNK that validates dyn
   * arguments into the closure's declared parameter types (per-arg
   * dynCheck — JS arity semantics: extra args ignored, missing args are
   * the undefined dyn value) and converts the result back to a dyn value.
   * `sig` is the compiler's interned signature key: dynCheck against an
   * IDENTICAL function type unwraps the closure directly; any other
   * (adaptable) function target wraps the box in a per-target adapter
   * closure. typeof answers "function", truthiness is true, String()
   * renders the native-code form (source text is gone — SEMANTICS.md),
   * JSON serialization treats it like undefined (dropped from objects,
   * null in arrays), and util.inspect prints [Function: name]. */
  SCR_DYN_FUNC,
  /* A NATIVE HANDLE value (httpReq/httpRes/netSocket crossing the checked-
   * dynamic boundary — `server.on('request', mustCall((req, res) => ...))`
   * makes the listener dyn, so the event tuple must box). Never produced
   * by the parser — it enters the checked-dynamic tree through the compiler's static→dyn
   * converters and the per-target function adapters. Boxes by REFERENCE
   * (a retained pointer + a handle-type tag): handles are stateful I/O
   * objects, so identity is the HANDLE, not the box — strict equality
   * compares (tag, pointer), and dynCheck against the same handle type
   * unwraps the pointer (+1) instead of copying. Member CALLS and the
   * property reads/writes with static equivalents dispatch through a
   * per-tag ops table (scr_dyn_handle_install — scr_http.c/scr_net.c
   * register at main(), the vtable-stamp story) onto the SAME entry
   * points the static lowerings use; unknown members meet the loud
   * "not supported yet" ladder, never a silent wrong answer. typeof
   * answers "object", truthiness is true, String() renders
   * "[object Object]" (Object.prototype.toString — Node's answer for
   * these classes), JSON serialization and util.inspect fence loudly. */
  SCR_DYN_HANDLE,
  /* A PROMISE value. Never produced by the parser — it enters the checked-dynamic tree
   * through the compiler's static→dyn converters (a promise flowing into
   * an `any`/`unknown` slot: the traced-function boundary of
   * dc.tracingChannel.tracePromise, a dyn-boxed async closure's return).
   * Boxes by REFERENCE (a retained ScrPromise + the boundary contract
   * that a dyn-crossing promise settles with a dyn payload: promise<dyn>
   * boxes its ScrPromise directly, other inner types box an ADAPTER
   * promise whose emitted settle callback converts the payload — see
   * scr_dyn_new_promise_adapting). Identity is the PROMISE, not the box
   * (strict equality compares the pointers; Promise.resolve identity
   * survives one crossing, a re-boxed typed promise mints a fresh
   * adapter — SEMANTICS.md). typeof answers "object", truthiness is
   * true, String() renders "[object Promise]" (Object.prototype.toString
   * — promises have no own toString), JSON serialization writes {} (no
   * own enumerable properties, exactly Node), and util.inspect fences
   * loudly. The dyn→promise edge is NOT visible to the cycle collector
   * (the dyn→closure stance): a cycle THROUGH a dyn-boxed promise is
   * merely never collected. */
  SCR_DYN_PROMISE,
  /* An ISLAND (engine-held) value — the jsval→dyn crossing. Never
   * produced by the parser — it enters the checked-dynamic tree through the gated
   * constructor scr_dyn_from_jsval (scr_island.c): an 'any'-typed value
   * flowing into an 'unknown'/'object'/JS-residue slot. Boxes by
   * REFERENCE (a retained ScrJsval cell). The constructor SCALAR-
   * NORMALIZES: engine numbers/strings/booleans/null/undefined convert
   * to the native dyn kinds at wrap time, so JSVAL nodes only ever hold
   * engine objects, arrays, and functions (plus the symbol/bigint edge —
   * kinds the checked-dynamic tree cannot represent at all). Identity is the CELL's
   * engine value: strict equality routes to the engine's === (two wraps
   * of one engine value compare equal), and scr_jsval_from_dyn unwraps
   * the SAME cell back (+1) — the boundary is identity-preserving for
   * engine-born values. typeof/truthiness/String() route to the engine
   * per use (scr_dyn_jsval_ops); every dyn walk without an armed route
   * (JSON, structuredClone, deepStrictEqual, inspect, keyed access,
   * calls, iteration) throws the LOUD "not supported yet" ladder — never
   * a silent wrong answer. The dyn→cell edge is NOT visible to the cycle
   * collector (the dyn→closure stance): a cycle dyn → cell → engine
   * object → host closure → dyn is merely never collected (the
   * documented cross-boundary-cycle divergence). */
  SCR_DYN_JSVAL,
  /* A CLASS INSTANCE held by reference — the `object` kind's crossing
   * (`const u: unknown = new Thing()`, a class-armed union handed to a
   * user type predicate's `unknown` parameter). Never produced by the
   * parser; it enters through the compiler's static→dyn converters.
   *
   * Boxes by REFERENCE, exactly the HANDLE stance and for the same
   * reason: a class instance is a mutable, refcounted JS object, so the
   * boundary must not copy it. Identity is the INSTANCE — strict
   * equality compares the object pointers, and dynCheck against a class
   * the instance is an instance OF unwraps that very pointer (+1). The
   * round trip unbox(box(x)) == x therefore holds, which is what makes
   * `if (this.inFlight.get(key) === created)` answer the way Node does.
   *
   * `cls` is a compiler-emitted STATIC descriptor (never freed, never
   * owned) carrying the class's preorder interval, whether its instances
   * carry the rc+vt hierarchy prefix, its display name, and its `_v` RC
   * adapters — the same facts (ClassMeta's pre/post/hierarchy and the
   * rcAdapters table) every other class lowering reads, so the box
   * cannot disagree with `instanceof` or with a static release.
   *
   * The instance is OPAQUE through the box: the checked-dynamic tree has
   * no member table for a C struct, so keyed reads/writes, calls,
   * iteration, JSON, structuredClone, util.inspect and String() all meet
   * the loud "not supported yet" ladder rather than a fabricated shape,
   * or a wrong "[object Object]" for a class that overrides toString.
   * typeof answers "object" and truthiness is true — the two answers no
   * layout is needed for. What the box IS for is CARRYING the value
   * across a boundary and handing it back narrowed.
   *
   * The dyn→instance edge is NOT visible to the cycle collector, and it
   * is the ONE dyn edge that stayed that way when ScrDyn became a node:
   * whether a shape carries a cycle header is the emitter's per-shape
   * grading, most shapes are graded acyclic and plain calloc'd, and no
   * runtime test distinguishes the two — so visiting one would read and
   * write the 32 bytes before the allocation. Trial deletion treats it as
   * an external root, so nothing dangles, and a cycle THROUGH a dyn-boxed
   * instance is merely never collected (documented divergence, and the
   * arming case for the exit audit). A BORROWED pointer was the alternative and is unsound
   * here: a dyn value outlives no particular scope — it can be stored in
   * a global, returned, or captured — so the box owns a strong
   * reference.
   *
   * Enum position: LAST — the LLVM backend hardcodes the kind numbers,
   * so a new kind APPENDS and nothing renumbers. */
  SCR_DYN_OBJINST,
  /* An ARRAYBUFFER value. Never produced by the parser — it enters the
   * checked-dynamic tree through the compiler's static→dyn converters (a
   * `bytes<buf>` value flowing into an `unknown` slot: the `ArrayBuffer`
   * arm of a media union). Holds a RETAINED ScrBytes payload whose
   * `elem` is SCR_BYTES_BUF — the SAME object the static side holds, so
   * the crossing SHARES exactly as SCR_DYN_BYTES does and a
   * `new Uint8Array(buf)` view taken on either side aliases the other.
   *
   * A DISTINCT KIND from SCR_DYN_BYTES rather than an `elem` tag on it,
   * and the reason is worth stating where the next reader will meet it.
   * An ArrayBuffer answers almost nothing a typed array answers: it has
   * no `length` (only `byteLength`), no index properties, no elements to
   * join, it is not iterable, and it is not a valid chunk for any write
   * on any handle. SCR_DYN_BYTES is asked those questions in some sixty
   * places, and every one of them would have needed an element test it
   * could silently forget. Two kinds make the sixty exclude an
   * ArrayBuffer by construction and make the handful that SHOULD accept
   * one say so by name. dynMatch is the sharp case: it tests the KIND
   * only, so one shared kind would have let a `Uint8Array` match an
   * `ArrayBuffer` union arm and given the union the wrong tag — a wrong
   * answer, not a fence.
   *
   * typeof answers "object", truthiness is true, String() renders
   * "[object ArrayBuffer]" (Object.prototype.toString — ArrayBuffer has
   * no own toString), JSON serializes {} (no own enumerable
   * properties), util.inspect prints Node's
   * `ArrayBuffer { [Uint8Contents]: <..>, [byteLength]: n }`, the only
   * modeled keyed read is `byteLength` (everything else, `length` and
   * every index included, is the undefined singleton — exactly Node),
   * iteration throws Node's not-iterable TypeError, structuredClone
   * copies, and dynCheck against an ArrayBuffer target hands back the
   * SAME payload retained (identity survives, the reference stance the
   * shared representation already commits to).
   *
   * Enum position: LAST — the LLVM backend hardcodes the kind numbers,
   * so a new kind APPENDS and nothing renumbers. */
  SCR_DYN_ARRBUF,
  /* A BIGINT value. Never produced by the parser (JSON text has no
   * bigint) — it enters the checked-dynamic tree through the compiler's
   * static→dyn converters: a `bigint` value flowing into an
   * `unknown` slot, the return of a dyn-boxed `() => bigint`, and a
   * `bigint`-armed union re-entered from a dyn.
   *
   * A PRIMITIVE, and that is the whole design note. The four kinds added
   * before this one (HANDLE, PROMISE, OBJINST, ARRBUF) are all reference
   * values, and the stance they share — identity is the pointer, the
   * payload is opaque, everything unmodeled fences — is WRONG here in
   * three places that answer rather than refuse:
   *
   *   • truthiness is VALUE-dependent: `0n` is falsy. Every other
   *     non-scalar kind is unconditionally true, so inheriting that
   *     answer would make `if (u)` take the wrong branch in silence.
   *   • `===` compares by VALUE: `box(1n) === box(1n)` is true in
   *     Node. The reference kinds compare pointers, and two boxes of one
   *     digit string are two pointers, so the pointer answer is a wrong
   *     boolean rather than an approximate one.
   *   • `typeof` is "bigint" — its own answer, shared with no
   *     other kind, which is precisely why this is a kind and not a flag
   *     on an existing one.
   *
   * String() renders the DIGITS ("5", not "5n" — String(5n) drops the
   * suffix; util.inspect keeps it). JSON.stringify THROWS Node's
   * "Do not know how to serialize a BigInt" TypeError, which is why
   * bigint is absent from isJsonSafeType and must stay absent.
   * structuredClone copies the value (bigints are cloneable).
   * A property READ meets the loud ladder: an unknown property really is
   * undefined in Node, but `toString`/`valueOf`/`constructor` are not,
   * and the box carries no prototype to tell them apart — answering
   * undefined for a method Node returns would be the silent wrong answer.
   *
   * The payload is a RETAINED ScrBigInt, released — like the JSVAL
   * cell and the PROMISE — through an INSTALLED ops table
   * (ScrDynBigOps, scr_bigint.c), so this always-linked core never
   * references the gated bigint unit. The gating is exact rather than
   * lucky: a program cannot hold a SCR_DYN_BIG without having produced a
   * bigint, and producing one links scr_bigint.c.
   *
   * Enum position: LAST — the LLVM backend hardcodes the kind numbers,
   * so a new kind APPENDS and nothing renumbers. */
  SCR_DYN_BIG,
  /* A MAP (or SET) value. Never produced by the parser — it enters the
   * checked-dynamic tree through the compiler's static→dyn converters: a
   * `Map`/`ReadonlyMap`/`Set` flowing into an `unknown` slot, and — the
   * motivating crossing — a RECORD FIELD of map type inside a value
   * carried through `unknown` (zapo's `getCollectionState`,
   * `getCollectionStates` and `setCollectionStates`, whose returned and
   * accepted records each carry a `ReadonlyMap`).
   *
   * Holds a RETAINED ScrMap — the SAME object the static side holds, so
   * the crossing SHARES (the OBJINST / ARRBUF reference stance) — PLUS
   * the compiler-interned TYPE KEY of the IR type it was boxed from, a
   * static emitted literal exactly like the FUNC box's `sig`.
   *
   * THE TYPE KEY IS LOAD-BEARING, AND HERE IS THE MEASUREMENT THAT SAYS
   * SO. ScrMap carries key_kind, val_kind and three RC hooks, and
   * NOTHING that names an IR type. `Map<string, number>` and
   * `Set<string>` both emit, byte for byte,
   *
   *     scr_map_new(SCR_MAP_KEY_STR, SCR_MAP_VAL_F64, NULL, NULL, NULL)
   *
   * so every field that could serve as a tag is equal for two values JS
   * does not even give the same methods. Without the key, `u as
   * Map<string, number>` over a boxed `Set<string>` would pass the kind
   * test, unwrap, and answer the Set's UNUSED f64 value slot from
   * `m.get(k)` — a number where Node throws `TypeError: m.get is not a
   * function`. A silent wrong answer, which is worse than the refusal it
   * replaces. With the key, that cast throws the path-annotated dynCheck
   * TypeError at the boundary. (`Map<string, Uint8Array>` vs
   * `Map<string, string>` collide on (key_kind, val_kind) too and differ
   * only in RC hooks, which are per-shape emitted statics and not a type
   * identity.)
   *
   * dynMatch is therefore a strcmp on the key, exactly as the FUNC arm
   * matches on `sig`; dynCheck is that test plus a retained unwrap, so
   * identity survives the round trip.
   *
   * BEHAVIOUR, and the split between exact and loud. typeof answers
   * "object" and truthiness is unconditionally true (a Map is a JS
   * object — the two answers that need no layout). String() renders
   * "[object Map]" / "[object Set]" (Object.prototype.toString — neither
   * has an own toString). JSON.stringify serializes {} — Node exactly,
   * since neither has own enumerable properties. Everything else meets
   * the LOUD LADDER: a keyed read, an index, `size`, `get`, `has`,
   * iteration and structuredClone all refuse by name rather than answer.
   * That is deliberate, and it is the lesson estado-dynfunc.md 3.5 left:
   * boxing a Map as SCR_DYN_OBJ with no entries gets JSON.stringify and
   * Object.keys exactly right and then answers `undefined` for
   * `m.get(k)`, which is a wrong answer with a later, misattributed
   * throw. A distinct kind makes the sixty readers of SCR_DYN_OBJ
   * exclude a Map by construction.
   *
   * The dyn→map edge is NOT visible to the cycle collector — the OBJINST
   * stance, and for the OBJINST reason: whether a map allocates with the
   * collector header is the emitter's per-type grading (`val_trace`
   * non-NULL), no runtime test distinguishes the two, and visiting an
   * unheadered one would read the 32 bytes before the allocation. Trial
   * deletion treats it as an external root, so nothing dangles; a cycle
   * THROUGH a dyn-boxed map is merely never collected.
   *
   * Enum position: LAST — the LLVM backend hardcodes the kind numbers,
   * so a new kind APPENDS and nothing renumbers. */
  SCR_DYN_MAP,
  /* A JS PROXY: `new Proxy(target, handler)`. The box owns +1 on both (traced:
   * a cycle through a proxy collects like any other). Every property operation
   * the dyn tree performs on it — keyed read/write, `in`, delete, own keys,
   * a call, a method invocation — runs the handler's trap with the target as
   * the first argument, or the operation on the target when the handler has no
   * such trap (scr_dyn_proxy_*). `strict` records whether the creating code was
   * strict: a falsish `set`/`deleteProperty` trap answer throws there and is
   * silent in sloppy code. Enum position: after SCR_DYN_MAP — the LLVM backend
   * hardcodes kind numbers, so a new kind appends. */
  SCR_DYN_PROXY,
  /* NOT A KIND. The count, so per-kind tables size themselves and a new
   * kind cannot silently overrun one. It exists because adding
   * SCR_DYN_MAP DID overrun one: the RC audit's `scr_dyn_live_by_kind`
   * and its name table were both spelled `[SCR_DYN_BIG + 1]`, so the
   * first Map boxed under SCR_RC_AUDIT wrote one long past the end of a
   * file-scope array and read one past the end of another. Nothing in a
   * default build touches those two lines, so every gate in this project
   * stayed green for it — which is precisely why the bound is now derived
   * and not written out again. Append new kinds ABOVE this. */
  SCR_DYN_KIND_COUNT,
} ScrDynKind;

/* The per-class BOXING DESCRIPTOR carried by a SCR_DYN_OBJINST box: one
 * compiler-emitted static per class that is ever boxed, in the emitted
 * TU. Every field is derived from a fact the class lowering already owns
 * — pre/post/vt from the emitter's ClassMeta (the same preorder
 * numbering `instanceof` compares against) and retain/release from the
 * rcAdapters table (the same pair a container slot would use) — so there
 * is no second copy of the class's facts to drift. */
typedef struct ScrDynClass {
  const char *name;  /* display name for error texts ("Readable") */
  size_t pre, post;  /* the class's own preorder interval */
  /* True when instances carry the two-word rc+vt hierarchy prefix, i.e.
   * the class has a base, has a subclass, or is the runtime emitter.
   * Then the instance's OWN position is read from its vtable, so a
   * base-typed box of a derived instance still narrows to the derived
   * class; a standalone class has no vt word and no subclasses, so
   * `pre` IS the position. */
  bool vt;
  void *(*retain)(void *);
  void (*release)(void *);
  /* The instance MEMBER TABLE (ScrDynClassMember, below), `nmembers`
   * long, or NULL for a class the emitter built none for.
   *
   * APPENDED, and deliberately: every initializer of this struct is
   * emitted, both lanes spell it positionally, and a field added at the
   * end is the one change that cannot silently reorder an existing one.
   * A class with no table keeps every behaviour it had.
   *
   * FLATTENED over the base chain with overrides winning, so a lookup is
   * one linear scan and never a walk -- and so the answer depends on the
   * class the INSTANCE is, which is what `scr_dyn_objinst_class_of`
   * resolves before reading this. */
  const struct ScrDynClassMember *members;
  size_t nmembers;
  /* This class's instances carry the RUN-TIME property table
   * (Object.defineProperty's receiver row -- CLASS_PROPS_FIELD).
   *
   * It gates the ENUMERATING surfaces, and it has to. The member table
   * names the DECLARED members; the run-time table holds keys no
   * declaration mentions, and the box cannot reach it (its cell is a
   * struct field only the emitted [[Get]] can GEP to). So for such a
   * class Object.keys, JSON.stringify, util.inspect and Object.assign
   * would each answer a set that is real but INCOMPLETE -- and the same
   * value printed through its static type shows the missing keys. One
   * value, two renderings, the shape this tree refuses.
   *
   * A READ is unaffected and needs no gate: [[Get]] consults the
   * run-time table first, then the member table, then fences, so it is
   * complete for every key. Only enumeration is not. */
  bool props;
  /* The member table does not name EVERY member the class has (a member
   * whose type has no dyn form was skipped, or the chain roots in a runtime
   * builtin whose members the table does not carry). A keyed read that
   * misses the table is `undefined` only when this is false; true keeps the
   * loud ladder, because the miss could be a member the table cannot name. */
  bool opaque;
  /* The chain roots in the runtime's Error hierarchy: the instance IS a
   * ScrError (the prefix layout), whose message/name/code/stack and expando
   * bag the runtime answers from the box itself, and whose own-key set no
   * table can state -- so every ENUMERATING surface keeps its fence. */
  bool errorRooted;
  /* The STATIC side, as the same kind of table (ScrDynClassMember rows with
   * no receiver: `get` / `call` take a NULL object), `nstatics` long: static
   * methods, static getters and field reads (data rows), and the two
   * synthesized members the class value needs, `%dynStaticSet` and
   * `%dynNew`. FLATTENED over the base chain, derived first. NULL for a class
   * with none. `staticsOpaque` has `opaque`'s meaning for this table. */
  const struct ScrDynClassMember *statics;
  size_t nstatics;
  bool staticsOpaque;
  /* The immediate base's display name ("Error", "Base"), NULL for a class with
   * none: `[class B extends A]` is what util.inspect prints for the class
   * value. */
  const char *base;
  /* 1: the chain roots in the runtime EventEmitter and no stream class; 2: in a runtime stream
   * class; 0 otherwise. An emitter instance has the own enumerable keys _events, _eventsCount,
   * _maxListeners ahead of the program's fields (Node's own-key order): Object.keys lists them
   * and every other enumerating surface keeps its fence, as a stream's (which carries a far
   * larger prefix) all do. 3: as 1 AND the class carries a run-time property table; 4: a plain class
   * with one. For 3 and 4 Object.keys and for-in list the table's enumerable keys after the members
   * (scr_dyn_class.c dyn_cls_props_keys); values/entries keep the fence. */
  unsigned char rt_root;
  /* 1: the instances are COLLECTOR-OWNED: the class's shape is emitted with
   * scr_cyc_alloc (a cycle header and a trace), so a dyn box may trace the
   * instance and the collector may free it. 0: a calloc'd, plain-refcounted
   * instance (no cycle header): a dyn box owns it by reference only and
   * releases it through `release` as before. Appended last, like rt_root. */
  unsigned char cyc;
  /* The number of INFERRED fields this class's hierarchy may write (0: none,
   * and then `ord` is NULL and the table is walked in its own order). APPENDED.
   * `ord_off` is the byte offset of the instance's order record (the hierarchy
   * root's `sc_ord` member): rec[0] = how many ordinals are written,
   * rec[1..rec[0]] = those ordinals in write order (scr_ord_note). */
  size_t nord;
  size_t ord_off;
  /* The EventEmitter state of an instance of this class, as a byte offset from the instance
   * pointer to its ScrEmitter: 0 for a class rooted in the runtime EventEmitter (the instance IS the ScrEmitter prefix),
   * the (positive) offset of the pointer in the hidden `__scrEmitter` slot for a class grafted by applyMixin(Y, EventEmitter),
   * -1 for a class that is no emitter. APPENDED, like every trailing member. */
  long long ee_off;
  /* The byte offset, from the instance pointer, of the instance's RUN-TIME property table pointer (the CLASS_PROPS_FIELD slot), or -1 for a
   * class whose instances carry none. A subclass of a table-carrying class has the same offset (the base chain's fields are an identical
   * prefix). APPENDED, like every trailing member; scr_dyn_objinst_props_table reads it. */
  long long props_off;
#ifdef SCR_INSP_COLORS
  /* util.inspect showHidden over a class VALUE: the nearest runtime-provided class in the chain (JavaScript name: "Error", "TypeError",
   * "EventEmitter", "Readable", ...), NULL when the chain holds none; `rt_layer` is the number of user classes between this class and it
   * (the prototype layer it occupies in Node's three-layer protoProps walk); `own_complete` 1 when the member table names every member the
   * program declares (`opaque` alone is then only the runtime base's: a stream root marks the table opaque for its own members). APPENDED,
   * and present only in a program built with -DSCR_INSP_COLORS, whose emitters spell the same trailing fields. */
  const char *rt_name;
  unsigned char rt_layer;
  unsigned char own_complete;
#endif
} ScrDynClass;

/* The instance's run-time property table (the value stored in its CLASS_PROPS_FIELD slot: NULL while nothing was defined), or NULL
 * for an instance whose class carries none. One class-position load and one table load, whatever the number of table-carrying classes
 * in the program; scr_cls_props_get accepts the NULL. */
const ScrDyn *scr_dyn_objinst_props_table(const ScrDyn *d);

/* The order record of an instance whose class has inferred fields: `k` is the
 * field's ordinal (0..254). A WRITE of a field not yet written appends it;
 * a write of a written field changes nothing (JS: the key keeps its place).
 * scr_ord_forget is `delete` of the field: its ordinal leaves the record, so
 * a later write appends it again, after every other key (Node's rule). */
void scr_ord_note(uint8_t *rec, uint8_t k);
void scr_ord_forget(uint8_t *rec, uint8_t k);
/* Is ordinal `k` in the order record (a key written after construction)? Used by the key-list enumerations of records. */
bool scr_ord_has(const uint8_t *rec, uint8_t k);
/* The same question, inlined for the C backend: an instance that wrote no key late (count 0) answers without a call. */
static inline bool scr_ord_has_i(const uint8_t *rec, uint8_t k) {
  for (uint8_t j = 1; j <= rec[0]; j++) {
    if (rec[j] == k) return true;
  }
  return false;
}

/* The handle-type tags the checked-dynamic tree can carry. The set is deliberately the
 * HANDLE kinds whose member surfaces already have complete static
 * lowerings (the http/net receiver surface); new kinds join by adding a
 * tag + an ops registration in their owning unit. */
typedef enum {
  SCR_DYNH_HTTP_REQ,   /* ScrHttpReq — IncomingMessage (server req & client res) */
  SCR_DYNH_HTTP_RES,   /* ScrHttpRes — ServerResponse */
  SCR_DYNH_NET_SOCKET, /* ScrNetSocket — net.Socket */
  SCR_DYNH_NET_SERVER, /* ScrNetServer — net.Server (http.Server rides the same handle) */
  SCR_DYNH_H2_SESSION, /* ScrH2Session — Http2Session (client & server) */
  SCR_DYNH_H2_STREAM,  /* ScrH2Stream — Http2Stream (client & server) */
  SCR_DYNH_HTTP_CLIENT, /* ScrHttpClientReq — http.ClientRequest */
  SCR_DYNH_HTTP_AGENT,  /* ScrHttpAgent — http.Agent / https.Agent */
  SCR_DYNH_REGEX,       /* ScrRegex — RegExp (immutable pattern+flags, by reference) */
  SCR_DYNH_CHILD_STREAM, /* ScrChildStream — child stdio (Readable), on/once("data"|"end") */
  SCR_DYNH_DATE,        /* ScrDate — Date (immutable time value, by reference) */
  SCR_DYNH_SYMBOL,       /* ScrSym — an ES Symbol (immutable identity value, by reference) */
  SCR_DYNH_TEXTCODEC,    /* the immortal TextEncoder/TextDecoder values (scr_json.c; ops install lazily) */
  SCR_DYNH_CHANNEL,      /* scr_dc.c — diagnostics_channel Channel (registry id, by identity) */
  SCR_DYNH_TRACING,      /* scr_dc.c — diagnostics_channel TracingChannel (registry id) */
  SCR_DYNH_SECURE_CTX,   /* scr_tls.c — tls.SecureContext (refcounted parsed cert/key, by reference) */
  SCR_DYNH_KEYOBJ,       /* ScrKeyObject — crypto.KeyObject (scr_asym.c; retained, by reference) */
  SCR_DYNH_STATS,        /* ScrStats — fs.Stats (scr_lib.c; by reference, static ops) */
  SCR_DYNH_PROC_STREAM,  /* process.stdout/stderr (scr_lib.c): the handle pointer is the fd (1 or 2) */
  SCR_DYNH_URL,          /* scr_url_dyn.c: ScrUrl, by reference */
  SCR_DYNH_SEARCHPARAMS, /* scr_url_dyn.c: ScrSearchParams, by reference (a URL's searchParams) */
  SCR_DYNH_RECSRC,       /* scr_json.c — the source struct a STRUCT VIEW record reads and writes in place (ScrRecSrc; never a program-visible value) */
  SCR_DYNH_SPITER,       /* scr_url_dyn.c: a URLSearchParams entries()/keys()/values() iterator */
  SCR_DYNH_STATEVIEW,    /* socket/stream _readableState and _writableState: a live read-only view (scr_dyn_invoke.c) */
  SCR_DYNH_AITER,        /* scr_dyn_aiter.c: the iterator state of a `for await` (never a program-visible value) */
  SCR_DYNH_BLOCKLIST,   /* scr_net.c — net.BlockList (refcounted rule list, by reference) */
  SCR_DYNH_COUNT,
} ScrDynHandleTag;

typedef struct ScrDyn ScrDyn;

/* ── the member surface of a boxed class instance ──────────────────────
 *
 * A class instance boxes into the checked-dynamic tree BY REFERENCE, and
 * until this table the box carried no way to reach a member at all.
 * `x.get()` through an untyped parameter answered Node's "x.get is not a
 * function" for a method the object plainly has, and `x.v` answered the
 * loud fence. The methods were never DROPPED anywhere: a class's methods
 * are static functions in the emitted TU, and nothing the box carried
 * could name one. The prototype-constructor spelling of the same
 * JavaScript answered all of it, because that one lowers to a plain dyn
 * object whose members are real FUNC boxes.
 *
 * One entry per member the instance's own class exposes. A DATA member
 * reads the instance's struct slot through `get`; a METHOD runs through
 * `call` with the instance as the receiver. EXACTLY ONE of the two is
 * non-NULL, and the readers assert on it rather than guessing.
 *
 * Emitted per class by BOTH backends off the same IR class def, so the
 * two lanes cannot answer `x.get` differently -- the ScrDynClass
 * descriptor's own rule. */
typedef struct ScrDynClassMember {
  const char *name;
  size_t len;
  /* A DATA member (a declared field): the boxed value, +1. The instance
   * stays borrowed. NULL for a method. */
  ScrDyn *(*get)(void *obj);
  /* A METHOD, run with `obj` as the receiver: +1, or NULL with the
   * exception pending. `what` is the call's SPELLING ("x.get"), for the
   * messages the per-argument checks raise. NULL for a data member. */
  ScrDyn *(*call)(void *obj, ScrDyn *const *args, size_t argc, const char *what);
  /* An OWN ENUMERABLE data key -- what Object.keys, JSON.stringify and a
   * for-in walk report, in declaration order. False for methods: a class
   * method is non-enumerable in JS, which is why `Object.keys(new Box(7))`
   * is ["v"] and not ["v","get"]. */
  unsigned char enumerable; /* 0 no, 1 yes, 2 yes UNLESS the value is undefined (a field whose undefined arm means "not assigned yet"), 3 as 2 and ALSO skipped by a lookup by name (an own property shadowing a method: the method row answers the name), 4 yes UNLESS the dyn slot holds the absent marker (a field `delete` removed) */
  /* INFERRED-FIELD ORDINAL + 1 (0 = a static member: a declared field or a
   * method, listed in table order). A field the class's constructor or a
   * method first WRITES (a JS expando) is listed in the order the instance
   * wrote it: the instance's order record (ScrDynClass.ord) holds these
   * ordinals in write order. Appended, like every trailing member. */
  unsigned char ordk;
  /* What util.inspect's showHidden needs to list a class's prototype and class value: bit 0 = an ACCESSOR row (`get x()`), bit 1 = the class
   * also declares a setter, bits 2-3 = how many classes up the chain the declaring class is (0 the class itself, capped at 3), bit 4 = a
   * setter with no getter (reads undefined), bits 8-15 = a method's declared parameter count + 1 (0 = unknown). Sits in the padding after
   * `ordk`: the row stays 48 bytes. */
  unsigned short accl;
  /* A METHOD's value (`o.m` read through the dyn side): the box over the interned unbound
   * thunk the static read names, +1, or NULL for a data member / a method with no thunk (the
   * box minted per read, which no identity test can equal). Emitted per method row. */
  ScrDyn *(*value)(void);
} ScrDynClassMember;
/* True when an enumerating walk must skip this member of `obj`: not
 * enumerable, a method, or an absent-until-assigned field still undefined. */
bool scr_dyn_member_hidden(const ScrDynClassMember *m, void *obj);

typedef struct ScrBytes ScrBytes; /* full definition below (C11 repeat) */
typedef struct ScrClosure ScrClosure; /* full definition below (C11 repeat) */
typedef struct ScrJsval ScrJsval; /* opaque island cell (C11 repeat; the
                                   * always-linked dyn core never touches
                                   * its engine value — only the gated ops
                                   * installed by scr_dyn_from_jsval do) */

/* The compiler-emitted call glue carried by a SCR_DYN_FUNC box: checks the
 * dyn arguments against the boxed closure's declared parameter types (a
 * mismatch throws the catchable path-annotated TypeError and returns NULL
 * with the exception pending), calls through the closure, and returns the
 * result as an owned (+1) dyn value. `args` entries are BORROWED. */
typedef ScrDyn *(*ScrDynThunk)(ScrClosure *clo, ScrDyn *const *args, size_t argc);

/* A dyn-boxed function's CALL DESCRIPTOR parked in a scalar box: the
 * thunk pointer, unowned (it is a compiler-emitted static function).
 *
 * The checked-dynamic func adapter needs two things from the dyn value
 * it adapts — the closure and that closure's thunk — and it used to
 * keep the whole ScrDyn to get them, in an SCR_BOX_OBJ box with a NULL
 * trace.  ScrDyn carries no cycle header, so that edge was invisible to
 * the collector and every ring through an adapted listener leaked (the
 * emitter registry traces its entries' closures, the adapter's dyn did
 * not, and one untraced reference is all trial deletion needs to call a
 * dead ring externally referenced).  The adapter now holds the CLOSURE
 * in an SCR_BOX_FUNC box — traced by construction — and the thunk here,
 * where there is nothing to trace: a function pointer owns nothing and
 * no cycle can pass through it.  SCR_BOX_F64 because every scalar box
 * kind is ignored by the trace, the teardown and the release alike.
 *
 * memcpy in both directions rather than a cast: a function pointer and
 * an object pointer need not interconvert, and the slot is a uint64_t. */
static inline void scr_box_set_thunk(ScrBox *b, ScrDynThunk f) {
  b->slot = 0;
  memcpy(&b->slot, &f, sizeof f);
}
static inline ScrDynThunk scr_box_get_thunk(const ScrBox *b) {
  ScrDynThunk f;
  memcpy(&f, &b->slot, sizeof f);
  return f;
}

/* The same pair as callable symbols: the LLVM backend emits calls, not
 * C, so it cannot reach a static inline. */
void scr_box_set_thunk_fn(ScrBox *b, ScrDynThunk f);
ScrDynThunk scr_box_get_thunk_fn(const ScrBox *b);

/* per-SITE attribution for the exit RC audit (SCR_RC_AUDIT only)
 *
 * The audit line counts live objects by TYPE, which is where every leak
 * hunt in this tree has stalled: "36997 dyn value(s) live at exit" names
 * no call site, so the next question has nowhere to go.
 *
 * Closures are the key that works. Every emitted closure body is its own
 * C function, so a live count keyed by the closure's `fn` pointer IS a
 * per-site count -- and the compiler knows each of those functions'
 * source position. It emits the table below (opt in with
 * SCRIPTC_RC_SITES=1 at build time; without it the TU is byte-identical
 * to an uninstrumented build) and the audit resolves the pointers
 * through it. A closure that leaks names the lambda that made it.
 *
 * The counting itself is unconditional under SCR_RC_AUDIT and an
 * unresolved fn prints as a bare pointer rather than vanishing, because
 * an instrument that silently drops what it cannot name reads as zero. */
typedef struct ScrClosureSite {
  const void *fn;   /* the emitted closure body */
  const char *site; /* "file:line:col name" -- a static literal */
} ScrClosureSite;
void scr_closure_sites_install(const ScrClosureSite *tbl, size_t n);
/* Print the live-closure-by-site and live-dyn-by-kind tables to stderr.
 * Called by the exit audit when it is about to fail. */
void scr_rc_audit_sites_report(void);

/* The JS name of every function value this program can create, keyed by
 * the closure ENTRY POINT the creation site stores in ScrClosure.fn.
 *
 * JS fixes a function's `.name` once, at its CREATION site, and every
 * later binding carries that one name. A box built at the creation site
 * itself (dynFrom) can therefore be handed the name as a literal -- and
 * is. A box built by a WALKER cannot: the record-to-dyn walker sees a
 * bare `ScrClosure *` in a field and knows only the field's own name,
 * which is a different thing the moment the field holds a function made
 * elsewhere (`{ aliased: helper }` -- node answers `helper`). Naming it
 * from the field would trade a missing answer for a wrong one.
 *
 * The closure's `fn` pointer is the missing key. Every distinct function
 * value in a program has its own emitted body (or, for a declared
 * function used as a value, its own `sc_w_*` wrapper), so the pointer
 * identifies WHICH function the value is -- exactly what the name
 * depends on. The compiler emits the table below from its closure
 * creation sites, main() installs it, and a box with no static name
 * resolves through it. Unlike ScrClosureSite this is unconditional: it
 * is a program ANSWER, not an instrument.
 *
 * A name absent from the table stays absent: `[Function (anonymous)]`
 * is what node prints for a function value that really has no name, so
 * the fallback is already the right answer rather than a guess. */
typedef struct ScrFnName {
  const void *fn;    /* the closure entry point (ScrClosure.fn) */
  const char *name;  /* its JS Function.prototype.name -- a static literal, or NULL */
  unsigned code;     /* its inspect kind code (SCR_FNK_*); 0 is a plain function */
} ScrFnName;
void scr_fn_names_install(const ScrFnName *tbl, size_t n);
/* NULL when this program never named that entry point. */
const char *scr_fn_name_of(const void *fn);
/* The kind code of that entry point (0 when the program never named it). */
unsigned scr_fn_code_of(const void *fn);

/* The inspect KIND of a function value, packed into the top bits of a FUNC
 * box's `arity` word (bits 24..26; the low 24 bits are the JS `length`).
 * Bits 0..1 are the function kind -- 0 Function, 1 AsyncFunction, 2
 * GeneratorFunction, 3 AsyncGeneratorFunction -- and SCR_FNK_NOPROTO says
 * the value has no own `prototype` (an arrow, a method, an async function
 * that is not a generator, or a bound function). Bits 3..4 are the kind of
 * the prototype-chain constructor a BOUND function inherits from its target
 * (Node prints `[Function: bound f] AsyncFunction` for a bound async f). A
 * box built with no code word is a plain function with a prototype. */
#define SCR_FNK_ASYNC 1u
#define SCR_FNK_GEN 2u
#define SCR_FNK_NOPROTO 4u
#define SCR_FNK_INH_SHIFT 3u
#define SCR_FNK_SHIFT 24
#define SCR_FNK_SLOPPY 32u /* an ordinary function written in sloppy mode: it has own `arguments` and `caller` (null) */
#define SCR_FNK_CODE_MASK 0x3fu
/* Row-only markers (never part of the 6-bit kind code), the top two bits of a row's code (bits 30..31 of a descriptor's arity word). The entry
 * point is a WRAPPER closure whose name is derived from the closure it wraps, at read time (scr_dyn_fn_name):
 *   SCR_FNK_ADAPTER (01)   a lowerer function adapter (%fn.adapt.N.impl): the wrapped function is capture 0, and the name is that function's;
 *   10                     a bound function over a TypeScript function (%bindthis.N without a receiver): the target is capture 0, "bound " + its name;
 *   11                     a bound function that opens a receiver window: capture 0 is the receiver, the target is capture 1. */
#define SCR_FNK_ADAPTER 0x40u
#define SCR_FNK_WRAP_MASK 0xc0u

/* Function.prototype.toString of a function VALUE (scr_fntext.c, linked only
 * when a program converts a function to a string: moduleUsesFnText). The
 * table is the program's own text per closure entry point, installed by
 * main(); a closure it does not name is one the runtime itself made, which
 * Node prints as native code. +1 string. */
typedef struct ScrFnText {
  const void *fn;    /* the closure entry point (ScrClosure.fn) */
  const char *text;  /* its exact toString text -- a static literal; NULL for
                      * an adapter closure, whose text is its caps[0] closure's */
} ScrFnText;
void scr_fn_texts_install(const ScrFnText *tbl, size_t n);
ScrStr *scr_fn_text(const ScrClosure *c);
/* The table text for a closure entry point, or NULL (no default). Installed by
 * scr_fn_texts_install in scr_fntext.c, so a program without the table keeps it NULL. */
extern const char *(*scr_fn_text_row_hook)(const ScrClosure *c);
/* Set when the first function own-property table exists: a function's own `toString`, run as ToString. NULL until then, so the
 * always-linked renderer carries none of the dyn call machinery. */
extern ScrStr *(*scr_fn_own_tostring_hook)(const ScrDyn *d);

/* Object member. `key` is UTF-8 bytes, NUL-terminated for convenience,
 * and `key_len` excludes the NUL — duplicate keys were already collapsed
 * at parse time (later wins, like JS JSON.parse).
 *
 * `key_static` says WHO OWNS THE BYTES, and it exists because almost
 * every key in a compiled program is a literal the compiler already
 * put in .rdata: 8,972 of the 8,975 member-store call sites the emitter
 * writes for zapo pass a string literal, and at that program's peak
 * 70.9% of the live keys are a name some other object already stored.
 * A static key is stored BY POINTER — no malloc, no memcpy, no free, and
 * no resident block at all — and scr_json.c's four key-free sites skip
 * it. Anything else is a malloc'd copy through scr_json_key_alloc, as
 * every key was before.
 *
 * `key_len` is 32 bits so the flag is free: the struct was 24 bytes
 * with an 8-byte length and is 24 bytes with a 4-byte length and a
 * 4-byte flag, and `key` at +0 and `value` at +16 do not move (the
 * LLVM backend hardcodes all three). The ceiling is ENFORCED at the
 * two store sites rather than inferred from the measured maximum of
 * 62: a 4 GB property name is out of memory, which is both the
 * truthful answer and the one that already existed there. */
typedef struct {
  char *key;
  uint32_t key_len;
  /* TWO ONE-BIT FLAGS IN THE FOUR BYTES BESIDE key_len, so the struct is 24 bytes, key at +0, key_len at +8, value at +16 (the LLVM backend
   * hardcodes this in backend/llvm/dyn.ts entryAt; the assertion below keeps the two in step). It grew to 32 when `value_borrowed` became a
   * second whole word, which cost 8 bytes on EVERY member of EVERY dyn object. */
  uint32_t key_static : 1; /* the bytes are a compiler-emitted literal: never freed */
  /* the value is a NON-OWNING back-reference (scr_dyn_obj_set_borrowed): no
   * reference is held, so the holder's release, the cycle walk and an
   * overwrite all skip it. */
  uint32_t value_borrowed : 1;
  /* A PER-INSTANCE PROPERTY TABLE ENTRY (scr_cls_props_*) whose value IS the property: an ordinary writable, enumerable, configurable data
   * property, stored as the bare value instead of a five-element descriptor row. Only scr_dyn_props_append_plain sets it, and only a table
   * entry carries it (the table never escapes, see "the per-instance property table"). The GENERIC store does not initialise it, so on any
   * object that is not a property table the bit is whatever the buffer held: a reader must know it holds a table (SCR_DYN_IS_PROPS_TABLE), and
   * every code path that CREATES a table entry sets the bit itself, 1 or 0. */
  uint32_t plain_prop : 1;
  uint32_t : 29;
  ScrDyn *value; /* owned unless value_borrowed */
} ScrDynEntry;
_Static_assert(sizeof(ScrDynEntry) == 24 && offsetof(ScrDynEntry, key_len) == 8 && offsetof(ScrDynEntry, value) == 16,
               "ScrDynEntry layout: backend/llvm/dyn.ts entryAt hardcodes 24 bytes, key_len at +8 and value at +16");

/* A STATIC pointer stored as a signed 32-bit offset from scr_cyc_base().
 *
 * The cycle header already does this for its two function pointers and
 * says why: code lives within 2 GB of the image base on every target
 * scriptc emits for, the anchor is a function in this image's own .text,
 * and because scr_rva_of and scr_rva_ptr both call scr_cyc_base() THE
 * BASE CANCELS -- it does not matter what the address resolves to, only
 * that it is the same value throughout one process.
 *
 * The same argument covers a static string literal: .rdata and .text are
 * sections of ONE image and a literal is no further from the anchor than
 * a function is. It does NOT cover a malloc'd string, and the one place
 * that stores these checks the round trip before it stores (see
 * scr_dyn_new_func_src) rather than trusting the contract.
 *
 * SCR_RVA_NULL is INT32_MIN, which is not a reachable offset: it would
 * name an address 2 GB below the anchor, and the check above refuses
 * anything at all past +/-2 GB. */
typedef int32_t ScrRva;
#define SCR_RVA_NULL INT32_MIN

/* What a SCR_DYN_FUNC box says about its function, in ONE shared record (interned: scr_dyn_new_func_src makes at most one per distinct
 * (entry, thunk, signature, name, source, arity) a program ever boxes, a few hundred). The box used to carry all of it inline -- the
 * thunk, the three static literals as 32-bit offsets and the arity word, 24 of its 32 payload bytes -- so a function value crossing into dyn
 * cost a 64-byte arena block (16 + 32 + the 16-byte cycle header). The box now holds the closure and a pointer to this record: 16 payload
 * bytes, a 48-byte block. `thunk` is the FIRST member on purpose: the LLVM lane reads it with one more load than before, at offset 0. The
 * three literals are still offsets (scr_rva_of), so every existing check on them (scr_rva_fits, the NULL-signature trap) is unchanged. */
typedef struct ScrFnDesc {
  ScrDynThunk thunk;
  ScrRva sig;
  ScrRva name;
  ScrRva src;
  uint32_t arity; /* the JS length in the low 24 bits, the kind code (SCR_FNK_*) above them */
} ScrFnDesc;
_Static_assert(_Alignof(ScrFnDesc) >= 4, "a closure keeps the descriptor in w, whose two low bits are flags");

/* The OBJ arm's four RARE members, behind one pointer.
 *
 * The census (tests/perf/dyncensus) walked zapo's 10,104 live OBJ dyn
 * values at the peak: proto is non-NULL on 2.33% of them, cname on
 * 6.62%, hidden on 6.07%, slots on 0.00%, and ANY of the four on 8.73%.
 * Inline they cost 32 bytes in the payload union, which every ScrDyn in
 * the program pays whatever kind it is, because a union is as wide as
 * its widest arm and OBJ was it. Behind a pointer they cost 8 bytes
 * there and 32 more on the 8.73%.
 *
 * Read through scr_dyn_ext(), which answers a shared all-NULL instance
 * for an object that has none, so a reader never tests the pointer.
 * Write through scr_dyn_ext_w(), which allocates one. */
typedef struct ScrDynObjExt {
  ScrDyn *proto;     /* owned; the [[Prototype]] link */
  const char *cname; /* static literal, never owned */
  ScrDyn *hidden;    /* owned; the own NON-ENUMERABLE / accessor table */
  ScrDyn *slots;     /* owned; scriptc's internal-slot table */
  struct ScrError *err; /* owned, traced: the Error this object is the dyn side of (scr_dyn_from_error) */
  /* ARRAY receivers only: the own ENUMERABLE named properties of a dyn
   * array (an OBJ dyn, owned). `exec`'s result is the motivating owner —
   * `index`, `input`, `groups` (and `indices`) ride a real array — but any
   * `a.k = v` lands here; indices and `length` stay in the item vector. */
  ScrDyn *extras;
  /* The SYMBOL-keyed own properties of an OBJ or ARR (scr_symbol.c): a
   * creation-ordered table of (owned symbol, owned value, attributes). The
   * string-keyed tables above cannot hold them -- a key there is a byte
   * string, and two distinct symbols may share a description. NULL for every
   * object that never stored one, so the hot string-keyed paths do not read
   * it. The values are TRACED (an impl <-> wrapper pair is an ordinary
   * cycle the collector reclaims); the symbol keys are plain refcounts and
   * never part of a cycle. */
  struct ScrDynSymTab *syms;
  /* OBJ receivers only: the HASH INDEX of a large member table (scr_json.c, "the member index"). NULL for every object under
   * SCR_OBJ_IDX_MIN members, and dropped by the one operation that moves entries (a delete). Last, so no earlier offset moves. */
  struct ScrDynObjIdx *idx;
  /* ARRAY receivers only: the static array this dyn array was built from (owned, NULL for none) -- see scr_dyn_arr_note_source. `src_traced` says
   * whether it is a cycle node, stored here so the collector's teardown need not read it. */
  struct ScrArr *src;
  bool src_traced;
} ScrDynObjExt;

/* Attribute bits of one symbol-keyed property. A plain assignment makes all
 * three; Object.defineProperty without them makes none. */
#define SCR_SYMP_ENUM 1u
#define SCR_SYMP_WRITE 2u
#define SCR_SYMP_CONFIG 4u
#define SCR_SYMP_ACC 8u /* an ACCESSOR: `val` is a dyn array [getter, setter] (undefined = absent) */
typedef struct ScrDynSymEnt {
  ScrSym *key; /* owned */
  ScrDyn *val; /* owned, traced */
  uint32_t flags;
} ScrDynSymEnt;
typedef struct ScrDynSymTab {
  uint32_t len, cap;
  ScrDynSymEnt *e;
} ScrDynSymTab;
/* Installed by scr_symbol.c at its first store (the always-linked core must not name that unit): releases one key. */
extern void (*scr_dyn_sym_key_release)(ScrSym *k);
/* ...and the two other always-linked consumers of the table: util.inspect names a key "Symbol(desc)", and Object.assign /
 * spread copy the enumerable rows (target and source borrowed). Set by the same first store. */
extern ScrStr *(*scr_dyn_sym_key_str)(ScrSym *k);
extern void (*scr_dyn_sym_copy_enum)(ScrDyn *target, const ScrDyn *src);
/* The symbol-keyed own properties of a boxed class instance, its declared symbol-keyed fields first, as an object's symbol
 * table (+1); NULL when it has none. NULL hook = no symbol unit linked. */
extern ScrDyn *(*scr_dyn_inst_sym_view)(const ScrDyn *d);
/* The string arms of the untyped-key operations live in the gated dispatch unit (scr_dyn_invoke.c), which a PE/COFF link cannot leave
 * unresolved from scr_symbol.o: that unit installs these two when it is linked, and the compiler links it for every sym.anyHas /
 * sym.anyDefine. */
extern bool (*scr_dyn_has_key_full_hook)(const ScrDyn *v, const ScrStr *key);
extern ScrDyn *(*scr_dyn_define_prop_hook)(ScrDyn *target, ScrStr *key, ScrDyn *desc);
/* A row's [[Get]] value (+1, or NULL with an exception pending): the value of a data row, the getter's result for an
 * accessor row (`this` bound to `self`). */
extern ScrDyn *(*scr_dyn_sym_row_value)(const ScrDyn *self, const ScrDynSymEnt *row);
/* Object.prototype.hasOwnProperty / propertyIsEnumerable (op 0 / 1) over a symbol argument, installed with the symbol unit. */
extern bool (*scr_dyn_sym_proto_test)(int op, ScrDyn *recv, ScrSym *k);
/* The rest of the table's behaviour lives in scr_symbol.c and is reached through these, so a program that stores no symbol property
 * links none of it into the always-linked core (a table pointer is NULL until the first store, and these are set with the hooks above):
 * freeing a table and tracing its values for the cycle collector. */
extern void (*scr_dyn_sym_free_table)(ScrDynSymTab *t, bool release);
extern void (*scr_dyn_sym_trace_table)(const ScrDynSymTab *t, ScrTraceVisit visit, void *ctx);


/* The all-NULL instance every read of an absent ext answers from. */
extern const ScrDynObjExt scr_dyn_obj_ext_none;

struct ScrDyn {
  size_t rc; /* SIZE_MAX = immortal (unused for dyn; kept per convention) */
  ScrDynKind kind;
  /* SCR_DYN_BYTES flavor: true when the value REPRESENTS a Node Buffer
   * (stream chunks, buffer-typed boundary crossings) — Buffer's string
   * coercion and toString() decode utf8, where a plain Uint8Array joins
   * its elements ("1,2,3"). Everything else ignores it. */
  bool buffer;
  /* SCR_DYN_OBJ flavor: true for Object.create(null)'s dictionary — an
   * object with NO prototype. Method dispatch needs nothing (the checked-dynamic tree's
   * OBJ dispatch is already own-member-only, which IS Node's null-proto
   * answer); util.inspect prefixes "[Object: null prototype]", and
   * deepStrictEqual separates it from plain objects (Node compares
   * prototypes — the bytes `buffer` gate's stance). Keyed reads/writes,
   * Object.keys/entries/assign, JSON, and typeof are flag-blind, and
   * fresh copies (structuredClone) DROP the flag — Node's serialization
   * answers a plain object too. */
  bool null_proto;
  /* SCR_DYN_ARR / SCR_DYN_OBJ flavor: this value is a COPY made at the
   * static→dyn boundary of a source the program still names (the compiler
   * marks exactly those — dynCopyIsObservable). An array's and a record's
   * two representations are physically different memory (a packed ScrArr /
   * a C struct against this vector / entry table), so the boundary cannot
   * alias them the way it aliases bytes; it copies. READS off the copy are
   * exact, so only the MUTATING entry points consult the flag —
   * scr_dyn_key_set and the array mutators refuse loudly there, because
   * the write would land on this copy and never reach the object the
   * caller still holds, where Node writes that object itself. A silently
   * dropped write is the one answer worse than a refusal. */
  bool static_copy;
  /* SCR_DYN_OBJ flavor: this object is a compiled module's NAMESPACE
   * snapshot (scr_dyn_mark_module_ns, set alongside static_copy). Node's
   * module namespace is [[Set]]-proof and [[Delete]]-proof — measured on
   * v25.9.0, `ns.k = 1` throws "Cannot assign to read only property 'k'
   * of object '[object Module]'" and `delete ns.k` throws "Cannot delete
   * property 'k' of [object Module]". static_copy alone already refuses
   * both, so this flag changes no CONTROL FLOW; it only replaces a
   * refusal text about array/record boundary copies — which advises
   * "giving the parameter a static type", advice that cannot be followed
   * for a namespace — with one that names what Node does here. */
  bool module_ns;
  union {
    bool b;
    double num;
    ScrStr *str; /* owned */
    ScrBytes *bytes; /* owned (SCR_DYN_BYTES, and SCR_DYN_ARRBUF — one
                      * representation, two kinds; the ARRBUF payload's
                      * `elem` is always SCR_BYTES_BUF and its `len`
                      * counts BYTES) */
    /* len and cap are uint32 rather than size_t, which takes this arm
      * from 24 bytes to 16. The census (tests/perf/dyncensus) measured
      * zapo's live maxima at 800 elements and 1,024 of capacity; the
      * ceiling is enforced rather than assumed, at the two growth sites
      * in scr_json.c, which refuse loudly past SCR_DYN_LEN_MAX. */
    struct {
      uint32_t len; uint32_t cap; ScrDyn **items;
      /* The array's named-property table, behind one pointer, at the SAME
       * offset the OBJ arm keeps its own ext (so scr_dyn_ext() reads either
       * kind). NULL for every array that has no named property, which is
       * every array but an exec/match result and the rare expando. The arm
       * stays 24 bytes inside the union's 32. */
      ScrDynObjExt *ext;
    } arr;   /* owned */
    /* SCR_DYN_OBJ: the own DATA members (owned), plus the three fields
     * that make the object a member of a PROTOTYPE CHAIN and a carrier of
     * ACCESSOR properties.
     *
     *   proto  the [[Prototype]] link (owned, NULL for a plain literal and
     *          for the null-prototype dictionary). Set by `new F()` to
     *          F's lazily created prototype object. The keyed READ, the
     *          method dispatch and `in` walk it on an own-member MISS;
     *          the keyed WRITE walks it only to find a SETTER (JS's
     *          OrdinarySet does); Object.keys/values/entries, hasOwn, JSON
     *          and structuredClone are chain-BLIND (own-only is what JS
     *          says for every one of them).
     *   cname  the constructor's NAME for util.inspect's prefix (Node
     *          prints `F { a: 1 }` for an instance and `{ … }` for a
     *          plain object). A STATIC compiler-emitted literal copied
     *          off the FUNC box's `name`, never freed and never owned —
     *          so it cannot pin the closure the way a real `constructor`
     *          back-link would (see scr_dyn_fn_prototype).
     *   hidden the own NON-ENUMERABLE properties (owned, NULL until the
     *          first `Object.defineProperty` / `Object.create(p, descs)`
     *          that installs one): an OBJ dyn whose member `k` is a
     *          four-element ARR, TAGGED BY ITS FIRST ELEMENT so the two
     *          descriptor families share one table and one walk:
     *
     *            [false, getter, setter,   configurable]   accessor
     *            [true,  value,  writable, configurable]   data
     *
     *          (an absent accessor half is the undefined singleton, and
     *          `configurable` is the LAST element in both families).
     *
     *          It is a SEPARATE table from `entries` on purpose, and the
     *          reason is the whole point of the representation: a
     *          property defined without `enumerable: true` is NOT an own
     *          enumerable key, so Object.keys / values / entries / assign
     *          / JSON.stringify / structuredClone / deepStrictEqual must
     *          not see it — and every one of them reads `entries`.
     *          Keeping the non-enumerables out of `entries` makes all of
     *          them correct by construction rather than by remembering to
     *          filter. Only [[Get]], [[Set]], [[Delete]] and `in` consult
     *          it. (protobufjs's `_field` oneof accessors are exactly the
     *          ACCESSOR shape, and their whole job is to keep `_field`
     *          off `Object.keys(msg)`. The DATA shape is what a bare
     *          `Object.defineProperty(o, k, { value })` MEANS, because
     *          defineProperty defaults every flag to FALSE — and it is
     *          what `Object.create(proto, descs)` installs.)
     *
     *   slots  scriptc's own INTERNAL-SLOT table (owned, NULL until a
     *          record-to-dyn conversion puts something in it): an OBJ dyn
     *          whose members are the values of the shape fields that
     *          `declaredOrder` OMITS — the '%'-named cells a lowering
     *          keeps behind a builtin's surface (fs.Dirent's %dtype,
     *          StringDecoder's %pending).
     *
     *          It is a THIRD table because neither of the other two can
     *          hold them. `entries` IS every enumeration surface at once
     *          (Object.keys / values / entries / for-in / spread / assign
     *          / JSON.stringify / structuredClone / util.inspect), and
     *          `hidden` is still a PROPERTY table — [[Get]], [[Set]],
     *          [[Delete]] and `in` all consult it by contract, so a slot
     *          parked there would still answer `"%dtype" in u` and
     *          `u["%dtype"]` where node answers false and undefined. A JS
     *          engine keeps exactly this state under a private SYMBOL,
     *          which no string key reaches; `slots` is that symbol table,
     *          one member per internal field.
     *
     *          Nothing but the two record walkers names it: the round
     *          trip record-to-dyn-to-record keeps its data, and a user
     *          object that merely SPELLS "%dtype" as an ordinary key
     *          carries no slot, so it is never mistaken for the builtin.
     *          The leak OUT and the misread IN are one fact seen from two
     *          sides, and one table settles both.
     *
     * The freelist recycles OBJ nodes with their entries buffer intact
     * (scr_dyn_alloc); all four are cleared on release so a recycled
     * node never inherits a chain, a stale hidden table or a stale slot
     * table. */
    struct {
      uint32_t len; uint32_t cap; ScrDynEntry *entries;
      /* proto/cname/hidden/slots, behind one pointer. NULL until an
       * object needs any of them, which the census says is 8.73% of the
       * live OBJ population: proto 2.33%, cname 6.62%, hidden 6.07% and
       * slots 0.00%. Four inline pointers cost 32 bytes on EVERY ScrDyn
       * in the program, because the union is as wide as its widest arm;
       * one pointer costs 8 here and 32 more only on the 8.73%. */
      ScrDynObjExt *ext;
    } obj; /* owned */
    /* SCR_DYN_FUNC: the boxed closure (owned) + its call descriptor. `sig`,
     * `name` and `src` are static compiler-emitted literals (never freed);
     * name may be NULL (anonymous — inspect prints [Function (anonymous)]).
     * The dyn→closure edge IS visible to the cycle collector: ScrDyn now
     * carries a trace header and scr_dyn_trace visits this closure, so a
     * cycle through a dyn-boxed function collects. It did not until
     * `scr_dyn_trace` existed, and the "documented divergence" that stood
     * here was measured at 8020 closures and 36990 dyn values live at
     * exit in one program.
     *
     * `src` is what Function.prototype.toString answers — JS returns the
     * function's SOURCE TEXT, exactly as written, and `[native code]` is
     * a truthful answer only for a function that has no JS source. Four
     * states, three of them right by construction:
     *
     *   - a static literal: THE source text, printed verbatim;
     *   - SCR_FN_SRC_NATIVE: a genuinely native function (a runtime-minted
     *     glue closure) — `function <name>() { [native code] }`, which is
     *     what an engine prints for its own builtins;
     *   - SCR_FN_SRC_BOUND: a bound function — `function () { [native code] }`,
     *     Node's exact answer, and note it carries NO name (a bound
     *     function's `.name` is "bound f" but its toString is nameless);
     *   - NULL: a compiled user function whose text this build did not
     *     carry. There is no honest string for it, so the renderers REFUSE
     *     loudly instead of claiming native code. */
    /* The function box is a closure and a pointer to its ScrFnDesc (the thunk, the signature, the name, the source text and the arity word, one
      * shared record per function; see ScrFnDesc). sig/name/src are STATIC compiler-emitted literals, stored in the record as signed 32-bit
      * offsets from the anchor the cycle header uses (scr_cyc_base, whose value cancels). The closure is at +16 and the record pointer at +24,
      * which is where the LLVM backend reads them (backend/llvm/dyn.ts DYN_FN_CLO_OFF / DYN_FN_DESC_OFF, pinned by the assert after this
      * struct). Read the record through scr_dyn_fn_thunk/_sig/_name/_src/_len/_code, never directly. */
    struct { ScrClosure *clo; const ScrFnDesc *desc; } fn;
    /* SCR_DYN_HANDLE: the retained native handle + its type tag. The
     * dyn→handle edge is NOT visible to the cycle collector (the dyn→
     * closure stance): handles drop their listener lists at settlement,
     * so a listener capturing its own boxed handle never cycles past the
     * settle — the settle-releases-listeners story. */
    /* cyc: the handle is a collector node. Asked once, at boxing: the collector may free the handle's object before this
     * node in one pass, so its teardown must not ask the object. */
    struct { void *ptr; ScrDynHandleTag tag; bool cyc; } handle;
    /* SCR_DYN_PROMISE: the retained promise. The boundary contract: it
     * settles with a dyn payload (SCR_EXC_REF ScrDyn fulfillment or a
     * void fulfillment awaiters read as the undefined value) — the
     * emitted converters guarantee it (direct box for promise<dyn>,
     * adapter promise otherwise). */
    ScrPromise *promise;
    /* SCR_DYN_JSVAL: the retained island cell (engine objects/arrays/
     * functions only — the constructor scalar-normalizes; see the kind's
     * comment). Released through the installed ops so this always-linked
     * core never references the gated island unit. */
    struct { ScrJsval *cell; } jsval;
    /* SCR_DYN_OBJINST: the retained class instance + its compiler-emitted
     * static descriptor. `o` is the SAME pointer the static side holds
     * (identity survives the round trip); `cls` is never owned. */
    struct { void *o; const ScrDynClass *cls; } inst;
    /* SCR_DYN_BIG: the retained digits. Released through the installed
     * ops so this always-linked core never references the gated bigint
     * unit (the jsval cell's stance, same reason). */
    ScrBigInt *big;
    /* SCR_DYN_MAP: the retained ScrMap + the compiler-interned typeKey of
     * the IR type it was boxed from. `m` is the SAME pointer the static
     * side holds (identity survives the round trip); `tkey` is a static
     * emitted literal and is never owned — the FUNC box's `sig`, and for
     * the same job. See the kind's comment for why a bare `ScrMap *`
     * would be a silent wrong answer. */
    struct { ScrMap *m; const char *tkey; const struct ScrDynMapOps *ops; } map;
    /* SCR_DYN_PROXY: target and handler, both owned and traced. */
    struct { struct ScrDyn *target; struct ScrDyn *handler; bool strict; bool revoked; } proxy;
  } v;
};
_Static_assert(offsetof(ScrDyn, v.fn.clo) == 16 && offsetof(ScrDyn, v.fn.desc) == 24 && offsetof(ScrFnDesc, thunk) == 0 && sizeof(((ScrDyn *)0)->v.fn) == 16,
               "SCR_DYN_FUNC layout: backend/llvm/dyn.ts DYN_FN_CLO_OFF, DYN_FN_DESC_OFF and the thunk-first record mirror it");
_Static_assert(offsetof(ScrDyn, kind) == offsetof(ScrClosure, kind) && sizeof(ScrDynKind) == sizeof(uint32_t) && offsetof(ScrDyn, buffer) == offsetof(ScrClosure, isdyn) &&
                   offsetof(ScrDyn, null_proto) == offsetof(ScrClosure, ncaps8) && offsetof(ScrDyn, static_copy) == offsetof(ScrClosure, pad[0]) &&
                   offsetof(ScrDyn, module_ns) == offsetof(ScrClosure, pad[1]) && offsetof(ScrDyn, rc) == offsetof(ScrClosure, rc),
               "a ScrClosure is the head of a dyn FUNC value: its kind and flag bytes sit where ScrDyn keeps its own");
_Static_assert(offsetof(ScrDyn, v.fn.desc) == offsetof(ScrClosure, w), "a FUNC node and an embedded closure keep the descriptor at the same offset (scr_dyn_fn_desc reads it without a representation test)");
_Static_assert(SCR_DYN_FUNC == 8, "backend/closure-layout.ts CLOSURE_DYN_FUNC_KIND hardcodes the kind code in the LLVM lane's closure literals");
/* Fills in a runtime-made IMMORTAL closure that lives inside a larger zeroed object (a per-method wrapper record): the same fields SCR_CLO_STATIC writes. */
static inline void scr_closure_init_static(ScrClosure *c, void *fn) {
  c->rc = SIZE_MAX;
  c->kind = (uint32_t)SCR_DYN_FUNC;
  c->isdyn = 1;
  c->ncaps8 = 0;
  c->pad[0] = c->pad[1] = 0;
  c->fn = fn;
  c->w = SCR_CLO_W_STATIC;
}
/* The closure a FUNC value calls: the value itself when it is an embedded closure (ScrClosure above), else the stand-alone node's pointer. */
static inline ScrClosure *scr_dyn_fn_clo(const ScrDyn *d) { return ((const ScrClosure *)d)->isdyn ? (ScrClosure *)(uintptr_t)d : d->v.fn.clo; }

static inline ScrDyn *scr_dyn_retain(ScrDyn *d) {
  if (d->rc != SIZE_MAX) {
    d->rc++;
    /* A dyn value carries a cycle header (scr_json.c): a re-retained
     * candidate is certainly not garbage. Guarded by the immortality test
     * above because the interned `undefined` has no header at all. */
    scr_cyc_mark_live(d);
  }
  return d;
}

void scr_dyn_release_v(void *d);

/* scr_dyn_keep: pass the owned dyn value a store is about to keep through here. A number node with a shared small-integer box (see scr_json.c)
 * gives up the caller's reference and answers the shared box; anything else comes back unchanged. The compiler emits it only where a freshly
 * computed value is stored into a dyn-typed class field; the runtime's own store paths call it too. The out-of-line scr_dyn_keep_v is the same
 * function for an emitter that cannot inline (LLVM IR). */
ScrDyn *scr_dyn_keep_num(ScrDyn *d);
ScrDyn *scr_dyn_keep_v(ScrDyn *d);
static inline ScrDyn *scr_dyn_keep(ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_NUM && d->rc != SIZE_MAX ? scr_dyn_keep_num(d) : d;
}

/* The leaf kinds, as a bit set over ScrDynKind (all below 32): NULL, BOOL, NUM, STR, UNDEF, BYTES, ARRBUF, BIG. Every other kind (arrays, objects, functions, handles,
 * promises, js values, boxed instances, maps, proxies) is a container for the container bit. */
#define SCR_DYN_LEAF_MASK ((1u << SCR_DYN_NULL) | (1u << SCR_DYN_BOOL) | (1u << SCR_DYN_NUM) | (1u << SCR_DYN_STR) | (1u << SCR_DYN_UNDEF) | (1u << SCR_DYN_BYTES) | (1u << SCR_DYN_ARRBUF) | (1u << SCR_DYN_BIG))
/* scr_cbit_note: the store of dyn `v` into a field of the gated instance `o`. NULL (an uninitialised slot) is a leaf. The out-of-line _v form is for the LLVM lane. */
void scr_cbit_note_v(void *o, const ScrDyn *v);
static inline void scr_cbit_note(void *o, const ScrDyn *v) {
  if (__builtin_expect(v != NULL && ((1u << (unsigned)v->kind) & SCR_DYN_LEAF_MASK) == 0, 0)) scr_cyc_hdr(o)->blk |= (uint8_t)SCR_CYC_CBIT;
}
void scr_dyn_release(ScrDyn *d); /* releases the tree recursively; NULL-tolerant */

/* The slot of a by-value capture of a dyn value (SCR_CAP_TAG_DYN): retains (NULL-tolerant), tags, and makes sure the closure core can release it. */
ScrBox *scr_cap_from_dyn(ScrDyn *d);

/* ── reading a narrowed ScrDyn ─────────────────────────────────────────
 * The three places the payload union stopped being a plain field, behind
 * inlines so no reader spells the representation out. Every one of them
 * is a load and an add against a value the compiler hoists; the union
 * they buy is 32 bytes wide instead of 56, and every ScrDyn in the
 * program is 24 bytes smaller for it.
 */

/* The OBJ arm's rare members. An object with none answers from ONE
 * shared all-NULL instance, so a reader is `scr_dyn_ext(d)->proto` with
 * no NULL test of its own and reads exactly as it did when the four were
 * inline fields. Never write through this pointer -- it is const, and it
 * is shared by every object that has no ext. */
static inline const ScrDynObjExt *scr_dyn_ext(const ScrDyn *d) {
  return d->v.obj.ext != NULL ? d->v.obj.ext : &scr_dyn_obj_ext_none;
}
/* The LLVM backend inlines scr_dyn_member_num_eq with these offsets written out. */
_Static_assert(offsetof(ScrDyn, kind) == 8 && offsetof(ScrDyn, v.num) == 16 && offsetof(ScrDyn, v.obj.len) == 16 && offsetof(ScrDyn, v.obj.entries) == 24 &&
                   offsetof(ScrDyn, v.obj.ext) == 32 && offsetof(ScrDynObjExt, cname) == 8 && offsetof(ScrDynObjExt, slots) == 24 && SCR_DYN_NUM == 2 && SCR_DYN_OBJ == 5,
               "scr_dyn_member_num_eq: update backend/llvm memberNumEq with the layout");
/* …and the writer, which allocates one on first use. Aborts on OOM, like
 * every other allocation in this runtime. */
ScrDynObjExt *scr_dyn_ext_w(ScrDyn *d);
/* Releases the ext's owned children and frees the block (the REFCOUNT
 * teardown), or frees the block leaving them alone (the COLLECTOR's
 * teardown, which has already accounted for every traced child). Both
 * leave `ext` NULL, so a recycled node never inherits a previous life's
 * chain, hidden table or slot table. */
void scr_dyn_ext_drop(ScrDyn *d, bool release);

/* A static pointer as an offset from the cycle anchor, and back. */
static inline ScrRva scr_rva_of(const void *p) {
  return p == NULL ? SCR_RVA_NULL : (ScrRva)((const char *)p - scr_cyc_base());
}
static inline const char *scr_rva_str(ScrRva r) {
  return r == SCR_RVA_NULL ? NULL : (const char *)(scr_cyc_base() + r);
}
/* True when `p` round-trips through an ScrRva. The only storer checks
 * this before it stores, so a pointer that is NOT a static literal in
 * this image is a loud refusal at the mint rather than a wild read at
 * the first Function.prototype.toString. */
static inline bool scr_rva_fits(const void *p) {
  return p == NULL || (const char *)p == scr_cyc_base() + scr_rva_of(p);
}

/* The SCR_DYN_FUNC box's three static literals. */
static inline const ScrFnDesc *scr_dyn_fn_desc(const ScrDyn *d) { return (const ScrFnDesc *)(*(const uintptr_t *)((const char *)d + offsetof(ScrDyn, v.fn.desc)) & ~(uintptr_t)3); }
/* The box's entry point (what the dyn call and the adapters invoke with the closure). */
static inline ScrDynThunk scr_dyn_fn_thunk(const ScrDyn *d) { return scr_dyn_fn_desc(d)->thunk; }
/* The raw arity word (length plus kind code), for a box that mints a sibling of this one. */
static inline uint32_t scr_dyn_fn_arity_word(const ScrDyn *d) { return scr_dyn_fn_desc(d)->arity; }
static inline const char *scr_dyn_fn_sig(const ScrDyn *d) { return scr_rva_str(scr_dyn_fn_desc(d)->sig); }
/* A BOUND function's name is per-VALUE (`bound ` + the target's name), and a
 * FUNC box stores its name as a static literal offset. So a bound box stores
 * this marker in its name slot and keeps the spelling in its closure (scr_json.c,
 * scr_dyn_bound_name). The marker is a static literal, so it round-trips
 * through scr_rva_of like every other name. */
extern const char scr_dyn_bound_name_mark[];
/* The name slot of an ACCESSOR function value minted for a class (`get x` / `set x`): the spelling lives in the minting unit (scr_dyn_class.c, which
 * installs the reader the first time it mints one). */
extern const char *(*scr_dyn_wrapper_name_fn)(const ScrClosure *c);
void scr_fn_wrap_names_enable(void);
extern const char scr_dyn_accessor_name_mark[];
extern const char *(*scr_dyn_accessor_name_fn)(const ScrDyn *d);
extern const char *(*scr_dyn_bound_name_fn)(const ScrDyn *d);
/* One out-of-line body (scr_json.c), not an inline check: the check at every
 * caller grew the always-linked code. */
const char *scr_dyn_fn_name(const ScrDyn *d);
static inline const char *scr_dyn_fn_src(const ScrDyn *d) { return scr_rva_str(scr_dyn_fn_desc(d)->src); }
/* The JS `length` of a FUNC box (the arity word without its kind code). */
static inline uint32_t scr_dyn_fn_len(const ScrDyn *d) { return scr_dyn_fn_desc(d)->arity & 0xffffffu; }
/* The kind code of a FUNC box (SCR_FNK_*). */
static inline unsigned scr_dyn_fn_code(const ScrDyn *d) { return (unsigned)(scr_dyn_fn_desc(d)->arity >> SCR_FNK_SHIFT) & SCR_FNK_CODE_MASK; }
/* The same three as callable symbols: the LLVM backend emits calls, not
 * C, so it cannot reach a static inline -- and it used to read `sig` as
 * a plain pointer load at +32, which is the kind of hardcoded layout
 * copy that made the 16-byte cycle header three bugs instead of one. */
const char *scr_dyn_fn_sig_of(const ScrDyn *d);
const char *scr_dyn_fn_name_of(const ScrDyn *d);
const char *scr_dyn_fn_src_of(const ScrDyn *d);

/* The ceiling `uint32_t len` / `uint32_t cap` put on a dyn array's
 * elements and a dyn object's members. It is enforced at the growth
 * sites, not assumed: zapo's measured live maxima are 800 elements and
 * 264 members, and a program that really reaches four billion members
 * has 96 GB of entry table, so the honest answer there is a refusal and
 * not a silent wrap. */
#define SCR_DYN_LEN_MAX 0x7fffffffu

/* The same argument for a member NAME. `ScrDynEntry.key_len` is 32 bits
 * so that the ownership flag beside it is free; the longest key this
 * compiler has ever seen live is 62 bytes, and a program that really
 * reaches a four-gigabyte property name is out of memory, which is what
 * the two store sites answer. */
/* The FIRST allocation of a dyn object's `entries` or a dyn array's
 * `items`, in slots. Both were the constant 4, and 4 is where almost all
 * of the spare capacity in a real program sits: at zapo's peak 7,168 of
 * 10,104 live objects were in the cap-4 class holding 14,805 members
 * between them, and 3,238 objects held exactly ONE member and paid for
 * four. Exact-fit removes that floor; the doubling above it is unchanged,
 * so capacity stays under 2x the members it holds.
 *
 * These are macros rather than literals because the trade they make is
 * BYTES FOR ALLOCATOR CALLS -- exact-fit costs ~19,000 extra reallocs over
 * a 47-second zapo run -- and that trade has to be measurable per site,
 * from arms that differ by nothing else. `-DSCR_DYN_OBJ_FIRST_CAP=4`
 * restores the old policy for objects alone, `-DSCR_DYN_ARR_FIRST_CAP=4`
 * for arrays alone, so an A/B can price either half without a source
 * change and without confounding it with the key-representation work in
 * the same commit. The SHIPPING value is the default below; nothing reads
 * an environment variable and no shipped configuration takes a branch
 * these do not. */
#ifndef SCR_DYN_OBJ_FIRST_CAP
#define SCR_DYN_OBJ_FIRST_CAP 1
#endif
#ifndef SCR_DYN_ARR_FIRST_CAP
#define SCR_DYN_ARR_FIRST_CAP 1
#endif
#if SCR_DYN_OBJ_FIRST_CAP < 1 || SCR_DYN_ARR_FIRST_CAP < 1
#error "a first capacity below 1 cannot hold the member that triggered the growth"
#endif

#define SCR_DYN_KEY_MAX 0xffffffffu


/* ScrDyn's trace entry point, for containers and emitted shapes that hold
 * a dyn-typed field/element/value (the `_v` shape every collector-visible
 * edge is stored as). The traced children are other dyn values and a FUNC
 * dyn's closure; see the contract at scr_dyn_alloc. */
void scr_dyn_trace_v(void *o, ScrTraceVisit visit, void *ctx);

/* RFC 8259 parse of a UTF-8 string. Borrows text; returns +1, or throws a
 * catchable Node-flavored SyntaxError string and returns NULL (callers are
 * compiler-emitted pending checks — json.parse is in the may-throw seed). */
ScrDyn *scr_json_parse(ScrStr *text);
ScrDyn *scr_json_parse_revive(ScrStr *text, ScrDyn *reviver);

/* BORROWED member lookup on a SCR_DYN_OBJ; NULL when the key is absent.
 * OWN members only — the prototype chain is scr_dyn_proto_get's. */
/* `x === o.K` for a CommonJS export bag `o` (the emitters' dynScalarEq over a literal key of an `%exportsbag`): 1 or 0 while K is an own plain data
 * member of the ordinary object holding a number, string or boolean, compared in place. -1 for every other state, and the caller reads the member the
 * ordinary way. `*at` is the call site's last entry index, verified on every use. */
int scr_dyn_member_strict_eq(const ScrDyn *x, const ScrDyn *o, const char *key, size_t key_len, uint32_t *at);
/* The hit path of the above for a NUMBER member, inline at the call site: `case T.K:` is then a few loads and one compare. `key` and `key_len` are
 * literals there, so the byte compare folds. -1 = not this case (any guard failing), and the caller asks scr_dyn_member_strict_eq, which also
 * refreshes the position hint. No state is kept about the object: every run reads the member as it is now. The accessor slot is an UNDEF node, so the
 * NUM test excludes it. */
static inline int scr_dyn_member_num_eq(const ScrDyn *x, const ScrDyn *o, const char *key, size_t key_len, uint32_t at) {
  if (o == NULL || o->kind != SCR_DYN_OBJ || o->rc == SIZE_MAX) return -1;
  const ScrDynObjExt *ext = o->v.obj.ext;
  if (ext != NULL && (ext->slots != NULL || ext->cname != NULL)) return -1;
  if (at >= o->v.obj.len) return -1;
  const ScrDynEntry *e = &o->v.obj.entries[at];
  if (e->key_len != key_len || __builtin_memcmp(e->key, key, key_len) != 0) return -1;
  const ScrDyn *v = e->value;
  if (v->kind != SCR_DYN_NUM) return -1;
  return x->kind == SCR_DYN_NUM && x->v.num == v->v.num;
}
ScrDyn *scr_dyn_obj_get(const ScrDyn *d, const char *key, size_t key_len);

/* ── the prototype chain ───────────────────────────────────────────────
 * JS's [[Get]] over an object is "own member, else the same question of
 * [[Prototype]]". Two entry points, deliberately separate from
 * scr_dyn_obj_get so that every OWN-only consumer (Object.keys/values/
 * entries, hasOwn, JSON, structuredClone, deepStrictEqual, Object.assign)
 * keeps answering own-only by construction rather than by care.
 *
 * scr_dyn_proto_get walks from `d`'s PROTOTYPE upward (the caller has
 * already missed on the own members) and answers a BORROWED member, or
 * NULL when the whole chain misses. Cycle-safe: the walk is bounded, so a
 * hand-built `a.__proto__ = a` cannot hang the program.
 *
 * scr_dyn_obj_set_proto installs the link (retains; releases any previous
 * one). Only `new` calls it today. */
ScrDyn *scr_dyn_proto_get(const ScrDyn *d, const char *key, size_t key_len);
/* The record walkers' member read: JS's [[Get]] MINUS accessors -- own
 * data (member table, then the hidden table's DATA entries), else the
 * same question up the [[Prototype]] chain. BORROWED, or NULL when the
 * whole chain misses.
 *
 * This is scr_dyn_obj_own_data + scr_dyn_proto_get, the pair the
 * coercion protocols already ask in that order, behind one symbol so
 * the C and LLVM record walkers cannot answer differently. Accessors
 * stay out on purpose: a matcher returns bool and a builder runs before
 * the record exists, so neither holds a place to run a getter that
 * throws -- and both would run it a SECOND time, which JS does not. */
ScrDyn *scr_dyn_obj_data_get(const ScrDyn *d, const char *key, size_t key_len);
bool scr_dyn_is_ctor_instance(const ScrDyn *d); /* built by `new F()` for a plain function F */
/* The record BUILDER's read for a member that can hold a function: the
 * same walk, +1, and an INHERITED callable comes back BOUND to `d`.
 * A record field is a COPY, so the receiver link JS keeps implicitly
 * (`x as T` is the identity; `x.m()` is a method call on x) has to be
 * made explicit here or `this` is undefined inside the method. An OWN
 * function member is NOT bound -- it comes back as the pointer that
 * went in, which is the identity the func builder's fast path keeps. */
ScrDyn *scr_dyn_obj_member_get(const ScrDyn *d, const char *key, size_t key_len);
/* The ACCESSOR half of [[Get]], and ONLY that half: the record walkers'
 * borrow-only read above cannot answer an accessor, so a required field
 * provided by a getter read as ABSENT and the builder threw "got
 * undefined" where Node answers the getter's value (and an OPTIONAL one
 * built the undefined arm, silently). The builder calls this ONLY on the
 * miss path, so a field the data read already answered never runs a
 * getter and nothing that works today changes.
 *
 * Returns +1 on success. NULL with NO pending exception means the
 * property is genuinely absent (there is no accessor for it anywhere on
 * the chain); NULL with a pending exception means the getter threw, and
 * the caller must unwind. A SET-only accessor reads as undefined, which
 * is JS's own answer and not an absence. */
ScrDyn *scr_dyn_obj_accessor_get(const ScrDyn *d, const char *key, size_t key_len);

/* The kinds a ScrPlainMember admits (compiler: ir/lean-record-params.ts). */
#define SCR_PLAIN_UNDEF 1u
#define SCR_PLAIN_NULL 2u
#define SCR_PLAIN_BOOL 4u
#define SCR_PLAIN_NUM 8u
#define SCR_PLAIN_STR 16u
#define SCR_PLAIN_FUNC 32u
#define SCR_PLAIN_ANY 64u
#define SCR_PLAIN_ABSENT 128u
typedef struct {
  const char *name;
  uint32_t len;
  uint32_t mask;
} ScrPlainMember;
/* True when `d` is a plain data object (no prototype, accessor or other side
 * table, not a boundary copy of a static value) whose listed members all have
 * an admitted kind: converting it to the record cannot refuse or run code, and
 * reading a member from it answers what the record would hold. Borrows. */
/* The sunk object literal (compiler ir/sink-literal.ts). */
bool scr_dyn_in_mask(const ScrDyn *d, uint32_t mask);
bool scr_dyn_is_closure_of(const ScrDyn *d, const void *fn);
ScrClosure *scr_dyn_closure_of(const ScrDyn *d);
ScrDyn *scr_dyn_sink_bail(void);
bool scr_dyn_is_sink_bail(const ScrDyn *d);
bool scr_dyn_plain_shape(const ScrDyn *d, const ScrPlainMember *members, size_t n);

/* A view over `d` needs no snapshot of its undeclared keys: a plain data object, so capturing them could neither
 * refuse (their type is unknown) nor run code, and every read through the view asks the object. */
bool scr_dyn_view_lazy(const ScrDyn *d);
/* The capture a lazy view skipped, for the operations that walk the snapshot's slots (the view sync). */
void scr_map_mark_unfilled(struct ScrMap *m);
void scr_map_mark_filled(struct ScrMap *m);
void scr_dyn_view_fill(struct ScrMap *m, const ScrDyn *d, const char *const *declared, const uint32_t *lens, size_t n);
/* An OWN property a BORROW-only caller can have: the member table, then
 * the hidden table's DATA entries. The coercion protocols (toString /
 * valueOf / Symbol.toPrimitive / inspect's %s) ask through this and
 * scr_dyn_proto_get, because they hold no exception path for a getter —
 * so an ACCESSOR-provided toString stays invisible to them, unchanged
 * from before the table held data too. The full [[Get]], accessors and
 * all, is scr_dyn_obj_key_get. */
ScrDyn *scr_dyn_obj_own_data(const ScrDyn *d, const char *key, size_t key_len);
/* Object.getOwnPropertyNames's guard: the emitted own-names walk is the
 * keys walk plus `length`, which is exact only while every own property
 * is ENUMERABLE. A receiver carrying non-enumerable ones would get a
 * SHORT list — and JS orders own keys by creation, which the separate
 * table does not record — so this refuses by name (and names the keys)
 * instead. Borrows; throws catchably, otherwise one NULL test. */
void scr_dyn_own_names_fence(const ScrDyn *d);
/* …and the walk's other half: a minted prototype's `constructor` is an
 * OWN property in Node but is not STORED anywhere (its value comes out
 * of the constructor registry), so the keys walk cannot see it and the
 * fence above deliberately does not refuse for it. This puts the name
 * back, at index 0 — a prototype object is BORN carrying it, so it is
 * first in creation order, which is the order JS lists own keys in.
 * Both borrowed; a no-op for every other receiver. */
void scr_dyn_own_names_ctor(ScrDyn *names, const ScrDyn *o);
/* Is this object a function's MINTED implicit prototype (the object
 * scr_dyn_fn_prototype made and registered)? Node treats one unlike
 * every other object at three surfaces, and each asks here: the keyed
 * WRITE (its `constructor` is a pre-existing NON-ENUMERABLE own
 * property, so [[Set]] keeps the attribute rather than promoting the key
 * into `Object.keys`), the own-names walk above, and util.inspect (whose
 * constructor-name walk requires `value instanceof descriptor.value`,
 * which a prototype object FAILS against its own constructor — so Node
 * renders `F.prototype` as a plain `{}`, not as `F {}`). */
bool scr_dyn_is_minted_proto(const ScrDyn *d);
/* …and the narrower question the OWNERSHIP surfaces ask: does it still
 * have that own `constructor`? `delete F.prototype.constructor` succeeds
 * in Node (the property is configurable) and the two answers part
 * company there — the name leaves Object.hasOwn and the own-names list,
 * a later assignment creates an ORDINARY enumerable member, while `in`
 * keeps answering true because the chain still reaches one. */
bool scr_dyn_minted_proto_has_ctor(const ScrDyn *d);
void scr_dyn_obj_set_proto(ScrDyn *obj, ScrDyn *proto);

/* A FUNCTION value's `prototype` object, created on FIRST demand and
 * stored in the same own-property table `F.k = v` writes to — so
 * `F.prototype` is one object per CLOSURE (JS has one function object per
 * closure, not one per dyn boundary crossing) and a later
 * `F.prototype = Object.create(P)` simply overwrites the member. +1.
 *
 * It STORES no `constructor` member, and it never will: storing one
 * would mean the prototype object retaining a FUNC box retaining the
 * closure retaining the property table retaining the prototype object —
 * a cycle refcounting cannot break and the cycle collector cannot see
 * (the documented dyn→closure stance).
 *
 * The read is answered anyway, and the reason is that a stored property
 * is more than the read needs. A FUNC box is a borrowed-able closure
 * pointer plus five static literals, so the runtime keeps a side
 * REGISTRY from minted prototype object to that descriptor (scr_json.c's
 * `constructor` back-link section) and mints a fresh box per read. The
 * borrowed closure pointer is made safe by construction, not by
 * counting: the closure OWNS its minted prototype (`implicit_proto`
 * above), so the registry key cannot be freed or its address recycled;
 * and both closure teardown paths erase the entry first
 * (scr_closure_ctor_unlink). The one direction that would cycle —
 * prototype OWNING the function — is the one direction nothing stores.
 *
 * `constructor` therefore answers exactly for as long as the function is
 * reachable at all, and reverts to the loud not-supported-yet fence only
 * for a prototype object that OUTLIVED its function. An explicitly
 * assigned one (`F.prototype.constructor = F`, which is how the shipped
 * protobufjs bundle spells its BufferWriter) is a plain own member found
 * by the walk before any of this. */
ScrDyn *scr_dyn_fn_prototype(ScrDyn *fn);
/* True when `d`'s chain reaches such an object (the emitted keyed read
 * asks before turning a missed `constructor` into the fence below —
 * after the registry has already failed to name the function). */
bool scr_dyn_proto_chain_is_fn_pub(const ScrDyn *d);
/* Throws that fence (the emitted keyed read calls it). */
void scr_dyn_proto_ctor_fence(void);

/* ── %Error.prototype% ─────────────────────────────────────────────────
 *
 * THE `Error.prototype` object — a process singleton, because JS has
 * exactly one and two expressions that both name it must answer the
 * same node or `===`, the chain walk and Object.getPrototypeOf would
 * disagree with Node. The frontend lowers the `Error.prototype`
 * expression to this and nothing else; +1 per call.
 *
 * Own properties, all three NON-ENUMERABLE (so `Object.keys` is `[]`
 * like Node's), writable and configurable: `name` ("Error"), `message`
 * ("") and a native `toString`. It carries NO constructor NAME, because
 * Node's util.inspect(Error.prototype) is `{}` and a name would print
 * `Error {}` here and on every descendant.
 *
 * `constructor` is deliberately ABSENT and LOUD
 * (scr_dyn_error_ctor_fence): there is no `Error` function value in a
 * static build to point the back-link at — `new Error(...)` compiles to
 * a runtime error object, not a call through a function box — so
 * answering undefined would be the silent kind of wrong. An explicitly
 * defined one (`Object.create(Error.prototype, { constructor: { value:
 * MyError } })`, which is how the shipped protobufjs bundle spells it)
 * is an ordinary property and answers exactly, shadowing the fence.
 *
 * The singleton is the ROOT of a tree: descendants retain it through
 * their [[Prototype]] link and it retains nothing of theirs, so unlike
 * the function-prototype back-link there is no cycle here to break. */
ScrDyn *scr_dyn_error_prototype(void);
/* Is %Error.prototype% this value, or anywhere above it on the chain?
 * Identity, never shape. False before anything has asked for the
 * singleton (nothing can be linked to a node that does not exist). */
bool scr_dyn_error_proto_in_chain(const ScrDyn *d);
/* `v instanceof Error` over a checked-dynamic value — the ONE predicate
 * BOTH backends emit a call to, so the C and LLVM keyed lanes cannot
 * answer differently. True for anything whose PROTOTYPE chain reaches
 * %Error.prototype% - scr_dyn_from_error's encoding of a runtime
 * ScrError AND a custom error type built by
 * Object.create(Error.prototype, ...), which are now one test rather
 * than two - and for an island-held engine Error. %Error.prototype%
 * itself answers false, like Node's. */
bool scr_dyn_instanceof_error(const ScrDyn *d);

/* `u instanceof Uint8Array` over a checked-dynamic value -- the kind
 * compare AND the DataView flavor, because DataView shares SCR_DYN_BYTES
 * with the typed array and Node keeps them apart. Borrows; never throws.
 * Both backends call this one function so the two lanes cannot answer
 * differently. */
bool scr_dyn_is_u8array(const ScrDyn *d);
/* `u instanceof <TypedArray>` / `u instanceof DataView` over a checked-dynamic value: `elem` is a ScrBytesElem (the typed array
 * of that element, native or engine-held) or SCR_ISL_BIN_DATAVIEW. Borrowed; never throws. */
bool scr_dyn_is_typed(const ScrDyn *d, int elem);
/* Is this dyn value the runtime's ERROR ENCODING (scr_dyn_from_error's
 * product, or any object whose [[Prototype]] chain reaches
 * %Error.prototype%)? THE test - every consumer asks through this, in the
 * runtime and in the C and LLVM the two backends emit, so no two of them
 * can disagree about what an error is. It replaced a reserved "%error"
 * KEY, which could not answer the question at all: "%" is a legal first
 * character of a property name, so a user's own "%error" key was read as
 * the marker while the marker was an own ENUMERABLE property of every
 * error Object.keys could reach. */
bool scr_dyn_is_error_encoding(const ScrDyn *d);
/* The error ENCODING, or a boxed instance of a class rooted in the Error
 * hierarchy (an OBJINST whose instance IS a ScrError): what the root %Error
 * arm of dynMatch/dynCheck asks. */
bool scr_dyn_is_error_value(const ScrDyn *d);
/* One own-or-inherited DATA read over that encoding (`name`, `message`,
 * `code`), BORROW only, NULL when absent - own enumerable member, own
 * hidden property, then the [[Prototype]] chain. The diagnostic and
 * rebuild paths use it because they hold no exception path for a
 * getter. */
const ScrDyn *scr_dyn_err_read(const ScrDyn *d, const char *key, size_t key_len);
/* Throws the `Error.prototype.constructor` fence (the keyed read calls
 * it before the function-prototype one — the receiver reaches both when
 * a function's prototype was replaced by an Object.create of it, and
 * this one names the more specific reason). */
void scr_dyn_error_ctor_fence(void);

/* ── %Uint8Array% ─────────────────────────────────────────────────────────────
 *
 * `Uint8Array` taken as a VALUE: the constructor FUNCTION object, not
 * the identifier chokepoint's opaque identity token. A process
 * singleton, like %Error.prototype% and for the same reason — identity
 * is what `===`, `.prototype`'s pinning and the chain walk all read.
 *
 * It exists because protobufjs stores the constructor in a property and
 * reads THROUGH it at module init (`util.Array = ... Uint8Array ...;`
 * then `util.Array.prototype.subarray`), so by the time `.prototype` is
 * asked for the receiver is a runtime dyn value that no frontend lift
 * can see. A string token answered `undefined` there, silently.
 *
 * typeof "function"; `name` "Uint8Array"; `length` 3; `prototype` PINNED
 * to %Uint8Array.prototype% (whose methods delegate to a
 * %TypedArray%.prototype singleton, so `Object.hasOwn(Uint8Array
 * .prototype, "subarray")` is Node's false while `in` is Node's true);
 * `BYTES_PER_ELEMENT` 1, answered off the box rather than out of its
 * property table so `Object.keys(Uint8Array)` stays Node's `[]`. Calling
 * it without `new` throws Node's "Constructor Uint8Array requires
 * 'new'"; `new` is routed by pointer identity inside scr_dyn_construct.
 * +1 per call, never NULL. Static builds only — under --dynamic the
 * engine owns the real one and the value keeps its fence. */
ScrDyn *scr_dyn_uint8array_ctor(void);
/* The builtin Buffer class as a value (%Buffer%, a function object whose property
 * table holds the twelve enumerable statics) and one enumerable member of
 * require('buffer') by index (scr_dyn_ext.c, the Buffer-value section, where the index
 * order is written). */
ScrDyn *scr_dyn_buffer_ctor(void);
ScrDyn *scr_dyn_buffer_value(double which);
/* require('buffer') as a value: the module object, its fourteen enumerable keys in Node order
 * (scr_dyn_ext.c). Blob and File are the classes of the same unit. */
ScrDyn *scr_dyn_buffer_module(void);
ScrDyn *scr_dyn_blob_class(bool is_file);
/* %Uint8Array.prototype% itself — the same object `Uint8Array.prototype`
 * answers, for the spelling that reaches the member statically. +1. */
ScrDyn *scr_dyn_uint8array_prototype(void);
/* `Uint8Array.from` and `Uint8Array.of`: the two STATIC methods, one box
 * each for the process. They are answered off the constructor BOX rather
 * than out of its property table because Node INHERITS them from
 * %TypedArray% — `Object.hasOwn(Uint8Array, "from")` is false there —
 * and these two entry points are the same boxes a keyed read answers, so
 * the static and the dynamic spelling cannot be two functions.
 *
 * `from(source, mapfn?, thisArg?)` reads an array, another typed array,
 * a string (by CODE POINT) or an array-like `length`/index walk over an
 * object or a function; a receiver that is not the Uint8Array
 * constructor, a non-callable mapfn and a nullish source all throw
 * Node's own TypeErrors, and a source this tier cannot iterate (a handle,
 * a promise, an engine value) refuses by name rather than answering an
 * empty typed array. +1, or NULL with an exception pending. */
ScrDyn *scr_dyn_uint8array_from(void);
ScrDyn *scr_dyn_uint8array_of(void);
/* `b.constructor` on a typed array — the constructor above for a plain
 * Uint8Array, and a LOUD refusal for a Buffer or a non-u8 element kind,
 * whose constructors are different functions this tier does not hold.
 * Answering the Uint8Array one for a Buffer would be a silent wrong
 * answer (`new b.constructor(0)` is protobufjs's Reader.prototype.raw).
 * Borrows; +1, or NULL with the refusal pending. */
ScrDyn *scr_dyn_bytes_constructor(const ScrDyn *d);
/* Property reads off a BYTES box (length / byteLength / byteOffset /
 * BYTES_PER_ELEMENT / constructor / canonical index; a DataView answers
 * byteLength and byteOffset only). +1 on a hit; NULL with an exception
 * pending when the read threw; NULL with nothing pending when the name is
 * not a data property, which leaves the caller's intrinsic-method tail to
 * answer. Both backends' keyed-read helpers call this one body. */
ScrDyn *scr_dyn_bytes_key_get(const ScrDyn *d, const ScrStr *k);
/* ToIntegerOrInfinity over an OPTIONAL index argument of a dynamic
 * method call (missing/undefined -> dflt, a NUM truncates toward zero,
 * any other kind throws the loud fence). Shared by scr_dyn_invoke.c and
 * the typed-array dispatch below, which is why it lives in the
 * always-linked unit. */
double scr_dyn_index_arg(ScrDyn *const *args, size_t argc, size_t i, double dflt,
                         const char *what);
/* Every typed-array METHOD over a BYTES receiver — the ONE body behind
 * both `b.m(...)` (scr_dyn_invoke's BYTES arm) and
 * `Uint8Array.prototype.m.call(b, ...)` (the prototype singleton's
 * thunks), so the two spellings cannot answer differently. `*known` is
 * false when the name is no method of this kind at all, which leaves the
 * caller JS's own is-not-a-function; true with NULL means the refusal or
 * the coercion threw. +1 on success. */
ScrDyn *scr_dyn_bytes_method(ScrDyn *recv, const char *method, ScrDyn *const *args,
                             size_t argc, const char *what, bool *known);
/* The callable-callback gate every array-style callback method runs first:
 * true for a function (a dyn closure or a wrapped engine function), else
 * throws JS's "<type of cb> is not a function" with V8's
 * CalledNonCallable rendering and answers false. Shared by the typed-array
 * callbacks (scr_json.c, always linked) and the dispatch unit's array
 * callbacks. Borrows cb. */
bool scr_dyn_cb_check(const ScrDyn *cb);
/* The sort/toSorted "comparison function must be either a function or
 * undefined: <offender>" TypeError, V8's rendering of the offender. Always
 * throws; one body for arrays and typed arrays. */
void scr_dyn_comparefn_throw(const ScrDyn *cmp);

/* ── ACCESSOR PROPERTIES (Object.defineProperty's get/set half) ────────
 *
 * scr_dyn_obj_key_get is JS's [[Get]] on an OBJ receiver, WHOLE: own
 * member, own accessor, the prototype chain, and the `constructor` fence.
 * Both backends' keyed-read walkers call it instead of open-coding the
 * walk, so the C and LLVM lanes cannot drift apart on what a property
 * answers. Always +1; NULL only with a pending exception (a getter that
 * threw, or the fence). A getter runs with `this` bound to `recv` — the
 * object the READ started from, not the one the accessor was found on.
 *
 * scr_dyn_obj_key_present is `in`'s answer over the same walk (hidden
 * properties included — they ARE properties; Object.keys still skips
 * them because they never enter `entries`). Never throws.
 * scr_dyn_obj_has_own_prop asks the same question without the chain,
 * which is Object.hasOwn's.
 *
 * scr_dyn_obj_define_accessor installs one get/set pair (borrowed
 * halves; either may be the undefined singleton for a one-sided
 * accessor). scr_dyn_obj_define_hidden_data installs the other family —
 * a NON-ENUMERABLE data property, which is what a bare
 * `Object.defineProperty(o, k, { value })` means and what
 * `Object.create(p, descs)` installs. Both drop any own ENUMERABLE
 * member of that name, because a define CONVERTS a property rather than
 * layering one over the other. `configurable` rides along so that
 * scr_dyn_obj_hidden_sealed can answer JS's "Cannot redefine property"
 * — the flag defaults to FALSE, so a second define over a hidden
 * property is a TypeError unless the first one asked for it. */
ScrDyn *scr_dyn_obj_key_get(ScrDyn *recv, const char *key, size_t key_len);
bool scr_dyn_obj_key_present(const ScrDyn *d, const char *key, size_t key_len);
/* `k in h` for a handle: true when the expando a JS write put on it (a Date's own data member) is present. */
bool scr_dyn_handle_has_expando(const ScrDyn *d, const char *key, size_t key_len);
bool scr_dyn_obj_has_own_prop(const ScrDyn *d, const char *key, size_t key_len);
void scr_dyn_obj_define_accessor(ScrDyn *recv, const char *key, size_t key_len,
                                 ScrDyn *getter, ScrDyn *setter, bool configurable,
                                 bool enumerable);
void scr_dyn_obj_define_hidden_data(ScrDyn *recv, const char *key, size_t key_len,
                                    ScrDyn *value, bool writable, bool configurable);
bool scr_dyn_obj_hidden_sealed(const ScrDyn *recv, const char *key, size_t key_len);
/* The attributes of an OWN hidden property (false when there is none) —
 * what ES's ValidateAndApplyPropertyDescriptor needs, because a field a
 * redefinition OMITS keeps the CURRENT property's value rather than
 * defaulting to false. Any out-pointer may be NULL. */
bool scr_dyn_obj_hidden_attrs(const ScrDyn *recv, const char *key, size_t key_len,
                              bool *is_data, bool *writable, bool *configurable,
                              bool *enumerable);
/* …and drops one, for the redefinition back to an ENUMERABLE member. */
void scr_dyn_obj_drop_hidden(ScrDyn *recv, const char *key, size_t key_len);

/* ── the ENUMERABLE accessor, and the SLOT that makes it one ───────────
 *
 * An accessor property that is ENUMERABLE has to be two things at once,
 * and the two tables above each hold one of them. `hidden` holds the
 * descriptor — getter, setter, `configurable`, and now `enumerable` as a
 * fifth element — and records no creation order, which is the reason
 * scr_dyn_own_names_fence refuses in its own message. `entries` IS the
 * creation order, and holds no attributes and no getter.
 *
 * So such a property lives in BOTH: the descriptor in `hidden`, and a
 * SLOT in `entries` that carries the key and NOTHING else.
 * scr_dyn_acc_slot is that slot — one immortal node, told apart by
 * POINTER and by nothing else, so no program value can forge one.
 *
 * What the split buys: scr_dyn_obj_key_order, the ONE own-key projection
 * every enumeration surface in this runtime shares, needs no change at
 * all. The key is already in the table it walks, in the position JS puts
 * it in, so index-keys-first-then-insertion-order stays one
 * implementation rather than two that can drift.
 *
 * What the split costs: `entries` stops being "a table of values". Two
 * rules contain that, and both are load-bearing.
 *
 *   scr_dyn_obj_get answers NULL for a slot. A slot is not a member, so
 *   the honest answer is the one a missing key gets — which is what makes
 *   scr_dyn_obj_resolve fall through to the descriptor, and with it
 *   [[Get]], [[Set]], [[Delete]] and `in`, unchanged. Every builtin that
 *   reads an option out of a bag through that function keeps behaving
 *   exactly as it did when an accessor could only be non-enumerable.
 *
 *   A slot SURVIVES the property going non-enumerable, as a position
 *   TOMBSTONE. ES redefines a property where it is — Object.keys does not
 *   move a name because its `enumerable` flipped — and the slot is the
 *   only record of where that is. `hidden`'s fifth element is the live
 *   answer; the slot only says WHERE.
 *
 * scr_dyn_obj_entry_read is what an ENUMERATION surface calls per entry.
 * Three outcomes, and a caller that collapses two of them is a wrong
 * answer waiting:
 *   +1 value, *skip = false   an ordinary member (retained), or an
 *                             enumerable accessor whose getter has just
 *                             RUN — `this` bound to the receiver, once
 *                             per read, never cached
 *   NULL, *skip = true        a tombstone: not an own enumerable key,
 *                             step over it
 *   NULL, *skip = false       the getter threw; unwind
 *
 * scr_dyn_obj_entry_listed is the same question with nothing run, which
 * is what Object.keys and `for…in` need: Node lists an accessor's name
 * without calling its getter, and calling one there would be an
 * observable side effect JS does not have.
 *
 * scr_dyn_obj_acc_fence is for a surface that walks `entries` and has
 * NOT been taught the slot. Reading a slot as a value answers
 * `undefined` — a key silently missing from a JSON document, a header
 * quietly unset — and a silent wrong answer ranks below a refusal here
 * every time. scr_dyn_obj_has_enum_acc is the cheap predicate behind it:
 * an object with no hidden table answers on one NULL test. */
ScrDyn *scr_dyn_acc_slot(void);
bool scr_dyn_obj_entry_is_slot(const ScrDyn *d, const char *key, size_t key_len);
bool scr_dyn_obj_has_enum_acc(const ScrDyn *d);
void scr_dyn_obj_acc_fence(const ScrDyn *d, const char *surface);
ScrDyn *scr_dyn_obj_entry_read(ScrDyn *recv, const ScrDynEntry *e, bool *skip);
bool scr_dyn_obj_entry_listed(const ScrDyn *recv, const ScrDynEntry *e);
/* Own ENUMERABLE string keys: `entries` length minus its TOMBSTONES.
 * Anything that compares two objects by key count has to ask this rather
 * than read `len`, or an object that once carried an enumerable getter
 * compares unequal to one that never did. */
size_t scr_dyn_obj_enum_key_count(const ScrDyn *d);
/* The own ENUMERABLE property named `key`, READ — the getter runs. NULL
 * when there is no such own enumerable property, and NULL with a pending
 * exception when the getter threw (scr_exc_pending tells them apart).
 * Own-only and enumerable-only on purpose: this is the other half of an
 * own-key WALK, not a [[Get]] — scr_dyn_obj_key_get is that. +1. */
ScrDyn *scr_dyn_obj_own_enum_read(ScrDyn *recv, const char *key, size_t key_len);

/* ── the per-instance property table of a COMPILED class instance ─────
 *
 * `Object.defineProperty(instance, k, desc)` where `k` is a run-time
 * STRING and the receiver is a program class. An instance is a C struct
 * with one field per declared member, so the property has no cell in the
 * layout — it goes into a table the class carries as ONE extra `%props`
 * field, `undefined` until the first define mints it.
 *
 * The table is a dyn OBJ used as PRIVATE STORAGE, and only the five
 * functions below read it. That is the whole safety argument. `entries`
 * on an ordinary dyn object IS every enumeration surface at once, so
 * parking descriptor arrays in one would be a silent wrong answer the
 * moment the object escaped — and this one cannot escape: it lives in a
 * `%`-named field, which no string key spells and which the `in` member
 * set already filters out, and no dyn conversion of a class instance
 * copies fields (a boxed instance is SCR_DYN_OBJINST, which carries the
 * pointer and answers the loud ladder).
 *
 * A member is a five-element descriptor ARR — the `hidden` table's four
 * in the SAME order, plus `enumerable`:
 *
 *     [false, getter, setter,   configurable, enumerable]   accessor
 *     [true,  value,  writable, configurable, enumerable]   data
 *
 * `enumerable` is the element `hidden` cannot have: that table holds the
 * non-enumerables BY CONTRACT, and the property zapo's install.ts:114
 * defines is an enumerable accessor. Keeping the first four elements in
 * `hidden`'s order is not decoration — the same scr_hid_* readers walk
 * both.
 *
 * A PLAIN data property (writable, enumerable, configurable: what an expando write creates, and what a default defineProperty creates) is NOT a row:
 * its entry carries ScrDynEntry.plain_prop and its value is the property itself, which spares the row's node and its items buffer (about 140 bytes
 * per property). Only a non-default property (an accessor, a hidden or read-only or sealed data property) and a field marker keep a row. Every
 * reader asks the entry first (scr_dyn_props_find); a bare value is never read as a row, whatever kind it is.
 *
 * scr_cls_props_ensure answers the table to store back into the field:
 * the existing one retained, or a fresh one. scr_cls_props_define is
 * ValidateAndApplyPropertyDescriptor over it, LOUD for every shape it
 * cannot represent (a key the class already declares, a data descriptor
 * whose flags no cell can carry) and a catchable TypeError for every
 * shape JS itself rejects (a redefinition of a non-configurable
 * property, a non-callable getter). scr_cls_props_has is `in`'s
 * contribution, scr_cls_props_get is [[Get]]'s (it RUNS the getter), and
 * scr_cls_props_inspect pushes one util.inspect frame entry per
 * ENUMERABLE key — `k: [Getter]`, which is what Node prints for an
 * accessor it will not call. */
ScrDyn *scr_cls_props_ensure(ScrDyn *cur);
/* Object.create clone of a class instance's property table (borrowed bag, +1). */
ScrDyn *scr_cls_props_clone(ScrDyn *bag);
bool scr_cls_props_define(ScrDyn *tbl, const ScrStr *key, ScrDyn *desc,
                          bool declared, const ScrStr *cname);
bool scr_cls_props_has(const ScrDyn *tbl, const ScrStr *key);
double scr_cls_props_count(const ScrDyn *tbl);
/* The spec's array-index test over a property key — a canonical decimal
 * string with no leading zero, strictly below 2^32-1. Public because
 * util.inspect has to interleave the run-time table's keys with a
 * compiled class's DECLARED fields, and OrdinaryOwnPropertyKeys puts
 * every index key ahead of every string key across the WHOLE object:
 * Node prints `C { '2': [Getter], '10': [Getter], a: 1, z: [Getter] }`
 * for a class whose only declared field is `a`. */
bool scr_dyn_obj_key_is_index(const char *key, size_t len);
ScrDyn *scr_cls_props_get(const ScrDyn *tbl, const ScrStr *key);
ScrDyn *scr_ee_member_value(const ScrStr *name); /* the function a read of an EventEmitter.prototype member answers (+1), undefined otherwise (scr_dyn_invoke.c) */
ScrDyn *scr_cls_props_read(const ScrDyn *tbl, const ScrStr *key); /* x.k read: +1, undefined when absent (scr_dyn_invoke.c) */
void scr_cls_props_set(ScrDyn *tbl, const ScrStr *key, const ScrDyn *value); /* x.k = v over the table (scr_dyn_invoke.c) */
/* A declared/inferred own field `key` was just created: a non-enumerable MARKER row (a 6-element descriptor) makes the table's
 * insertion order the instance's own-key creation order. No-op when the key already has a row. Never throws. */
bool scr_cls_props_note(ScrDyn *tbl, const ScrStr *key);
/* The enumerable keys of the table, in its insertion order with integer-like keys first (+1 array of +1 strings). */
ScrDyn *scr_cls_props_keys(const ScrDyn *tbl);
void scr_cls_props_inspect(const ScrDyn *tbl, double recurse, double depth, bool index_keys);

/* scriptc's INTERNAL-SLOT pair — the `slots` member's whole API. It is
 * deliberately tiny and deliberately NOT part of any property protocol:
 * no [[Get]], no [[Set]], no `in`, no enumeration, no descriptor family,
 * no prototype walk. A slot exists only because a record shape declares a
 * field its declaredOrder omits, and only the two record walkers (the
 * record-to-dyn converter and the dyn-to-record check) name it. Setting
 * takes ownership of `v`, exactly like scr_dyn_obj_set; getting borrows.
 * A non-OBJ receiver is a no-op / NULL, so a walker needs no kind test of
 * its own. */
void scr_dyn_obj_set_slot(ScrDyn *recv, const char *key, size_t key_len, ScrDyn *v);
ScrDyn *scr_dyn_obj_slot_get(const ScrDyn *d, const char *key, size_t key_len);
/* ...and the CONSTRUCTOR NAME a converted builtin record shows under
 * (IrRecordShape.builtin.ctorName). `name` is a static literal; no
 * ownership is taken. */
void scr_dyn_obj_set_ctor_name(ScrDyn *d, const char *name);

/* `new f(...args)` over a dyn FUNCTION value — the JS [[Construct]] the
 * pre-class constructor idiom needs. Allocates a fresh OBJ whose
 * [[Prototype]] is f.prototype, binds it as the ambient receiver (so the
 * body's `this.x = v` writes land on it), calls through the boxed thunk,
 * and answers the constructor's OBJECT result when it returned one, else
 * the instance (JS's [[Construct]] return rule). `args` is a dyn ARRAY
 * (the emitted argument pack); `what` is the source spelling for the
 * "<name> is not a constructor" TypeError. All borrowed; +1 or NULL with
 * the exception pending. */
ScrDyn *scr_dyn_construct(const ScrDyn *fn, const ScrDyn *args, const ScrStr *what);
/* The callee of `new` through a construct-signature slot (scr_json.c): +1. */
ScrClosure *scr_dyn_construct_view(ScrClosure *c);
/* The Promise constructor as a checked-dynamic value (scr_async_dyn.c, gated by dyn.promiseCtor):
 * one process singleton, +1 per read. scr_dyn_construct routes `new` through it by pointer identity
 * to the hook the unit installs (the hook and the box are NULL until the value is first read). */
ScrDyn *scr_dyn_promise_ctor(void);
extern ScrDyn *scr_promise_ctor_box;
extern ScrDyn *(*scr_promise_construct_hook)(const ScrDyn *args);
/* The Promise constructor value's statics (resolve, all, ...) as native function values, by name: +1, or NULL for a name it
 * does not carry. Installed by scr_async_dyn.c, which links only into programs that hold promises. */
extern ScrDyn *(*scr_promise_static_hook)(const char *key, size_t key_len);
/* The constructor value a promise's prototype names (`Object.getPrototypeOf(p).constructor`): +1. */
extern ScrDyn *(*scr_promise_ctor_provider)(void);
void scr_dyn_resolve_into_pub(ScrPromise *p, ScrDyn *v);
void scr_promise_make_resolvers(ScrPromise *p, ScrDyn **res, ScrDyn **rej);

/* `v instanceof f` — JS's OrdinaryHasInstance over the chain `new`
 * built: is the object `f.prototype` answers anywhere in v's
 * [[Prototype]] chain? Pointer identity, both borrowed.
 *
 * THREE of the operator's outcomes are throws, not answers, and the
 * spec's order between them is observable:
 *   - a right operand that is not an object   → TypeError "…is not an
 *     object"
 *   - one that is an object but not callable  → TypeError "…is not
 *     callable"
 *   - a primitive LEFT operand                → false, asked before the
 *     prototype below is fetched
 *   - a right operand whose `prototype` is not an object → TypeError
 *     "Function has non-object prototype 'X' in instanceof check"
 * The false it returns on a throw is never read (may-throw seed set);
 * a value merely built by another constructor is the one honest false. */
bool scr_dyn_instance_of(const ScrDyn *v, ScrDyn *fn);

/* `Object.create(proto)` over a dyn prototype: a fresh OBJ carrying the
 * same [[Prototype]] link `new` installs, so delegation is LIVE (a
 * member added to the prototype afterwards reads through) and the
 * created object has no own keys. This is what makes a chain deeper
 * than one link — `Child.prototype = Object.create(Parent.prototype)`.
 * null answers the null-prototype dictionary; a primitive throws Node's
 * "Object prototype may only be an Object or null: X". Borrows; +1 or
 * NULL with the exception pending. */
ScrDyn *scr_dyn_obj_create_proto(const ScrDyn *proto);

/* OrdinaryOwnPropertyKeys order over a checked-dynamic OBJ's entry table:
 * ARRAY-INDEX keys first, ascending by value, then every other string key
 * in insertion order. The table stores insertion order, so this is the
 * projection — and it is the ONLY one. Every own-key enumeration in the
 * runtime (Object.keys/values/entries, JSON.stringify, util.format's %j,
 * util.inspect, a function's own property table) goes through it, because
 * when they each had their own idea of the order they did not agree.
 *
 * Answers NULL when the stored order already IS the JS order (no index
 * keys, or they lead and ascend) — no allocation on that path. Otherwise
 * a malloc'd permutation of `len` entry indices the CALLER frees:
 *
 *   size_t *ord = scr_dyn_obj_key_order(d);
 *   for (size_t i = 0; i < d->v.obj.len; i++) {
 *     const ScrDynEntry *e = &d->v.obj.entries[ord ? ord[i] : i];
 *     ...
 *   }
 *   free(ord);
 *
 * Non-OBJ kinds answer NULL. */
size_t *scr_dyn_obj_key_order(const ScrDyn *v);

/* Object.keys/values/entries over the checked-dynamic tree: JS own-key order (array-index
 * keys ascending first), dyn-array results (+1); values/entries RETAIN
 * member nodes. null/undefined receivers throw Node's catchable
 * TypeError. */
ScrDyn *scr_dyn_obj_keys(const ScrDyn *v);
/* Which of a record shape's key orders the object's own keys follow (see scr_json.c). */
size_t scr_dyn_keyorder_index(const ScrDyn *obj, const char *const *names, const size_t *lens, const size_t *counts, size_t k);
/* for-in's own key list: scr_dyn_obj_keys, plus the EventEmitter prototype's
 * enumerable keys for an EventEmitter-rooted instance (see scr_dyn_class.c). */
ScrDyn *scr_dyn_forin_keys(const ScrDyn *v);
/* for-in's visit tests (scr_dyn_class.c): certain = visited without a value check on an
 * EventEmitter-rooted instance; plain = the own-key test for every other receiver. */
bool scr_dyn_forin_certain(const ScrDyn *v, const ScrStr *key);
bool scr_dyn_forin_plain(const ScrDyn *v, const ScrStr *key);
/* Object.hasOwn over a dyn receiver: OBJ member presence, ARR index
 * bounds ("length" included); nullish receivers throw Node's ToObject
 * TypeError; every other kind answers false. */
bool scr_dyn_has_own(const ScrDyn *v, const ScrStr *key);
/* The own-key mask of a view of a class instance: `names` holds the record's `count` field names in bit order, each ended by a
 * NUL, and an empty one for a field that takes no bit. */
void scr_dyn_inst_own_mask(const ScrDyn *v, const char *names, size_t count, uint8_t *mask);
bool scr_dyn_for_in_accessor(const ScrDyn *v, const ScrStr *key);
/* The Buffer-only methods of a BYTES receiver of flavor BUFFER (scr_json.c): *known false when none. */
ScrDyn *scr_dyn_buffer_only_method(ScrDyn *recv, const char *m, ScrDyn *const *args, size_t argc,
                                   const char *what, bool *known);
/* %Buffer.prototype% (scr_buffer_val.c sets it; NULL until built). Borrowed. */
extern ScrDyn *scr_dyn_buffer_proto_ptr;
extern ScrDyn *(*scr_dyn_buffer_ctor_hook)(void); /* a Buffer's .constructor: installed by the buffer-value unit */
/* Object.assign over dyn values (+1 target back; ToObject TypeError on a
 * nullish target). Sources copy their own enumerable keys exactly as
 * Object.keys lists them: OBJ members, ARR/STR/BYTES index keys; nullish
 * and scalar/function/handle sources copy nothing. */
ScrDyn *scr_dyn_assign(ScrDyn *target, const ScrDyn *src);
/* Variadic Object.assign (the spread-source form): the compiler packs
 * every source into one fresh dyn array — pack_push retains a plain
 * source in (BORROWED), pack_push_spread flattens a spread source through
 * the spread-call walk (V8's exact TypeError texts, `what` spelling the
 * spread expression; MAY THROW pending) — then assign_all copies each
 * pack element's own members onto the target left to right and answers
 * the target retained (+1; ToObject TypeError on a nullish target). */
/* `const { a, ...rest } = src` over a dyn value: a fresh object of every own enumerable property of `src` but the
 * names in `skip` (a dyn array of strings), in order; a skipped getter is not run. +1, or NULL pending. */
ScrDyn *scr_dyn_rest_of(const ScrDyn *src, const ScrDyn *skip);
void scr_dyn_pack_push(ScrDyn *pack, ScrDyn *v);
void scr_dyn_pack_push_spread(ScrDyn *pack, const ScrDyn *src, const ScrStr *what);
/* The iterated-path twin — a spread that is NOT the single last argument
 * takes V8's iterator-protocol failure texts, which describe the VALUE
 * ("object null", "number 5", ...) instead of spelling the expression. */
void scr_dyn_pack_push_spread_iter(ScrDyn *pack, const ScrDyn *src);
ScrDyn *scr_dyn_assign_all(ScrDyn *target, const ScrDyn *sources);
ScrDyn *scr_dyn_obj_values(const ScrDyn *v);
ScrDyn *scr_dyn_obj_entries(const ScrDyn *v);

/* dyn construction — the compiler-emitted static→dyn converters (sc_td_*)
 * and index-signature overflow machinery build dyn values directly.
 * Constructors return +1; _new_str RETAINS the string into the node.
 * arr_push and obj_set take OWNERSHIP of the value (+1 moves in); obj_set
 * COPIES the key bytes and replaces a duplicate key's value (later wins,
 * like JS). scr_dyn_undefined returns THE immortal undefined value
 * (rc == SIZE_MAX — retains/releases are no-ops). */
ScrDyn *scr_dyn_undefined(void);
/* The absent marker (see scr_json.c): an UNDEF-kind node that marks a
 * DELETED field of a class instance. Immortal. */
ScrDyn *scr_dyn_absent(void);
/* True for THE absent marker itself (a deleted field, or a prototype-datum field no own write has reached): by pointer. */
bool scr_dyn_is_absent(const ScrDyn *d);
/* ARRAY HOLES (sq5). A hole in a dyn array is the same absent node: every
 * reader sees the undefined KIND (typeof, ===, ToString, JSON null), and only
 * the own-slot surfaces (`in`, Object.keys, forEach/map/filter/reduce skips,
 * inspect `<n empty items>`) ask the pointer. A VALUE read out of a slot must
 * go through scr_dyn_elem_val so the marker never escapes into another slot. */
static inline bool scr_dyn_is_hole(const ScrDyn *d) { return d == scr_dyn_absent(); }
static inline ScrDyn *scr_dyn_elem_val(ScrDyn *d) { return d == scr_dyn_absent() ? scr_dyn_undefined() : d; }
bool scr_dyn_arr_has_index(const ScrDyn *v, size_t idx);
ScrDyn *scr_dyn_new_null(void);
ScrDyn *scr_dyn_new_bool(bool b);
ScrDyn *scr_dyn_new_num(double n);
ScrDyn *scr_dyn_new_str(ScrStr *s);
/* A static match row as Node's exec-shaped dyn result (undefined for an absent group, index/input/groups), +1. */
ScrDyn *scr_regex_row_dyn_new(ScrArr *m);
/* The union walkers' forms: -1, 0, 1 and the empty string are shared immortal nodes (see scr_json.c). Retains like the plain forms. */
ScrDyn *scr_dyn_new_num_sh(double n);
ScrDyn *scr_dyn_new_str_sh(ScrStr *s);
/* The typed-to-dyn STRING LEAF: scr_dyn_new_str, except that a string block someone else also holds (count >= 2, short) hands out the one box already made
 * for it instead of a fresh node (scr_json.c, "SHARED BOXES OF A SHARED STRING"). Retains the string like scr_dyn_new_str; +1 on the returned node. */
ScrDyn *scr_dyn_new_str_conv(ScrStr *s);
ScrDyn *scr_dyn_web_crypto(void); /* globalThis.crypto, the process singleton (+1) */
extern ScrStr *(*scr_dyn_obj_tag_hook)(const ScrDyn *d);
extern ScrStr *(*scr_insp_hook)(ScrDyn *d, const char *cn, double recurse, double depth);
ScrDyn *scr_dyn_new_arr(void);
/* An array's own NAMED properties (ext->extras; see ScrDynObjExt): the
 * extras object or NULL; a keyed read (+1 or NULL); a keyed write (value
 * MOVED). exec/match results ride these. */
ScrDyn *scr_dyn_arr_extras(const ScrDyn *a);
/* A record[] whose element shape is a VIEW SHAPE crossed into the dyn array `d`: its elements are now views of `d`'s own items, so `v` is remembered and
 * scr_dyn_arr_source_take hands `v` itself back while the two still agree element for element. It never refuses a write on either side: a change just
 * makes the take answer NULL and the caller converts as before. */
void scr_dyn_arr_note_source(ScrDyn *d, struct ScrArr *v);
/* The noted source at +1 when it has this element type (`elem_retain`), `d`'s length, and every element's view slot (at `view_off`) is `d`'s item at
 * that index; NULL otherwise. */
struct ScrArr *scr_dyn_arr_source_take(const ScrDyn *d, void *(*elem_retain)(void *), size_t view_off);
ScrDyn *scr_dyn_arr_key_get(const ScrDyn *d, const ScrStr *k);
void scr_dyn_arr_extra_set(ScrDyn *a, const char *key, size_t key_len, ScrDyn *value);
bool scr_dyn_arr_has_extra(const ScrDyn *a, const char *key, size_t key_len);
/* `new Array(n)` — the spec's ArrayCreate: n slots that read undefined (the
 * holes-are-undefined stance scr_dyn_key_set's index growth already took).
 * An n that is not a valid array length (NaN, fractional, negative, >= 2^32)
 * throws the catchable `RangeError: Invalid array length` and answers NULL. */
ScrDyn *scr_dyn_new_arr_len(double n);
/* The ONE-argument `new Array(v)` dispatch: a NUMBER is a length, every
 * other kind is the array's single element. Borrows v (NULL = undefined =
 * the element form). +1, NULL with the RangeError pending. */
ScrDyn *scr_dyn_new_arr_ctor1(ScrDyn *v);
ScrDyn *scr_dyn_new_obj(void);
/* Object.create(null): the fresh null-prototype dictionary (see the
 * null_proto flavor flag above). */
ScrDyn *scr_dyn_new_obj_null_proto(void);
/* Object.prototype as a value (one immortal empty object) and Object.getPrototypeOf over a dyn (see scr_json.c). */
ScrDyn *scr_dyn_object_prototype(void);
ScrDyn *scr_dyn_get_prototype_of(const ScrDyn *d);
ScrDyn *scr_dyn_to_object(const ScrDyn *d);
ScrDyn *scr_dyn_wrapper_new(const ScrDyn *prim);
extern uint32_t scr_wrap_epoch;
bool scr_dyn_wrapper_proto_member(const ScrDyn *d, const char *name, size_t n);
bool scr_dyn_wrapper_user_member(const ScrDyn *d, const char *name, size_t n); /* an own / pre-sentinel prototype member */
bool scr_dyn_prim_instanceof(const ScrDyn *v, double which); /* the dyn.primInstanceOf libCall; false when the wrapper unit is not linked */
ScrDyn *scr_dyn_prim_prototype(double which); /* String / Number / Boolean .prototype as a value (0 / 1 / 2), +1 */
ScrDyn *scr_dyn_prim_init_ret(ScrDyn *self, const ScrDyn *x, double which); /* super(x) of `class C extends String|Number|Boolean` on `self`: +1 self, NULL if it threw */
ScrDyn *scr_dyn_set_prototype_of(const ScrDyn *o, const ScrDyn *proto); /* Object.setPrototypeOf, +1 (o) */
ScrDyn *scr_dyn_unwrap_prim(const ScrDyn *d);
ScrDyn *scr_dyn_unwrap_prim_str(const ScrDyn *d); /* String-method receiver: honours a subclass's toString; NULL when it threw */
ScrDyn *scr_dyn_object_ctor_value(void);
extern ScrDyn *(*scr_builtin_ctor_provider)(double which); /* set by scr_dyn_proto.c; NULL when that unit is not linked */
ScrDyn *scr_dyn_builtin_ctor_value(double which); /* Object/Array/Function/String/Number/Boolean constructor value, +1 */
extern ScrDyn *(*scr_function_ctor_hook)(ScrDyn *const *args, size_t argc);
ScrDyn *scr_dyn_intrinsic_member(const ScrDyn *recv, const char *key, size_t key_len);
const ScrDyn *scr_dyn_wrapper_prim(const ScrDyn *d);
/* The gated unit scr_dyn_proto.c's seam into the dyn core (NULL when the unit is not linked). */
typedef struct ScrDynProtoOps {
  const ScrDyn *(*wrapper_prim)(const ScrDyn *d);
  ScrDyn *(*intrinsic_member)(const ScrDyn *recv, const char *key, size_t key_len);
  bool (*is_intrinsic)(const ScrDyn *d);
  ScrDyn *(*key_get)(ScrDyn *recv, const char *key, size_t key_len);
  /* `new String(x)` / `new Number(x)` / `new Boolean(x)` through the builtin function box: the primitive WRAPPER (the ordinary
   * [[Construct]] would drop the primitive the thunk answers and hand back its fresh `this`). Sets *handled, +1; NULL fn tolerant. */
  ScrDyn *(*construct_builtin)(const ScrDyn *fn, const ScrDyn *args, bool *handled);
  /* The `prototype` of the String / Number / Boolean builtin constructor value (the intrinsic sentinel, +1), or NULL for any other function. */
  ScrDyn *(*builtin_fn_prototype)(const ScrDyn *fn);
  /* The intrinsic prototype (borrowed, immortal) a primitive WRAPPER object without its own [[Prototype]] link inherits from, or NULL for any other value. */
  const ScrDyn *(*wrapper_default_proto)(const ScrDyn *v);
  /* `v instanceof String|Number|Boolean` (which = 0 / 1 / 2): a wrapper of that kind, or an object whose chain reaches its prototype. */
  bool (*prim_instanceof)(const ScrDyn *v, double which);
#ifdef SCR_CALLREUSE
  bool (*originals)(void);
#endif
} ScrDynProtoOps;
extern const ScrDynProtoOps *scr_dyn_proto_ops;
extern ScrDyn *scr_dyn_object_proto_named;
void scr_dyn_make_immortal(ScrDyn *d);
bool scr_dyn_key_is_index(const char *key, size_t len, double *out);
/* The two above chosen at RUN TIME — the record->dyn walker's constructor
 * for a shape whose null-prototype-ness is a per-INSTANCE fact. */
ScrDyn *scr_dyn_new_obj_flavor(int null_proto);
/* ...and the dyn->record builder's probe for the same fact. */
int scr_dyn_is_null_proto(const ScrDyn *d);
/* The source object's [[Prototype]] (+1, NULL when it has none) — what a
 * record materialised at a crossing carries in IrRecordShape.srcproto. */
ScrDyn *scr_dyn_obj_proto_ref(const ScrDyn *d);
/* VIEW GRANT: a record's `%view` member (the dynamic object the record is a view of, NULL when the
 * record was built any other way) as an owned dyn: the object retained, or the undefined singleton. */
ScrDyn *scr_rec_view_get(ScrDyn *slot);
/* VIEW GRANT, PROMOTION: the record's `%view` slot now names `obj` (retained; a previous non-view value is
 * released), because the record just crossed into a dynamic slot as that object. */
void scr_rec_view_promote(ScrDyn **slot, ScrDyn *obj);
/* STRUCT VIEW (value model): a record of a view-granted shape may be a view of ANOTHER record's struct instead of a dynamic
 * object. Its `%view` slot then holds a SCR_DYNH_RECSRC box: the source struct (retained through the map) and the static map of the
 * pair (source shape -> this shape), naming for each of this shape's fields the byte offset of the same field in the source.
 * The slot never leaves the record: scr_rec_view_get answers a SNAPSHOT (a fresh dynamic copy of the source, read by enumeration,
 * JSON and inspect, none of which can keep or mutate it), and scr_rec_view_cross answers what the source itself would be if it
 * crossed into a dynamic slot (a copy that remembers its origin, so a write through it is refused exactly as for the source). */
struct ScrRecSrc;
typedef struct ScrRecSrcMap {
  size_t n;                        /* the target shape's field count */
  const long long *off;            /* byte offset in the source struct of each target field */
  long long own_off;               /* byte offset of the source's own-key mask, or -1 */
  const unsigned char *own_byte;   /* per target field: byte in the mask */
  const unsigned char *own_bit;    /* per target field: bit (0 = the field has no mask bit) */
  void *(*retain)(void *src);
  void (*release)(void *src);
  ScrDyn *(*snapshot)(void *src);  /* +1 fresh dynamic copy */
  ScrDyn *(*cross)(void *src);     /* +1 what the source becomes when it crosses into a dynamic slot */
  /* Converted fields (offset < 0, held in the view's own slot): refresh converts field `idx` into `own` when the source's value is not
   * the one in `seen`; drop releases what `seen` retains. Both NULL when the pair converts nothing. */
  void (*refresh)(const struct ScrRecSrc *r, size_t idx, void *own);
  void (*drop)(void **seen);
  /* The box is a cycle node (the source can hold the view back): edges visits the retained source and seen values that carry a cycle
   * header; gcdrop releases the rest when the collector frees the box. */
  void (*edges)(const struct ScrRecSrc *r, ScrTraceVisit visit, void *ctx);
  void (*gcdrop)(const struct ScrRecSrc *r);
} ScrRecSrcMap;
typedef struct ScrRecSrc {
  size_t rc;
  void *src; /* retained through map->retain */
  const ScrRecSrcMap *map;
  void **seen; /* per target field, the source value its conversion was made from (NULL: no converted field) */
} ScrRecSrc;
ScrDyn *scr_recsrc_box(void *src, const ScrRecSrcMap *map); /* src BORROWED (retained here); +1 slot box */
bool scr_recsrc_is(const ScrDyn *slot);
const ScrRecSrc *scr_recsrc_of(const ScrDyn *slot); /* NULL when the slot is not a struct view */
ScrDyn *scr_rec_view_cross(ScrDyn *slot);
void *scr_recsrc_src(const ScrDyn *slot, const ScrRecSrcMap *map); /* the source a view slot boxes under `map`, borrowed; NULL otherwise */
void *scr_recsrc_slot(const ScrDyn *slot, size_t idx); /* the field slot in the source struct */
void *scr_recsrc_slot_or(const ScrDyn *slot, size_t idx, void *own); /* the same, or `own` when the source holds no such field (offset < 0) */
bool scr_recsrc_present(const ScrDyn *slot, size_t idx, int utag, bool or_slot); /* recordSrcPresent: the own-key question of target field idx, from the source struct */
/* The hot form, for a record whose view slot is NULL (not a view: `own`) or a struct view over a source (a class-sourced view of a shape no
 * dynamic-object view reaches): the source slot, or `own` when the source holds no such field (offset < 0). The caller knows the slot is
 * one of those two; nothing is checked. */
static inline void *scr_recsrc_slot_or_i(const ScrDyn *slot, size_t idx, void *own) {
  if (slot == NULL) return own;
  const ScrRecSrc *r = (const ScrRecSrc *)slot->v.handle.ptr;
  if (r->map->off[idx] >= 0) return (char *)r->src + r->map->off[idx];
  if (r->map->refresh != NULL) r->map->refresh(r, idx, own);
  return own;
}
void scr_recsrc_own(const ScrDyn *slot, size_t idx);  /* a write made it an own key of the source */
void scr_recsrc_unown(const ScrDyn *slot, size_t idx); /* `delete` removed it */
/* One view per (source struct, pair): converting the same source to the same shape twice answers the SAME record, so `===`, Map and
 * Set keys and indexOf, which compare record pointers, see JavaScript's one object. The table does not own the views: a view leaves
 * it when its box is released. find answers the live view (borrowed) or NULL. */
void *scr_recsrc_find(void *src, const ScrRecSrcMap *map);
void scr_recsrc_register(void *rec, void *src, const ScrRecSrcMap *map);
/* VIEW GRANT, SYNC: exchange everything after the refcount word of two records of one shape (the view's snapshot
 * for a freshly read one); the caller then releases the second, which owns the old contents. */
void scr_rec_swap_body(void *a, void *b, size_t size);
/* DYN VIEW IDENTITY (scr_json.c): the checked cast of one dynamic object into one view-granted shape answers ONE record; unreg is the
 * record's death hook. The key is the shape's release function. */
void *scr_dynview_canon(void *rec, const void *view, const void *key, size_t size, size_t view_off, void *(*retain)(void *), void (*release)(void *));
void scr_dynview_unreg(void *rec, const void *view, const void *key);

/* [[Get]] / `in` along a saved [[Prototype]] chain, keyed by a ScrStr:
 * the record's miss path once its own keys have answered nothing. */
ScrDyn *scr_dyn_proto_get_str(const ScrDyn *proto, const ScrStr *k);
int scr_dyn_proto_has_str(const ScrDyn *proto, const ScrStr *k);
/* ...and keyed by a compiler-emitted literal, for the record->dyn walker. */
int scr_dyn_proto_has(const ScrDyn *proto, const char *k, size_t n);
/* Wraps a fresh COPY of the u8 payload. The CLONING constructor — used
 * where JS itself makes a new buffer (structuredClone). Borrows b. */
ScrDyn *scr_dyn_new_bytes_copy(const ScrBytes *b);
/* Wraps the SAME payload, retained (+1 on b; b stays borrowed by the
 * caller). This is the static→dyn BOUNDARY constructor: a typed array is
 * the one composite whose static and dynamic representations are the same
 * refcounted ScrBytes, so the crossing SHARES instead of copying and
 * `write(val, buf, pos) { buf[pos] = val }` reached through an untyped
 * parameter writes the caller's buffer — exactly Node, which has no copy
 * at all. Views (DataView/subarray/Buffer-slice) share their window too:
 * the payload keeps its own `backing` link, so a write through the dyn
 * lands in the owner the view aliases, again like Node. */
ScrDyn *scr_dyn_new_bytes_ref(ScrBytes *b);
/* Marks a static→dyn composite copy — and every ARR/OBJ under it — as one
 * whose mutation would be lost, and answers d unchanged (+0). The tree is
 * the converter's own freshly built, acyclic output (cycle-capable shapes
 * trap before reaching here), so the walk terminates. */
ScrDyn *scr_dyn_mark_static_copy(ScrDyn *d);
/* scr_dyn_mark_static_copy's whole effect, plus the ORIGIN: the static
 * array or record this copy was made from, RETAINED for as long as the
 * copy lives, under the compiler's interned typeKey of its static type.
 * The recovery below hands that object back instead of building a second
 * one, so identity, a write in either direction, and a write made
 * through the original since the crossing all answer what Node answers.
 * Answers d unchanged (+0); `obj` stays borrowed at the call site (the
 * table takes its own reference through `retain`). See the long comment
 * on the table in scr_json.c for why it is a side table and not a
 * field. */
/* The converters a live view of a UNION-element array needs: the element's box into a dyn value, the test that a
 * dyn value can be held by the union, and the checked unboxing (+1 union). Emitted per union type and carried with the
 * copy's origin entry (scr_dyn_origin_mark_elem). NULL ops = not a live view. */
typedef struct ScrDynElemOps {
  ScrDyn *(*box)(void *slot);
  bool (*fits)(const ScrDyn *v);
  void *(*unbox)(const ScrDyn *v);
} ScrDynElemOps;
ScrDyn *scr_dyn_origin_mark_elem(ScrDyn *d, void *obj, const char *tkey, void *(*retain)(void *),
                                 void (*release)(void *), const ScrDynElemOps *ops);
const ScrDynElemOps *scr_dyn_origin_elem_ops(const ScrDyn *d);
ScrDyn *scr_dyn_origin_mark(ScrDyn *d, void *obj, const char *tkey,
                            void *(*retain)(void *), void (*release)(void *));
/* scr_dyn_origin_mark for a crossing whose origin is a record or class of a TRACED shape (a cycle node): the entry is flagged at birth so the collector follows
 * the copy -> origin edge. Emitted only where the compiler knows the shape is traced; every other crossing keeps the plain mark. */
ScrDyn *scr_dyn_origin_mark_t(ScrDyn *d, void *obj, const char *tkey,
                              void *(*retain)(void *), void (*release)(void *));
/* The same two marks for an ARRAY crossing whose source local is dead after the call: when the call's operand temp and that local are
 * the only references (rc == 2) the mark and the pin it takes on the source are skipped; any other count marks exactly as above. */
ScrDyn *scr_dyn_origin_mark_own(ScrDyn *d, void *obj, const char *tkey,
                                void *(*retain)(void *), void (*release)(void *));
ScrDyn *scr_dyn_origin_mark_elem_own(ScrDyn *d, void *obj, const char *tkey, void *(*retain)(void *),
                                     void (*release)(void *), const ScrDynElemOps *ops);
/* "Was this copy made from a live <tkey>?" — the origin BORROWED, or
 * NULL, in which case the caller builds the fresh object it always
 * built. NULL for everything that is not a marked ARR/OBJ copy, so the
 * emitted recovery can ask unconditionally. A key MISMATCH answers NULL
 * too: the same dyn value can be recovered at a different static type
 * than it crossed at, and the origin is the wrong shape there. */
void *scr_dyn_origin_take(const ScrDyn *d, const char *tkey);
/* LIVE ARRAY VIEWS (scr_json.c): a boundary copy of a live number[] /
 * boolean[] / string[] / dyn-element array answers index and `length` reads
 * from the origin, and takes in-place array methods and index writes through
 * to it. See the section comment there. view_key_get answers +1 or NULL (not
 * handled); view_key_set answers whether it handled the write; view_before
 * validates and brings the copy up to date (false = refused, exception
 * pending); view_after commits the mutated copy to the origin. */
typedef struct ScrDynViewOps {
  void (*sync)(ScrDyn *d);
  void (*sync_force)(ScrDyn *d);
  void (*sync_deep)(ScrDyn *d);
  bool (*key_set)(ScrDyn *d, ScrStr *key, ScrDyn *value);
  bool (*live)(ScrDyn *d);
  bool (*before)(ScrDyn *d, const char *method, ScrDyn *const *args, size_t argc);
  void (*after)(ScrDyn *d, const char *method, size_t argc);
  ScrDyn *(*at)(ScrDyn *d, size_t idx);
} ScrDynViewOps;
/* NULL until scr_dyn_view_install runs; the unit (scr_dyn_view.c) links only into
 * a program that can make a live view (moduleUsesDynView), so the always-linked
 * readers below cost a pointer test and nothing else. */
extern const ScrDynViewOps *scr_dyn_view_ops;
void scr_dyn_view_install(void);
ScrDyn *scr_dyn_view_key_get(ScrDyn *d, ScrStr *k);
static inline void scr_dyn_view_sync(ScrDyn *d) { if (scr_dyn_view_ops) scr_dyn_view_ops->sync(d); }
static inline void scr_dyn_view_sync_force(ScrDyn *d) { if (scr_dyn_view_ops) scr_dyn_view_ops->sync_force(d); }
static inline void scr_dyn_view_sync_deep(ScrDyn *d) { if (scr_dyn_view_ops) scr_dyn_view_ops->sync_deep(d); }
static inline bool scr_dyn_view_key_set(ScrDyn *d, ScrStr *key, ScrDyn *value) {
  return scr_dyn_view_ops != NULL && scr_dyn_view_ops->key_set(d, key, value);
}
static inline bool scr_dyn_view_live(ScrDyn *d) { return scr_dyn_view_ops != NULL && scr_dyn_view_ops->live(d); }
static inline bool scr_dyn_view_before(ScrDyn *d, const char *method, ScrDyn *const *args, size_t argc) {
  return scr_dyn_view_ops->before(d, method, args, argc);
}
static inline void scr_dyn_view_after(ScrDyn *d, const char *method, size_t argc) {
  scr_dyn_view_ops->after(d, method, argc);
}
/* The consumers that walk an array's items directly (JSON, inspect, string
 * conversion, spread and iteration) bring a live view up to date first, so
 * a kept copy of an array the static side has since changed reads as the
 * array. One byte test for every other dyn. */
#if defined(__GNUC__) || defined(__clang__)
#define SCR_VIEW_COLD(x) __builtin_expect(!!(x), 0)
#else
#define SCR_VIEW_COLD(x) (x)
#endif
#define SCR_VIEW_FRESH(d)                                                      \
  do {                                                                         \
    if ((d)->static_copy && (d)->kind == SCR_DYN_ARR) scr_dyn_view_sync_deep((ScrDyn *)(d)); \
  } while (0)
/* Drops a dying copy's origin. Called from the ARR/OBJ teardown behind
 * `static_copy`; a node with no entry is a cheap miss. */
void scr_dyn_origin_forget(ScrDyn *d);
/* Marks a module NAMESPACE snapshot: scr_dyn_mark_static_copy's whole
 * effect, plus the `module_ns` flag on the top object so the mutation
 * refusals name the namespace instead of the boundary copy. Answers d
 * unchanged (+0). */
ScrDyn *scr_dyn_mark_module_ns(ScrDyn *d);
/* A finished module namespace: null prototype, then scr_dyn_mark_module_ns; answers d retained (+1). */
ScrDyn *scr_dyn_module_ns_finish(ScrDyn *d);
bool scr_dyn_integrity(const ScrDyn *d, double which);
/* Throws the shared refusal for a mutation attempted through a marked
 * boundary copy. `what` names the operation ("assigning a property",
 * "deleting a property", "'push'") and leads the message. */
void scr_dyn_static_copy_refuse(const char *what);
/* The Buffer-flavored twin: FORCES the flag on rather than reading the
 * payload's flavor, for producers whose ScrBytes is stamped UNKNOWN but
 * whose Node value is a Buffer regardless (stream 'data' chunks). The two
 * constructors above already carry a stamped flavor across on their own. */
ScrDyn *scr_dyn_new_buffer_copy(const ScrBytes *b);
/* A fresh u8 COPY of a SCR_DYN_BYTES payload (+1). Kept for the stream
 * and TLS chunk paths, which want a DETACHED payload; the dynCheck
 * extraction is scr_dyn_bytes_unbox below. */
ScrBytes *scr_dyn_bytes_copy_out(const ScrDyn *d);
/* The SAME SCR_DYN_BYTES payload back, retained (+1): the dynCheck
 * extraction (`u as Uint8Array` / `u as Buffer`). scr_dyn_arrbuf_unbox's
 * rule asked of the view kind. The inbound direction already aliases,
 * so returning a copy here is what made the round trip lose the object
 * and drop a write through the recovered value. */
ScrBytes *scr_dyn_bytes_unbox(const ScrDyn *d);

/* ── ArrayBuffer in the checked-dynamic tree (SCR_DYN_ARRBUF) ──────────
 * The static→dyn BOUNDARY constructor: wraps the SAME ScrBytes payload,
 * retained (+1 on b; b stays borrowed by the caller). `b->elem` must be
 * SCR_BYTES_BUF — the only caller is the emitted converter for a
 * `bytes<buf>` slot, and no other element kind reaches this kind.
 * (scr_dyn_arrbuf_unbox needs ScrDynPath and so lives with the rest of
 * the checked extractions, beside scr_dyn_check_fail.) */
ScrDyn *scr_dyn_new_arrbuf_ref(ScrBytes *b);
/* The keyed READ on an ARRBUF box: `byteLength` answers the size and
 * EVERY other key — `length`, every index — answers the undefined
 * singleton, which is Node exactly (an ArrayBuffer has no index
 * signature and no length). +1, never throws, never NULL. */
ScrDyn *scr_dyn_arrbuf_key_get(const ScrDyn *d, const ScrStr *k);
void scr_dyn_arr_push(ScrDyn *arr, ScrDyn *item);
/* Room for n elements in one allocation: a conversion that knows the length it is about to write (a typed array crossing to dyn) sizes the
 * buffer once, instead of doubling up to the next power of two (751 elements cost 1,024 slots). A no-op when the buffer already holds n. */
void scr_dyn_arr_reserve(ScrDyn *arr, size_t n);
/* Slot-for-slot push: keeps a hole a hole (copies, map results). */
void scr_dyn_arr_push_slot(ScrDyn *arr, ScrDyn *item);
/* Spread completion for a runtime-arity argument list (`f(...xs)` in the
 * checked-dynamic tier): flattens `src` into `arr` per JS's spread over the
 * dyn's iterable kinds — arrays element-by-element (retained), strings by
 * code POINT (the string iterator), bytes by byte — and throws V8's exact
 * SPREAD-CALL TypeError for every other kind (pending; callers check):
 * nullish sources spell the spread expression (`what`), everything else is
 * the generic "Spread syntax requires ..." text. Borrows src. */
void scr_dyn_arr_push_spread(ScrDyn *arr, const ScrDyn *src, const char *what);
/* Array.from(src) with no mapper over a checked-dynamic source: a fresh dyn
 * array (+1) of the iterable's values or the array-like's indices (see the
 * definition in scr_dyn_invoke.c). Borrows src. A throw (nullish source, a
 * getter, an unsupported kind) leaves the exception pending and returns the
 * array so far, so the caller's pending check is the only check it owes. */
ScrDyn *scr_dyn_arr_from(const ScrDyn *src);
/* Destructuring pack over a dyn source: iterable kinds (arrays, strings by
 * code point, bytes) collect into a fresh array (+1); every other kind
 * throws V8's destructuring TypeError — `msg` verbatim when non-empty (the
 * compile-time source spelling), else the runtime kind wording. Borrows
 * both; NULL with the exception pending on the throw. */
ScrDyn *scr_dyn_iter_pack(const ScrDyn *src, const ScrStr *msg);
/* LAZY iteration over a dyn value (for-of): GetIterator by [Symbol.iterator], step with next(), IteratorClose with return().
 * The iterable kinds with a provably equivalent eager walk (arrays, strings, bytes, Map/Set boxes, engine values) keep it:
 * scr_dyn_iter_open answers their packed ARRAY (the same scr_dyn_iter_pack result, errors included) and the loop indexes it. Every
 * other object kind answers a hidden STATE object that holds the iterator, its next, the done flag and the current value; the loop
 * recognizes it by kind (OBJ, where a packed result is always ARR). open throws V8's not-iterable TypeError exactly as pack does.
 * step(it, i) answers whether element i exists (for a state: runs next(), reads done, then value); a throw from next/done/value marks
 * the state done, so close never calls return() on an iterator that failed. val(it, i) is the element (+1). close(it) is
 * IteratorClose: no-op for a packed array or a finished state, else return() runs; while an exception is pending (the loop body threw)
 * a failure of return() is dropped and the original exception stands, otherwise a failure propagates and a non-object result throws.
 * Borrow everything; open/step/close may throw.  The protocol lives in scr_json.c; an object with no [Symbol.iterator] is "not iterable". The checker spells a well-known-symbol member of an object literal
 * `__@iterator@<id>` and a class's member table spells it `sym:iterator`; those are the two places the protocol looks. */
ScrDyn *scr_dyn_iter_open(const ScrDyn *src, const ScrStr *msg);
bool scr_dyn_iter_step(const ScrDyn *it, double i);
ScrDyn *scr_dyn_iter_val(const ScrDyn *it, double i);
void scr_dyn_iter_close(const ScrDyn *it);

/* The iterator protocol's steps, for `for await` (scr_dyn_aiter.c). open_async: true with +1 iterator and next;
 * false with *no_method set (no [Symbol.asyncIterator]) or with an exception pending. */
bool scr_dyn_itp_open_async(ScrDyn *src, ScrDyn **iter, ScrDyn **next, bool *no_method);
ScrDyn *scr_dyn_itp_next(ScrDyn *iter, ScrDyn *next);
bool scr_dyn_itp_result(ScrDyn *res, ScrDyn **val);
ScrDyn *scr_dyn_itp_return(ScrDyn *iter, bool *called);
void scr_dyn_itp_require_object(ScrDyn *res);

ScrDyn *scr_dyn_aiter_open(const ScrDyn *src, const ScrStr *msg);
ScrDyn *scr_dyn_aiter_next(const ScrDyn *it);
bool scr_dyn_aiter_step(const ScrDyn *it, const ScrDyn *w);
ScrDyn *scr_dyn_aiter_value(const ScrDyn *it);
bool scr_dyn_aiter_live(const ScrDyn *it);
ScrDyn *scr_dyn_aiter_close(const ScrDyn *it);
bool scr_dyn_aiter_closed(const ScrDyn *it, const ScrDyn *r);
bool scr_dyn_iter_close_b(const ScrDyn *it); /* the same, answering true (the IR's libCall form) */
bool scr_dyn_iter_close_b(const ScrDyn *it); /* the same, answering true (the IR's libCall form) */
/* any[] helpers over dyn values (scr_array.c): iterable spread and the apply-argument copy. */
/* An any[] (dyn elements) from a dyn iterable: a spread into an any[] literal. NULL with the exception pending. */
ScrArr *scr_arr_from_dyn_iter(const ScrDyn *src, const ScrStr *msg);
/* An any[] as an f64[] of ToNumber values (a fresh copy). NaN-filled with the exception pending on a throwing conversion. */
ScrArr *scr_arr_to_f64_dyn(ScrArr *a);
/* The for-of-over-dyn pack accessors (the emitted index loop drives them
 * over a scr_dyn_iter_pack result, which is ARR by construction).
 * scr_dyn_arr_len answers 0 for non-ARR kinds; scr_dyn_arr_at answers the
 * undefined singleton past the end (both never throw). scr_dyn_arr_at is
 * +1. */
double scr_dyn_arr_len(const ScrDyn *d);
ScrDyn *scr_dyn_arr_at(const ScrDyn *d, double i);
void scr_dyn_obj_set(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);
/* The per-instance property table's two private helpers (ScrDynEntry.plain_prop): the entry of `key` (NULL when absent), and the append of a plain
 * data property under a key the table does NOT hold (ownership of `value` moves in; the store appends, so the new entry is the last one). */
/* Are the `n` bytes at `a` and `b` equal? The object lookups below scan an object's entries linearly and compare every entry whose
 * length matches; a key is almost always short, and a call into the C library's memcmp for 3 to 12 bytes costs several times what the
 * comparison does (22.7 M such calls in a 200-message messaging run). Up to 16 bytes this answers with two (possibly overlapping)
 * loads of the key's own length, never reading outside [0, n). -DSCR_OBJ_NOFAST restores memcmp (the A/B control). */
static inline bool scr_dyn_bytes_eq(const char *a, const char *b, size_t n) {
#ifdef SCR_OBJ_NOFAST
  return memcmp(a, b, n) == 0;
#else
  if (n >= 8) {
    if (n > 16) return memcmp(a, b, n) == 0;
    uint64_t a0, b0, a1, b1;
    memcpy(&a0, a, 8);
    memcpy(&b0, b, 8);
    memcpy(&a1, a + n - 8, 8);
    memcpy(&b1, b + n - 8, 8);
#ifdef SCR_OBJ_PLANT_BUG
    if (SCR_OBJ_PLANT_BUG == 1) return a0 == b0; /* the planted defect: bytes past the first eight are never compared */
#endif
    return ((a0 ^ b0) | (a1 ^ b1)) == 0;
  }
  if (n >= 4) {
    uint32_t a0, b0, a1, b1;
    memcpy(&a0, a, 4);
    memcpy(&b0, b, 4);
    memcpy(&a1, a + n - 4, 4);
    memcpy(&b1, b + n - 4, 4);
#ifdef SCR_OBJ_PLANT_BUG
    if (SCR_OBJ_PLANT_BUG == 2) return a0 == b0; /* the planted defect: the last bytes of a 4-7 byte key are never compared */
#endif
    return ((a0 ^ b0) | (a1 ^ b1)) == 0;
  }
  if (n == 0) return true;
  /* 1 to 3 bytes: the first, the middle and the last cover every byte. */
#ifdef SCR_OBJ_PLANT_BUG
  if (SCR_OBJ_PLANT_BUG == 3) return a[0] == b[0]; /* the planted defect: only the first byte of a 1-3 byte key is compared */
#endif
  return a[0] == b[0] && a[n >> 1] == b[n >> 1] && a[n - 1] == b[n - 1];
#endif
}

/* THE COLLECTOR'S PACING WEIGHT OF A PLAIN ENTRY. The cycle collector paces its passes by scr_cyc_live/8, and a plain property used to be a
 * descriptor row, one live array node, that is no longer allocated. A program whose live set is mostly such properties would then collect several
 * times as often over the same edges (measured: +56% instructions on a small expando micro), so every plain entry keeps counting the node it no
 * longer has: +1 here when one is made, -1 where one dies (the dyn object teardown, the collector's teardown, a delete, a redefinition into a row).
 * -DSCR_PROPS_GHOST=0 switches the weight off (the control that shows the cost). */
#ifndef SCR_PROPS_GHOST
#define SCR_PROPS_GHOST 1
#endif
/* A per-instance property table is marked by `buffer` on its OBJ node: that flag is a BYTES flavor and nothing reads it on an OBJ, so it costs no
 * byte; a recycled node starts with it clear (scr_dyn_alloc). Set only by scr_cls_props_ensure and a clone of a table. */
#define SCR_DYN_IS_PROPS_TABLE(d) ((d)->buffer)
extern size_t scr_cyc_live;
#if SCR_PROPS_GHOST
#define SCR_PROPS_GHOST_ADD(n) (scr_cyc_live += (size_t)(n))
#define SCR_PROPS_GHOST_SUB(n) (scr_cyc_live -= (size_t)(n))
#else
#define SCR_PROPS_GHOST_ADD(n) ((void)(n))
#define SCR_PROPS_GHOST_SUB(n) ((void)(n))
#endif
/* NUMBER SLOTS (compiler ir/num-slot.ts). A class field split in two: the dyn slot `p` and a hidden f64 half `n`. A number lives raw in `n` and `p` holds
 * THE marker below (an immortal undefined-kind node, distinct by pointer alone, which is why release/retain/trace of `p` need no special case); any
 * other value lives in `p`. scr_numslot_get answers the field's value +1 (a fresh number node for a raw number, the retained slot otherwise);
 * scr_numslot_put MOVES `v` in: a number is unboxed into `n` (its node released), anything else replaces `p`, and the old slot is released after the
 * new one is in place. The _v forms are the same functions out of line, for the LLVM lane.
 *
 * PACING. A number held raw is a dyn node that is no longer allocated, so the collector's pacing weight (scr_cyc_live, see SCR_PROPS_GHOST) keeps
 * counting it: +1 when a slot turns into a marker, -1 when a marker slot takes a value, and -SCR_NUMSLOT_GHOSTS(field...) where the instance dies (the
 * class's release and collector teardown, both emitters). Without it a program whose live set is mostly such numbers collected about 1.4x as often
 * over the same edges (measured on the mysql bench: 17 more passes, +0.90% instructions). */
extern ScrDyn scr_numslot_node;
ScrDyn *scr_dyn_new_num(double n);
void scr_dyn_release(ScrDyn *d);
ScrDyn *scr_numslot_get_v(ScrDyn *p, double n);
void scr_numslot_put_v(ScrDyn **p, double *n, ScrDyn *v);
void scr_numslot_ghost_one(ScrDyn *p);
#define SCR_NUMSLOT_GHOSTS(p) ((size_t)((p) == &scr_numslot_node))
static inline ScrDyn *scr_numslot_get(ScrDyn *p, double n) {
  return p == &scr_numslot_node ? scr_dyn_new_num(n) : scr_dyn_retain(p);
}
static inline void scr_numslot_put(ScrDyn **p, double *n, ScrDyn *v) {
  ScrDyn *old = *p;
  if (v->kind == SCR_DYN_NUM) {
    *n = v->v.num;
    *p = &scr_numslot_node;
    scr_dyn_release(v);
    if (old != &scr_numslot_node) SCR_PROPS_GHOST_ADD(1);
  } else {
    *p = v;
    if (old == &scr_numslot_node) SCR_PROPS_GHOST_SUB(1);
  }
  scr_dyn_release(old);
}
/* NARROW SLOTS (compiler ir/narrow-slot.ts). A class's narrow dyn fields own no struct storage: field i is lane i (32 bits) of the hidden words `lanes` when bit
 * i of the 16-bit presence `mask` is set, else entry i of the lazily allocated overflow ARRAY `ext` (a dyn ARR of `n` entries, undefined where unused; `ext`
 * is an ordinary hidden dyn field, so new/release/trace/gcFree/clone treat it like any dyn field). A lane holds an integer 0..4294967295; every other
 * value (a fraction, a negative, -0, NaN, a larger number, any non-number) goes to the array. The pacing weight is the numslot one: a lane stands for a
 * number node that is not allocated, +1 when a lane is taken, -1 when it is given up, -popcount(mask) where the instance dies (SCR_NW_GHOSTS). */
static inline bool scr_nw_fits(double n) {
  return n >= 0 && n <= 4294967295.0 && n == (double)(uint32_t)n && !__builtin_signbit(n);
}
/* The 16-bit presence mask is two adjacent bytes (two hidden bool fields placed first in the layout, so they fill the padding after the order record):
 * every access goes through a byte pointer and a 2-byte memcpy, which is one unaligned-safe move. */
static inline unsigned scr_nw_mask_rd(const uint8_t *m) { uint16_t v; __builtin_memcpy(&v, m, 2); return v; }
static inline void scr_nw_mask_wr(uint8_t *m, unsigned v) { uint16_t w = (uint16_t)v; __builtin_memcpy(m, &w, 2); }
#define SCR_NW_GHOSTS(maskptr) ((size_t)__builtin_popcount(scr_nw_mask_rd((const uint8_t *)(maskptr))))
ScrDyn *scr_nw_get_v(const uint32_t *lanes, const uint8_t *mask, ScrDyn *ext, unsigned idx);
void scr_nw_put_v(uint32_t *lanes, uint8_t *mask, ScrDyn **ext, unsigned idx, unsigned n, ScrDyn *v);
void scr_nw_ghosts_v(const uint8_t *mask);
void scr_nw_ext_store(ScrDyn **ext, unsigned idx, unsigned n, ScrDyn *v);
/* COLD narrow fields (compiler ir/narrow-slot.ts, IrClassDef.narrow.coldFrom): a dyn field no constructor writes owns no struct word and no lane; it is entry `idx` (after the lane fields) of the same
 * overflow array, and an unwritten entry (or no array at all) reads as the field's initial marker, the absent marker or undefined (`absent`, a compile-time constant). */
static inline ScrDyn *scr_nc_get(ScrDyn *ext, unsigned idx, bool absent) {
  if (ext != NULL && ext->kind == SCR_DYN_ARR && idx < ext->v.arr.len && ext->v.arr.items[idx] != NULL) return scr_dyn_retain(ext->v.arr.items[idx]);
  return absent ? scr_dyn_absent() : scr_dyn_undefined();
}
static inline void scr_nc_put(ScrDyn **ext, unsigned idx, unsigned n, ScrDyn *v) { scr_nw_ext_store(ext, idx, n, v); }
ScrDyn *scr_nc_get_v(ScrDyn *ext, unsigned idx, int absent);
void scr_nc_put_v(ScrDyn **ext, unsigned idx, unsigned n, ScrDyn *v);
void scr_nw_ext_clear(ScrDyn *ext, unsigned idx);
static inline ScrDyn *scr_nw_get(const uint32_t *lanes, const uint8_t *mask, ScrDyn *ext, unsigned idx) {
  if (scr_nw_mask_rd(mask) & (1u << idx)) return scr_dyn_new_num((double)lanes[idx]);
  if (ext != NULL && ext->kind == SCR_DYN_ARR && idx < ext->v.arr.len && ext->v.arr.items[idx] != NULL) return scr_dyn_retain(ext->v.arr.items[idx]);
  return scr_dyn_undefined();
}
static inline void scr_nw_put(uint32_t *lanes, uint8_t *mask, ScrDyn **ext, unsigned idx, unsigned n, ScrDyn *v) {
  const unsigned bit = 1u << idx;
  if (v->kind == SCR_DYN_NUM && scr_nw_fits(v->v.num)) {
    lanes[idx] = (uint32_t)v->v.num;
    scr_dyn_release(v);
    if (!(scr_nw_mask_rd(mask) & bit)) {
      scr_nw_mask_wr(mask, scr_nw_mask_rd(mask) | bit);
      SCR_PROPS_GHOST_ADD(1);
      scr_nw_ext_clear(*ext, idx);
    }
    return;
  }
  scr_nw_ext_store(ext, idx, n, v);
  if (scr_nw_mask_rd(mask) & bit) {
    scr_nw_mask_wr(mask, scr_nw_mask_rd(mask) & ~bit);
    SCR_PROPS_GHOST_SUB(1);
  }
}
/* Out of line on purpose: inlined into scr_cls_props_get/has the loop gave every call a larger prologue, including the calls that find no table at all
 * (about 4 in 5 on the mysql bench: +17 instructions each). Each unit that uses it gets its own static copy. */
static __attribute__((noinline)) const ScrDynEntry *scr_dyn_props_find(const ScrDyn *tbl, const char *key, size_t key_len) {
  /* The count-down walk of scr_dyn_obj_get, for its reason: the empty asm keeps the counter a live value, so clang does not rewrite the loop into
   * "advance until an end pointer" (a len * 24 setup on every call). It emits no instruction of its own. */
  const ScrDynEntry *e = tbl->v.obj.entries;
  for (size_t n = tbl->v.obj.len; n != 0; n--, e++) {
    __asm__("" : "+r"(n));
    if (e->key_len == key_len && scr_dyn_bytes_eq(e->key, key, key_len)) return e;
  }
  return NULL;
}
static inline void scr_dyn_props_append_plain(ScrDyn *tbl, const char *key, size_t key_len, ScrDyn *value) {
  scr_dyn_obj_set(tbl, key, key_len, value);
  tbl->v.obj.entries[tbl->v.obj.len - 1].plain_prop = 1;
  SCR_PROPS_GHOST_ADD(1);
}
/* A non-owning member (value_borrowed): `value` is held WITHOUT a reference, so
 * the holder's release skips it. Only for a back-reference to the holder itself,
 * reachable only through a live holder (scr_tls.c's peer certificate). */
void scr_dyn_obj_set_borrowed(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);
/* The PRESENCE-GATED store the record→dyn converters use for an
 * undefined-armed field: identical to scr_dyn_obj_set except that an
 * UNDEFINED value creates no key. An optional field a record does not hold
 * is an ABSENT key in JS, and the record's per-instance union tag is where
 * that fact lives — see the definition in scr_json.c for why this is not a
 * rule about undefined values in general. MOVES the value. */
void scr_dyn_obj_set_present(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);

/* The two above, for a key the COMPILER already put in the image.
 *
 * Identical in every observable way — same ordering, same duplicate rule,
 * same ownership of the value — except that the key bytes are stored BY
 * POINTER instead of copied, and are never freed. `key` must therefore
 * outlive every object it is stored in, which a string literal in .rdata
 * does by construction and a malloc'd buffer does not. The emitter calls
 * these exactly where it writes a literal, which for zapo is 8,972 of
 * 8,975 member-store call sites; everything whose key is a run-time value
 * — scr_dyn_key_set, JSON.parse, spread, Object.assign — keeps the
 * copying entry above. */
void scr_dyn_obj_set_lit(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);
void scr_dyn_obj_add_lit(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);
/* Room for n members in one allocation: a literal or a record conversion knows how many members it is about to write, so the table is sized
 * for them once instead of doubling up to the next power of two (3 members cost 4 slots, 5 cost 8). A no-op when the table already holds n. */
void scr_dyn_obj_reserve(ScrDyn *obj, size_t n);
void scr_dyn_obj_append_lit(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);
void scr_dyn_obj_set_present_lit(ScrDyn *obj, const char *key, size_t key_len, ScrDyn *value);
/* The checked-dynamic keyed WRITE (`h.k = v` on a dyn receiver): OBJ sets
 * the member (JS: later writes win, insertion order); undefined/null and
 * non-object kinds throw Node's catchable TypeErrors (strict-mode
 * wording). All three operands BORROWED (the value is retained in). */
/* `scr_dyn_key_set` at a SLOPPY-mode site: assigning to a class's non-writable `prototype` is ignored silently (Node's sloppy answer); every other write is the strict one. */
void scr_dyn_key_set_sloppy(ScrDyn *recv, ScrStr *key, ScrDyn *value);
void scr_dyn_key_set(ScrDyn *recv, ScrStr *key, ScrDyn *value);
/* d[i] on a dyn value with a NUMBER index. A plain array answers an in-range integer index straight from its slots; every other receiver
 * and every other index takes `slow`, the emitted keyed read, with the index spelled as its canonical string, so the answer is the one
 * `d[String(i)]` always gave. Borrows d; the result is +1 like the keyed read. */
ScrDyn *scr_dyn_idx_get(ScrDyn *d, double i, bool opt, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool));
ScrDyn *scr_dyn_key_idx_get(ScrDyn *d, const ScrDyn *key, bool opt, ScrStr *(*walker)(const ScrDyn *),
                            ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool));
/* `delete recv[key]` — JS's [[Delete]], own-property only, and an ANSWER:
 * true when nothing of that name is own or when it was removed. Both
 * borrowed. Throws: V8's strict-mode "Cannot delete property" for a
 * non-configurable own accessor, Node's ToObject TypeError on an
 * undefined/null receiver, and a loud refusal for an array-element delete
 * (a hole has no representation here) — may-throw. */
bool scr_dyn_key_delete(ScrDyn *recv, ScrStr *key);
bool scr_dyn_key_delete_sloppy(ScrDyn *recv, ScrStr *key);
/* Object.freeze over a FRESH dyn ARRAY (the compiler proves the value is one): sets the frozen flag -- the `null_proto` byte, which only an OBJ reads -- and
 * answers the same array (+1). Every dyn array write path (the methods, index and length writes, delete) consults scr_dyn_arr_is_frozen. */
ScrDyn *scr_dyn_arr_freeze(ScrDyn *d);
static inline bool scr_dyn_arr_is_frozen(const ScrDyn *d) { return d->kind == SCR_DYN_ARR && d->null_proto; }
/* The frozen dyn array's guards, in scr_array_frozen.c (installed only when that unit links; the flag can only be set by it). `set`: a keyed write the array
 * refuses (sloppy: ignored, strict: throws); `del`: a delete it refuses (answers whether it was refused); `invoke`: an in-place method (false = exception pending). */
typedef struct ScrDynFrozenOps {
  void (*set)(ScrDyn *recv, ScrStr *key);
  bool (*del)(ScrDyn *recv, ScrStr *key);
  bool (*invoke)(ScrDyn *recv, const char *method, ScrDyn **args, size_t argc);
} ScrDynFrozenOps;
extern const ScrDynFrozenOps *scr_dyn_frozen_ops;
void scr_arr_drop_value(const ScrArr *a, void *v);
/* `key in v` with a runtime key — the dynHasKey fold per value (OBJ own
 * members, ARR length/valid indices, false elsewhere). Never throws. */
bool scr_dyn_has_key(const ScrDyn *v, const ScrStr *key);
/* Bare `typeof v` on a dyn value: the dyn kind's JS answer (+1 string;
 * null answers "object"). Never throws. */
ScrStr *scr_dyn_typeof(const ScrDyn *d);
/* Receiver-kind-dispatched toString() (Buffer-flavored bytes decode per
 * enc — utf8 default; strings/numbers/booleans/arrays/objects answer
 * JS-exactly; undefined/null throw the catchable TypeError). Borrows; +1. */
ScrStr *scr_dyn_to_string(const ScrDyn *d, const ScrStr *enc);

/* ── the record shape's HIDDEN per-instance toString slot ─────────────
 *
 * MATERIALIZING a JS object into a record struct loses its toString.
 * `x as LongLike` is the identity in JS, so String(x) still reaches the
 * prototype method; the emitted dynCheck builder and the class->record
 * projections COPY the declared members into a struct, after which every
 * ToString question answered Object.prototype's constant -- silently
 * wrong for exactly the values (protobuf `Long`, a shipped package's
 * class behind a checked cast) the boundary exists to admit.
 *
 * Shapes that armed the slot carry one trailing `ScrClosure *` member
 * (zeroed at allocation) holding a zero-argument string-returning
 * closure.  These two entry points are the fill and the read.
 *
 * scr_dyn_tostr_closure MINTS the fill for a dynCheck: a closure over the
 * SOURCE object, answering NULL -- "no slot" -- unless the object really
 * carries a callable own-or-inherited `toString` AND no `valueOf` of its
 * own.  The valueOf condition is not fussiness: ONE slot is read by
 * String(r), `${r}`, r.toString() AND `r + ""`, and the last of those is
 * ToPrimitive's DEFAULT hint, which asks valueOf FIRST.  Where a value
 * has no valueOf the two hints agree (Object.prototype.valueOf returns
 * the object and falls through to toString) and one slot is exact; where
 * it has one they differ -- measured on Node v25.9.0,
 * `"" + {valueOf:()=>42, toString:()=>"TS"}` is "42" while String() of it
 * is "TS" -- so the slot stays empty and both spellings keep the constant
 * they answered before.  Borrows `d`; the closure owns its own +1.
 *
 * scr_rec_tostr READS one: NULL is Object.prototype.toString's constant,
 * which is precisely Node's answer for a record nothing carried a
 * toString into.  A filled slot is USER CODE and may throw; the emitted
 * call site runs the pending check, and a thrown-through call answers the
 * empty string so the caller never sees NULL.  Borrows; +1. */
ScrClosure *scr_dyn_tostr_closure(const ScrDyn *d);
ScrStr *scr_rec_tostr(ScrClosure *slot);
/* The method-call spelling `d.toString(enc?)`: identical, except a
 * null-prototype dictionary throws "<what> is not a function" — its
 * prototype chain has no toString (Node's answer). */
ScrStr *scr_dyn_to_string_method(const ScrDyn *d, const ScrStr *enc, const ScrStr *what);
/* The RANGE spelling `d.toString(enc, start[, end])`: a Buffer receiver
 * decodes the clamped window, a NUMBER takes the radix RangeError (the
 * encoding is not a radix), and every other kind ignores both extra
 * arguments — Node's split, measured. +1. */
ScrStr *scr_dyn_to_string_range(const ScrDyn *d, const ScrStr *enc, ScrDyn *start,
                                ScrDyn *end, const ScrStr *what);
/* JS String() over the dyn kind (units render "null"/"undefined" where
 * scr_dyn_to_string throws) — the web globals' WebIDL ToString. +1. */
ScrStr *scr_dyn_string_coerce(const ScrDyn *d);
/* JS ToString WITH the object protocol (user toString/valueOf members
 * called, their throws propagating) — the WHATWG USVString conversions.
 * ToPrimitive's STRING hint: toString first, valueOf second.
 * Borrows; +1 or NULL with the exception pending. */
ScrStr *scr_dyn_string_coerce_js(const ScrDyn *d);
/* The same protocol with ToPrimitive's DEFAULT hint — valueOf FIRST,
 * toString second — which is what `+` performs on an untyped operand
 * when the other side is a string. `"" + o` and `String(o)` are
 * different conversions and answer differently for an object carrying
 * both methods. Borrows; +1 or NULL with the exception pending. */
ScrStr *scr_dyn_to_primitive_string(const ScrDyn *d);
/* ToPrimitive (ECMA-262 7.1.1) returning the PRIMITIVE itself rather
 * than its string. The kind is load-bearing: `0 == {valueOf(){return
 * false}}` is TRUE (ToPrimitive answers the boolean, ToNumber(false)
 * is 0) while String(false) is "false", whose ToNumber is NaN - so the
 * operators below cannot be routed through the _string spelling. A
 * primitive (and a bigint) answers itself; an object runs the user
 * valueOf/toString in the hint's order and otherwise falls back to
 * scr_dyn_to_string's built-in table; a null-prototype object throws
 * the spec's TypeError. Borrows; +1 or NULL with the exception
 * pending. */
#define SCR_TOPRIM_DEFAULT 0
#define SCR_TOPRIM_NUMBER 1
#define SCR_TOPRIM_STRING 2
ScrDyn *scr_dyn_to_primitive(const ScrDyn *d, int hint);

/* `d instanceof TypeError` (and the other builtin error classes) on a
 * checked-dynamic value: the from_error cache resolves the dyn encoding
 * back to its runtime error and the class's stamped preorder interval
 * answers. A dyn value that never came from an error answers false. */
bool scr_dyn_err_instanceof(const ScrDyn *d, double kind);

/* `u instanceof tls.TLSSocket` on a checked-dynamic value (scr_tls.c). A TLSSocket is a
 * net-socket handle whose TLS transport is attached at construction and never detached, so
 * the transport IS the class membership. Borrowed; false for every other kind. */
bool scr_tls_dyn_instanceof(const ScrDyn *d);

/* structuredClone over the checked-dynamic tree: JSON-safe data + bytes deep-copy;
 * functions/handles throw the spec's catchable DataCloneError; cycles
 * throw the scriptc fence (the checked-dynamic tree cannot represent them). Option
 * validation (shared with scr_domex_clone) throws Node's exact
 * TypeErrors; any non-empty transfer list throws DataCloneError. The
 * _missing form is the zero-argument call: always throws Node's
 * ERR_MISSING_ARGS. Args borrowed (options NULL-tolerant); results +1. */
ScrDyn *scr_structured_clone(const ScrDyn *value, const ScrDyn *options);
ScrDyn *scr_structured_clone_missing(void);
/* structuredClone AS a dyn VALUE: one immortal native closure; zero
 * arguments throw the same ERR_MISSING_ARGS the static spelling does. +1. */
ScrDyn *scr_structured_clone_dyn_value(void);
ScrDyn *scr_structured_clone_transfer_fail(void); /* always throws DataCloneError */
/* Validates a structuredClone options dyn value (throws on failure —
 * callers must check scr_exc_pending). Borrowed, NULL-tolerant. */
void scr_sc_validate_options(const ScrDyn *options);
/* An %Error as the boundary's dyn shape ({name, message[, code]}).
 * Borrows; +1. */
ScrDyn *scr_dyn_from_error(const ScrError *e);
/* The reverse extraction, riding the same identity cache: a dyn error
 * that came from a runtime ScrError answers THAT instance (+1;
 * out-and-back crossings compare reference-equal); alien %error objects
 * rebuild once and enter the cache. Borrows d. */
ScrError *scr_error_from_dyn(const ScrDyn *d); /* scr_async_dyn.c (gated) */
/* A non-Error payload carried through an Error slot (see scr_json.c):
 * wrap (+1 result, borrows payload), test, and the payload (borrowed). */
ScrError *scr_error_wrap_nonerr(const ScrDyn *payload);
bool scr_error_is_nonerr(const ScrError *e);
ScrDyn *scr_error_nonerr_payload(const ScrError *e);
/* The cache's runtime-internal access pair (scr_json.c owns the storage;
 * the gated extraction reads/writes through these). */
ScrError *scr_errdyn_err_of(const ScrDyn *d); /* +1 or NULL */
void scr_errdyn_put(ScrError *e, ScrDyn *d);  /* pairs them: each holds the other */
/* ToBoolean over the dyn kind (JS-exact); borrowed, never throws. */
bool scr_dyn_truthy(const ScrDyn *d);
/* `typeof v === "object"` over a dyn value — the emitted test both
 * backends call. Reads the SAME kind table scr_dyn_typeof does (one list,
 * scr_json.c), which is what keeps "what counts as an object" from
 * drifting between the two lanes and the string form. Borrowed; never
 * throws, never allocates. */
bool scr_dyn_typeof_is_object(const ScrDyn *d);
/* The JS operator conversions over checked-dynamic operands — what an
 * arithmetic, bitwise, relational or `+` operator does to an UNTYPED
 * operand before it computes (scr_json.c):
 *   scr_dyn_to_number  ToNumber (7.1.4) — numbers pass, strings run the
 *                      ECMA-exact StringToNumber, booleans 1/0, null +0,
 *                      undefined NaN. ToInt32/ToUint32 are this plus the
 *                      truncating wrap the f64 bit nodes already do.
 *   scr_dyn_add        JS `+` (13.15.3) — either side a string after
 *                      ToPrimitive makes it concatenation, else ToNumber
 *                      addition; the result kind is a runtime property,
 *                      hence a dyn result (+1).
 *   scr_dyn_lt/le/gt/ge  abstract relational comparison (7.2.13) — two
 *                      strings compare AS strings (scr_str_cmp's
 *                      UTF-16 code-unit order, matching the typed
 *                      strCmp node), everything else through ToNumber
 *                      with NaN answering false.
 * The REFERENCE kinds (object/array/function/bytes/handle/promise/island
 * value) are absent from all of them on purpose: their ToPrimitive calls
 * a user valueOf/toString the dyn model holds no prototype chain for, so
 * they keep the loud dynCheck throw that names the site. Args borrowed;
 * these throw only there (scr_exc_pending; scr_dyn_add answers NULL). */
double scr_dyn_to_number(const ScrDyn *d);
/* Number(v) over a checked-dynamic value (see dyn.numberOf): scr_dyn_to_number, with the BigInt arm answering its double and the Symbol arm the Number() TypeError. */
double scr_dyn_number_of(const ScrDyn *d);
ScrDyn *scr_dyn_add(const ScrDyn *a, const ScrDyn *b);
bool scr_dyn_lt(const ScrDyn *a, const ScrDyn *b);
bool scr_dyn_lt_df(const ScrDyn *a, double y);
bool scr_dyn_lt_fd(double x, const ScrDyn *b);
bool scr_dyn_lt_f_len(double x, ScrDyn *obj, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool));
bool scr_dyn_le_df(const ScrDyn *a, double y);
bool scr_dyn_le_fd(double x, const ScrDyn *b);
bool scr_dyn_le_f_len(double x, ScrDyn *obj, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool));
bool scr_dyn_gt_df(const ScrDyn *a, double y);
bool scr_dyn_gt_fd(double x, const ScrDyn *b);
bool scr_dyn_gt_f_len(double x, ScrDyn *obj, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool));
bool scr_dyn_ge_df(const ScrDyn *a, double y);
bool scr_dyn_ge_fd(double x, const ScrDyn *b);
bool scr_dyn_ge_f_len(double x, ScrDyn *obj, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool));
double scr_dyn_length_num(ScrDyn *obj, ScrDyn *(*slow)(ScrDyn *, ScrStr *, bool));
ScrDyn *scr_dyn_add_df(const ScrDyn *a, double y);
ScrDyn *scr_dyn_add_fd(double x, const ScrDyn *b);
double scr_dyn_add_num(const ScrDyn *a, const ScrDyn *b);
double scr_dyn_add_num_df(const ScrDyn *a, double y);
double scr_dyn_add_num_fd(double x, const ScrDyn *b);
bool scr_dyn_le(const ScrDyn *a, const ScrDyn *b);
bool scr_dyn_gt(const ScrDyn *a, const ScrDyn *b);
bool scr_dyn_ge(const ScrDyn *a, const ScrDyn *b);
/* IsLooselyEqual (7.2.14) with a NUMBER on one side: null/undefined
 * answer FALSE before any conversion (Number(null) is 0, but
 * `0 == null` is false), an object runs ToPrimitive with no hint and
 * the comparison repeats on the result, everything else runs ToNumber
 * with NaN answering false. This is the one loose comparison that
 * needed a runtime primitive rather than a lowering; `==` over two
 * same-kind operands is still strict equality in the frontend.
 * Borrowed; no allocation for the number side. */
bool scr_dyn_loose_eq_num(double n, const ScrDyn *d);
/* IsLooselyEqual over two dyn values; false with the exception pending when a
 * ToPrimitive user method throws. */
bool scr_dyn_loose_eq(const ScrDyn *a, const ScrDyn *b);
/* The fs argument-ladder helpers scr_bytes_io.c shares with the gated
 * checked-dynamic extensions unit (scr_dyn_ext.c). */
void scr_bytes_io_oom(void);
bool scr_fs_int_range_chk(const ScrDyn *v, const char *name, double min, double max, const char *range);
bool scr_fs_cb_chk(const ScrDyn *cb, const char *name);
bool scr_fs_dyn_absent(const ScrDyn *v);
bool scr_fs_encoding_chk(const ScrDyn *opts);
bool scr_fs_path_chk(const ScrDyn *p, const char *name);

/* Buffer.isBuffer over a dyn value (scr_bytes.c). */
bool scr_dyn_is_buffer(const ScrDyn *d, const ScrStr *why);
/* JS === over two dyn values: scalars by value, units by kind, everything
 * reference-shaped by node identity. Borrowed; never throws. */
bool scr_dyn_strict_eq(const ScrDyn *a, const ScrDyn *b);
/* Object.is over two dyn values: SameValue, which is scr_dyn_strict_eq arm
 * for arm except that two NUMBER boxes compare by scr_num_same_value (NaN
 * equals NaN, +0 differs from -0). Borrowed; the RegExp refusal is the same
 * one scr_dyn_strict_eq states. */
bool scr_dyn_same_value(const ScrDyn *a, const ScrDyn *b);
/* Prototype-method dispatch on a dyn receiver (`recv.m(...)` where `m` is
 * a name a dyn-representable prototype declares — push/slice/forEach/
 * apply/...): implemented (kind, name) pairs run JS-exact semantics; a
 * real-but-unimplemented method throws a LOUD "not supported yet" Error;
 * a name the kind's prototype lacks throws Node's "<what> is not a
 * function"; OBJ receivers call the own member. recv/args borrowed,
 * result owned (+1). MAY THROW (NULL with the exception pending). */
ScrDyn *scr_dyn_invoke(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, const char *what);
/* The compiled forEach walk (backend/foreach-direct.ts). begin answers the length to walk, or SIZE_MAX when the receiver
 * is not a plain dyn array and the call goes through scr_dyn_invoke. item answers element i (+1), or NULL for a hole or
 * an index the callback removed. */
size_t scr_dyn_fe_begin(ScrDyn *recv, const ScrDyn *fn, ScrClosure **clo);
ScrDyn *scr_dyn_fe_item(ScrDyn *recv, const ScrClosure *clo, size_t i);
/* scr_dyn_invoke for a method name that is a Buffer numeric accessor literal (see scr_dyn_invoke.c). */
ScrDyn *scr_dyn_invoke_bufnum(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, const char *what);
/* The READ's half of that dispatch — the emitted sc_dyn_key_get's tail,
 * and its OBJ arm's miss.
 *
 * Object.prototype's methods and every primitive prototype's exist in
 * this runtime only as C branches inside scr_dyn_invoke.c, reachable
 * from the CALL and from nowhere else. So `o[k]("hasOwnProperty")`
 * answered `true` while `typeof o[k]` answered `undefined` for the same
 * member on the same object — Node says `function` to both, and nothing
 * in the trap census could see the difference.
 *
 * Answers a callable dyn (+1) BOUND to `recv` when the receiver's kind
 * really has that prototype method, and NULL — leaving the caller's
 * undefined answer alone — otherwise. Never throws. The listed set is
 * exactly the names the dispatch implements or fences loudly by name, so
 * a read cannot claim a member a call would deny; corpus 4242 walks the
 * list and asserts that row by row.
 *
 * Because it is defined in the GATED unit, a module that emits a dyn
 * keyed read pulls scr_dyn_invoke.c (moduleUsesDynInvoke) — deliberately,
 * so this answer can never depend on whether the program happens to make
 * a dyn method call somewhere else. */
ScrDyn *scr_dyn_intrinsic_method_get(ScrDyn *recv, const ScrStr *key);
extern ScrDyn *(*scr_dyn_intrinsic_method_hook)(ScrDyn *recv, const ScrStr *key);
/* `k in o` over the same set. `in` walks the prototype chain, so every
 * name the READ above answers has to be a name `in` reports — otherwise
 * the close would trade one disagreement for another. Borrows; never
 * throws. */
bool scr_dyn_has_intrinsic_method(const ScrDyn *recv, const char *key, size_t key_len);
/* `k in v` with a RUNTIME key (the dyn.hasKey libCall): scr_dyn_has_key's
 * stored walk plus the line above. In the GATED unit because scr_json.c
 * is always linked and must not name the dispatch — which is what puts
 * dyn.hasKey on the dynInvoke link switch. Borrows; never throws. */
bool scr_dyn_has_key_full(const ScrDyn *v, const ScrStr *key);
/* The ELEMENT spelling of the same dispatch -- `recv[k](...)` where the key
 * is a runtime string. JS's o[k](...) is Get(o, ToPropertyKey(k)) followed
 * by Call with `o` bound, exactly like the dot form, so this is
 * scr_dyn_invoke over a key the caller already reduced to a string with
 * the SAME rule the keyed READ uses (a string key rides, an f64 key takes
 * toString) -- `o[k]` and `o[k]()` cannot disagree about which member they
 * mean. protobufjs's 64-bit reader is exactly this shape:
 * `p.call(this)[t](!0)`, where `t` is "toLong" or "toNumber" chosen once
 * at configure time. recv/key/args borrowed, result owned (+1). MAY THROW.
 *
 * NARROWING, stated: the dispatch below takes a NUL-terminated name, so a
 * key holding an embedded NUL truncates there. The dot spelling cannot
 * express such a name at all, and no shipped package in this corpus does. */
ScrDyn *scr_dyn_invoke_pack(ScrDyn *recv, ScrDyn *pack, const ScrStr *method, const ScrStr *what); /* dynInvoke over a built argument array (spread calls) */
ScrDyn *scr_dyn_invoke_key(ScrDyn *recv, const ScrStr *key, ScrDyn *const *args, size_t argc, const char *what);
/* Between a dyn callee's receiver (and key) and its arguments: the Node read that throws for a nullish receiver before any argument runs. MAY THROW (pending). */
void scr_dyn_invoke_guard(ScrDyn *recv, const char *method);
void scr_dyn_invoke_guard_key(ScrDyn *recv, const ScrStr *key);
/* Keyed read on a FUNC node: the own-property table first (defineProperties
 * writes land there), then "name" (the box's best-effort static name; ""
 * for anonymous) and "length" (the boxed arity). Returns +1, or NULL when
 * the key answers nothing (the caller's undefined).
 *
 * Between those two it asks the LIFTED-member accessors below, which are
 * compiled code: in principle a read can therefore throw, and callers
 * that check nothing see NULL with an exception pending. In practice it
 * cannot — a member only binds when its type boxes into dyn, so the
 * getter is a slot read and a box — and the asymmetric gate in
 * lower-expando.ts exists to keep it that way. */
ScrDyn *scr_dyn_fn_get(const ScrDyn *d, const char *key, size_t key_len);
/* The FUNC node's own-property table, ALLOCATING it on first use (+1; the
 * caller releases). FUNC receivers only. The table lives on the CLOSURE,
 * not the dyn box — boxing one function value twice yields two boxes
 * sharing one closure, and JS has ONE function object, so every box must
 * see the same properties. That is also why the emitted per-USE box is
 * correct and no declaration-site interning is needed. */
ScrDyn *scr_dyn_fn_props(ScrDyn *d);
/* LAZY MEMBERS (see scr_json.c "LAZY MEMBERS"): `recv[key] = thunk()` with the call deferred to the first operation that needs the value. All borrowed. `guard` is the
 * install-time test the compiler built (false: run the thunk now). The receiver forms the lazy form cannot represent exactly take the eager path too. */
void scr_dyn_key_set_lazy(ScrDyn *recv, ScrStr *key, ScrDyn *thunk, bool guard);
/* Materialize one lazy member / every lazy member of an object; false when the thunk could not be run to the end (its exception is pending). */
bool scr_dyn_lazy_force(ScrDyn *o, const char *key, size_t key_len);
void scr_dyn_obj_force_lazy_all(const ScrDyn *d);
/* The same for an object or a function value's own-property table (the surfaces that expose a property's shape call these first). */
void scr_dyn_lazy_force_all_any(ScrDyn *t);
void scr_dyn_lazy_force_key_any(ScrDyn *t, const char *key, size_t key_len);
/* The install-time guard of a lazy member: is `v` a function value whose source text is exactly `text`. */
bool scr_dyn_fn_src_is(const ScrDyn *v, const ScrStr *text);
bool scr_dyn_is_plain_data(const ScrDyn *o, const ScrStr *key);
/* A closure that ADAPTS the function value `fn` (a typed-slot wrapper over a boxed function) answers the same own properties: it takes `fn`'s table,
 * allocated now if the function has none yet, so a write through either is seen through both. */
void scr_dyn_fn_share_props(ScrClosure *adapter, const ScrDyn *fn);
/* ── a compiled function's LIFTED members, reachable from any box ─────
 *
 * `function F(){}; F.alloc = fn` at module scope does NOT store into the
 * table above: the compiler lifts each member to a typed MODULE GLOBAL
 * keyed by (function symbol x member key) and routes reads and writes
 * SPELLED THROUGH THE NAME straight at that global (lower-expando.ts).
 * Nothing about that is visible to a FUNC box, so every other route to
 * the same function value — an object property, an array element, a
 * parameter, a local alias, `F.prototype.constructor`, `new F()
 * .constructor` — used to read `undefined`, and a write through one of
 * them landed in the table where no static read could ever see it. Two
 * storages for one JavaScript fact, disagreeing in both directions.
 *
 * The unification keeps the global as the ONE storage and gives the box a
 * way in: the compiler emits a tiny accessor PAIR per lifted member (a
 * `() => dyn` reading the global and a `(dyn) => void` writing it, both
 * ordinary compiled functions) and binds them here at module init. A
 * keyed read that misses the own-property table asks the getter; a keyed
 * write asks the setter. Both spellings then end at the same global, so
 * they cannot disagree.
 *
 * The key is the CLOSURE, borrowed: only module-lifetime function values
 * are ever bound (a top-level declaration's interned immortal closure, or
 * a module-level callable const's), so the pointer cannot be freed or its
 * address recycled while an entry lives. The accessor boxes are OWNED (+1
 * each) and dropped at exit — they wrap immortal accessor closures, so
 * nothing here can cycle. `fn`, `key` and both accessors are borrowed by
 * the bind call itself. */
void scr_dyn_expando_bind(ScrDyn *fn, ScrStr *key, ScrDyn *get, ScrDyn *set);
/* Answers whether this (closure, key) HAS an accessor, and when it does
 * stores the member's value in *out (+1). The two facts are separate on
 * purpose: a throwing accessor also answers NULL, and the caller may have
 * had an exception pending already, so "did anything answer" cannot be
 * read off the value. `*out` is untouched when the answer is false. MAY
 * THROW (the accessor is compiled code). */
bool scr_dyn_expando_get(const ScrClosure *clo, const char *key, size_t key_len, ScrDyn **out);
/* Writes the lifted member and answers true, or answers false when this
 * (closure, key) has no accessor and the caller should store into the
 * own-property table instead. `value` borrowed. MAY THROW. */
bool scr_dyn_expando_set(ScrClosure *clo, const char *key, size_t key_len, ScrDyn *value);
/* Own-property presence on a FUNC node — the property table, then the
 * name/length built-ins. It asks scr_dyn_fn_get, so presence can never
 * disagree with what the keyed READ answers. Borrows; never throws.
 * Declared divergence: Node's `in` also walks Function.prototype
 * ("call" in f is true there), which is the missing prototype chain
 * rather than this predicate. Object.hasOwn is exact. */
bool scr_dyn_fn_has(const ScrDyn *v, const char *key, size_t key_len);
/* ...and the OWN half. The two differ on exactly two names: Node
 * INHERITS `from` and `of` from %TypedArray%, so `Object.hasOwn(
 * Uint8Array, "from")` is false there while `in` is true. */
bool scr_dyn_fn_has_own(const ScrDyn *v, const char *key, size_t key_len);
/* Object.defineProperties over dyn values (targets: OBJ and FUNC). Its
 * ACCESSOR half is the shared one, so `{get,set}` cannot mean two things
 * depending on the spelling; its DATA half is the GRANDFATHERED one —
 * writable/enumerable/configurable accepted and IGNORED, a documented
 * divergence with shipped consumers (test/common's _mustCallInner
 * copying name/length). The singular form and Object.create below do NOT
 * repeat it. Returns the target (+1, JS's return), or NULL with a
 * pending catchable throw. */
ScrDyn *scr_dyn_define_props(ScrDyn *target, ScrDyn *descs);
/* Object.defineProperty over a dyn target — the SINGULAR form, and the
 * one every non-default descriptor arrives in.
 *
 *   accessor descriptor  an OBJ target stores the (get, set) pair as a
 *                        real accessor property; reads call the getter
 *                        and writes the setter, both with `this` bound
 *                        to the RECEIVER. A FUNC target, and any
 *                        `enumerable: true` accessor, refuse loudly.
 *   data descriptor      EXACT-OR-LOUD. defineProperty defaults every
 *                        flag to false, so bare `{ value: v }` means
 *                        NON-ENUMERABLE and non-writable — which is now
 *                        a representable property (the OBJ node's
 *                        `hidden` table), stored with its `writable` and
 *                        `configurable` flags live: [[Set]] refuses a
 *                        read-only slot with V8's text and [[Delete]]
 *                        refuses a sealed one. `enumerable: true,
 *                        writable: true` IS an ordinary own member and
 *                        is stored as one. The ONE refusal left is
 *                        `enumerable: true, writable: false`: an
 *                        enumerated key has to live in the member table,
 *                        whose entries carry no attributes.
 *
 * Returns the target (+1, JS's return), or NULL with a pending catchable
 * throw. Target and descriptor borrowed. */
ScrDyn *scr_dyn_define_prop(ScrDyn *target, ScrStr *key, ScrDyn *desc);
void scr_dyn_capture_stack(ScrDyn *target);
/* `Object.create(proto, descriptors)` and `Object.create(null, descs)` —
 * ES's OrdinaryObjectCreate followed by ObjectDefineProperties, in that
 * order, over the SAME per-descriptor installer scr_dyn_define_prop
 * uses. A refusal releases the half-built object, so it costs nothing
 * but the throw. Both arguments borrowed; the created object comes back
 * +1, or NULL with a pending catchable throw. */
ScrDyn *scr_dyn_obj_create_descs(ScrDyn *proto, ScrDyn *descs);
/* Object.create(getPrototypeOf(src), getOwnPropertyDescriptors(src)) over a dyn src (borrowed, +1). */
ScrDyn *scr_dyn_clone_own(ScrDyn *src);
ScrDyn *scr_dyn_obj_create_null_descs(ScrDyn *descs);
/* The two non-source answers Function.prototype.toString can truthfully
 * give, as SENTINEL addresses in the `src` slot (never dereferenced —
 * compared by pointer). A string literal cannot serve: a user function
 * whose source text happened to equal one would be indistinguishable. */
extern const char SCR_FN_SRC_NATIVE[]; /* a runtime-minted native closure */
extern const char SCR_FN_SRC_BOUND[];  /* the result of Function#bind */
/* Boxes a closure as a callable dyn value. Ownership of `clo` MOVES in
 * (callers retain first when they keep their own reference); `sig`/`name`
 * must be static literals (the box never frees them; name may be NULL).
 * This spelling marks the box NATIVE — it is the runtime's own entry
 * point, and every closure the runtime mints here really is native glue.
 * Compiled boxes go through scr_dyn_new_func_src with their source.
 *
 * `sig` is NOT decoration, and this spelling's contract is NARROWER than
 * _src's: it must be a HUMAN-READABLE spelling ("()", "(error,data)"),
 * never a compiler type key. The emitted dynCheck's exact-signature
 * branch UNWRAPS the closure and calls `clo->fn` through the static C
 * signature that key names, and a closure minted here holds a dyn thunk.
 * Both halves are enforced at the mint and TRAP: NULL (which the emitted
 * `strcmp` dereferences) in _src, and a `func(`-prefixed key here. */
ScrDyn *scr_dyn_new_func(ScrClosure *clo, ScrDynThunk thunk, uint32_t arity, const char *sig, const char *name);
/* scr_dyn_new_func carrying the function's Function.prototype.toString
 * answer: a static source-text literal, one of the SCR_FN_SRC_* sentinels,
 * or NULL when the build carried no text (the renderers then refuse).
 * This is the COMPILER's spelling, so `sig` here IS the interned type key
 * of the function type the value was boxed from — that is what makes
 * the exact-signature unwrap sound. It may not be NULL. */
ScrDyn *scr_dyn_new_func_src(ScrClosure *clo, ScrDynThunk thunk, uint32_t arity, const char *sig, const char *name, const char *src);
/* Function.prototype.toString over a SCR_DYN_FUNC box — the ONE renderer.
 * String(), `+`, template interpolation and `.toString()` all land here so
 * one value cannot answer two ways depending on the spelling that reached
 * it. Returns +1 and NEVER NULL: a box carrying no honest answer
 * (fn.src == NULL) TRAPS. A catchable throw would be silent here — the
 * display walkers append the empty string and leave the exception
 * pending, and their call sites run no pending check. */
ScrStr *scr_fn_to_string(const ScrDyn *d);
/* A function value's own `toString` (an expando), run with the function as `this`: +1 text, NULL with no exception when there is none, NULL with the exception pending when it threw. */
ScrStr *scr_dyn_fn_own_tostring(const ScrDyn *d);
/* Calls a dyn value: a non-function kind throws the catchable TypeError
 * "<what> is not a function" (Node's wording — `what` is the call site's
 * callee spelling) and returns NULL; a function kind delegates to the
 * boxed thunk (per-arg checks live there). `args` entries are BORROWED;
 * the result is owned (+1), or NULL with the exception pending. */
/* Proxy (scr_json.c). new: +1, or NULL with the TypeError pending. The
 * operations answer exactly the trap-or-target forms of the spec for the
 * traps get/set/has/deleteProperty/ownKeys/getOwnPropertyDescriptor/apply;
 * a trap that THROWS propagates. All borrow their arguments. */
ScrDyn *scr_dyn_proxy_new(const ScrDyn *target, const ScrDyn *handler, bool strict);
/* The Proxy operations are defined in the gated unit (scr_dyn_invoke.c) and
 * reached from the always-linked dyn code through this table, which the first
 * scr_dyn_proxy_new installs. `walk`'s mode is a ScrObjWalk. */
typedef struct ScrDynProxyOps {
  ScrDyn *(*get)(ScrDyn *p, const ScrStr *key);
  void (*set)(ScrDyn *p, ScrStr *key, ScrDyn *value);
  bool (*has)(ScrDyn *p, const ScrStr *key);
  bool (*del)(ScrDyn *p, ScrStr *key);
  ScrDyn *(*call)(const ScrDyn *p, ScrDyn *const *args, size_t argc, const char *what);
  ScrDyn *(*construct)(const ScrDyn *p, const ScrDyn *args, const ScrStr *what);
  bool (*is_function)(const ScrDyn *p);
  ScrDyn *(*walk)(ScrDyn *p, int mode);
  ScrDyn *(*json_form)(ScrDyn *p);
  void (*refuse)(const ScrDyn *target, const char *what);
  ScrDyn *(*trap)(const ScrDyn *p, const char *name, bool *threw);
} ScrDynProxyOps;
extern const ScrDynProxyOps *scr_dyn_proxy_ops_ptr;
ScrDyn *scr_dyn_alloc_proxy(void);
typedef enum { SCR_OBJWALK_KEYS, SCR_OBJWALK_VALUES, SCR_OBJWALK_ENTRIES } ScrObjWalk;
void scr_dyn_objwalk_push(ScrDyn *out, ScrObjWalk mode, const char *key, size_t key_len, ScrDyn *value);
ScrDyn *scr_dyn_objwalk(const ScrDyn *v, ScrObjWalk mode);
const char *scr_dyn_kind_name(const ScrDyn *d);
ScrDyn *scr_dyn_proxy_get(ScrDyn *p, const ScrStr *key);
/* The handler's trap `name` (+1), NULL for none (with *threw true and the
 * exception pending when reading it threw or it is not callable). */
ScrDyn *scr_dyn_proxy_trap(const ScrDyn *p, const char *name, bool *threw);
void scr_dyn_proxy_set(ScrDyn *p, ScrStr *key, ScrDyn *value);
bool scr_dyn_proxy_has(ScrDyn *p, const ScrStr *key);
bool scr_dyn_proxy_has_cstr(ScrDyn *p, const char *key, size_t len);
bool scr_dyn_proxy_delete(ScrDyn *p, ScrStr *key);
ScrDyn *scr_dyn_proxy_call(const ScrDyn *p, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_proxy_construct(const ScrDyn *p, const ScrDyn *args, const ScrStr *what);
/* Reflect.apply(target, thisArg, argumentsList) and Reflect.construct(target,
 * argumentsList) over a checked-dynamic target (scr_dyn_invoke.c): V8's exact
 * TypeError texts for a non-callable target and a non-object list. All borrowed;
 * the result is owned (+1), or NULL with the exception pending. */
ScrDyn *scr_dyn_reflect_apply(const ScrDyn *target, const ScrDyn *thisArg, const ScrDyn *list);
ScrDyn *scr_dyn_reflect_construct(const ScrDyn *target, const ScrDyn *list);
/* Whether a FUNC box has [[Construct]] (scr_json.c: decided by its creation-site text). */
bool scr_dyn_fn_is_ctor(const ScrDyn *fn);
bool scr_dyn_reflect_set(ScrDyn *recv, ScrStr *key, ScrDyn *value);
bool scr_dyn_reflect_delete(ScrDyn *recv, ScrStr *key);
bool scr_dyn_reflect_define(ScrDyn *target, ScrStr *key, ScrDyn *desc);
ScrDyn *scr_dyn_proxy_revocable(const ScrDyn *target, const ScrDyn *handler, bool strict);
bool scr_dyn_proxy_is_function(const ScrDyn *p);
/* p.key(args) on a proxy: the get trap supplies the function (called with
 * this = the proxy); with no get trap the call runs on the target. */
ScrDyn *scr_dyn_proxy_invoke(ScrDyn *p, const ScrStr *key, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_dyn_call(const ScrDyn *d, ScrDyn *const *args, size_t argc, const char *what);
/* scr_dyn_call over a dyn ARRAY's elements (the spread-application form —
 * `f(...args)` after the emitted argument array is built): argv IS the
 * array's items. Borrows both; result owned (+1), or NULL pending. */
ScrDyn *scr_dyn_apply(const ScrDyn *d, const ScrDyn *args, const char *what);
/* scr_dyn_apply's shape for a caller that holds the CLOSURE and its thunk
 * rather than the whole dyn value -- the checked-dynamic function
 * adapter, whose captures are exactly those two (a traced FUNC box and
 * the call descriptor, so a ring through the adapter stays collectable).
 * It exists because an adapter whose TARGET spells a rest parameter
 * receives the call's arguments already PACKED into one dyn array, and
 * the thunk underneath wants them positionally: `argv` IS the array's
 * items, so the spread costs nothing and needs no allocation. Entries are
 * BORROWED; the result is owned (+1), or NULL with the exception pending.
 */
ScrDyn *scr_dyn_thunk_apply(ScrClosure *clo, ScrDynThunk thunk, const ScrDyn *args);
/* scr_bytecopy.c (linked only for a program with a site of ir/byte-copy.ts). The table names the accepted writer bodies: `own` is a member the
 * body looks up on its receiver at run time (an own member of that name refuses the turn), LIMITED marks a store that may write less than it
 * advances. */
#define SCR_BC_LIMITED 1u
typedef struct {
  const void *fn;
  const ScrStr *own;
  uint64_t flags;
} ScrBcFn;
void scr_bc_set_table(const ScrBcFn *tab, size_t n, int mode);
ScrDyn *scr_bc_new(ScrDyn *all, double min);
double scr_bc_try(ScrDyn *win, ScrDyn *writer, ScrDyn *value, ScrDyn *len, ScrDyn *self, ScrDyn *buf, ScrDyn *off);
void scr_bc_keep(ScrDyn *win, ScrDyn *buf, ScrDyn *off);
/* ONE POINTER A TURN (ir/turn-copy.ts). `bc` is the window of the loop's writer site, or the dyn undefined. */
/* One addition a turn (ir/turn-sum.ts), in scr_bytecopy.c. */
ScrDyn *scr_ts_new(double mode, ScrDyn *all, double min);
double scr_ts_find(ScrDyn *win, ScrDyn *arr, double index, ScrStr *reads);
double scr_ts_addend(ScrDyn *win);
void scr_ts_keep(ScrDyn *win, double added, ScrDyn *value);
void scr_ts_flush(ScrDyn *win);
ScrDyn *scr_tc_new(double mode, ScrDyn *all, double min);
double scr_tc_find(ScrDyn *win, ScrDyn *bc, ScrDyn *arr, double index, ScrDyn *buf, ScrDyn *off, ScrStr *reads);
void scr_tc_reached(ScrDyn *win);
void scr_tc_empty(ScrDyn *win);
void scr_tc_keep(ScrDyn *win, ScrDyn *bc, ScrDyn *buf, ScrDyn *off, ScrStr *reads);

/* scr_callreuse.c (linked and compiled only for a program with a rewritten loop). The entries of the table are the function bodies of the program that a reused callee may run: MARKS bodies bump the
 * epoch before anything off the list, PURE bodies write no capture (the captures named by `dynmask` must hold primitives). */
#define SCR_CR_MARKS 1u
#define SCR_CR_PURE 2u
#define SCR_CR_ADAPTER 4u /* the lowerer's %fn.adapt: capture 0 is the function it stands for */
typedef struct {
  const void *fn;
  uint64_t dynmask;
  uint64_t flags;
} ScrCrFn;
extern uint64_t scr_cr_epoch;
void scr_cr_engine_enter(void);
void scr_cr_check(ScrDyn *c, double e, ScrDyn *fresh, ScrStr *fn); /* SCRIPTC_CALLREUSE_AUDIT */
extern bool scr_cr_watch; /* true only while a loop with a cache runs */
void scr_cr_door(const ScrClosure *c);
void scr_cr_audit(ScrStr *name);
ScrClosure *scr_cr_door_fn(ScrClosure *c); /* the value of a callee about to be called, +1 */
void scr_cr_set_table(const ScrCrFn *tab, size_t n, int audit);
#ifdef SCR_CALLREUSE
static inline bool scr_cr_builtins_original(void) {
  /* A compiled program that replaces Buffer.byteLength, or another builtin reached as a direct call, is ignored today: the write has no
   * record to test. Its repair must add the test here. */
  return scr_dyn_proto_ops == NULL || scr_dyn_proto_ops->originals();
}
#endif
double scr_cr_enter(void);
void scr_cr_leave(double was);
ScrDyn *scr_cr_new(double width);
void scr_cr_begin(ScrDyn *c);
void scr_cr_arg(ScrDyn *c, ScrDyn *v);
void scr_cr_obj(ScrDyn *c, ScrDyn *v);
void scr_cr_field(ScrDyn *c, ScrDyn *v, ScrStr *name);
double scr_cr_on(ScrDyn *c);
double scr_cr_find(ScrDyn *c);
ScrDyn *scr_cr_hit(ScrDyn *c, double e);
void scr_cr_store(ScrDyn *c, ScrDyn *r, ScrStr *unsafe);
void scr_cr_end(ScrDyn *c);

/* Path spine for dynCheck error messages — a compile-time-shaped linked
 * list the emitted builders stack-allocate per recursion level: `key`
 * non-NULL for an object member segment, else `index` is an array index.
 * Rendered root-first as "$", "$.items[2].price", ... */
typedef struct ScrDynPath {
  const struct ScrDynPath *parent;
  const char *key;
  size_t index;
} ScrDynPath;

/* The dynCheck failure path: builds "TypeError: expected <want> at <path>,
 * got <kind>" (got == NULL renders as "undefined" — a missing object
 * member) and THROWS it through the exception cell (catchable; uncaught it
 * prints as "Uncaught TypeError: ..." and exits 1). This is
 * scriptc-specific behavior — JS `as` never checks (SEMANTICS.md). */
void scr_dyn_check_fail(const ScrDynPath *path, const char *want, const ScrDyn *got);
/* A record VIEW's method member: throws the checked cast's TypeError ("expected function at $.<name>, got <kind>") unless `member` is callable (an undefined member passes when `absent_ok`: a binding whose member is assigned after it is initialised). */
/* True when `d` is a function boxed at exactly the interned signature `sig`. */
bool scr_dyn_fn_is_sig(const ScrDyn *d, const ScrStr *sig);
void scr_dyn_require_fn(const ScrDyn *member, const ScrStr *name, bool absent_ok);

/* dynCheck extraction for an ArrayBuffer target (`u as ArrayBuffer`): an
 * ARRBUF box answers the RETAINED payload (+1 — the same buffer, never a
 * copy, so a view taken through the round trip still aliases the
 * original, which is the whole point of carrying an ArrayBuffer at all);
 * anything else throws the path-annotated catchable TypeError and
 * returns NULL. The rest of the kind is up beside scr_dyn_new_bytes_ref. */
ScrBytes *scr_dyn_arrbuf_unbox(const ScrDyn *d, const ScrDynPath *path, const char *want);

/* ── native handles in the checked-dynamic tree (SCR_DYN_HANDLE) ────────────────────────
 * Per-tag dispatch ops, registered by the handle's owning unit
 * (scr_http_dyn_install / scr_net_dyn_install — emitted main() calls
 * them exactly when the unit is linked, the scr_net_install story), so
 * this always-linked core never references gated units. */
typedef struct ScrDynHandleOps {
  const char *cls; /* Node's constructor name — error texts and dynCheck's "got ..." */
  void *(*retain)(void *h);
  void (*release)(void *h);
  /* Member CALL on a dyn handle (`res.end(...)`): dispatch (tag, method)
   * onto the static lowering's entry point with per-arg checks per the
   * static signature. `self` is the receiving box (`return this` methods
   * answer it +1). Result owned (+1) or NULL with the exception pending.
   * Real-but-unimplemented members throw the loud "not supported yet"
   * ladder; names the class's surface never had throw Node's
   * "<what> is not a function". */
  ScrDyn *(*invoke)(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc, const char *what);
  /* Property READ with a static equivalent (req.url, res.statusCode):
   * +1 boxed value; NULL = no such modeled property (the caller answers
   * the undefined singleton — the checked-dynamic tree's own-property stance); may throw
   * the loud ladder for real-but-unmodeled names (NULL + pending). */
  ScrDyn *(*get)(void *h, const char *key, size_t key_len);
  /* Property WRITE with a static equivalent (res.statusCode = 200):
   * true = handled (value borrowed); false = not a modeled property (the
   * caller throws the loud ladder — Node would take an expando, but a
   * silent per-box expando would break handle identity). May throw its
   * own catchable error (returns true with the exception pending). */
  bool (*set)(void *h, const char *key, size_t key_len, const ScrDyn *value);
  /* Cross-unit pipe DESTINATION hook (`socket.pipe(res)` — the source's
   * unit cannot name the destination's entry points without breaking
   * link gating): the destination accepts a source handle box, or
   * answers false for a pairing it does not model (the caller's loud
   * fence). NULL when the tag accepts no pipes. */
  bool (*pipe_from)(void *dst, const ScrDyn *src);
  /* The BORROWED object of JavaScript expandos written onto this handle (`d.usec = 7` on a Date), or NULL
   * when it has none. util.inspect prints it after the handle's own text, as Node does. NULL when the tag
   * takes no expandos. */
  ScrDyn *(*own_props)(void *h);
  /* The BORROWED table object SYMBOL-keyed properties of this handle live in (`socket[kWebSocket] = ws`),
   * created when `create` is set; NULL while there is none. NULL tag member: the tag stores none, a write fences. */
  ScrDyn *(*sym_bag)(void *h, bool create);
  /* The class's own method call, past any own property a program assigned over the name: what a method read as a
   * value (scr_dyn_method_value) runs. NULL when the tag hands out no method values. */
  ScrDyn *(*builtin)(void *h, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc, const char *what);
  /* `key in h` for the members the tag's class has; NULL answers none. */
  bool (*has)(void *h, const char *key, size_t key_len);
  /* The handle's [Symbol.iterator](): a +1 iterator box whose next() `invoke` answers. NULL = the tag is not iterable. */
  ScrDyn *(*iterate)(void *h, ScrDyn *self);

  /* True when THIS handle is a cycle-collector node (it has a collector
   * header): the dyn trace visits it and the collector's teardown leaves it
   * alone. NULL = the tag's handles never are. Only tags the dyn trace asks
   * about (the HTTP client request) may answer true. */
  bool (*cyc)(void *h);
} ScrDynHandleOps;

void scr_dyn_handle_install(ScrDynHandleTag tag, const ScrDynHandleOps *ops);
/* Drains an iterable handle into `arr`: 0 = not iterable, 1 = drained, -1 = an exception is pending. */
int scr_dyn_handle_drain(ScrDyn *arr, const ScrDyn *src);
bool scr_url_dyn_instanceof(const ScrDyn *d);
bool scr_url_dyn_is_search_params(const ScrDyn *d);
/* The tag's class display name ("IncomingMessage") — error texts across
 * units; answers "object" for an uninstalled tag (error paths only). */
const char *scr_dyn_handle_cls(const ScrDyn *d);
/* The installed ops for a HANDLE box (aborts on a missing install — an
 * internal error: emitted programs install a unit's ops whenever they
 * can box its handles). The dispatch unit's entry into the registry. */
const ScrDynHandleOps *scr_dyn_handle_ops_of(const ScrDyn *d);
/* Boxes a handle by reference (+1 box; retains h through the tag's ops).
 * The tag MUST be installed — emitted programs install a unit's ops
 * whenever they can box its handles. */
ScrDyn *scr_dyn_new_handle(void *h, ScrDynHandleTag tag);
/* process.stdout / process.stderr boxed by reference (scr_lib.c): the handle pointer is the fd (1 or 2). */
ScrDyn *scr_proc_stream_box(double fd);
extern ScrDyn *(*scr_dyn_date_box_hook)(double ms); /* see scr_json.c */
/* `new TextEncoder()` / `new TextDecoder()` evaluate to one of two IMMORTAL
 * strings (scr_json.c) instead of a fresh "utf-8", and scr_dyn_new_str
 * boxes exactly those two as a SCR_DYNH_TEXTCODEC handle — so a codec that
 * escapes into the checked-dynamic tree is an object with its members, not
 * the string it is represented by. scr_textcodec_name answers the class
 * ("TextEncoder" / "TextDecoder") for a box. */
ScrStr *scr_text_encoder_value(void);
ScrStr *scr_text_decoder_value(void);
extern ScrDyn *(*scr_textcodec_box_fn)(ScrStr *s);
bool scr_dyn_is_textcodec(const ScrDyn *d);
bool scr_dyn_str_like(const ScrDyn *d);
ScrStr *scr_dyn_str_value(const ScrDyn *d);
const char *scr_textcodec_name(const ScrDyn *d);
/* dynCheck extraction (`u as IncomingMessage`, a boxed listener's typed
 * parameter): tag match answers the RETAINED pointer (+1 — reference
 * identity, no copy); anything else throws the path-annotated catchable
 * TypeError and returns NULL. */
void *scr_dyn_handle_unbox(const ScrDyn *d, ScrDynHandleTag tag, const ScrDynPath *path, const char *want);
/* Symbols in the checked-dynamic tree. scr_dyn_is_symbol: the box is a Symbol
 * handle. scr_dyn_symbol_descriptive: String(sym), "Symbol(desc)" (+1).
 * scr_dyn_template_to_string: a template span's ToString of an unknown — a
 * Symbol throws Node's TypeError, anything else is `walker`'s answer. */
bool scr_dyn_is_symbol(const ScrDyn *d);
/* A symbol-keyed member of a crossing record: hidden, non-enumerable (see
 * scr_json.c). `set_member` is the overflow walk's store (ordinary keys set). */
void scr_dyn_obj_set_symkey(ScrDyn *d, const char *key, size_t key_len, ScrDyn *v, bool absent_ok);
void scr_dyn_obj_set_member(ScrDyn *d, const char *key, size_t key_len, ScrDyn *v);
/* SYMBOL-keyed properties over a dyn receiver (scr_symbol.c; ECMA-262 [[Get]] / [[Set]] / [[HasProperty]] /
 * [[Delete]] / [[DefineOwnProperty]] with a Symbol key). An OBJ and an ARR keep them in their ext table; a FUNC keeps
 * them in the table that hangs off its closure, so every box of one function value shows them. Everything borrows;
 * get answers +1 (undefined when absent) and walks the prototype chain; set stores an ENUMERABLE writable
 * configurable data property (or updates the value and keeps the attributes of an own one). A nullish receiver throws
 * Node's TypeError; a receiver kind with no symbol storage throws a loud "not supported yet" Error. */
ScrDyn *scr_dyn_sym_get(ScrDyn *recv, ScrSym *k);
/* The same with an explicit [[Get]]/[[Set]] receiver `self` (the `this` an accessor runs with): a class instance's symbol
 * properties live on its table, but their accessors run with the INSTANCE. */
ScrDyn *scr_dyn_sym_get_self(ScrDyn *recv, ScrSym *k, ScrDyn *self);
ScrDyn *scr_dyn_sym_get_opt(ScrDyn *recv, ScrSym *k);
ScrDyn *scr_dyn_sym_tag(ScrDyn *recv); /* recv?.[Symbol.toStringTag]: the built-in tag string of the kind, else undefined (+1) */ /* `recv?.[k]`: a nullish receiver answers undefined */
void scr_dyn_sym_set_self(ScrDyn *recv, ScrSym *k, ScrDyn *v, ScrDyn *self);
void scr_dyn_sym_set_self_sloppy(ScrDyn *recv, ScrSym *k, ScrDyn *v, ScrDyn *self);
bool scr_dyn_sym_has_acc(ScrDyn *recv);
/* A dynamic key whose static type is not a symbol: (receiver, the key as a dyn, the same key converted to a string, ...) -- a symbol key
 * takes the symbol table, anything else the string-keyed operation named. Everything borrowed, like the operation it replaces. */
void scr_dyn_any_set(ScrDyn *recv, ScrDyn *key, ScrStr *keystr, ScrDyn *v);
void scr_dyn_any_set_sloppy(ScrDyn *recv, ScrDyn *key, ScrStr *keystr, ScrDyn *v);
bool scr_dyn_any_delete(ScrDyn *recv, ScrDyn *key, ScrStr *keystr);
bool scr_dyn_any_has(ScrDyn *recv, ScrDyn *key, ScrStr *keystr);
bool scr_dyn_any_has_own(ScrDyn *recv, ScrDyn *key, ScrStr *keystr);
/* Object.getOwnPropertyDescriptor over a dyn receiver (scr_dyn_gopd.c; the symbol arm in scr_symbol.c): the descriptor object or undefined, +1; NULL with a pending throw. */
ScrDyn *scr_dyn_get_own_desc(ScrDyn *recv, ScrStr *key);
ScrDyn *scr_dyn_sym_get_own_desc(ScrDyn *recv, ScrSym *k);
ScrDyn *scr_dyn_any_get_own_desc(ScrDyn *recv, ScrDyn *key, ScrStr *keystr);
ScrDyn *scr_dyn_any_define(ScrDyn *recv, ScrDyn *key, ScrStr *keystr, ScrDyn *desc); /* the table on `recv` holds an accessor row */
void scr_dyn_sym_set(ScrDyn *recv, ScrSym *k, ScrDyn *v);
bool scr_dyn_sym_has(ScrDyn *recv, ScrSym *k);     /* `k in recv`: own, then the chain */
bool scr_dyn_sym_has_own(ScrDyn *recv, ScrSym *k); /* Object.hasOwn(recv, k) */
bool scr_dyn_sym_delete(ScrDyn *recv, ScrSym *k);  /* `delete recv[k]` */
/* The sloppy-mode twins (a CommonJS file without "use strict"): a write that strict mode refuses (read-only property,
 * primitive receiver) and a delete of a non-configurable property are quiet there -- the delete answers false. */
void scr_dyn_sym_set_sloppy(ScrDyn *recv, ScrSym *k, ScrDyn *v);
bool scr_dyn_sym_delete_sloppy(ScrDyn *recv, ScrSym *k);
/* Object.defineProperty(recv, k, desc) for a DATA descriptor ({value, writable, enumerable, configurable}); answers the
 * receiver (+1). An own property keeps the attributes the descriptor omits, a new one gets false for them. An accessor
 * descriptor (get / set) throws a loud "not supported yet" Error. */
ScrDyn *scr_dyn_sym_define(ScrDyn *recv, ScrSym *k, ScrDyn *desc);
/* Object.getOwnPropertySymbols(recv) / the symbol half of Reflect.ownKeys: a fresh symbol[] (+1) in creation order. */
ScrArr *scr_dyn_sym_own_keys(ScrDyn *recv);
/* Reflect.ownKeys's symbol half: pushes `recv`'s own symbol keys (symbol values) onto the dyn array `names` and answers it +1. */
ScrDyn *scr_dyn_sym_append(ScrDyn *names, ScrDyn *recv);
/* The same list restricted to ENUMERABLE keys (what spread, Object.assign and util.inspect copy or print). */
ScrArr *scr_dyn_sym_own_enum_keys(ScrDyn *recv);
/* Replays the source object's key order on a converted record (see scr_json.c). `ks` is scr_map_keys_js_order_all of the overflow store. */
void scr_dyn_obj_apply_key_order(ScrDyn *d, ScrArr *ks);
ScrStr *scr_dyn_symbol_descriptive(const ScrDyn *d);
ScrStr *scr_dyn_template_to_string(const ScrDyn *d, ScrStr *(*walker)(const ScrDyn *));
/* String(unknown) at its explicit call site: a Symbol answers "Symbol(desc)". */
ScrStr *scr_dyn_string_explicit(const ScrDyn *d, ScrStr *(*walker)(const ScrDyn *));
/* Keyed read on a HANDLE box (the emitted sc_dyn_key_get's arm): the
 * tag's modeled properties answer boxed values; everything else answers
 * the undefined singleton (the checked-dynamic tree's own-property stance — SEMANTICS.md)
 * unless the ops fence it loudly. +1, or NULL with a pending exception. */
ScrDyn *scr_dyn_handle_key_get(const ScrDyn *d, const ScrStr *k);
/* The borrowed table of the properties the program stored on handle d, or NULL. */
ScrDyn *scr_dyn_handle_stored(const ScrDyn *d);
/* The static handle ops for the always-linked Stats tag (scr_lib.c). */
double *scr_stats_field_slot(ScrStats *s, int idx); /* the numeric field (0..13) as a writable slot */
ScrDyn **scr_stats_props_slot(ScrStats *s);
ScrDyn **scr_stats_over_slot(ScrStats *s, int which); /* a written time member (retained), or NULL; which 1..4 */          /* the own enumerable members object (or NULL) */
void *scr_stats_cache_get(ScrStats *s, int which);   /* a cached Date (borrowed) or NULL; which 1..4 */
void scr_stats_cache_store(ScrStats *s, int which, void *date, void (*release)(void *)); /* takes date's +1 */
ScrStats *scr_stats_from_fields(const double *f);    /* the fs.Stats constructor's snapshot (+1) */


/* ── class instances in the checked-dynamic tree (SCR_DYN_OBJINST) ────
 * Boxes by REFERENCE (+1 box; retains o through the descriptor's `_v`
 * adapters). `cls` is a static compiler-emitted descriptor; the box does
 * not own it. */
ScrDyn *scr_dyn_new_objinst(void *o, const ScrDynClass *cls);
/* The next emitter registration binds `this` to its emitter (boxed like `emitter`) around each call. */
void scr_emitter_bind_next_this(const ScrDyn *emitter);
void scr_emitter_set_owner(ScrEmitter *em, const ScrDyn *inst);
/* node:http STATUS_CODES (+1, one object per process). */
ScrDyn *scr_http_status_codes(void);
/* The instance's OWN preorder position — its vtable's when the class is a
 * hierarchy member (so a base-typed box of a derived instance still
 * answers the derived position, exactly like `x instanceof C`), the
 * descriptor's `pre` for a standalone class. */
size_t scr_dyn_objinst_pre(const ScrDyn *d);
/* `dynMatch` against a class target: an OBJINST box whose instance sits
 * inside [pre, post]. False for every other kind — never throws. */
bool scr_dyn_objinst_is(const ScrDyn *d, size_t pre, size_t post);
/* `dynCheck` extraction (`u as Thing`, a boxed predicate's narrowed
 * result): an in-interval instance answers the RETAINED pointer (+1 —
 * the SAME object, no copy, so identity survives the round trip);
 * anything else throws the path-annotated catchable TypeError and
 * returns NULL. */
void *scr_dyn_objinst_unbox(const ScrDyn *d, size_t pre, size_t post,
                            const ScrDynPath *path, const char *want);
/* The boxed class's display name — error texts across units. */
const char *scr_dyn_objinst_cls(const ScrDyn *d);
/* The boxed instance pointer, and only when the instance's OWN class
 * is `cls` or below it -- what a compiled walker needs before it may
 * GEP into a class struct through a box. The test is
 * scr_dyn_objinst_is, so it reads the position out of the instance's
 * VTABLE and not out of the box's descriptor: a Derived instance in a
 * Base-typed slot boxes as Base, and the answer must depend on what
 * the object is, not on the declared type of a slot it passed
 * through. The interval and not equality because a subclass's layout
 * opens with its base chain's fields as an identical prefix -- which
 * buys nothing yet (every descriptor that reaches here has pre ==
 * post) and costs nothing, being the predicate instanceof already
 * uses. NULL for every other kind, for a position outside the
 * interval, and for a NULL box or descriptor; never throws. */
void *scr_dyn_objinst_ptr_of(const ScrDyn *d, const ScrDynClass *cls);
/* ── the class unit's ops table ────────────────────────────────────────────
 * Everything that consumes a class's member tables beyond the read side lives
 * in scr_dyn_class.c, compiled only into a program with a class
 * (moduleUsesDynClass); its emitted main calls scr_dyn_class_install(). The
 * wrappers below are the names the always-linked units call: with no unit
 * installed no class exists to answer, so each is a no-answer. */
typedef struct ScrDynClassOps {
  ScrDyn *(*class_box)(const ScrDynClass *cls);
  const ScrDynClass *(*class_of_value)(const ScrDyn *d);
  ScrDyn *(*error_get)(ScrDyn *d, const ScrStr *key);
  void (*error_set)(ScrDyn *d, const ScrStr *key, const ScrDyn *value);
  bool (*error_has)(const ScrDyn *d, const char *key, size_t key_len);
  bool (*error_delete)(ScrDyn *d, const ScrStr *key);
  ScrDyn *(*fn_get)(const ScrDyn *d, const char *key, size_t key_len);
  ScrDyn *(*construct)(const ScrDyn *fn, const ScrDyn *args, bool *handled);
  bool (*set)(ScrDyn *recv, const ScrStr *key, const ScrDyn *value);
  int (*objinst_delete)(ScrDyn *recv, const ScrStr *key);
  ScrDyn *(*walk_error)(const ScrDyn *v, ScrObjWalk mode);
  bool (*error_rooted)(const ScrDyn *d);
  bool (*error_instanceof)(const ScrDyn *d, int kind);
  /* The user valueOf/toString protocol of a class instance (ToPrimitive over
   * the member table). Lives in the gated class unit so a program that declares
   * no class never links it. Same contracts as scr_dyn_to_primitive / scr_dyn_to_string. */
  ScrDyn *(*objinst_to_primitive)(const ScrDyn *d, int hint);
  ScrStr *(*objinst_to_string)(const ScrDyn *d);
  /* util.format %s: 1 when the instance's toString is a function (method, or a field holding one),
   * 0 when not, 2 when reading a field threw (pending). */
  int (*objinst_user_tostring)(const ScrDyn *d);
  /* A per-evaluation CLASS VALUE (scr_dyn_new_evalclass): the dyn box of the evaluation object it
   * holds (borrowed), or NULL when `d` is not one. */
  const ScrDyn *(*eval_inner)(const ScrDyn *d);
  /* `v instanceof fn` when `fn` is a class value (declared or per-evaluation): *handled says so. */
  bool (*instance_of)(const ScrDyn *v, const ScrDyn *fn, bool *handled);
  /* Object.keys / values / entries over a class value (declared or per-evaluation): its own ENUMERABLE
   * static fields, appended to `out`. 0: not a class value; 1: done; -1: a read threw (pending). */
  int (*class_walk)(const ScrDyn *v, ScrObjWalk mode, ScrDyn *out);
  /* `String(V)` of a class value (declared or per-evaluation): its source text (+1), or NULL when `d` is not a class value or
   * this build carries no exact text for it. */
  ScrStr *(*class_text)(const ScrDyn *d);
  /* Is this minted prototype object a CLASS's (declared or per-evaluation)? */
  bool (*is_class_proto)(const ScrDyn *p);
  /* Does the instance's run-time property table hold `key` (an own property, enumerable or not)? 1/0, or -1
   * when the instance's class carries no table (the caller keeps its own answer). */
  int (*objinst_props_has)(const ScrDyn *d, const ScrStr *key);
  /* Does the instance's run-time property table hold `k` (raw bytes)? scr_dyn_objinst_member asks it before it answers a METHOD
   * row: an own property of that name (a keyed write `this[k] = v` over a method's name) shadows the method on the prototype. */
  bool (*objinst_own_shadows)(const ScrDyn *d, const char *k, size_t klen);
  /* The own-property snapshot of an instance whose class carries the run-time property table (see scr_dyn_objinst_snapshot). */
  ScrDyn *(*objinst_snapshot)(const ScrDyn *d, bool *unsup);
  /* A member the instance answers that no row lists (its table's key, or a prototype-table member): +1 or NULL. */
  ScrDyn *(*objinst_extra_get)(const ScrDyn *d, const char *k, size_t klen);
  /* The enumerable keys of the class's prototype table (+1 array) or NULL. */
  ScrDyn *(*objinst_proto_keys)(const ScrDyn *d);
  /* The class VALUE (the one immortal function box `x.constructor` answers) of a registered class descriptor: +1. */
  ScrDyn *(*class_value_of)(const ScrDynClass *cls);
  /* The class's PROTOTYPE OBJECT (the one `C.prototype` answers and `Object.getPrototypeOf(instance)` must answer too): +1, or NULL for a class that
   * carries no prototype rows (the caller keeps its intrinsic stand-in). */
  ScrDyn *(*class_prototype)(const ScrDynClass *cls);
  /* A STATIC ACCESSOR of the class value `v` (`static get z()` / `static set z(v)`): 2 when a BASE class declares it (not an own property of `v`); 1 with *getter / *setter set to the two function values (+1, NULL
   * for an absent half) when `key` names one, else 0 (a method, a field, an unknown name, an evaluation's class value). */
  int (*class_static_accessor)(const ScrDyn *v, const char *key, size_t key_len, ScrDyn **getter, ScrDyn **setter);
} ScrDynClassOps;
/* +1 OBJ holding the instance's own ENUMERABLE string-keyed properties in Node's order (creation order: the table's insertion order
 * with the field markers scr_cls_props_note leaves, integer-like keys first ascending), values read once. NULL with *unsup true when
 * the build cannot answer exactly (the caller keeps its loud fence); NULL with *unsup false when a read threw (pending). */
ScrDyn *scr_dyn_objinst_snapshot(const ScrDyn *d, bool *unsup);
bool scr_dyn_sloppy_write(void);
extern const ScrDynClassOps *scr_dyn_class_ops;
void scr_dyn_class_install(void);
/* The registered class descriptors (scr_dyn_objinst_registry's table). */
const ScrDynClass *const *scr_dyn_class_registry(size_t *n);
/* The built-in table for a class instance with no user method (Error.prototype's form, or
 * "[object Object]"), and the fence for a class with no member table. Always linked (scr_json.c). */
ScrDyn *scr_dyn_objinst_builtin_prim(const ScrDyn *d);
ScrStr *scr_dyn_objinst_builtin_string(const ScrDyn *d);
static inline bool scr_dyn_objinst_error_rooted(const ScrDyn *d) { return scr_dyn_class_ops != NULL && scr_dyn_class_ops->error_rooted(d); }
static inline ScrDyn *scr_dyn_class_box(const ScrDynClass *cls) { return scr_dyn_class_ops ? scr_dyn_class_ops->class_box(cls) : NULL; }
static inline const ScrDynClass *scr_dyn_class_of_value(const ScrDyn *d) { return scr_dyn_class_ops ? scr_dyn_class_ops->class_of_value(d) : NULL; }
/* The preorder position of the DECLARED class whose value `d` is, or SIZE_MAX when `d` is not a declared class
 * value (the OUT direction of a classval: each candidate class is compared by its `pre`). */
size_t scr_dyn_classval_pre(const ScrDyn *d);
/* The class VALUE a minted prototype object (or an object whose chain reaches one) answers as `constructor` (+1), or NULL. */
ScrDyn *scr_dyn_proto_chain_ctor_pub(const ScrDyn *d);
static inline const ScrDyn *scr_dyn_class_eval_inner(const ScrDyn *d) { return scr_dyn_class_ops ? scr_dyn_class_ops->eval_inner(d) : NULL; }
/* A per-evaluation class value: a NON-immortal function object that holds the evaluation (its static side) by
 * reference, boxed as an instance of the static-side class `cls`. +1. The box's identity is the evaluation. */
ScrDyn *scr_dyn_new_evalclass(void *o, const ScrDynClass *cls);
/* The identity a function value compares and hashes by: the evaluation of a per-evaluation class value,
 * else the closure (one function crossing the dyn boundary twice is one JS function). */
const void *scr_dyn_fn_ident(const ScrDyn *d);
ScrClosure *scr_dyn_fn_clo_of(const ScrDyn *d);
ScrDynThunk scr_dyn_fn_thunk_of(const ScrDyn *d);
ScrDyn *scr_dyn_error_class_box(int kind); /* the builtin error class value of a kind (scr_json.c), always linked; NULL for DOMException */
ScrDyn *scr_dyn_error_class_value(double kind); /* the same, as a value of the dyn.errorClass libCall (+1) */
static inline ScrDyn *scr_dyn_error_member_get(ScrDyn *d, const ScrStr *key) { return scr_dyn_class_ops ? scr_dyn_class_ops->error_get(d, key) : NULL; }
static inline void scr_dyn_error_member_set(ScrDyn *d, const ScrStr *key, const ScrDyn *value) { if (scr_dyn_class_ops) scr_dyn_class_ops->error_set(d, key, value); }
static inline bool scr_dyn_error_member_has(const ScrDyn *d, const char *key, size_t key_len) { return scr_dyn_class_ops && scr_dyn_class_ops->error_has(d, key, key_len); }
static inline bool scr_dyn_error_member_delete(ScrDyn *d, const ScrStr *key) { return scr_dyn_class_ops && scr_dyn_class_ops->error_delete(d, key); }

/* ── a boxed instance of a class that roots in the runtime's Error hierarchy ──
 * The instance IS a ScrError (the prefix layout), so its message, name, code
 * and stack memo are the runtime's cells and its other own properties live in
 * the expando bag (scr_error_prop_set) -- none of which the class's member
 * table (the user's own fields and methods) lists. These answer the named
 * member from the box itself. `d` must be an OBJINST box whose class is
 * errorRooted (scr_dyn_objinst_error_rooted). */
/* message / name / code / stack / a bag key: +1, the undefined singleton when
 * the error has no such property. */
/* A write: a STRING message/name/code lands in its cell (and drops a bag
 * entry that would shadow it), a string `stack` replaces the memo, anything
 * else is an own property in the bag, which reads win over the cells. */
/* `key in error`: the cells that exist, and the bag. */
/* `delete error[key]`: a bag key is removed (true); the four cells answer
 * false, which keeps the caller's loud ladder (a cell has no "removed"). */
/* The loud ladder for every operation the box has no layout to answer
 * (keyed access, calls, iteration, JSON, structuredClone, inspect,
 * String()): "<what> on a dynamic <Class> is not supported yet". Always
 * throws catchably; returns false so callers can `return
 * scr_dyn_objinst_fence(...)` from a bool tail. */
bool scr_dyn_objinst_fence(const ScrDyn *d, const char *what);
/* The program's boxable class descriptors, installed by emitted main()
 * exactly like the handle ops -- the always-linked dyn core cannot name
 * an emitted symbol, so the emitted TU hands it the table.
 *
 * It exists for ONE question the box cannot answer alone: a Derived
 * instance in a Base-typed slot boxes with the BASE's descriptor, so
 * `d->v.inst.cls->members` is the base's table and the derived class's
 * methods are missing from it. The registry resolves the instance's OWN
 * class from its run-time preorder position -- the same fact
 * `instanceof` reads -- and the table hung off THAT is the right one.
 * Borrowed: the array and its descriptors are emitted statics. */
void scr_dyn_objinst_registry(const ScrDynClass *const *descs, size_t n);
/* The descriptor of the class the instance ACTUALLY is: the registered
 * descriptor with the tightest interval containing the box's run-time
 * preorder position, or the box's own descriptor when the registry holds
 * nothing narrower (an unregistered class, or no registry at all -- the
 * pre-table behaviour, unchanged). Never NULL for an OBJINST box. */
const ScrDynClass *scr_dyn_objinst_class_of(const ScrDyn *d);
/* The descriptor of the runtime's own EventEmitter class, or NULL when none is registered. */
const ScrDynClass *scr_dyn_runtime_emitter_class(void);
/* The ScrEmitter an OBJINST box carries (the prefix of an emitter-rooted instance, or the
 * hidden slot of a grafted one), borrowed, or NULL when the instance is no emitter. */
ScrEmitter *scr_dyn_objinst_emitter(const ScrDyn *d);
/* The dyn view of the EventEmitter API (scr_events_emitter.c installs it; NULL when no
 * emitter unit is linked). `knows` answers the names of EventEmitter.prototype, `value` the
 * interned function a READ of one answers (+1), `call` runs one on `em` with dyn arguments
 * (+1 result, or NULL with the exception pending; `recv` is the box a chaining form returns). */
typedef struct ScrDynEeOps {
  bool (*knows)(const char *name, size_t n);
  ScrDyn *(*value)(const char *name, size_t n);
  ScrDyn *(*call)(ScrDyn *recv, ScrEmitter *em, const char *name, size_t n, ScrDyn *const *args, size_t argc, const char *what);
  /* The emitter's own state cells (`_events`, `_eventsCount`, `_maxListeners`): is `name` one, and its value
   * (+1, NULL when `name` is not one) read from the registry. */
  bool (*is_state)(const char *name, size_t n);
  ScrDyn *(*state)(ScrDyn *recv, ScrEmitter *em, const char *name, size_t n);
  /* A write of one of them the registry can hold (_eventsCount / _maxListeners as a number, _maxListeners
   * as undefined): true = stored. false = not representable (the caller refuses by name). */
  bool (*state_set)(ScrEmitter *em, const char *name, size_t n, const ScrDyn *value);
  /* A fresh bare emitter boxed under the runtime EventEmitter class descriptor (+1): `new EventEmitter()` reached
   * through a dynamic class value. */
  ScrDyn *(*create)(const struct ScrDynClass *cls);
} ScrDynEeOps;
extern const ScrDynEeOps *scr_dyn_ee_ops;
/* One emitter key of a grafted instance as a member-row read (+1; the absent marker before the keys are born). */
ScrDyn *scr_ee_cell_get(ScrDyn *self, ScrEmitter *em, const uint8_t *rec, uint32_t k, int cell);
/* The instance's member `k`, or NULL when its class has no table or the
 * table has no such name. Never throws -- a miss is a fact, and what the
 * caller does with it (Object.prototype, the fence, Node's
 * is-not-a-function) differs per caller. */
const ScrDynClassMember *scr_dyn_objinst_member(const ScrDyn *d, const char *k, size_t klen);
/* The two halves of that lookup: the pure scan of a class table (a function of the table and the key bytes alone) and the per-instance
 * question that follows it (an own property shadowing a method row). scr_dyn_objinst_member is the scan then the question. */
const ScrDynClassMember *scr_dyn_objinst_row_scan(const ScrDynClass *c, const char *k, size_t klen);
const ScrDynClassMember *scr_dyn_objinst_row_visible(const ScrDyn *d, const ScrDynClassMember *m, const char *k, size_t klen);
/* scr_dyn_objinst_member(d, "%props", 6) and (d, "%dynSet", 7) through a per-class cache: same answer, no scan. */
enum { SCR_META_PROPS = 0, SCR_META_DYNSET = 1, SCR_META_COUNT = 2 };
const ScrDynClassMember *scr_dyn_objinst_meta(const ScrDyn *d, unsigned id);
/* Does the instance's class carry a member table at all? The gate every
 * new arm is behind: with no table nothing changes, so the whole feature
 * is additive by construction. */
bool scr_dyn_objinst_has_members(const ScrDyn *d);
/* Does the instance carry the run-time property table? True means the
 * member table is a real but INCOMPLETE key set, so the enumerating
 * surfaces keep their fence rather than answer a partial object. */
bool scr_dyn_objinst_has_props(const ScrDyn *d);
/* The gate every ENUMERATING surface opens with: this instance answers
 * its own key set only when it HAS a member table and carries no
 * run-time property table beside it. One predicate, five readers
 * (Object.keys, both JSON writers, util.inspect, Object.assign), so the
 * five cannot come to disagree about which instances they can
 * enumerate -- which is the failure the gate exists to prevent. */
bool scr_dyn_objinst_enumerable(const ScrDyn *d);
/* The member table BY INDEX -- the one projection Object.keys,
 * JSON.stringify and String() all enumerate through, so the three cannot
 * disagree about which properties a boxed instance has. `member_at`
 * answers NULL past the end. */
size_t scr_dyn_objinst_member_count(const ScrDyn *d);
const ScrDynClassMember *scr_dyn_objinst_member_at(const ScrDyn *d, size_t i);
/* The function box of an own property shadowing a method (enumerable 3 rows). */
ScrDyn *scr_dyn_shadow_method(const char *name);
/* ── class values in the checked-dynamic tree ─────────────────────────────
 * A class's STATIC side as a dyn value: `x.constructor`, or a class passed to
 * untyped code. One IMMORTAL function object per class, minted on first use
 * and cached, so `a.constructor === b.constructor` is box identity: typeof
 * "function", `name` the class's, calling it without `new` the TypeError
 * Node throws, `new` running the class's synthesized `%dynNew`, and a read,
 * write or call of a name going to the class's statics table
 * (ScrDynClass.statics). +1 per call. */
/* The same from a static class object (type classval:C, which may be C's
 * or a descendant's): the class is resolved by the object's preorder
 * position through the registry. */
ScrDyn *scr_dyn_class_value(const ScrClassObj *c);
/* The class value of a BUILTIN error kind (Error, TypeError, ...): what
 * `e.constructor` of an error encoding answers. NULL for a kind with no box
 * (DOMException). +1. */
/* The class descriptor behind a class-value box, or NULL when `d` is not one. */
/* The keyed READ of an instance member (the emitted sc_dyn_key_get's
 * OBJINST arm): a data member's value, or a METHOD as a BOUND function
 * box minted over the very dispatch a CALL takes. +1, or NULL with
 * nothing pending when the class has no table or the table has no such
 * name -- the caller then keeps the fence it had. Lives in the gated
 * invoke unit beside scr_dyn_intrinsic_method_get, which the emitted
 * read already calls. */
ScrDyn *scr_dyn_objinst_member_get(ScrDyn *d, const ScrStr *key);
/* The same read for an emitted string-literal key (an immortal interned static): the entry of sc_dyn_key_get_lit. Its own gated unit
 * (scr_dyn_oim.c), linked only by a program whose emitted code names it. */
ScrDyn *scr_dyn_objinst_member_get_lit(ScrDyn *d, const ScrStr *key);
/* What a keyed read answers once the member row `cm` (never NULL) is known: the field, the inherited datum, or the bound method. */
ScrDyn *scr_dyn_objinst_row_get(ScrDyn *d, const ScrStr *key, const ScrDynClassMember *cm);
/* The keyed read's tail after %props and the table both missed: an
 * Object.prototype method as a bound function, `undefined` for a class whose
 * member set is fully known, the loud ladder for an `opaque` one. +1, or
 * NULL with the exception pending. */
ScrDyn *scr_dyn_objinst_miss(ScrDyn *d, const ScrStr *key);
/* A function box bound to `d` as its receiver (+1): what a method read through [[Get]] hands back. */
ScrDyn *scr_dyn_bound_method_to(const ScrDyn *m, const ScrDyn *d);
/* The record builder's INSTANCE lane (scr_json.c): the declared members of a boxed
 * class instance projected into a plain object, own data members as own keys and
 * getters/methods on an attached prototype. `kg` is the emitted sc_dyn_key_get. +1,
 * or NULL with the exception pending. */
ScrDyn *scr_dyn_rec_wide_inst(const ScrDyn *d, const char *const *keys, const unsigned *lens, size_t n,
                              bool all_own, ScrDyn *(*kg)(ScrDyn *, ScrStr *, bool));

/* ── maps and sets in the checked-dynamic tree (SCR_DYN_MAP) ──────────
 * The static→dyn BOUNDARY constructor: wraps the SAME ScrMap, retained
 * (+1 on m; m stays borrowed by the caller), beside the compiler's
 * interned typeKey for the IR type being boxed. `tkey` is a static
 * emitted literal, never owned and never freed — the FUNC box's `sig`,
 * doing the FUNC box's job. Passing NULL for `tkey` is a compiler bug and
 * the constructor traps on it rather than boxing an unidentifiable map:
 * an untagged box is the one shape that turns this kind into the silent
 * wrong answer it exists to avoid. */
ScrDyn *scr_dyn_new_map_ref(ScrMap *m, const char *tkey);
/* The same box with the type's CONVERSION TABLE: a typed Map/Set boxed
 * across the boundary is driven from the dyn side (`m.get(k)`, `m.set(k, v)`,
 * size, forEach, iteration, inspect) through the emitted adapters that turn
 * the map's static key/value slots into dyn values and back. `ops` is a
 * static emitted table, never owned; NULL boxes with no dispatch (the loud
 * ladder), which is what a type with a member that has no dyn form gets. */
typedef struct ScrDynMapOps {
  ScrDyn *(*key_to_dyn)(uint64_t slot);               /* +1; the slot is borrowed */
  ScrDyn *(*val_to_dyn)(uint64_t slot);               /* +1; NULL for a set */
  bool (*key_probe)(const ScrDyn *d, uint64_t *slot); /* soft: false = not of this key type, so a miss */
  bool (*key_check)(const ScrDyn *d, uint64_t *slot); /* hard: false with the TypeError pending */
  void (*key_drop)(uint64_t slot);                    /* releases a +1 key slot; NULL for scalars */
  bool (*val_check)(const ScrDyn *d, uint64_t *slot); /* hard; the +1 slot MOVES into the map; NULL for a set */
} ScrDynMapOps;
ScrDyn *scr_dyn_new_map_ops(ScrMap *m, const char *tkey, const ScrDynMapOps *ops);
/* A map slot is 8 raw bytes: an f64 key or value is its double's bits. */
static inline double scr_mslot_to_f64(uint64_t s) { double d; memcpy(&d, &s, sizeof d); return d; }
static inline uint64_t scr_mslot_from_f64(double d) { uint64_t s; memcpy(&s, &d, sizeof s); return s; }
/* `dynMatch` against a map/set target: a MAP box whose interned typeKey
 * is byte-equal to `tkey`. False for every other kind and for every other
 * map type — never throws. The strcmp is not belt-and-braces: ScrMap
 * names no IR type, and `Map<string,number>` and `Set<string>` are the
 * identical scr_map_new call. */
bool scr_dyn_map_is(const ScrDyn *d, const char *tkey);
/* `dynCheck` extraction (`u as Map<K,V>`, a map-typed record field
 * validated out of a dyn): a key-equal box answers the RETAINED ScrMap
 * (+1 — the SAME object, no copy, so identity survives the round trip);
 * anything else throws the path-annotated catchable TypeError and
 * returns NULL. */
ScrMap *scr_dyn_map_unbox(const ScrDyn *d, const char *tkey,
                          const ScrDynPath *path, const char *want);
/* The boxed type's display word for error texts — "Map" or "Set",
 * decided by the interned typeKey's own spelling. */
const char *scr_dyn_map_cls(const ScrDyn *d);
/* `u instanceof Map` / `u instanceof Set` on an unknown value: the
 * kind compare plus the tkey-first-byte discriminant scr_dyn_map_cls
 * already uses to tell the two apart -- scr_dyn_is_u8array's shape,
 * one kind over. Borrowed; never throws. */
bool scr_dyn_is_map(const ScrDyn *d);
bool scr_dyn_is_set(const ScrDyn *d);
ScrStr *scr_dyn_object_to_string(const ScrDyn *d); /* Object.prototype.toString.call over a dyn; +1, never throws */
bool scr_dyn_handle_is(const ScrDyn *d, ScrDynHandleTag tag);
bool scr_dyn_is_date(const ScrDyn *d); /* the Date handle tag; borrowed, never throws */
bool scr_dyn_is_regex(const ScrDyn *d); /* the RegExp handle tag; borrowed, never throws */
/* The loud ladder for every operation the box has no layout to answer
 * (keyed access and indexing, `size`, `get`/`has`/`add`, iteration,
 * structuredClone): "<what> on a dynamic Map is not supported yet".
 * Always throws catchably; returns false so callers can `return
 * scr_dyn_map_fence(...)` from a bool tail.
 *
 * typeof, truthiness, String() and JSON.stringify are NOT on this ladder
 * — those four are answered exactly (see the kind's comment). */
bool scr_dyn_map_fence(const ScrDyn *d, const char *what);

/* ── DYN-FLAVORED maps and sets (scr_json.c) ───────────────────────────
 * `new Map()` / `new Set()` in untyped JavaScript, where no static key or
 * value type exists: a SCR_DYN_MAP box over a ScrMap keyed by retained dyn
 * boxes (SCR_MAP_KEY_DYN) with dyn values, typeKey "map<dyn,dyn>" /
 * "set<dyn>". flavor 0 = Map, 1 = Set, 2 = WeakMap, 3 = WeakSet (the weak
 * ones keep their entries strongly: no collector hook exists for a dyn key,
 * and a lookup can never see a dead key's address reused); `seed` (NULL or
 * borrowed) is the
 * constructor's iterable argument. +1, or NULL with the exception pending
 * (a seed entry that is not an entry object). */
ScrDyn *scr_dyn_new_dynmap(int flavor, const ScrDyn *seed);
/* WeakMap key / WeakSet element admission: true for an object (or symbol);
 * a primitive throws V8's TypeError ("Invalid value used as weak map key" /
 * "Invalid value used in weak set") and answers false. */
bool scr_dynmap_weak_key_check(const ScrDyn *k, bool is_set);
/* The class of ANY map box, decided by its interned typeKey: 0 Map, 1 Set,
 * 2 WeakMap, 3 WeakSet (the dyn-flavored weak boxes are "dynweakmap" /
 * "dynweakset"; typed boxes are only ever "map<..>" / "set<..>"). */
int scr_dyn_map_flavor(const ScrDyn *d);
bool scr_dyn_is_dynmap(const ScrDyn *d); /* a map box whose entries the dyn side can drive: dyn-flavored, or typed with a conversion table */
/* One entry of a drivable map box as a +1 dyn: the key (map or set element)
 * and, for a map, the value; `i` is a LIVE entry index (scr_map_iter_live). */
ScrDyn *scr_dyn_map_key_at(const ScrDyn *d, double i);
ScrDyn *scr_dyn_map_val_at(const ScrDyn *d, double i);
bool scr_dyn_is_iterable_dynmap(const ScrDyn *d);
/* Drain into a fresh ARR (+1): mode 0 default iteration, 1 keys, 2 values,
 * 3 entries. Only for a dyn-flavored box. */
ScrDyn *scr_dyn_map_snapshot(const ScrDyn *d, int mode);
/* The store half: `put` takes a borrowed key and (for a Map) value,
 * normalizing -0 to +0; a Set passes v == NULL. */
ScrMap *scr_map_new_dynkey(void);
/* DYN-KEYED typed maps (scr_json.c): keys are ScrDyn boxes hashed and compared
 * by the value they carry (SameValueZero). The value side is typed like the
 * other maps. */
ScrMap *scr_map_new_dyn(ScrMapValKind val_kind, void *(*val_retain)(void *),
                        void (*val_release)(void *), ScrTraceFn val_trace);
bool scr_map_has_dyn(const ScrMap *m, const ScrDyn *k);
bool scr_map_delete_dyn(ScrMap *m, const ScrDyn *k);
void scr_map_set_dyn_f64(ScrMap *m, const ScrDyn *k, double v);
void scr_map_set_dyn_bool(ScrMap *m, const ScrDyn *k, bool v);
void scr_map_set_dyn_ref(ScrMap *m, const ScrDyn *k, void *v);
bool scr_map_get_dyn_f64(const ScrMap *m, const ScrDyn *k, double *out);
bool scr_map_get_dyn_bool(const ScrMap *m, const ScrDyn *k, bool *out);
void *scr_map_get_dyn_ref(const ScrMap *m, const ScrDyn *k);
ScrDyn *scr_map_iter_key_dyn(const ScrMap *m, double i);
ScrMap *scr_set_new_dynkey(void);
ScrDyn *scr_dynmap_store_key(ScrDyn *k, ScrDyn **hold);
void scr_dynmap_put(ScrMap *m, ScrDyn *k, ScrDyn *v);
/* The emitted keyed read's MAP arm: `size` for every map, undefined for a
 * non-member, the loud ladder for a prototype method read as a value. +1. */
ScrDyn *scr_dyn_map_key_get(ScrDyn *d, const ScrStr *k);
/* The method dispatch (scr_dyn_invoke.c): *handled is false when the
 * receiver is not a map this unit can drive; +1 result or NULL with the
 * exception pending. */
ScrDyn *scr_dyn_map_invoke(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc,
                           const char *what, bool *handled);

/* ── bigints in the checked-dynamic tree (SCR_DYN_BIG) ────────
 * The five value questions this always-linked core must ask a bigint,
 * routed through a table the GATED unit installs — the ScrDynJsvalOps
 * arrangement and for its reason: scr_json.c is always linked and
 * scr_bigint.c is not, so a direct call to scr_big_release here would
 * make every bigint-free link fail on it (measured: that is exactly how
 * scr_big_low_u64 broke the LLVM lane one change ago). BIG nodes exist
 * only after scr_dyn_from_big ran, so the table is always installed when
 * a dispatch arm meets the kind.
 *
 * Every entry is an EXISTING scr_big_* entry point rather than a new
 * behaviour: the table is a link-time indirection, not a second
 * implementation, so the dyn answers cannot drift from the static ones. */
typedef struct ScrDynBigOps {
  ScrBigInt *(*retain)(ScrBigInt *b);
  void (*release)(ScrBigInt *b);
  bool (*truthy)(const ScrBigInt *b);                  /* 0n is FALSE */
  bool (*eq)(const ScrBigInt *a, const ScrBigInt *b);  /* === by VALUE */
  ScrStr *(*to_str)(const ScrBigInt *b, double radix); /* +1, never throws at radix 10 */
  bool (*eq_f64)(const ScrBigInt *b, double n);        /* 1n == 1, exact, never throws */
  bool (*eq_str)(const ScrBigInt *b, const ScrStr *s); /* 1n == "1" via StringToBigInt */
  uint64_t (*low_u64)(const ScrBigInt *b);             /* the value modulo 2^64 (ToBigUint64's bits) */
  int (*rel_big)(const ScrBigInt *a, const ScrBigInt *b);  /* -1/0/1 by value */
  int (*rel_f64)(const ScrBigInt *b, double n);            /* -1/0/1 exact; 2 = NaN (unordered) */
  int (*rel_str)(const ScrBigInt *b, const ScrStr *s);     /* -1/0/1 via StringToBigInt; 2 = no BigInt */
  double (*to_f64)(const ScrBigInt *b);                    /* Number(b): the nearest double, never throws */
} ScrDynBigOps;

/* Boxes 64 raw bits as the bigint they spell (signed: two's complement
 * read; unsigned otherwise). NULL until scr_big_dyn_install() runs, which
 * the emitted main() does exactly when scr_bigint.c is linked: the
 * always-linked dyn core and the optional dispatch unit cannot name the
 * gated bigint unit directly (an undefined symbol in every bigint-free
 * binary), so the one entry they need is reached through this pointer.
 * DataView.prototype.getBigInt64/getBigUint64 on a dynamic receiver is
 * the caller. */
extern ScrDyn *(*scr_dyn_big_from_bits_fn)(uint64_t bits, bool is_signed);
void scr_big_dyn_install(void);
/* The boxing constructor, DEFINED IN THE GATED UNIT (scr_bigint.c): it
 * installs the ops and hands the allocation below the retained digits.
 * The emitted converters call this one. */
ScrDyn *scr_dyn_from_big(ScrBigInt *b);
/* ToBigInt over an untyped operand (`BigInt(u)`) — scr_bigint.c. +1, or
 * NULL with a catchable exception pending. */
ScrBigInt *scr_big_from_dyn(const ScrDyn *d);
ScrBigInt *scr_big_to_bigint(const ScrDyn *d);
ScrBigInt *scr_big_from_str(const ScrStr *s);
/* The allocator view the gated constructor uses (runtime-internal). */
ScrDyn *scr_dyn_alloc_big(ScrBigInt *b, const ScrDynBigOps *ops);
/* The installed table; traps if a BIG node exists without one. */
const ScrDynBigOps *scr_dyn_big_ops(void);
/* BORROWED peek at the digits; NULL when d is not a bigint box. */
ScrBigInt *scr_dyn_big_of(const ScrDyn *d);
/* `dynCheck` extraction (`u as bigint`, a bigint-armed union arm): a BIG
 * box answers the RETAINED digits (+1); anything else throws the
 * path-annotated catchable TypeError and returns NULL. */
ScrBigInt *scr_dyn_big_unbox(const ScrDyn *d, const ScrDynPath *path, const char *want);
/* The loud ladder for the operations a bigint box has no prototype to
 * answer (property reads, calls, iteration). Always throws catchably;
 * returns false so a bool tail can `return scr_dyn_big_fence(...)`. */
bool scr_dyn_big_fence(const ScrDyn *d, const char *what);
/* V8's own "Do not know how to serialize a BigInt" TypeError — the
 * ANSWER JSON.stringify gives a bigint, not a gap in the tier, which is
 * why both writers call this instead of a fence. */
void scr_dyn_big_json_throw(void);

/* ── promises in the checked-dynamic tree (SCR_DYN_PROMISE) ────────────────────────────
 * Boxes by REFERENCE (+1 box; retains p). The boundary contract: p
 * settles with a dyn payload — promise<dyn> boxes directly; other inner
 * types go through scr_dyn_new_promise_adapting, which parks an emitted
 * payload-converting adapter (the Promise.race cb-waiter machinery) on
 * `src` and boxes the fresh destination promise instead. Rejections copy
 * raw through the same machinery (reasons are dynamically tagged) and
 * count as HANDLED on src — the boxed destination is the tracked one,
 * like a JS .then chain. */
ScrDyn *scr_dyn_new_promise(ScrPromise *p); /* scr_async_dyn.c (gated) */
/* scr_promise_fulfill_ref for a payload that is certainly NOT to be resolved (the tail of the resolve procedure itself),
 * and the hook the gated dynamic unit installs to make the plain one a RESOLVE for dynamic payloads (scr_async.c). */
void scr_promise_fulfill_ref_raw(ScrPromise *p, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);
extern bool (*scr_promise_dyn_resolve_hook)(ScrPromise *p, void *v, void (*release)(void *));
/* The allocator view the gated boxes use; installs the release arm's
 * promise-release edge (runtime-internal). */
ScrDyn *scr_dyn_alloc_promise(void (*release_fn)(ScrPromise *p));
extern void (*scr_dyn_promise_release_fn)(ScrPromise *p);
ScrDyn *scr_dyn_new_promise_adapting(ScrPromise *src,
                                     void (*adapt)(ScrPromise *dst, ScrPromise *src));
/* BORROWED peek at the boxed promise; NULL when d is not a promise box. */
ScrPromise *scr_dyn_promise_of(const ScrDyn *d);
/* Promise.resolve(v) for a checked-dynamic v, as the all combinators take
 * their entries (dyn.adoptPromise): a boxed promise hands back ITS OWN promise
 * (no tick, the identity Promise.resolve keeps); any other value gets a
 * promise fulfilled with it. BORROWS d; returns +1. Never throws. */
ScrPromise *scr_dyn_adopt_promise(ScrDyn *d);
bool scr_dyn_may_be_thenable(const ScrDyn *v);
/* A promise, or a value with a callable then (a then getter that throws counts: the adoption reads it again and rejects). Borrows v. */
bool scr_dyn_is_thenable(ScrDyn *v);

/* ── island values in the checked-dynamic tree (SCR_DYN_JSVAL) ─────────────────────────
 * Engine routing ops for JSVAL nodes, installed by the gated constructor
 * (scr_dyn_from_jsval, scr_island.c — the scr_dyn_alloc_promise hook
 * story: JSVAL nodes exist only after the constructor ran, so the ops
 * are always installed when a dispatch arm meets the kind, and a
 * dynamic-free link never references engine symbols). Contracts mirror
 * the scr_jsval_* entries they route to. */
typedef struct ScrDynJsvalOps {
  void (*release)(ScrJsval *cell);
  ScrStr *(*type_of)(ScrJsval *cell); /* engine typeof; +1, never throws */
  bool (*truthy)(ScrJsval *cell);     /* engine ToBoolean; never throws */
  /* String(v) in the engine (the full ToString protocol — user toString
   * runs, its throw bridges): +1, or NULL with the exception pending. */
  ScrStr *(*to_str)(ScrJsval *cell);
  bool (*strict_eq)(ScrJsval *a, ScrJsval *b); /* engine ===; never throws */
  bool (*is_array)(ScrJsval *cell);   /* Array.isArray, engine-side */
  bool (*is_error)(ScrJsval *cell);   /* native Error instance, engine-side */
  /* ── the routed operation set (lane dyn-routing-ops) ────────────────
   * Each routes to the engine at the moment of use and converts at the
   * boundary: dyn ARGUMENTS cross through scr_jsval_from_dyn (wrapped
   * cells unwrap by reference, dyn data deep-copies, dyn FUNC boxes
   * cross through the generic host-function shim), engine RESULTS come
   * back through scr_dyn_from_jsval (scalar-normalizing). Fallible ops
   * bridge the ENGINE's exception catchably and answer NULL/false/-1. */
  ScrDyn *(*key_get)(ScrJsval *cell, const ScrStr *k); /* o[k]; +1 or NULL pending */
  bool (*key_set)(ScrJsval *cell, const ScrStr *k, const ScrDyn *v); /* false = pending */
  ScrDyn *(*call)(ScrJsval *cell, ScrDyn *const *args, size_t argc); /* f(...); +1 or NULL pending */
  /* new f(...) — the ENGINE's [[Construct]]; +1 or NULL pending. */
  ScrDyn *(*construct)(ScrJsval *cell, ScrDyn *const *args, size_t argc);
  /* o.m(...) — the ENGINE's own prototypes run (JS-exact flatMap/map/
   * forEach/...). A missing or non-callable member throws Node's
   * "<what> is not a function" (the call site's spelling — V8's text,
   * front-run before the engine's terser claim). */
  ScrDyn *(*invoke)(ScrJsval *cell, const char *method, ScrDyn *const *args, size_t argc, const char *what);
  bool (*is_nullish)(ScrJsval *cell); /* engine undefined/null; never throws
                                       * (always false today — the wrap
                                       * constructor scalar-normalizes) */
  /* Object.keys/values/entries (mode 0/1/2) as a NATIVE dyn array (+1):
   * keys are dyn strings, values wrap per element, entries are native
   * dyn pairs. NULL with the engine's exception pending on refusal. */
  ScrDyn *(*obj_walk)(ScrJsval *cell, int mode);
  int (*has_own)(ScrJsval *cell, const ScrStr *k); /* 0/1; -1 = pending */
  /* Object.assign(target, src) with the ENGINE target: src converts per
   * member semantics (a wrapped src spreads by reference; dyn data
   * enters as the usual deep copy). false = pending. */
  bool (*assign)(ScrJsval *cell, const ScrDyn *src);
  /* JSON.stringify text of the engine value (+1) — the engine's own
   * stringify (toJSON protocols, cycle TypeErrors). NULL + pending when
   * not JSON-representable. */
  ScrStr *(*to_json)(ScrJsval *cell);
  /* Drain the ENGINE's own iterator protocol into a fresh dyn array
   * (elements wrap back scalar-normalized) — the for-of/destructuring/
   * spread arm over a wrapped value. The guard's TypeError wording on a
   * non-iterable: spread true takes V8's spread-call text; otherwise the
   * compile-time spelling `spell` verbatim when non-NULL (the named-
   * source form), else the kind wording. An iterating getter/next throw
   * bridges with the ENGINE's message. +1, or NULL with the exception
   * pending. */
  ScrDyn *(*iter_drain)(ScrJsval *cell, bool spread, const ScrStr *spell);
  /* The engine's Uint8Array (engine Buffers are Uint8Array subclasses): the test, and the COPY of its bytes out as a fresh native
   * u8 bytes value (the boundary's aliasing stance - scr_jsval_exit_bytes). +1, or NULL with the exception pending. */
  /* The engine object's identity as a word (the address of the engine object; 0 for a non-object). Two cells name the same engine
   * object exactly when the words are equal and non-zero. */
  uintptr_t (*ident)(ScrJsval *cell);
  bool (*is_u8)(ScrJsval *cell);
  ScrBytes *(*exit_u8)(ScrJsval *cell);
  /* What binary value the ENGINE holds in the cell, as one word: the ScrBytesElem of a typed array (Uint8Array, Float32Array, ...),
   * SCR_ISL_BIN_BUFFER for an ArrayBuffer, SCR_ISL_BIN_DATAVIEW for a DataView, SCR_ISL_BIN_NONE for anything else. */
  int (*bin_kind)(ScrJsval *cell);
  /* The COPY of an engine typed array's / ArrayBuffer's bytes as a fresh native value of its own element (scr_jsval_exit_bin). */
  ScrBytes *(*exit_bin)(ScrJsval *cell);
  /* Object.getOwnPropertyDescriptor(cell, key) in the ENGINE (key: a dyn string, or a symbol handle): the engine's descriptor object wrapped (+1),
   * or undefined; NULL with the engine's exception pending. */
  ScrDyn *(*get_own_desc)(ScrJsval *cell, const ScrDyn *key);
  /* `delete o[k]` in the ENGINE (the property goes from the REAL engine object, aliasing preserved): 1 = the engine answered true, 0 = false
   * (a non-configurable own property), -1 = the engine threw (bridged, pending). */
  int (*key_delete)(ScrJsval *cell, const ScrStr *k);
#ifdef SCR_SYMTAB
  /* A symbol-keyed operation on the ENGINE object (scr_symbol.c routes here, ScrDsymEngineOp): the runtime symbol `k`
   * crosses as THE engine symbol of its identity (one per identity, both directions: scr_island.c's table). +1 result, or
   * NULL with the engine's exception pending. GET answers the value; SET/DEFINE/HAS/HAS_OWN/DELETE answer a dyn bool
   * (`arg` is the value / descriptor); KEYS answers a dyn array of symbol handles (`arg` a dyn bool: enumerable only). */
  ScrDyn *(*sym_op)(ScrJsval *cell, int op, ScrSym *k, const ScrDyn *arg);
#endif
} ScrDynJsvalOps;
#ifdef SCR_SYMTAB
typedef enum { SCR_JSV_SYM_GET, SCR_JSV_SYM_SET, SCR_JSV_SYM_DEFINE, SCR_JSV_SYM_HAS, SCR_JSV_SYM_HAS_OWN, SCR_JSV_SYM_DELETE, SCR_JSV_SYM_KEYS, SCR_JSV_SYM_IS_ENUM } ScrJsvSymOp;
#endif

/* The allocator view the gated constructor uses (installs the ops);
 * ownership of `cell` MOVES in (the caller retains first). */
ScrDyn *scr_dyn_alloc_jsval(ScrJsval *cell, const ScrDynJsvalOps *ops);
/* The installed ops (traps on a missing install — impossible unless a
 * JSVAL node was forged without the constructor). */
const ScrDynJsvalOps *scr_dyn_jsval_ops(void);
/* dynTest arms that need the ENGINE's answer on a JSVAL node. Each
 * answers false for every other kind (callers test unconditionally —
 * the emitted narrowing tests stay branch-free). Never throw. */
bool scr_dyn_isl_typeof_is(const ScrDyn *d, const char *name);
bool scr_dyn_isl_is_array(const ScrDyn *d);
bool scr_dyn_isl_is_error(const ScrDyn *d);
/* The JSVAL honesty ladder: when d is a JSVAL node, THROWS the catchable
 * "<what> on an island value held in 'unknown' is not supported yet"
 * Error and returns false; every other kind returns false untouched.
 * Callers gate un-armed operations with it — never a silent wrong
 * answer (the retired fence-box bug). */
bool scr_dyn_isl_fence(const ScrDyn *d, const char *what);
/* The emitted keyed READ's JSVAL arm (sc_dyn_key_get): routes o[k] to the
 * engine through the installed ops and wraps the result back (+1, scalars
 * normalized) — the retired `.length -> fence` row. d MUST be a JSVAL
 * node; NULL with the engine's exception bridged catchably. */
ScrDyn *scr_dyn_isl_key_get(const ScrDyn *d, const ScrStr *k);
/* The record builder's engine lane (scr_json.c): declared members of an engine-held object, projected. +1 or NULL pending. */
ScrDyn *scr_dyn_pack_args(ScrDyn *const *args, size_t argc);
ScrDyn *scr_dyn_rec_from_jsval(const ScrDyn *d, const char *const *keys, const unsigned *lens, size_t n, bool all_own);
/* The same, for a shape with function-typed members: `fn[i]` marks member i, and an engine function read there comes back as the
 * method of its receiver (a SCR_DYN_FUNC box whose call is the engine's `d[keys[i]](...)`), so the typed side adapts it to the
 * declared signature. `fn` NULL is the plain lane. */
ScrDyn *scr_dyn_rec_from_jsval_fn(const ScrDyn *d, const char *const *keys, const unsigned *lens, size_t n, bool all_own,
                                  const unsigned char *fn);
/* An engine object's method as a function value of the checked-dynamic tree (receiver bound); +1. */
ScrDyn *scr_dyn_isl_bound_method(const ScrDyn *recv, const char *key, size_t len);
/* Is d an engine-held function? An engine function as a function value of the checked-dynamic tree (+1): its call is the engine's. */
bool scr_dyn_isl_is_function(const ScrDyn *d);
/* An engine Uint8Array: the test, and the copy of its bytes as a native u8 bytes value (+1, or NULL with the exception pending). */
/* Identity of an engine function across crossings: the adapter closure built for a boxed engine function (or bound engine method) at a
 * target signature (`code`) is remembered and found again by the same engine value. find: +1 or NULL; remember: retains `adapter`. */
ScrClosure *scr_dyn_fn_adapter_find(const ScrDyn *d, const void *code);
void scr_dyn_fn_adapter_remember(const ScrDyn *d, const void *code, ScrClosure *adapter);
/* A function-typed record member read as a VALUE: the unbound engine function for the adapter of a bound engine method, else the
 * closure itself (borrowed in, +1 out). */
ScrClosure *scr_fn_unbind(ScrClosure *c);
bool scr_dyn_isl_is_u8(const ScrDyn *d);
/* The engine-held binary value tests: scr_dyn_isl_bin answers ScrDynJsvalOps.bin_kind (SCR_ISL_BIN_NONE for every other dyn kind). */
#define SCR_ISL_BIN_NONE (-1)
#define SCR_ISL_BIN_BUFFER (-2)
#define SCR_ISL_BIN_DATAVIEW (-3)
int scr_dyn_isl_bin(const ScrDyn *d);
bool scr_dyn_isl_is_arraybuffer(const ScrDyn *d);
bool scr_dyn_isl_is_view(const ScrDyn *d);
/* An engine typed array or ArrayBuffer's bytes, COPIED out as a fresh native value of the engine value's own element (the
 * ArrayBuffer flavor for an ArrayBuffer). +1, or NULL with the exception pending. */
ScrBytes *scr_dyn_isl_exit_bin(const ScrDyn *d);
ScrBytes *scr_dyn_isl_exit_u8(const ScrDyn *d);
ScrDyn *scr_dyn_isl_fn_box(const ScrDyn *f);
/* The `??`/optional-chain nullish test over a dyn value: UNDEF/NULL
 * native, JSVAL through the engine's own test (defensively — the wrap
 * constructor scalar-normalizes engine null/undefined away), every other
 * kind false. Never throws. */
bool scr_dyn_is_nullish(const ScrDyn *d);
/* scr_dyn_isl_tostr_buf (the display walkers' JSVAL arm) is declared
 * with the ScrJsonBuf surface below. */

/* ── the ambient receiver (JS `this` inside listener/callback bodies) ──
 * Node calls a handle's listeners with `this` bound to the emitting
 * handle (server.listen(0, function() { this.address().port })), and a
 * dyn OBJ method call binds the object. Compiled closures carry no
 * receiver parameter; instead the CALLING site binds the receiver for
 * the call's synchronous extent (push/pop nest strictly — the runtime is
 * single-threaded and fires listeners synchronously) and a plain-function
 * `this` read (JS entries only — TypeScript keeps the noImplicitThis
 * fence) answers the innermost binding: the emitted libCall dyn.this.
 * With no binding the read answers the strict-mode undefined singleton,
 * exactly the old stance. The receiver survives into nested plain CALLS
 * made during the window (where Node would re-bind undefined) and does
 * NOT survive a resumed async body — both are documented divergences;
 * the payoff is that test/common's mustCall wrapper (`return
 * fn.apply(this, arguments)`) forwards the receiver for free. */
void scr_dyn_this_push(void *h, ScrDynHandleTag tag); /* h BORROWED (the firing site holds it); NULL binds undefined */
void scr_dyn_this_push_dyn(const ScrDyn *v);          /* retained for the window */
void scr_dyn_this_pop(void);
/* The innermost binding as a dyn value (+1): a boxed handle, the pushed
 * dyn value, or the undefined singleton (empty stack, NULL handle, or a
 * handle whose tag has no installed ops — a unit that fires without its
 * dyn half never binds). */
ScrDyn *scr_dyn_this_get(void);
/* `this` of a sloppy plain function: a nullish receiver reads as globalThis (scr_json.c). */
ScrDyn *scr_dyn_this_get_sloppy(void);
bool scr_dyn_is_global_this(const ScrDyn *d);

/* The data-chunk encoding window (setEncoding — scr_json.c's note): the
 * firing site opens/closes it around a 'data' pass; scr_dyn_new_chunk
 * answers a Buffer-flavored bytes box, or a string inside the window. */
void scr_dyn_chunk_enc(bool utf8);
ScrDyn *scr_dyn_new_chunk(const ScrBytes *b);

/* util.format's %j over a dyn value: the JSON.stringify text (+1),
 * "undefined" when the root drops (undefined/function), or NULL with a
 * pending exception (a runtime handle inside the tree fences loudly). */
ScrStr *scr_dyn_format_j(const ScrDyn *d);
/* Node's ERR_INVALID_ARG_TYPE listener gate over a dyn value — shared by
 * the emitter unit's checked-dynamic registrations and the handle
 * dispatchers' .on(...) paths (both render errors.js's
 * determineSpecificType shapes). Throws when cb is not a function kind. */
void scr_dyn_check_listener(const ScrDyn *cb, const char *argname);
/* errors.js's determineSpecificType tail ("type number (5)", "an
 * instance of Object") rendered into buf when payload-carrying; the
 * generic ERR_INVALID_ARG_TYPE thrower over it (`expected` is the whole
 * "of type ..." clause). The handle dispatchers' per-arg gates. */
const char *scr_dyn_specific_type(const ScrDyn *v, char *buf, size_t cap);
/* ERR_INVALID_ARG_TYPE with the runtime-rendered Received tail (the
 * error.argTypeThrow libCall). Borrows all three; always throws. */
void scr_throw_arg_type(const ScrStr *argname, const ScrStr *expected, const ScrDyn *got);
void scr_dyn_arg_type_fail(const char *argname, const char *expected, const ScrDyn *got);
/* The property flavor ("The \"options.x\" property must be ...") — the
 * option-bag validators' gate (error.propTypeThrow). Always throws. */
void scr_throw_prop_type(const ScrStr *name, const ScrStr *expected, const ScrDyn *got);
void scr_dyn_prop_type_fail(const char *name, const char *expected, const ScrDyn *got);
/* Node's ERR_INVALID_ARG_VALUE ("The argument 'encoding' is invalid
 * encoding. Received 'no'") — reason NULL renders "is invalid".
 * TypeError; always throws catchably. */
void scr_dyn_arg_value_fail(const char *name, const char *reason, const ScrDyn *got);
/* The ERR_INVALID_ARG_VALUE/%j "Received" renderer (inspect-lite:
 * strings quote, scalars print plain, deep shapes sketch). */
const char *scr_dyn_inspect_lite(const ScrDyn *v, char *buf, size_t cap);
/* A ladder's post-validation refuse: throws the compiler-rendered SC2020
 * statement-fence text verbatim (Node's validation errors run first). */
void scr_throw_lowering_fence(const ScrStr *msg);
/* ERR_OUT_OF_RANGE's "Received" number rendering (Node's
 * addNumericalSeparator underscores past 2^32) — scr_bytes.c's renderer,
 * shared by the fs/net/tls option-ladder validators. */
size_t scr_num_received(double v, char out[48]);
/* Listener-closure builders for the handle dispatchers' .on(...) paths:
 * a runtime-built ScrClosure whose capture is the boxed dyn listener and
 * whose invoke boxes the event tuple back into the checked-dynamic tree and calls through
 * the checked-dynamic machinery. The matching fn-pointer shapes are the
 * per-event thunk types the registration entries take (fire0's zero-arg
 * convention / ScrNetDataFn / ScrChildErrFn). cb borrowed; result +1. */
ScrClosure *scr_dyn_listener_closure0(const ScrDyn *cb);
ScrClosure *scr_dyn_listener_closure_close(const ScrDyn *cb);
ScrClosure *scr_dyn_listener_closure_data(const ScrDyn *cb);
ScrClosure *scr_dyn_listener_closure_err(const ScrDyn *cb);
/* The generic pair for fire thunks the OWNING units define (handle-boxing
 * tuples this unit cannot spell: 'connection' sockets, 'request' pairs):
 * the same one-capture closure with a caller-supplied fire, and the
 * capture read those fires start from (+1). */
ScrClosure *scr_dyn_listener_closure_fn(const ScrDyn *cb, void *fire);
ScrDyn *scr_dyn_listener_fn(ScrClosure *cb);
typedef void (*ScrDynListenerDataFn)(ScrClosure *cb, ScrBytes *chunk);
typedef void (*ScrDynListenerErrFn)(ScrClosure *cb, ScrStr *msg);
extern bool scr_dyn_listener_is(const ScrClosure *cb);
extern void scr_dyn_listener_fire0(ScrClosure *cb);
extern void scr_dyn_listener_fire_data(ScrClosure *cb, ScrBytes *chunk);
extern void scr_dyn_listener_fire_err(ScrClosure *cb, ScrStr *msg);
extern void scr_dyn_listener_fire_err_obj(ScrClosure *cb, ScrError *err); /* err +1 */

/* Output buffer for the compiler-emitted type-directed JSON serializers.
 * Value-typed and stack-allocated by the emitted code; _finish hands the
 * bytes over as a +1 ScrStr and frees the buffer storage (including the
 * circular-detection stack below). */
struct ScrJsonSeenEnt;
typedef struct {
  char *data;
  size_t len;
  size_t cap;
  /* Circular-structure detection for RECURSIVE record types (cyclic
   * values must throw Node's exact TypeError, never recurse forever):
   * the stack of container values currently being serialized, each with
   * its outgoing edge label (the member being written). Only walkers over
   * cycle-CAPABLE types (the collector-fixpoint set) maintain it; acyclic
   * types keep the zero-cost path. */
  struct ScrJsonSeenEnt *seen;
  size_t seen_len;
  size_t seen_cap;
} ScrJsonBuf;

void scr_jb_init(ScrJsonBuf *b);
/* Push a container onto the circular-detection stack before serializing
 * its members. If `v` is already ON the stack, throws V8's exact
 * "Converting circular structure to JSON" TypeError (the --> starting at /
 * |property/index hops/--- closes the circle rendering, ellipsis rules
 * included) and returns false — the caller returns immediately; the
 * emitted stringify site runs the pending check. `is_array` picks the
 * constructor name in the message ('Array' for arrays AND tuple shapes —
 * their JS values are arrays — 'Object' for records). */
bool scr_jb_enter(ScrJsonBuf *b, const void *v, bool is_array);
/* scr_jb_enter for a boxed class instance: `cname` is its constructor name, spelled in the circular-structure message. */
bool scr_jb_enter_named(ScrJsonBuf *b, const void *v, const char *cname);
/* The constructor.name of a boxed class instance (EventEmitter for the class that applied the emitter graft). */
const char *scr_dyn_objinst_ctor_name(const ScrDyn *d);
void scr_jb_leave(ScrJsonBuf *b);
/* Record the edge currently being serialized on the stack top: a static
 * property name (emitted C literal), an overflow key (borrowed for the
 * duration of the member write), or an array/tuple index. */
void scr_jb_edge_prop(ScrJsonBuf *b, const char *name);
void scr_jb_edge_key(ScrJsonBuf *b, const ScrStr *key);
void scr_jb_edge_idx(ScrJsonBuf *b, size_t i);

/* Circular guard for the compiler-emitted typed→dyn converters (sc_td_*
 * over cycle-capable containers): enter TRAPS on a value already being
 * converted (a cyclic value has no finite dyn copy — Node shares the
 * reference instead; SEMANTICS.md), else pushes. */
void scr_dyn_from_enter(const void *v);
void scr_dyn_from_leave(void);
void scr_jb_putc(ScrJsonBuf *b, char c);
void scr_jb_puts(ScrJsonBuf *b, const char *s);
/* n RAW bytes — the NUL-tolerant sibling of scr_jb_puts, for ScrStr
 * payloads (a JS string may contain U+0000, which strlen would cut). */
void scr_jb_write(ScrJsonBuf *b, const char *s, size_t n);
/* JS JSON.stringify number rules: NaN/±Infinity → null, -0 → 0, else
 * shortest-roundtrip via scr_f64_to_str. */
void scr_jb_put_f64(ScrJsonBuf *b, double v);
/* Quoted + escaped JSON string: \" \\ \n \r \t \b \f, other control chars
 * as \u00XX, everything else (UTF-8 included) verbatim — exactly the JS
 * JSON.stringify escape set for well-formed strings. */
void scr_jb_put_json_str(ScrJsonBuf *b, const ScrStr *s);
/* String(v) of a JSVAL node appended into b (the emitted sc_ds display
 * walkers' arm; scr_dyn_to_string routes here too): the engine's
 * ToString. A bridged failure (throwing user toString, a symbol) leaves
 * the exception PENDING and appends nothing — the loud path, never a
 * fabricated rendering. */
void scr_dyn_isl_tostr_buf(ScrJsonBuf *b, const ScrDyn *d);
/* JSON-serialize a dyn value into the buffer — the sc_jw_* walker for the
 * dyn leaves the compiler cannot type: object members holding undefined
 * DROP, array slots holding undefined print null (exactly Node). */
void scr_jb_put_dyn(ScrJsonBuf *b, const ScrDyn *d);
/* A declared dyn record field JSON.stringify drops: undefined and functions. */
int scr_dyn_json_dropped(const ScrDyn *d);
ScrStr *scr_jb_finish(ScrJsonBuf *b); /* returns +1; frees the buffer */

void *scr_dyn_retain_v(void *d);
void scr_dyn_release_v(void *d);

#ifdef SCR_RC_AUDIT
long scr_dyn_live_count(void);
#endif

/* ── class instances ─────────────────────────────────────────────────
 * Objects are per-class C structs emitted by the compiler (shared header:
 * `size_t rc` first), with per-class new/retain/release helpers also
 * emitted. The runtime provides only the RC-audit hooks those helpers call.
 */
void scr_obj_alloc_note(void);
void scr_obj_free_note(void);
/* The pending-timer mirror (scr_object.c owns the storage; scr_async.c sets it). */
void scr_timers_live_set(long n);
#ifdef SCR_RC_AUDIT
long scr_obj_live_count(void);
#endif

/* -- handle-kind RC-audit counters ------------------------------------
 * bigint and the four crypto handles (KeyObject, Hash, Hmac, Cipher) are
 * refcounted heap values like any other, but the audit could not SEE them:
 * scr_rc_audit_at_exit had ten counters and none covered these five, so a
 * leaked Hash was invisible where a leaked string was not.
 *
 * The counters cannot live beside the values. Three of the five sit in
 * OPTIONAL link units (scr_bigint.c, scr_asym.c, scr_cipher_value.c) that
 * a program using none of them never links, while the audit reads every
 * counter unconditionally -- so a counter defined there would be an
 * undefined symbol on most programs. They live in scr_object.c, which is
 * in RUNTIME_SOURCES and therefore always linked, exactly like the
 * emitted class objects' pair above.
 *
 * OFF the audit lane the notes are not functions at all: they expand to
 * nothing, so the default build emits no call and no symbol. bigint
 * arithmetic allocates on nearly every operation and must not pay for a
 * detector it is not running. */
#ifdef SCR_RC_AUDIT
void scr_bigint_alloc_note(void);
void scr_bigint_free_note(void);
long scr_bigint_live_count(void);
void scr_keyobj_alloc_note(void);
void scr_keyobj_free_note(void);
long scr_keyobj_live_count(void);
void scr_hash_alloc_note(void);
void scr_hash_free_note(void);
long scr_hash_live_count(void);
void scr_hmac_alloc_note(void);
void scr_hmac_free_note(void);
long scr_hmac_live_count(void);
void scr_cipher_alloc_note(void);
void scr_cipher_free_note(void);
long scr_cipher_live_count(void);
/* The abort pair. Same reason as the five above for living in
 * scr_object.c: scr_abort.c is an OPTIONAL link unit (moduleUsesAbortSignal)
 * and the audit reads every counter unconditionally, so a counter defined
 * there would be an undefined symbol in every signal-free binary. These
 * two matter more than most -- a leaked listener shows up as a leaked
 * CLOSURE, one indirection away from its cause, and until now a leaked
 * signal did not show up at all. */
void scr_abortsig_alloc_note(void);
void scr_abortsig_free_note(void);
long scr_abortsig_live_count(void);
void scr_abortctl_alloc_note(void);
void scr_abortctl_free_note(void);
long scr_abortctl_live_count(void);
/* Event (scr_event.c, link-gated): counted here for the same reason as the
 * abort pair -- the audit reads every counter unconditionally. */
void scr_event_alloc_note(void);
void scr_event_free_note(void);
long scr_event_live_count(void);
/* The socket, TLS, HTTP, HTTP/2, dgram, fs-watch and child-process handle
 * kinds. Same contract as the block above: the counters live in scr_object.c
 * (always linked), because their units are link-gated and the audit reads
 * every counter unconditionally. Off the audit lane each note is nothing. */
void scr_netsock_alloc_note(void);
void scr_netsock_free_note(void);
long scr_netsock_live_count(void);
void scr_netsrv_alloc_note(void);
void scr_netsrv_free_note(void);
long scr_netsrv_live_count(void);
void scr_tlsctx_alloc_note(void);
void scr_tlsctx_free_note(void);
long scr_tlsctx_live_count(void);
void scr_tlssock_alloc_note(void);
void scr_tlssock_free_note(void);
long scr_tlssock_live_count(void);
void scr_httpconn_alloc_note(void);
void scr_httpconn_free_note(void);
long scr_httpconn_live_count(void);
void scr_httpmsg_alloc_note(void);
void scr_httpmsg_free_note(void);
long scr_httpmsg_live_count(void);
void scr_h2sess_alloc_note(void);
void scr_h2sess_free_note(void);
long scr_h2sess_live_count(void);
void scr_h2stream_alloc_note(void);
void scr_h2stream_free_note(void);
long scr_h2stream_live_count(void);
void scr_dgram_alloc_note(void);
void scr_dgram_free_note(void);
long scr_dgram_live_count(void);
void scr_watcher_alloc_note(void);
void scr_watcher_free_note(void);
long scr_watcher_live_count(void);
void scr_child_alloc_note(void);
void scr_child_free_note(void);
long scr_child_live_count(void);
void scr_childstream_alloc_note(void);
void scr_childstream_free_note(void);
long scr_childstream_live_count(void);
#else
#define scr_bigint_alloc_note() ((void)0)
#define scr_bigint_free_note() ((void)0)
#define scr_keyobj_alloc_note() ((void)0)
#define scr_keyobj_free_note() ((void)0)
#define scr_hash_alloc_note() ((void)0)
#define scr_hash_free_note() ((void)0)
#define scr_hmac_alloc_note() ((void)0)
#define scr_hmac_free_note() ((void)0)
#define scr_cipher_alloc_note() ((void)0)
#define scr_cipher_free_note() ((void)0)
#define scr_abortsig_alloc_note() ((void)0)
#define scr_abortsig_free_note() ((void)0)
#define scr_abortctl_alloc_note() ((void)0)
#define scr_abortctl_free_note() ((void)0)
#define scr_event_alloc_note() ((void)0)
#define scr_event_free_note() ((void)0)
#define scr_netsock_alloc_note() ((void)0)
#define scr_netsock_free_note() ((void)0)
#define scr_netsrv_alloc_note() ((void)0)
#define scr_netsrv_free_note() ((void)0)
#define scr_tlsctx_alloc_note() ((void)0)
#define scr_tlsctx_free_note() ((void)0)
#define scr_tlssock_alloc_note() ((void)0)
#define scr_tlssock_free_note() ((void)0)
#define scr_httpconn_alloc_note() ((void)0)
#define scr_httpconn_free_note() ((void)0)
#define scr_httpmsg_alloc_note() ((void)0)
#define scr_httpmsg_free_note() ((void)0)
#define scr_h2sess_alloc_note() ((void)0)
#define scr_h2sess_free_note() ((void)0)
#define scr_h2stream_alloc_note() ((void)0)
#define scr_h2stream_free_note() ((void)0)
#define scr_dgram_alloc_note() ((void)0)
#define scr_dgram_free_note() ((void)0)
#define scr_watcher_alloc_note() ((void)0)
#define scr_watcher_free_note() ((void)0)
#define scr_child_alloc_note() ((void)0)
#define scr_child_free_note() ((void)0)
#define scr_childstream_alloc_note() ((void)0)
#define scr_childstream_free_note() ((void)0)
#endif

/* ── async: promises, fibers, event loop ────────────────────────────
 * Async function bodies run on stackful fibers; `await` parks the fiber on
 * a promise; a dependency-free loop (microtasks before timers, FIFO
 * tiebreaks) drives everything after %main returns. See scr_async.c.
 */
ScrPromise *scr_promise_new(void);
ScrPromise *scr_promise_retain(ScrPromise *p);
void scr_promise_release(ScrPromise *p);
void *scr_promise_retain_v(void *p);
void scr_promise_release_v(void *p);

/* -- the payload-conversion MEMO -------------------------------------
 * A promise's payload slot is typed per kind, so a Promise<T> cannot
 * stand in for a Promise<unknown>: the lowerer bridges the two with an
 * emitted async adapter (%promise.adapt.N) that awaits the source and
 * converts what comes out -- a FRESH promise. JavaScript's assignment
 * creates no promise, so a program that observes identity across such a
 * slot
 *
 *     m.set("k", p); m.get("k") === p        // Node: true
 *
 * would be reading about the wrong object. The memo makes the bridge
 * IDEMPOTENT: the same (source, adapter) pair always answers with the
 * same promise, so every pointer-identity site -- ===, unionEq's ref
 * arms, Map/Set keys -- gets Node's answer without knowing it exists.
 *
 * The key is the PAIR. One slot per promise would hand the second
 * adapter's caller the first adapter's object -- a promise whose payload
 * representation is the wrong one -- so entries are a lazily allocated
 * list keyed by the lowerer's per-conversion adapter id. Programs that
 * never convert a promise payload allocate nothing.
 *
 * Ownership: the SOURCE owns its adapted promises (+1 per entry) and
 * scr_promise_trace visits them, because the adapter's fiber holds the
 * source while it awaits -- pending, the pair is a cycle the collector
 * has to be able to see. Nothing points back once the adapter settles. */
bool scr_promise_adapt_has(ScrPromise *src, double id);
ScrPromise *scr_promise_adapt_get(ScrPromise *src, double id); /* +1 */
/* Files `made` under (src, id) and answers it +1 -- the caller's own
 * reference on `made` is untouched. */
ScrPromise *scr_promise_adapt_put(ScrPromise *src, double id, ScrPromise *made);
/* Declaration claim of a promise whose payload representation differs: the
 * derived promise settles INSIDE the source's settle (Node's turn count),
 * through `conv`, the async helper `(src) => coerce(payload(src))`. +1,
 * memoised per (src, id). See scr_async.c. */
ScrPromise *scr_promise_claim(ScrPromise *src, double id, ScrClosure *conv);
/* A `Promise<T>` / `Promise<unknown>` cast keeps the object (scr_async.c): these file and answer it. */
ScrPromise *scr_promise_as_dyn(ScrPromise *src, double tid, ScrClosure *conv);
ScrPromise *scr_promise_as_typed(ScrPromise *src, double id, ScrClosure *conv, double tid);
ScrDyn *scr_promise_view_dyn(ScrPromise *p);

/* THE MICROTASK RECORD (runtime-internal; here so a reaction can embed one). Everything on the ready queue is a stackless envelope: a queueMicrotask closure, a raw hook plus one owned argument
 * (scr_coro_park's resume entry, the async-generator sink), or a parked await's continuation. There are no fibers and no stacks: every
 * async function and generator is a state machine over a heap frame (scr_coro.c), so the queue holds exactly these four words. */
typedef struct ScrFiber {
  /* queueMicrotask entries: the READY queue's FIFO IS the microtask queue, so a closure rides it as an envelope and scr_resume_fiber runs
   * it on the main stack (a throw is an UNCAUGHT exception, like Node's queueMicrotask, never a rejection). Owned. */
  ScrClosure *micro_cb;
  /* The runtime's OWN envelope: a raw hook plus one owned argument. Owned: the envelope releases `micro_arg` through `micro_arg_release`. */
  void (*micro_raw)(void *);
  void *micro_arg;
  void (*micro_arg_release)(void *);
} ScrFiber;
/* Park `fn` on `p` through `env`, which must be the first member of the object `fn` receives (see scr_async.c). */
void scr_promise_wait_embedded(ScrPromise *p, ScrFiber *env, void (*fn)(void *));
/* Internal ESM dependency wait on a SETTLED promise: unlike a JavaScript await expression it does not hop (a pending dependency is awaited
 * by the initialiser's own state machine). */
void scr_module_await(ScrPromise *p);
/* After the root-aware event loop returns, inspect the executable's async
 * module-root promise without another microtask hop: 0 = fulfilled,
 * 1 = rejected, 13 = still pending with no ref'd work capable of settling
 * it (Node's unsettled top-level-await exit status). A rejected root is
 * marked observed here but re-thrown separately; earlier-checkpoint
 * rejections were already decided by the loop and same-checkpoint
 * competitors are suppressed by the executable-module verdict. */
int scr_promise_finish_top_level(ScrPromise *p);
void scr_promise_rethrow_top_level(ScrPromise *p);
ScrDyn *scr_dyn_from_settled(ScrPromise *p); /* +1; the promise must be settled and fulfilled */
/* .then/.catch/.finally over a dyn promise (scr_dyn_invoke's promise arm
 * and the compiled dyn-receiver path): one reaction fiber per
 * registration — awaits src, runs the checked-dynamic tree handler (non-callable handlers
 * pass the settlement through; a returned dyn promise is adopted), and
 * settles a fresh result promise, answered BOXED (+1). Microtask-exact
 * ordering rides the fiber machinery. */
ScrDyn *scr_dyn_promise_then(ScrPromise *src, ScrDyn *onf, ScrDyn *onr, ScrDyn *onfin);
/* Stackless reactions (scr_async.c): run fn(arg) on the main stack once `p` has settled, one microtask turn
 * after the settlement (or one turn from now when it already has), and take a settlement's result. */
void scr_promise_wait_raw(ScrPromise *p, void (*fn)(void *), void *arg);
bool scr_promise_settled_take(ScrPromise *p);
double scr_promise_value_f64(const ScrPromise *p);
bool scr_promise_value_bool(const ScrPromise *p);
/* The representation a payload reader's static type asks for: every reference read of a settled promise names it. */
#define SCR_REPR_TYPED 0
#define SCR_REPR_DYN 1
void *scr_promise_value_as(const ScrPromise *p, int repr);
int scr_promise_settled_try_take(ScrPromise *p); /* -1 pending, 0 rejected (reason rethrown), 1 fulfilled */
/* ── AsyncLocalStorage (node:async_hooks — scr_async.c) ───────────────
 * Stores are process-lived f64 handles; the CONTEXT is an immutable
 * refcounted snapshot of (store → dyn value) entries riding the fiber
 * machinery: one active-slot pointer (the exc-cell pattern) swapped at
 * every fiber switch, inherited by spawned fibers (Node's init-time
 * capture). enter answers the PREVIOUS snapshot (owned) for restore —
 * strict nesting is the callers' contract (run/runStores wrap calls). */
/* The snapshot layout (full declaration — the ScrExcCell stance: the
 * fiber machinery in scr_async.c owns the active slot and the RC pair;
 * the gated API TU (scr_async_dyn.c) builds and reads snapshots). */
typedef struct {
  double id;
  ScrDyn *value; /* owned */
} ScrAlsEntry;
typedef struct ScrAlsCtx {
  size_t rc;
  size_t len;
  ScrAlsEntry entries[]; /* flexible */
} ScrAlsCtx;
/* Runtime-internal (the fiber machinery's always-linked core). */
extern ScrAlsCtx **scr_als_active;
ScrAlsCtx *scr_als_ctx_retain(ScrAlsCtx *c);
void scr_als_ctx_release(ScrAlsCtx *c);
double scr_als_new(void);
ScrDyn *scr_als_get(double id); /* +1; the undefined value when unset */
ScrAlsCtx *scr_als_enter(double id, ScrDyn *value); /* borrows value; prev out (owned) */
ScrAlsCtx *scr_als_enter_absent(double id);         /* exit()'s cleared arm */
void scr_als_restore(ScrAlsCtx *prev);              /* moves prev back in */
void scr_als_enter_with(double id, ScrDyn *value);  /* no restore point (enterWith) */
void scr_als_disable(double id);
/* run/exit: enter (or clear), call the dyn function with the forwarded
 * argument vector, restore (the finally). Result +1 or NULL pending. */
ScrDyn *scr_als_run(double id, ScrDyn *value, ScrDyn *fn, ScrDyn *args);
ScrDyn *scr_als_exit_run(double id, ScrDyn *fn, ScrDyn *args);

/* process.on/once('unhandledRejection', fn): dyn listeners dispatched
 * per never-observed rejection at the end of its nextTick/microtask
 * checkpoint — (reason, promise), suppressing the default report and the
 * exit-1. `once` auto-removes after one delivery; off removes by closure
 * identity (the warning registry's story). Throws Node's
 * ERR_INVALID_ARG_TYPE on a non-function. */
void scr_process_on_unhandled_rejection(ScrDyn *fn, bool once);
void scr_process_off_unhandled_rejection(ScrDyn *fn);
/* process.on/once/off('rejectionHandled', fn): the sibling registry. A
 * promise handled after its unhandledRejection delivery fires once, with
 * the promise as Node's payload. */
void scr_process_on_rejection_handled(ScrDyn *fn, bool once);
void scr_process_off_rejection_handled(ScrDyn *fn);
/* The checkpoint delivery hook the registration above installs
 * (scr_async_dyn.c → scr_report_unhandled_rejections; NULL = default
 * report). Runtime-internal. */
extern bool (*scr_urj_deliver_fn)(ScrPromise *p);
/* The late-handled hook (scr_async_dyn.c installs it when a
 * 'rejectionHandled' listener registers): scr_async.c calls it when a
 * promise the report already delivered as unhandled gains a handler.
 * Runtime-internal. */
extern bool (*scr_rjh_notify_fn)(ScrPromise *p);
/* The attach-time handled mark (a dyn then/catch carrying a rejection
 * handler, or the module loader taking ownership of an evaluation
 * promise): marks pending and rejected sources observed at Node's attach
 * moment, firing the late-handled hook when the report already delivered
 * it. Runtime-internal. */
void scr_promise_mark_handled(ScrPromise *p);
/* A rejected promise's reason as a dyn value (identity-preserving for
 * dyn payloads and %Error instances). +1. */
ScrDyn *scr_promise_reason_dyn(const ScrPromise *p);
/* process warnings (scr_async.c — always linked, with the timer core that
 * raises the delay warnings, so any unit can emit one): dyn listeners plus
 * Node's default stderr report, printed before every user listener
 * ("(node:pid) [CODE] Name: message" and a detail second line). Emission
 * is SYNCHRONOUS at the call (Node defers a tick — SEMANTICS.md 138's
 * precedent). scr_process_emit_warning takes the ARGUMENT VECTOR as one
 * dyn array and applies Node's full grammar/TypeErrors; scr_emit_warning
 * is the C-side deprecation entry. */
void scr_process_on_warning(ScrDyn *fn);
void scr_process_off_warning(ScrDyn *fn);
void scr_process_emit_warning(ScrDyn *args);
void scr_util_deprecation_warn(ScrDyn *args);
void scr_emit_warning(const char *name, const char *code, ScrStr *message);
void scr_warning_dispatch(ScrDyn *w); /* borrowed; report, then listeners */
/* The always-linked stderr report (scr_async.c): Node's onWarning line and
 * its one-time trace hint. The listener hook is set by the first listener. */
void scr_warn_report(const char *name, const char *code, const char *msg, const char *detail);
void scr_warn_set_listener_hook(void (*hook)(const char *name, const char *msg));

void scr_promise_fulfill_f64(ScrPromise *p, double v);
void scr_promise_fulfill_bool(ScrPromise *p, bool v);
void scr_promise_fulfill_str(ScrPromise *p, ScrStr *v); /* moves in */
/* trace: non-NULL iff the payload type carries a cycle header (a promise
 * fulfilled with a cycle-capable value is itself a cycle member candidate:
 * its trace visits the payload). */
void scr_promise_fulfill_ref(ScrPromise *p, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);
void scr_promise_fulfill_void(ScrPromise *p);
bool scr_promise_is_pending(const ScrPromise *p); /* the promise has not settled yet */

/* Reject `p` with the exception pending in the active cell (moved out —
 * the cell resets); wakes waiters, enters the unhandled ledger. No-op
 * with a clean cell; an already-settled `p` just clears the cell. The
 * island promise bridge's rejection half (scr_island.c). */
void scr_promise_reject_pending(ScrPromise *p);

/* Mint an ALREADY-SETTLED promise from a just-run synchronous operation:
 * a pending exception in the active cell moves in as the REJECTION (the
 * cell resets — callers' pending checks see it clean) and the payload is
 * dropped; otherwise the payload fulfills. The fs/promises bridge. */
ScrPromise *scr_promise_settled_str(ScrStr *v); /* moves v in */
ScrPromise *scr_promise_settled_f64(double v);
ScrPromise *scr_promise_settled_bool(bool v);
ScrPromise *scr_promise_settled_void(void);
ScrPromise *scr_promise_settled_ref(void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);

/* ── Promise.race (compiler-emitted combinator plumbing) ──────────────
 * race_add: settle the result from an already-settled entry, or park a
 * callback waiter that fires inside the entry's settle — fulfillments run
 * `adapt` (an emitted per-type adapter building the result's inner type
 * from the entry's payload; scr_promise_adapt_copy is the same-type
 * one), rejections copy raw and count as HANDLED on the entry. The
 * payload accessors return retained/by-value fulfillment payloads for
 * the emitted adapters (losing entries keep their settlements). */
/* The then() forms (a job per reaction) and the adoption of a promise by a resolve function. */
void scr_promise_react(ScrPromise *dst, ScrPromise *in, void (*adapt)(ScrPromise *dst, ScrPromise *src));
void scr_promise_adopt_thenable(ScrPromise *dst, ScrPromise *src);
void scr_promise_race_add(ScrPromise *race, ScrPromise *in,
                           void (*adapt)(ScrPromise *dst, ScrPromise *src));

/* ── Promise.all (compiler-emitted combinator plumbing) ───────────────
 * BORROWS the Promise<T>[] entries array and the pre-capacity (empty,
 * cap >= ps->len) values array — NULL values/store for Promise<void>
 * entries, whose result fulfills void — retains what it keeps, and
 * returns the result promise +1. Node-exact: values land at their INPUT
 * index regardless of settlement order, the first rejection in
 * SETTLEMENT order wins (later ones count as handled on their entries),
 * and the empty array fulfills immediately. The store helpers are the
 * per-element-kind payload writers the compiler picks from. */
ScrPromise *scr_promise_all(ScrArr *ps, ScrArr *values,
                             void (*store)(ScrArr *a, double i, ScrPromise *src));
void scr_promise_all_store_f64(ScrArr *a, double i, ScrPromise *src);
void scr_promise_all_store_bool(ScrArr *a, double i, ScrPromise *src);
void scr_promise_all_store_str(ScrArr *a, double i, ScrPromise *src);
void scr_promise_all_store_typed(ScrArr *a, double i, ScrPromise *src);
void scr_promise_all_store_dyn(ScrArr *a, double i, ScrPromise *src);
void scr_promise_adapt_copy(ScrPromise *dst, ScrPromise *src);
double scr_promise_payload_f64(ScrPromise *p);
bool scr_promise_payload_bool(ScrPromise *p);
ScrStr *scr_promise_payload_str(ScrPromise *p); /* +1 */
void *scr_promise_payload_as(ScrPromise *p, int repr);   /* +1 via the stored retain */
/* Thin payload views for the gated dyn-async TU (scr_async_dyn.c). */
int scr_promise_payload_kind(const ScrPromise *p);   /* ScrExcKind */
bool scr_promise_payload_is_dyn(const ScrPromise *p);
void *scr_promise_payload_todyn_fn(const ScrPromise *p);
double scr_promise_payload_num(const ScrPromise *p);
bool scr_promise_payload_flag(const ScrPromise *p);
bool scr_promise_await_settled(ScrPromise *p); /* park/hop; false = rethrown */
void scr_promise_payload_release(const ScrPromise *p, void *v);

void scr_set_timeout(ScrClosure *cb, double ms); /* cb ownership moves in */
/* setInterval/clearInterval: the handle is the number the fallback
 * declarations promise (ids start at 1, so `if (handle)` narrows like
 * Node's Timeout truthiness). A live interval keeps the loop alive;
 * clearInterval removes it eagerly (clearing from inside its own callback
 * works). An unknown handle is a no-op, like Node. */
double scr_set_interval(ScrClosure *cb, double ms); /* cb ownership moves in */
/* `new Promise(setImmediate)`: a fresh promise an armed immediate
 * fulfills with the undefined dyn value (+1). */
ScrPromise *scr_immediate_promise(void);
void scr_clear_interval(double handle);
/* The island timer bridge (scr_web.c): a one-shot entry WITH a clear
 * handle (island clearTimeout cancels; ids share the interval space so
 * scr_clear_interval serves both), and the teardown sweep that releases
 * every armed closure before the engine dies. */
double scr_set_timeout_handle(ScrClosure *cb, double ms); /* cb ownership moves in */
void scr_timers_teardown(void);
/* Timeout.unref()/ref()/hasRef(): loop-liveness bookkeeping over the timer
 * handle (setTimeout/setInterval's id). unref drops the timer from the
 * liveness count — it still fires if the loop runs on, but never keeps the
 * process alive by itself (Node's semantics); ref restores it; hasRef
 * answers the current state. Absent/NaN handles are tolerated no-ops. */
void scr_timer_unref(double handle);
void scr_timer_ref(double handle);
bool scr_timer_has_ref(double handle);
/* Timeout.refresh(): re-arm to now + the original delay. Works on armed
 * heap entries and from inside the firing timer's own callback (the loop
 * re-arms after the callback returns); a one-shot that already fired on
 * an earlier turn is gone and no-ops (documented divergence). */
void scr_timer_refresh(double handle);
/* setImmediate/clearImmediate — Node's check phase: FIFO once per loop
 * turn after due timers, immediates queued mid-phase wait for the next
 * turn. The handle is an f64 id in its own space (clearTimeout of an
 * Immediate is a no-op, like Node); the Immediate ref trio mirrors the
 * Timeout one (unref'd pending immediates don't keep the loop alive and
 * never fire once nothing reffed remains). scr_timers_teardown sweeps
 * the immediate queue too. */
double scr_set_immediate(ScrClosure *cb); /* cb ownership moves in */
/* queueMicrotask: the callback enters the SAME FIFO promise continuations
 * ride (one microtask order, like V8's queue); a throw is an UNCAUGHT
 * exception, never a rejection. cb ownership moves in. The _dyn form
 * (checked-dynamic arguments) throws Node's ERR_INVALID_ARG_TYPE
 * synchronously on a non-function; borrowed. */
void scr_queue_microtask(ScrClosure *cb);
void scr_queue_microtask_dyn(const ScrDyn *cb);
void scr_envelope_hop(ScrFiber *env, void (*fn)(void *));
/* The runtime-internal twin: `fn(arg)` on the next microtask turn, with
 * `arg`'s reference moving in (released through `arg_release` after fn
 * returns, or not at all when that is NULL). A runtime unit that must
 * land its own work exactly one microtask turn out uses this rather than
 * boxing a closure. */
void scr_queue_microtask_raw(void (*fn)(void *), void *arg,
                             void (*arg_release)(void *));
/* setImmediate / setTimeout / setInterval AS dyn VALUES (the traceCallback
 * shape, `const f = setTimeout`, `[setTimeout, clearTimeout]`): a dyn callable
 * over ONE immortal native closure per function (so the global compares equal
 * to itself) that schedules args[0](args[2..]) (args[1..] for setImmediate) and
 * answers the clearable numeric handle; a non-function first argument throws
 * Node's ERR_INVALID_ARG_TYPE with its "Received" tail. Result +1. */
struct ScrDyn *scr_set_immediate_dyn_value(void);
struct ScrDyn *scr_set_timeout_dyn_value(void);
struct ScrDyn *scr_set_interval_dyn_value(void);
void scr_clear_immediate(double handle);
void scr_immediate_unref(double handle);
void scr_immediate_ref(double handle);
bool scr_immediate_has_ref(double handle);
/* process.nextTick: enqueue a zero-param callback on the user tick
 * queue — drained BEFORE promise jobs at every loop checkpoint, to
 * joint exhaustion with them (Node's tick-then-microtask order).
 * Pending ticks keep the loop alive; ticks left queued at termination
 * ('exit' listeners, the uncaught paths) never run and release in
 * scr_timers_teardown — and in scr_nticks_teardown, which the
 * exit-listener runner calls for ticks enqueued AFTER the loop's own
 * teardown (they must never run yet must not leak). cb ownership moves
 * in. */
void scr_next_tick(ScrClosure *cb);
void scr_process_next_tick_dyn(struct ScrDyn *cb, struct ScrDyn *pk); /* nextTick(callback, ...args) as a value */
/* A raw C-hook entry on the SAME queue: the stream unit enqueues one
 * marker per deferred stream emission, so stream ticks and user
 * nextTicks run in true FIFO order (in Node they are the same queue).
 * Teardown drops markers without running them. */
void scr_next_tick_raw(void (*fn)(void));
/* Process warnings raised by the always-linked core (scr_net.c's timer
 * validation). The hook is main's scr_emit_warning when the dyn-async channel
 * is linked, else NULL and the default report is printed. Defer = nextTick. */
void scr_proc_warn_set_hook(void (*fn)(const char *name, const char *code, ScrStr *message));
void scr_proc_warn_defer(const char *name, const char *msg, size_t len);
/* The export object of a module in a require cycle, between these two calls: a property it lacks warns when read. */
void scr_dyn_cycle_loading(ScrDyn *exports);
/* scr_dyn_cycle_loading for a program that has a process to warn: it also arms the warning. */
void scr_proc_cycle_loading(ScrDyn *exports);
extern void (*scr_dyn_cycle_warn_hook)(const char *name, const char *msg, size_t len);
void scr_dyn_cycle_loaded(ScrDyn *exports);
void scr_nticks_teardown(void);
/* ── the events unit (scr_events.c — OPTIONAL, link-gated) ────────────
 * Process signal/exit events and the piped-stdin surface. The unit links
 * ONLY into binaries whose IR uses these surfaces (moduleUsesProcessEvents
 * — the scr_regex/scr_fetch/scr_zlib precedent); the emitted main calls
 * scr_events_install(), which fills the loop's nullable event hooks and
 * the two scr_lib.c hooks below. Event-free builds pay zero bytes.
 *
 * Signal events (process.on/once/off of "SIGINT"/"SIGTERM"): sigaction +
 * self-pipe, dispatched at loop turns as macrotasks. Watching replaces the
 * default disposition; removing the last listener restores it. Signal
 * listeners do NOT keep the loop alive (Node). `on` MOVES the callback in;
 * `off` borrows and removes the first pointer-identical entry.
 *
 * The process 'exit' event: listeners run synchronously at normal
 * termination (the unit's atexit) and inside process.exit() (through
 * scr_process_exit_hook); the adapter receives the exit code (runtime
 * thunks below for the 0-param and (code) shapes).
 *
 * process.stdin events (piped-stdin slice) and the for-await chunk
 * source. Listener callbacks MOVE in; data adapters get the chunk
 * BORROWED (the bytes thunk retains for the callee). next_chunk returns a
 * +1 promise of the next chunk — the EMPTY bytes value is the done
 * sentinel (a POSIX read never delivers an empty data chunk). While a
 * consumer exists (data listener or parked chunk promise) stdin keeps the
 * loop alive, like Node's flowing stdin. */
typedef struct ScrBytes ScrBytes; /* full definition below (C11 repeat) */
void scr_events_install(void);
void scr_signal_on(double signum, ScrClosure *cb, bool once);
void scr_signal_off(double signum, ScrClosure *cb);
void scr_process_on_exit(ScrClosure *cb, void (*fn)(ScrClosure *, double), bool once);
void scr_process_off_exit(ScrClosure *cb);
void scr_run_exit_listeners(double code);
void scr_exit_thunk0(ScrClosure *cb, double code);
void scr_exit_thunk_code(ScrClosure *cb, double code);
void scr_stdin_on_data(ScrClosure *cb, void (*fn)(ScrClosure *, ScrBytes *), bool once);
void scr_stdin_on_end(ScrClosure *cb, bool once);
void scr_stdin_on_error(ScrClosure *cb, ScrChildErrFn fn, bool once);
ScrPromise *scr_stdin_next_chunk(void); /* +1 */
void scr_stdin_destroy(void);
bool scr_stdin_pending(void);
/* node:readline's hooks into the stdin unit: removal by closure identity
 * (close() detaches the shared consumer) and the ended probe (EOF seen or
 * destroyed — a later createInterface is born dead). */
void scr_stdin_remove_data(ScrClosure *cb);
bool scr_stdin_ended(void);

/* ── node:readline (scr_readline.c, linked under the events gate) ──────
 * The question/close slice, Node's semantics pinned under pipes (the file
 * header has the full model): create answers the f64 interface handle;
 * question writes the query to stdout and delivers the next line's text
 * through the adapter (fn(cb, +1 answer)) — throwing Node's
 * "readline was closed" on a closed interface (may-throw); close fires
 * the 'close' listeners SYNCHRONOUSLY (Node's inline emit) and detaches
 * the stdin consumer; onClose registers a zero-arg listener (moves).
 * Answer adapters: thunk0 ignores the line, thunk_str passes it. */
double scr_rl_create(void);
void scr_rl_question(double id, const ScrStr *query, ScrClosure *cb /*moves*/,
                      void (*fn)(ScrClosure *, ScrStr *));
void scr_rl_close(double id);
void scr_rl_on_close(double id, ScrClosure *cb /*moves*/);
void scr_rl_answer_thunk0(ScrClosure *cb, ScrStr *answer);
void scr_rl_answer_thunk_str(ScrClosure *cb, ScrStr *answer);
void scr_stdin_data_thunk0(ScrClosure *cb, ScrBytes *chunk);
void scr_stdin_data_thunk_bytes(ScrClosure *cb, ScrBytes *chunk);
/* The loop-side registration (scr_async.c, always linked) and the
 * scr_lib.c hooks the unit fills. The abnormal-exit code hint lives in
 * scr_async.c so the uncaught/unhandled reporters can note it whether or
 * not the unit is present. */
void scr_loop_set_events(bool (*pending)(void), bool (*watching)(void),
                          void (*dispatch)(void), int (*pollfds)(int out[2]));
extern void (*scr_process_exit_hook)(double code);
extern void (*scr_stdin_destroy_hook)(void);
void scr_exit_code_note(int code);
int scr_exit_code_hint_get(void);
/* The pollable child-exit wake fd (the child kqueue / pidfd epoll) for the loop's
 * poll(2) sleep, or -1 when it can't wake for every pending child. */
int scr_children_wake_fd(void);
double scr_now_ms(void); /* the loop's monotonic clock, in ms */
/* Run to ordinary loop exhaustion, except that a non-NULL executable
 * module-root promise stops the loop as soon as it is rejected at a
 * microtask checkpoint. Fulfilled roots do not stop the loop: Node keeps
 * running ref'd work scheduled by a successfully evaluated module.
 * Returns true when a default/listener-crashing unhandled rejection
 * already selected and reported exit status 1. */
bool scr_loop_run(ScrPromise *top_level);
/* The same loop for a CommonJS entry: its main body's nextTicks drain before
 * its promise jobs (Node's order for a synchronously evaluated main module). */
bool scr_loop_run_cjs(ScrPromise *top_level);
/* One Node callback-scope close for the signal dispatcher (scr_events.c): user
 * ticks to exhaustion, then promise jobs, repeated while either has work. False
 * when an uncaught throw is pending. */
bool scr_loop_drain_ticks_jobs(void);
/* SCR_LOOP_WHY (a build define, reached through SCRIPTC_PROF_CFLAGS):
 * names what is keeping the loop alive. A program whose main() RETURNS but
 * whose process never comes back has a live handle nobody can see, and
 * every driver that ends in process.exit() hides it, because _Exit skips
 * the RC audit and every atexit. With the define on, the loop prints one
 * throttled line naming every liveness predicate that is TRUE, plus what
 * each registered unit says about its own registry. Units register a
 * describe callback that writes at most cap bytes and returns the length.
 * WITHOUT the define not one byte of this exists - the RC-audit contract. */
#ifdef SCR_LOOP_WHY
void scr_loop_why_register(const char *name, size_t (*describe)(char *buf, size_t cap));
#endif
/* External I/O hook, polled at loop quiescence like the child registry:
 * `pending` keeps the loop alive; `poll` makes progress and may SLEEP up
 * to max_wait_ms (on real fds — socket readiness wakes it early), so the
 * loop skips its own nanosleep for that turn. One registrant: the dynamic
 * island (engine promise jobs + in-flight fetch transfers). Static builds
 * never set it. */
void scr_loop_set_io(bool (*pending)(void), void (*poll)(double max_wait_ms));
bool scr_report_unhandled_rejections(void); /* true = exit 1 */
void scr_discard_unhandled_rejections(void);
/* The island's unhandled-rejection ledger joins the report above (one
 * registrant, set at engine boot; static builds never set it): called with
 * print=true when the static ledger reported nothing, prints its FIRST
 * never-observed rejection in the same voice, frees the ledger either way,
 * and returns whether it had any. */
void scr_loop_set_island_rejections(bool (*fn)(bool print),
                                    int (*drain_jobs)(void));
/* The island's earliest armed timer deadline (scr_island_timers_deadline;
 * HUGE_VAL when none) joins the loop's sleep computation: an armed
 * AbortSignal.timeout must fire on time while the loop sleeps on socket
 * readiness, without keeping the loop alive by itself (Node's unref'd
 * timer). One registrant, set at engine boot; static builds never set it. */
void scr_loop_set_island_deadline(double (*fn)(void));

/* Installed by scr_sqlite.c the first time a database is opened, so the
 * always-linked async unit never names a symbol from the GATED sqlite unit --
 * an edge that would be an undefined symbol in every binary holding no SQLite
 * handle. Same shape as the island deadline above.
 *
 * The hook is handed the loop's clock and the window, and judges idleness PER
 * CONNECTION from a stamp written on the execution path -- the loop's seam is
 * reached on every turn with no runnable work, which under load is every turn
 * between two requests, so the loop cannot tell idle from busy. It answers how
 * many connections it released and writes how many it skipped as still in
 * use. */
void scr_loop_set_sqlite_idle_release(int (*fn)(double, double, int *));
/* The release the loop runs before a silence's last trim: how many connections it released, and in *due when the next one will be idle enough. */
void scr_loop_set_sqlite_quiet_release(int (*fn)(double, double, double *));

/* CALLED BY scr_async.c, not registered by scr_string.c, and that direction is
 * the opposite of the SQLite hook beside it on purpose. A setter would make
 * scr_string.c reference the async unit, and "the async unit is always linked"
 * holds for a whole program but NOT for a library: the per-library fragment
 * archives scr_string.o without scr_async.o, so every library build failed at
 * link -- 60 tests across four shards, all one cause. scr_async.c already
 * calls scr_str_new/_retain/_release, so it already cannot link without the
 * string unit and this reference is free.
 *
 * Answers chunks freed, or -1 when the window saw a string allocation and the
 * drain declined, and writes blocks moved out of the pool. */
int scr_str_idle_drain(int *drained_out);
long scr_abandoned_fiber_count(void);
void scr_note_abandoned_fibers(long n); /* scr_console.c owns the flag */
#ifdef SCR_RC_AUDIT
/* Live coroutine frames. scr_console.c owns the counter; scr_coro.c pushes. */
void scr_note_coro_alloc(void);
void scr_note_coro_free(void);
/* Frames parked on an await/hop and not yet resumed: at loop exhaustion these
 * are the ones abandoned by design (see scr_rc_audit_at_exit). */
void scr_note_coro_park(void);
void scr_note_coro_unpark(void);
#endif

/* new Promise(executor): kind 0 f64, 1 bool, 2 str, 3 void; ref-kind
 * resolve thunks are emitted (they know the concrete RC helpers) over
 * scr_resolve_ref_impl, constructed via scr_make_resolve_fn. The
 * executor runs synchronously; an escaping throw rejects the promise. */
ScrClosure *scr_make_resolve(ScrPromise *p, int kind);
ScrClosure *scr_make_resolve_fn(ScrPromise *p, void *fn);
void scr_resolve_ref_impl(ScrClosure *self, void *v, void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace);
/* The reject closure: `(reason: Error) => void` — stores the reason as a
 * SCR_EXC_OBJ payload (the thrown-Error representation) and wakes waiters;
 * a reject after any settle is a no-op (first settle wins, exactly JS). */
ScrClosure *scr_make_reject(ScrPromise *p);
ScrClosure *scr_make_reject_dyn(ScrPromise *p); /* reason: dyn (any thrown value) */
void scr_promise_run_executor(ScrPromise *p, ScrClosure *exec, ScrClosure *resolve);
void scr_promise_run_executor0(ScrPromise *p, ScrClosure *exec);
void scr_promise_run_executor2(ScrPromise *p, ScrClosure *exec, ScrClosure *resolve, ScrClosure *reject);

/* ── sync generators (function*) ──────────────────────────────────────
 * A generator is a refcounted handle (ScrGen) over a fiber created
 * SUSPENDED — nothing runs until the first resume — plus three
 * type-erased value slots (kind + payload + release fn, the exception
 * cell's technique): OUT (the yielded value, or the completion value once
 * done), IN (the `.next(v)` argument), and RET (a parked `.return(v)`
 * value, promoted to OUT by the trampoline when the GENRET unwind
 * completes). The emitted code is type-directed: setters/takes move
 * ownership (+1 in, +1 out); a NONE slot is JS's undefined.
 *
 * Resume protocol (consumer side, synchronous — no event loop):
 * - scr_gen_resume: `.next()`. Starts or resumes the fiber and returns
 *   when it yields or completes. A body exception (or an injected
 *   `.throw`) moves into the CALLER's cell — the emitted pending check
 *   after the resume propagates it. Resuming a RUNNING generator throws
 *   Node's TypeError; resuming a DONE one is a no-op (OUT stays NONE —
 *   `{ value: undefined, done: true }`).
 * - scr_gen_resume_return: `.return(v)` with v already parked in RET.
 *   UNSTARTED/DONE: the body never runs (the unstarted fiber tears down,
 *   its argpack dropped); RET promotes to OUT. SUSPENDED: the GENRET
 *   sentinel enters the fiber's cell and the fiber resumes — finallys
 *   run; a finally that YIELDS parks the sentinel (done stays false; a
 *   later resume continues the unwind); a finally that THROWS replaces it.
 * - scr_gen_resume_throw: `.throw(e)` with e pending in the CALLER's cell
 *   (the emitted scr_throw_* just ran). SUSPENDED: the payload moves into
 *   the fiber's cell and the fiber resumes — the body's own try/catch
 *   sees it. UNSTARTED/DONE: the generator becomes done and the payload
 *   stays pending in the caller (the `.throw` call itself throws).
 *
 * Abandonment: releasing a SUSPENDED generator leaks its fiber
 * deliberately (unwinding would run user finallys Node's GC never runs);
 * the fiber stays in the live count, so programs that abandon one get the
 * abandoned-fiber RC-audit note (the loop-exhaustion story). An UNSTARTED
 * generator tears down cleanly: drop_args releases the packed arguments.
 */
typedef struct ScrGen ScrGen;

ScrGen *scr_gen_retain(ScrGen *g);
void scr_gen_release(ScrGen *g); /* NULL-tolerant */
void *scr_gen_retain_v(void *g);
void scr_gen_release_v(void *g);

void scr_gen_resume(ScrGen *g);
void scr_gen_resume_return(ScrGen *g);
void scr_gen_resume_throw(ScrGen *g);
bool scr_gen_done(ScrGen *g);

/* IN slot (consumer stores before resume; body takes after the yield). */
void scr_gen_in_f64(ScrGen *g, double v);
void scr_gen_in_bool(ScrGen *g, bool v);
void scr_gen_in_ref(ScrGen *g, void *v, void (*release)(void *)); /* moves */
void scr_gen_in_none(ScrGen *g);

/* RET slot (consumer parks the `.return(v)` value before resume_return). */
void scr_gen_ret_f64(ScrGen *g, double v);
void scr_gen_ret_bool(ScrGen *g, bool v);
void scr_gen_ret_ref(ScrGen *g, void *v, void (*release)(void *)); /* moves */
void scr_gen_ret_none(ScrGen *g);

/* OUT slot (body yields / the emitted trampoline completes; consumer
 * takes after resume). The no-gen-argument yield forms run on the CURRENT
 * fiber's generator and switch back to the resumer; control returns when
 * the consumer resumes again (the emitted pending check right after sees
 * an injected .throw payload or the GENRET sentinel). */
void scr_gen_out_f64(ScrGen *g, double v); /* trampoline completion stores */
void scr_gen_out_bool(ScrGen *g, bool v);
void scr_gen_out_ref(ScrGen *g, void *v, void (*release)(void *)); /* moves */
bool scr_gen_out_has(ScrGen *g); /* false = undefined completion value */
double scr_gen_take_out_f64(ScrGen *g);
bool scr_gen_take_out_bool(ScrGen *g);
void *scr_gen_take_out_ref(ScrGen *g); /* +1 moved out; NONE → NULL */

/* The trampoline's GENRET epilogue: true iff the sentinel is pending in
 * the ACTIVE cell (also the emitted catch-prologue test in generator
 * bodies). ret_to_out promotes the parked return value to the completion
 * value. gen_of answers the generator a fiber belongs to (borrowed). */
bool scr_exc_genret_pending(void);
void scr_gen_ret_to_out(ScrGen *g);

/* ── async generators (async function*) ───────────────────────────────
 * The SAME ScrGen handle over the SAME suspended fiber as a synchronous
 * generator; what changes is that a resume answers a PROMISE and the body
 * may `await` between yields. Implementation notes in scr_async.c.
 *
 * scr_agen_new additionally takes the emitted per-generator-type SETTLE
 * thunk: it reads OUT + scr_gen_done and FULFILLS the promise with the
 * IteratorResult record (the runtime cannot build a typed C struct). The
 * synchronous lane interns the same thunk shape, returning the record
 * instead of settling a promise.
 *
 * The three resume entry points mirror the synchronous ones and take
 * their arguments the same way (IN parked by scr_gen_in_*, RET by
 * scr_gen_ret_*, a .throw payload pending in the CALLER's cell), but none
 * of them can throw at the call site: an async generator reports failure
 * by REJECTING the promise it returns.
 *
 * SEQUENTIAL CONSUMERS ONLY — no request queue. JS queues concurrent
 * .next() calls; this does not, and the frontend refuses the direct
 * .next()/.return()/.throw() surface so only the compiler's own for-await
 * and Readable.from desugars (strictly one request at a time) reach here.
 * An overlapping request aborts loudly rather than dropping a settlement.
 */
ScrPromise *scr_agen_next(ScrGen *g);
ScrPromise *scr_agen_return(ScrGen *g);
ScrPromise *scr_agen_throw(ScrGen *g);
/* yield, body side: parks the value in OUT, takes JS's one-microtask
 * AsyncGeneratorYield hop, settles the in-flight request, then suspends.
 * Control returns at the next resume (the emitted pending check right
 * after sees an injected .throw payload or the GENRET sentinel). */

/* ── the NATIVE consumer (Readable.from's stream bridge) ──────────────
 * A second consumer shape for the SAME handle: instead of arming a
 * request promise whose settlement carries the emitted IteratorResult
 * record, the runtime asks for a callback. The record is a per-shape C
 * struct only the emitted settle thunk can build, so a runtime consumer
 * could never read one — but it does not need to: OUT already holds the
 * yielded value and scr_gen_done() already says whether it was the last.
 *
 * The sink is called ONCE per request, on the MAIN stack, one microtask
 * turn after the body yields (or completes) — never on the generator's own
 * fiber. That is not a convenience: settling happens INSIDE the fiber's
 * yield, so a sink that pushed into a stream there could re-enter the same
 * suspended generator through the consumer's next pull. The hop is also
 * what makes the turn count match JS's, where the consumer's `await
 * gen.next()` resumes one job after AsyncGeneratorResolve.
 *
 * On entry the sink sees: `failed` false and scr_gen_done(g) false for a
 * yield (OUT holds the value, +1 moved out by scr_gen_take_out_ref);
 * `failed` false and done true for a completion (OUT holds the generator
 * RETURN value — Node's from() discards it, scr_gen_out_drop releases it);
 * `failed` true with the body's exception PENDING IN THE ACTIVE CELL,
 * exactly as a synchronous resume would have left it.
 *
 * A native request holds its own +1 on the handle, so the consumer may drop
 * its reference while the body is parked on an await without the fiber's
 * back-pointer ever dangling. `ctx` is BORROWED and untraced on purpose: a
 * counted edge from the generator into a cycle-collected consumer would be
 * invisible to trial deletion and would make every ring through that
 * consumer read as externally referenced. A consumer being torn down calls
 * scr_agen_sink_detach instead, and a settlement arriving after that is
 * dropped.
 *
 * Native and promise requests never overlap: scr_agen_arm aborts on a
 * second promise request, and these abort on a second native one. */
typedef void (*ScrAgenSink)(void *ctx, ScrGen *g, bool failed);
void scr_agen_next_native(ScrGen *g, ScrAgenSink sink, void *ctx);
void scr_agen_return_native(ScrGen *g, ScrAgenSink sink, void *ctx);
/* The payload is PENDING IN THE ACTIVE CELL at the call, like scr_agen_throw. */
void scr_agen_throw_native(ScrGen *g, ScrAgenSink sink, void *ctx);
void scr_agen_sink_detach(ScrGen *g);
/* Releases whatever OUT holds (a completion value the consumer discards).
 * The slot knows its own release fn, so the caller needs no type. */
void scr_gen_out_drop(ScrGen *g);

#ifdef SCR_RC_AUDIT
long scr_promise_live_count(void);
#endif

/* ── dynamic island (scr_island.c; --dynamic builds ONLY) ────────────
 * The embedded QuickJS-ng engine. Compiled and linked only under
 * -DSCR_DYNAMIC; static builds never reference these symbols (nor the
 * engine headers — this block deliberately names no engine type). One
 * runtime+context per process, created lazily on first entry, torn down
 * at exit before the RC audit; every entry re-anchors the engine's
 * stack-overflow check so calls from ucontext fibers are safe. Not
 * reentrant from engine callbacks.
 */
#if defined(SCR_DYNAMIC) || defined(SCR_ENGINE)
/* Evaluate UTF-8 source in the island's global scope; returns
 * String(result) as a +1 ScrStr. Borrows code. An island exception is
 * bridged into the exception cell as a catchable string ("TypeError:
 * boom" — String(e)) and NULL comes back — callers are compiler-emitted
 * pending checks (may-throw, like the fs.* surface). */
ScrStr *scr_island_eval(ScrStr *code);

/* ── embedded npm modules ─────────────────────────────────────────────
 * npm package code is embedded into the binary at BUILD time: the emitted
 * C carries every reached module's source as a static string plus the
 * (importer, specifier) → target resolution edges, and registers both
 * tables at the top of main. The island's module loader and its CommonJS
 * require shim resolve exclusively from these tables — binaries never
 * read node_modules at runtime. Edge targets are module keys or "node:*"
 * builtins, which the island shims (events, path, process, fs stubs,
 * child_process stubs). */
typedef struct ScrIslandModule {
  const char *key; /* resolved path — the loader's cache key */
  /* UTF-8 source — or raw-DEFLATE bytes when src_raw > 0 (the emitter
   * compresses big module texts; the loader inflates LAZILY at first
   * load through the inflater the emitted main installs, so a module a
   * run never loads never inflates — and its pages never fault in). */
  const char *src;
  size_t len;      /* byte length of src AS STORED */
  size_t src_raw;  /* 0: src is plain text; else the inflated byte length */
  int format; /* 0 = ESM, 1 = CommonJS, 2 = JSON */
  /* CommonJS only: the ESM facade the loader evaluates when an ES module
   * imports this file — default (module.exports itself) plus the named
   * exports LEXED from the source at BUILD time with the compiler's port
   * of Node's vendored CJS lexer. NULL for ESM sources (compiled
   * natively) and JSON (default-only wrapper, like Node). The same
   * compression contract as src, via esm_raw. */
  const char *esm;
  size_t esm_len;
  size_t esm_raw;
} ScrIslandModule;

typedef struct ScrIslandEdge {
  const char *from;
  const char *spec;
  const char *to;
  /* Which call forms this resolution serves — Node picks the "exports"
   * condition set from the CALL FORM, so a dual package embeds TWO edges
   * for one (from, spec): its "import" condition's target behind kind 1
   * and its "require" condition's behind kind 2. 0 answers both lookups
   * (relative files, builtins). */
  int kind; /* 0 = any, 1 = import, 2 = require */
} ScrIslandEdge;

/* Registers the emitted tables (static data; no copy, no engine boot).
 * Must run before any island entry that imports — main calls it right
 * after scr_lib_init. */
void scr_island_modules(const ScrIslandModule *mods, size_t nmods,
                         const ScrIslandEdge *edges, size_t nedges);

/* The inflater for compressed embedded module text (raw DEFLATE, exact
 * inflated size known from the table row). The emitted main installs
 * scr_zlib.c's scr_zlib_inflate_exact exactly when some module compressed
 * at build time — index.ts links scr_zlib.c/libz on the same predicate,
 * so compression-free builds keep their link line and the island keeps no
 * zlib reference of its own. */
void scr_island_set_inflate(bool (*inflate)(const unsigned char *src, size_t src_len,
                                            unsigned char *dst, size_t dst_len));
/* scr_zlib.c: one-shot raw-DEFLATE inflate into a caller-sized buffer;
 * true only when the stream ends exactly at dst_len. */
bool scr_zlib_inflate_exact(const unsigned char *src, size_t src_len,
                            unsigned char *dst, size_t dst_len);

/* The island process shim's implicit exit status (process.exitCode):
 * Node's set-it-and-return-normally contract. The emitted main returns
 * this after the loop drains; 0 when never set. The version advances on
 * every assignment so an exit listener can override a provisional status. */
int scr_island_exit_code(void);
size_t scr_island_exit_code_version(void);

/* ── web-platform globals (scr_web.c) ─────────────────────────────────
 * The pure-JS prelude defining the island's WHATWG subset (streams et
 * al.), evaluated at engine boot before any embedded module. `jsctx` is
 * the island's JSContext as an opaque pointer — engine types stay out of
 * this header. */
void scr_island_web_boot(void *jsctx);

/* Runs the engine's pending promise-reaction jobs to exhaustion (no-op
 * before the engine boots). Returns the number executed. The loop's io
 * hook drains through this so island async chains progress at quiescence,
 * exactly where Node runs its microtasks. */
int scr_island_drain_jobs(void);

/* Re-anchors the engine's stack-overflow check to the CURRENT stack (the
 * every-island-entry rule) — for units entering the engine from loop
 * dispatch stations (the fetch bridge's net callbacks) rather than
 * through an emitted island op. */
void scr_island_host_enter(void);

/* Bridges the engine's CURRENT pending exception into the scriptc
 * pending cell (the island timer bridge fires engine callbacks from the
 * static heap; a throw there must become the loop's uncaught report). */
void scr_island_bridge_exception(void);

/* ── island timers (scr_web.c) ────────────────────────────────────────
 * The machinery behind AbortSignal.timeout: one-shot engine callbacks
 * armed by the web prelude's host.timer. Deliberately UNREF'd, like
 * Node's AbortSignal.timeout timer — an armed timer never keeps the loop
 * alive; it fires only if other work (a live transfer, engine jobs) keeps
 * the process running, and the island's io hook caps its sleeps at the
 * earliest deadline so a fetch timeout fires on time. Deadlines are on
 * the scr_now_ms clock; _deadline returns HUGE_VAL when none are armed.
 * Teardown frees unfired callbacks so the engine audit stays zero. */
double scr_island_timers_deadline(void);
bool scr_island_timers_due(void);
bool scr_island_timers_fire_due(void); /* true = fired at least one */
void scr_island_timers_teardown(void);

/* ── fetch (scr_fetch.c) ──────────────────────────────────────────────
 * The native bridge behind the island's fetch (scr_net + scr_tls +
 * scr_http's client parser + zlib), compiled and linked ONLY into
 * --dynamic builds whose graph references fetch. The emitted main calls
 * scr_fetch_install BEFORE any island entry; install registers the
 * bridge's hooks with the island, which boots the fetch glue with the
 * engine. The native bridge registers NO pending/poll hooks (its
 * transfers live on real sockets the loop's poller sleeps on); the curl
 * reference implementation (scr_fetch_curl.c, SCRIPTC_FETCH_CURL=1 —
 * one release as the flip's reference) still registers all four so the
 * loop can sleep on curl's fds. */
void scr_fetch_install(void);
void scr_island_set_fetch(void (*boot)(void *jsctx), bool (*pending)(void),
                           void (*poll)(double max_wait_ms), void (*teardown)(void));

/* ── the island's node:http/https client bridge (scr_net_island.c) ────
 * The one TU referencing BOTH the socket units and the island (the
 * scr_zlib_island.c precedent): cc.ts compiles it exactly when a
 * --dynamic build links the socket units, and the emitted main calls
 * scr_net_island_install before any island entry. `attach` runs while
 * the island builds its bootstrap host object (jsctx and host_obj are
 * the engine's context and host-object pointers, opaque here — engine
 * types stay out of this header) and adds the bridge's host functions; `teardown`
 * frees engine values still held by in-flight requests before the
 * engine dies, the fetch-teardown story. Without the bridge the island
 * keeps its "does not provide the 'node:http' builtin" refusal. */
void scr_island_set_netmod(void (*attach)(void *jsctx, void *host_obj), void (*teardown)(void));
void scr_net_island_install(void);

/* ── island value handles (the `any` runtime type) ────────────────────
 * A ScrJsval is an ordinary refcounted scriptc heap cell owning ONE
 * engine value. It is opaque here (the engine's value type must not leak
 * into static-build translation units) and deliberately NOT
 * cycle-collector-traced: its internal references live in the engine's
 * own GC world, and cycles that cross the boundary are documented as
 * uncollectable (SEMANTICS.md). Releasing the last reference frees the
 * engine value — or only the cell itself after engine teardown (the
 * engine frees every value it still owns when it goes down, so a
 * post-teardown release must not touch it).
 *
 * Conventions, mirroring the rest of the runtime: operands are BORROWED,
 * refcounted results come back owned (+1). Fallible operations bridge
 * the engine exception into the exception cell (catchable) and report
 * failure via NULL (pointer results) or -1 (int results) — callers are
 * compiler-emitted pending checks. Every entry re-anchors the engine's
 * stack check, so all of these are fiber-safe. */
typedef struct ScrJsval ScrJsval;

ScrJsval *scr_jsval_retain(ScrJsval *v);
void scr_jsval_release(ScrJsval *v);
void *scr_jsval_retain_v(void *v);
void scr_jsval_release_v(void *v);

/* Binary operator codes for scr_jsval_binop / scr_jsval_cmp. The JS
 * semantics (ToPrimitive, coercion) come from prelude helper closures
 * evaluated at island init, not from C reimplementations. */
#define SCR_JSOP_ADD 0
#define SCR_JSOP_SUB 1
#define SCR_JSOP_MUL 2
#define SCR_JSOP_DIV 3
#define SCR_JSOP_MOD 4
#define SCR_JSOP_POW 5
#define SCR_JSOP_LT 6
#define SCR_JSOP_LE 7
#define SCR_JSOP_GT 8
#define SCR_JSOP_GE 9
#define SCR_JSOP_EQ 10  /* strict === */
#define SCR_JSOP_NEQ 11 /* strict !== */
#define SCR_JSOP_COUNT 12

/* Marshal in (static → island). Each returns a fresh +1 cell. from_str
 * borrows s; from_json borrows JSON text produced by the emitted
 * type-directed serializers (a DEEP COPY into the island — the documented
 * aliasing divergence) and cannot fail on that trusted input. */
ScrJsval *scr_jsval_from_f64(double v);
ScrJsval *scr_jsval_from_bool(bool v);
ScrJsval *scr_jsval_from_str(const ScrStr *s);
ScrJsval *scr_jsval_from_json(const ScrStr *json);
/* A CHECKED-DYNAMIC (dyn) value entering the island — deep copy for data
 * kinds (a boxed handle/promise throws the catchable TypeError). A JSVAL
 * node unwraps to its OWN cell (+1) — an engine value that crossed into
 * the checked-dynamic tree and back is the SAME engine value, by reference (nested JSVAL
 * members embed their engine values directly). A boxed FUNCTION crosses
 * as one generic host-function shim over its uniform ScrDynThunk: the
 * shim wraps engine arguments as dyn values (scalar-normalizing), calls
 * the thunk, and converts the dyn result back — each crossing mints a
 * fresh engine function (identity is not preserved for re-crossings;
 * SEMANTICS.md). NULL with a pending exception on failure. Borrows d. */
ScrJsval *scr_jsval_from_dyn(const ScrDyn *d);

/* The jsval→dyn crossing (the IR's dynFromJsval): wraps an island value
 * as a SCR_DYN_JSVAL node, SCALAR-NORMALIZING first — engine numbers/
 * strings/booleans/null/undefined convert to the native dyn kinds (the
 * strict exits cannot fail on engine-reported scalars), so JSVAL nodes
 * only ever hold engine objects/arrays/functions (and the symbol/bigint
 * edge). Installs the checked-dynamic tree's engine-routing ops on first use. Borrows
 * the cell (retains it into the node); +1 out; never throws. */
ScrDyn *scr_dyn_from_jsval(ScrJsval *cell);
/* A Function-constructor result as a typed-callable dyn box (scr_island.c,
 * isl_engine_fn_thunk). Borrows the cell; result +1; never throws. */
ScrDyn *scr_jsval_fn_box(ScrJsval *cell);

/* Engine operations. Arithmetic yields a fresh cell (NULL = bridged);
 * comparisons yield 0/1 (-1 = bridged); truthy/not never fail. */
ScrJsval *scr_jsval_binop(int op, ScrJsval *a, ScrJsval *b);
int scr_jsval_cmp(int op, ScrJsval *a, ScrJsval *b);
/* `v instanceof C` in the engine (JS_IsInstanceOf — the spec operator,
 * Symbol.hasInstance included). 0/1; -1 = bridged (non-object RHS throws
 * the engine's own TypeError, catchably). */
int scr_jsval_instance_of(ScrJsval *v, ScrJsval *c);
ScrJsval *scr_jsval_neg(ScrJsval *a);
/* GetIterator over an island value (the for-of head over 'any'): the
 * engine's protocol lookup; NULL + pending TypeError when not iterable. */
ScrJsval *scr_jsval_iter_new(ScrJsval *a);
ScrJsval *scr_jsval_plus(ScrJsval *a); /* unary + (ToNumber) */
int scr_jsval_truthy(ScrJsval *a);
ScrStr *scr_jsval_typeof(ScrJsval *a);
ScrStr *scr_jsval_to_str(ScrJsval *a); /* String(v); NULL = bridged */

/* Property/element access and calls. Names are NUL-terminated ScrStr
 * (identifier property names from source); computed keys are jsvals. */
ScrJsval *scr_jsval_get_prop(ScrJsval *o, const ScrStr *name);
ScrJsval *scr_jsval_global_get(const ScrStr *name);
int scr_jsval_set_prop(ScrJsval *o, const ScrStr *name, ScrJsval *v);
ScrJsval *scr_jsval_get_idx(ScrJsval *o, ScrJsval *key);
/* Destructuring guards over island values: RequireObjectCoercible with
 * V8's exact TypeError text (pass-through result, +1), and GetIterator +
 * the pattern's width as a fresh engine array (undefined-padded,
 * IteratorClose per spec); both throw catchably, NULL + pending on throw. */
ScrJsval *scr_jsval_destr_check(ScrJsval *v, const char *spell, const char *first);
ScrJsval *scr_jsval_iter_n(ScrJsval *v, double n);
int scr_jsval_set_idx(ScrJsval *o, ScrJsval *key, ScrJsval *v);
ScrJsval *scr_jsval_call_method(ScrJsval *o, const ScrStr *name, int argc, ScrJsval **argv);
/* `o.name?.(...)`: a nullish member answers the engine's undefined;
 * anything else calls with this = o (non-callables throw in the engine). */
ScrJsval *scr_jsval_opt_call_method(ScrJsval *o, const ScrStr *name, int argc, ScrJsval **argv);
ScrJsval *scr_jsval_call(ScrJsval *f, int argc, ScrJsval **argv);
/* Spread application on an island callee — `f(...pre, ...spread)` through
 * the prelude helper's REAL spread syntax (iterator protocols are the
 * engine's own; the guards front-run V8's exact spread-call TypeError
 * texts). `pre` is the engine array of leading fixed arguments; `what` the
 * spread expression's source spelling (the nullish text spells it).
 * Borrows everything; +1 out, or NULL with the exception bridged. */
ScrJsval *scr_jsval_call_spread(ScrJsval *f, ScrJsval *pre, ScrJsval *spread, const ScrStr *what);
/* `new X(...)` on an island callee (jsOp construct) — JS_CallConstructor.
 * Borrows everything; +1 out, or NULL with the exception bridged. */
ScrJsval *scr_jsval_construct(ScrJsval *f, int argc, ScrJsval **argv);

/* A scriptc closure entering the island as an engine function (the
 * package-callback pattern: `.action((a, b) => ...)`). `adapt` is the
 * compiler-emitted per-signature adapter — one uniform shape over the
 * closure ABI: borrowed argument cells in (the closure ABI consumes its
 * params, so the adapter retains them), the +1 result cell (or NULL for
 * void) out. The wrapper retains the closure; the engine finalizer
 * releases it (before the RC audit — teardown precedes it). Calls from
 * the engine pad missing arguments with undefined and drop surplus, like
 * any JS call; a scriptc exception thrown inside reverse-bridges to an
 * engine throw (strings stay strings — the two bridges round-trip). */
ScrJsval *scr_jsval_from_closure(ScrClosure *c, int arity,
                                  ScrJsval *(*adapt)(ScrClosure *, ScrJsval **));

/* True iff the cell holds the engine's undefined — the TYPED host-call
 * adapters ask before converting a `T | undefined` parameter (an absent
 * or undefined engine argument takes the undefined arm; anything else
 * converts through the exit machinery). */
bool scr_jsval_is_undefined(ScrJsval *v);

/* Optional chains on island values: the nullish test on the HANDLE
 * (`x?.y` on 'any' — undefined OR null short-circuits, JS-exact) and the
 * engine's own undefined/null as +1 cells (the unit path's result, and
 * the union lift's unit arms). All infallible. */
bool scr_jsval_is_nullish(ScrJsval *v);
ScrJsval *scr_jsval_undefined(void);
ScrJsval *scr_jsval_null(void);

/* Non-JSON marshals IN: a URL crosses as an engine URL instance built
 * from its href (the first call installs a minimal island URL class when
 * no global exists — construction re-parses through scr_url.c's WHATWG
 * parser; href/protocol/pathname readable, other components throw, see
 * SEMANTICS.md). Borrows; +1 cell out, or NULL with the exception
 * bridged. scr_jsval_from_bytes is its typed-array sibling — declared
 * with the bytes surface below. */
ScrJsval *scr_jsval_from_url(ScrUrl *u);

/* Payload tags for scr_jsval_from_promise — the fulfillment types an
 * async island callback may resolve with (the compiler fences the rest). */
enum {
  SCR_ISLP_VOID = 0,
  SCR_ISLP_F64 = 1,
  SCR_ISLP_BOOL = 2,
  SCR_ISLP_STR = 3,
  SCR_ISLP_JSVAL = 4,
  /* Promise<any[]> — the fulfillment is a native array of engine cells
   * (the jsval-element-array spelling): it re-enters the engine as a
   * fresh engine array whose ELEMENTS are the same engine values (the
   * loadPlugins shape: identity crosses, the spine is a copy). */
  SCR_ISLP_JSVAL_ARR = 5,
};

/* Wrap a scriptc promise as an ENGINE promise (async callbacks crossing
 * into the island: the package sees a real thenable). Takes ownership of
 * `p` (+1 moves in). A waiter fiber awaits it and settles the engine
 * capability when it settles — fulfillment marshals per `payload`
 * (SCR_ISLP_*), rejection reverse-bridges the reason (Errors cross as
 * real engine Errors). The await OBSERVES a rejection for the static
 * ledger, and the engine's rejection tracker takes over for the wrapper
 * promise — one report, one voice, whichever world drops the ball.
 * Wrappers still pending at teardown free their engine values then (the
 * island audit sees zero live allocations). NULL only if the engine
 * cannot mint a capability (exception bridged). */
ScrJsval *scr_jsval_from_promise(ScrPromise *p, int payload);

/* The REVERSE bridge: an ENGINE promise (a package call's jsval whose
 * declared type is Promise<T>) settles a fresh STATIC promise, so
 * `await pkgCall()` parks a fiber and `.catch/.finally` desugar over it.
 * Borrows `v`; the +1 result is pending until the engine promise settles
 * (subscription is Promise.resolve(v).then(onF, onR) through a pinned
 * prelude helper — thenables and plain values behave like `await`).
 * Fulfillment stores the retained value cell (SCR_ISLP_JSVAL) or nothing
 * (SCR_ISLP_VOID; the compiler passes no other tags); rejection converts
 * the reason exactly like a bridged exception (engine Errors become
 * ScrErrors picked by name) and rejects — re-thrown at the await,
 * ledger-tracked if never observed. The .then marks the engine promise
 * HANDLED for the island's rejection tracker, so exactly one world
 * reports a dropped rejection. Bridging the same engine promise twice
 * just makes two static observers of one settlement. NULL only on an
 * engine-level surprise minting the subscription (exception bridged). */
ScrPromise *scr_jsval_bridge_promise(ScrJsval *v, int payload);

/* Island-native literals: build an object from key/value pairs (keys are
 * marshaled strings) or an array from elements. Borrow argv; +1 out.
 * Cannot fail (allocation failure aborts, like every runtime OOM). */
ScrJsval *scr_jsval_obj_lit(int npairs, ScrJsval **kv);
/* Getter completion for an island literal: defines `key` on `obj` as an
 * engine getter invoking `fn`; answers the object retained (+1). */
ScrJsval *scr_jsval_define_getter(ScrJsval *obj, ScrJsval *key, ScrJsval *fn);
/* The engine TemplateStringsArray for an island tag call: n cooked then n
 * raw strings; the result array carries `.raw` (+1). */
ScrJsval *scr_jsval_tpl_strings(int n, ScrJsval **kv);
/* Spread completion for an island literal: engine CopyDataProperties of
 * `src` onto `obj`; answers the target (+1), NULL + pending on a getter
 * throw. */
ScrJsval *scr_jsval_obj_spread(ScrJsval *obj, ScrJsval *src);
ScrJsval *scr_jsval_arr_lit(int n, ScrJsval **elems);

/* Marshal out (island → static): validated, STRICT extraction — a
 * non-number refuses to exit as number (no coercion), throwing a
 * catchable path-less TypeError like the dynCheck walkers'. Composite
 * targets exit via scr_jsval_to_json + the existing json.parse +
 * dynCheck pipeline instead (to_json throws if the value is not
 * JSON-representable, e.g. contains a function). */
int scr_jsval_exit_f64(ScrJsval *v, double *out);
int scr_jsval_exit_bool(ScrJsval *v, bool *out);
ScrStr *scr_jsval_exit_str(ScrJsval *v);
/* Uint8Array exit (engine Buffers pass — they ARE Uint8Arrays): a fresh
 * u8 COPY (+1), the boundary's aliasing stance; NULL = thrown. */
ScrBytes *scr_jsval_exit_bytes(ScrJsval *v);
/* The same copy for any engine typed array or ArrayBuffer (scr_dyn_isl_exit_bin). */
ScrBytes *scr_jsval_exit_bin(ScrJsval *v);
/* `any[]`-declared slot exit (the jsval-element-array spelling):
 * Array.isArray-gated, elements BY REFERENCE into a native array of
 * engine cells (identity crosses, the spine is a snapshot copy). +1;
 * NULL = thrown. */
ScrArr *scr_jsval_exit_jsval_arr(ScrJsval *v);
ScrStr *scr_jsval_to_json(ScrJsval *v);

/* The import boundary (libCall island.import): loads an embedded module —
 * the package's runtime entry — through the island's module system and
 * takes one export as an owned (+1) jsval. `name` is an export name,
 * "default", or "*" (the namespace object; for CommonJS entries, an
 * interop object over module.exports). The engine's module registry (and
 * the require shim's cache) make repeated imports lookups, not
 * re-evaluations. `specifier` is the specifier as WRITTEN at the import
 * site: an ESM entry that does not provide a requested named export
 * throws Node's link-time SyntaxError naming it ("The requested module
 * 'x' does not provide an export named 'y'"). Borrows all args. NULL =
 * bridged exception (a package's top-level code can throw). */
ScrJsval *scr_jsval_import(const ScrStr *key, const ScrStr *name, const ScrStr *specifier);

/* Dynamic import() (libCall island.importDyn): loads a module — an
 * embedded module's key or a builtin shim's "node:x" key — through the
 * island's module system and answers an owned (+1) jsval holding an
 * ENGINE PROMISE of the namespace object. ALWAYS a promise: load and
 * evaluation failures REJECT it (Node's dynamic-import shape). Borrows
 * the key. NULL only on an engine-level surprise minting the rejected
 * promise. */
ScrJsval *scr_jsval_import_dyn(const ScrStr *key);

/* The deferred boundary failure (libCall island.castFail): throws a
 * catchable TypeError naming the target type — a checked cast of an
 * island value to a type with no validated exit fails at RUNTIME, at the
 * cast, instead of refusing the build. Borrows both args; the exception
 * is pending on return. */
void scr_jsval_cast_fail(ScrJsval *v, const ScrStr *target);
#endif /* SCR_DYNAMIC || SCR_ENGINE */

/* ── numbers ────────────────────────────────────────────────────────────
 * JS-exact Number-to-string (ECMA-262 §6.1.6.1.20 Number::toString, radix
 * 10): shortest digit string that round-trips, ECMA placement rules.
 * Writes NUL-terminated result into buf (>= 32 bytes), returns length.
 */
/* ── NaN-marked undefined inside a number slot (user decision, "NaN marcado",
 * 2026-10-28) ───────────────────────────────────────────────────────────────
 * A raw double slot has no undefined state. Two quiet-NaN bit patterns stand
 * for it:
 *   SCR_NUM_UNDEF_BITS  the value undefined in a number-typed slot;
 *   SCR_NUM_HOLE_BITS   an absent element (a hole) in a number array's storage.
 * Holes are never a value: a read of a hole yields SCR_NUM_UNDEF_BITS.
 * Both payloads (…DE01, …DE02) lie outside every NaN the box produces:
 *   - hardware and libm default NaNs carry payload 0 (0x7FF8… or 0xFFF8…);
 *   - arithmetic and libm PROPAGATE an operand's payload (MEASURED, lab/nan/
 *     prop.c: m+1, m*2, 1-m, sqrt(m), m+m, fmod(1,m) all keep the marker bits),
 *     so every number-producing operation on a possibly-marked operand must
 *     pass its result through scr_num_canon;
 *   - bytes reinterpreted as a double (Buffer/Float64Array/DataView/BigInt
 *     reads) canonicalise, so a forged payload never becomes a marker. Float32
 *     and Float16 widening cannot produce these payloads (their low 29 / 42
 *     mantissa bits are zero).
 * Predicates compare BITS, never doubles (NaN != NaN). */
#define SCR_NUM_UNDEF_BITS 0x7FFC00000000DE01ULL
#define SCR_NUM_HOLE_BITS 0x7FFC00000000DE02ULL
#define SCR_NUM_NAN_BITS 0x7FF8000000000000ULL
static inline uint64_t scr_num_bits(double x) {
  uint64_t b;
  memcpy(&b, &x, sizeof b);
  return b;
}
static inline double scr_num_from_bits(uint64_t b) {
  double d;
  memcpy(&d, &b, sizeof d);
  return d;
}
/* A HOLE read as a value is undefined too: both markers answer here. */
static inline bool scr_num_is_undef(double x) { uint64_t b = scr_num_bits(x); return b == SCR_NUM_UNDEF_BITS || b == SCR_NUM_HOLE_BITS; }
static inline bool scr_num_is_hole(double x) { return scr_num_bits(x) == SCR_NUM_HOLE_BITS; }
static inline bool scr_num_is_marker(double x) {
  uint64_t b = scr_num_bits(x);
  return b == SCR_NUM_UNDEF_BITS || b == SCR_NUM_HOLE_BITS;
}
/* Number strict equality: NaN is unequal to itself, but the marker equals the
 * marker (undefined === undefined). */
static inline bool scr_num_same(double a, double b) {
  return a == b || (scr_num_is_marker(a) && scr_num_is_marker(b));
}
/* Every NaN becomes the canonical NaN; every other value is returned as is. */
static inline double scr_num_canon(double x) {
  return x != x ? scr_num_from_bits(SCR_NUM_NAN_BITS) : x;
}
/* The marker as a value: what `undefined` is in a number-typed slot. */
static inline double scr_num_undef(void) { return scr_num_from_bits(SCR_NUM_UNDEF_BITS); }
/* The absent element of a number[] (growth, `new Array(n)` and a write past the end fill with it). */
static inline double scr_num_hole(void) { return scr_num_from_bits(SCR_NUM_HOLE_BITS); }

/* ARRAY HOLES in a typed ScrArr (sq5). A hole is an IN-BAND marker, so it
 * survives every copy and every escape (module.exports, fields, returns):
 *   SCR_ELEM_F64                          the HOLE NaN payload (scr_num_hole)
 *   SCR_ELEM_STR/ARR/BYTES/REF            NULL
 *   SCR_ELEM_BOOL                         none (a bool slot has no spare value;
 *                                         a hole-making write on bool[] still traps)
 * `a[i]`-style reads that are not hole-aware keep their old behaviour (a ref
 * slot traps "absent"); the consumers that must tell a hole from undefined
 * (in, keys, forEach/map/filter/reduce, join, JSON, inspect) ask here. */
_Noreturn void scr_arr_trap_tombstone(const ScrArr *a, size_t i);
static inline bool scr_arr_slot_is_hole(const ScrArr *a, size_t i) {
  uint64_t s = a->data[i];
  if (a->elem == SCR_ELEM_F64) return s == SCR_NUM_HOLE_BITS;
  if (a->elem == SCR_ELEM_BOOL) return false;
  if (s == 0 && (a->flags & SCR_ARR_TOMB)) scr_arr_trap_tombstone(a, i); /* a cleared slot is null, not a hole */
  return s == 0;
}
/* The tombstone write: the slot becomes NULL and the array is marked (see ScrArr::tomb). */
void scr_arr_tombstone(ScrArr *a, double i);
/* `a[i]` names an element (integer index in range, not a hole), f64 elements. */
static inline bool scr_arr_has_index_f64(const ScrArr *a, double i) {
  bool ok = false;
  if (i >= 0.0 && i < 9007199254740992.0) {
    int64_t n = (int64_t)i;
    ok = (double)n == i && (uint64_t)n < (uint64_t)a->len && a->data[n] != SCR_NUM_HOLE_BITS;
  }
#if defined(__GNUC__) || defined(__clang__)
  return __builtin_expect(ok, 1);
#else
  return ok;
#endif
}
/* Any hole in the array (a scan): the typed walkers hand such an array to the
 * dyn tree, whose inspect/JSON/keys know holes. */
bool scr_arr_has_holes(const ScrArr *a);
bool scr_arr_hole_at(const ScrArr *a, double i);
void scr_arr_clear_index(ScrArr *a, double i);
/* The LLVM-inlined hasIndex met a NULL ref slot: refuses when the array was tombstoned. */
void scr_arr_miss_check(const ScrArr *a, int64_t n);
double scr_arr_push_all(ScrArr *dst, ScrArr *src);
double scr_arr_compact_holes(ScrArr *a);
/* A number VALUE read out of a slot: a HOLE reads as the undefined marker, so a hole never
 * escapes as a value into another slot (a stored HOLE would BE a hole there). */
static inline double scr_num_unhole(double x) {
  return scr_num_bits(x) == SCR_NUM_HOLE_BITS ? scr_num_from_bits(SCR_NUM_UNDEF_BITS) : x;
}
/* The loop-counter slot test behind forEach/map/filter/some/every/reduce/for-in: `i` is a
 * non-negative INTEGER the loop owns (no integrality or range-of-double test), the slot must
 * exist now (a callback may have shrunk the array) and must not be a hole. */
static inline bool scr_arr_has_slot_f64(const ScrArr *a, double i) {
  size_t n = (size_t)(int64_t)i; /* one cvttsd2si: the counter is a small non-negative integer */
  return n < a->len && a->data[n] != SCR_NUM_HOLE_BITS;
}
static inline bool scr_arr_has_slot_ref(const ScrArr *a, double i) {
  size_t n = (size_t)(int64_t)i; /* one cvttsd2si: the counter is a small non-negative integer */
  if (n >= a->len) return false;
  if (a->data[n] != 0) return true;
  if (a->flags & SCR_ARR_TOMB) scr_arr_trap_tombstone(a, n);
  return false;
}
static inline bool scr_arr_has_slot_bool(const ScrArr *a, double i) { return (size_t)(int64_t)i < a->len; }
/* The ref-element copy read where the element type has a value for undefined
 * (strings: the absent string; dyn/union: their undefined): a hole copies as
 * that value. `undef` is immortal and is returned without a retain. */
void *scr_arr_copy_ref_or(ScrArr *a, double i, void *undef);
/* The checked read for elements that can BE undefined (dyn, undefined-armed
 * unions): a hole reads as `undef` (immortal, no retain) instead of trapping. */
void *scr_arr_get_ref_or(ScrArr *a, double i, void *undef);

size_t scr_f64_to_str(double x, char *buf);

/* Number.prototype.toString(radix) for any radix (ECMA-262 §21.1.3.6):
 * radix 10 delegates to scr_f64_to_str; 2..36 use the integer/fraction
 * digit generation (V8's DoubleToRadixCString); outside 2..36 raises the
 * JS RangeError. Returns a +1 string. */
ScrStr *scr_num_to_str_radix(double x, double radix);

/* The Ryū digit core (scr_number.c), shared with the Intl en-US number
 * formatter: the shortest round-tripping digits of a POSITIVE finite
 * double — value = 0.digits × 10^n, no trailing zeros, NUL-terminated.
 * Returns k, the digit count (≤ 17). */
int scr_f64_digits(double x, char digits[18], int *n_out);

/* ToString for template literals / string coercion. Returns +1. */
ScrStr *scr_f64_to_scrstr(double x);
ScrStr *scr_bool_to_scrstr(bool b); /* interned "true"/"false" */

/* ── String surface (scr_lib.c) ───────────────────────────────────────
 * fromCharCode: ONE packed f64[] of UTF-16 code units — ToUint16 each,
 * adjacent surrogate pairs combine, lone surrogates become U+FFFD
 * (divergence 1's policy). lastIndexOf: last occurrence as a UTF-16
 * index (-1 absent; empty needle finds the length). Borrowed args; the
 * string result is +1; neither throws. */
ScrStr *scr_str_from_char_code(ScrArr *codes);
/* The spread-typed-array form (String.fromCharCode(...bytes) — the
 * magic-number ASCII probe); same semantics per element. */
ScrStr *scr_str_from_char_code_bytes(ScrBytes *codes);
/* crypto.timingSafeEqual(a, b) (scr_bytes_io.c): constant-time equality
 * over BYTE length (widths folded, so a Uint32Array and a Uint8Array of
 * the same byte count compare). A length MISMATCH throws Node's
 * ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH RangeError — it is not answered
 * `false`, which would reintroduce the data-dependent branch the whole
 * member exists to avoid. The compare never short-circuits. */
bool scr_crypto_timing_safe_equal(const ScrBytes *a, const ScrBytes *b);
double scr_str_last_index_of(ScrStr *s, ScrStr *needle);
/* s.replace(pat, rep) / s.replaceAll(pat, rep) over a STRING pattern and a
 * STRING replacement (scr_lib.c): GetSubstitution without captures ($$, $&,
 * $`, $'), the empty pattern matching at every code point boundary for
 * replaceAll. Borrows; +1; never throws. */
ScrStr *scr_str_replace_str(ScrStr *s, ScrStr *pat, ScrStr *rep, bool all);

/* ── Number statics (scr_lib.c) ───────────────────────────────────────
 * JS-exact by construction: Number.isFinite/isNaN/isInteger/isSafeInteger
 * never coerce, and the compiler only routes f64-typed arguments here.
 * None throws. */
bool scr_num_is_finite(double x);
bool scr_num_is_nan(double x);
bool scr_num_is_integer(double x);
bool scr_num_is_safe_integer(double x);
/* Number.prototype formatters: toExponential() is the fraction-digits-free
 * shortest correctly-rounded mantissa; toFixed0 is the non-throwing omitted
 * argument form. toFixed implements an explicit 0..100 fractionDigits with
 * exact binary-value rounding and THROWS V8's catchable RangeError outside
 * that range. All successful results are +1. */
ScrStr *scr_num_to_exponential(double x);
ScrStr *scr_num_to_fixed0(double x);
ScrStr *scr_num_to_fixed(double x, double fraction_digits);
/* toExponential(fractionDigits) / toPrecision(precision) with an explicit
 * argument: exact binary-value digits, ties toward the larger n, V8's
 * catchable RangeError outside 0..100 / 1..100. +1 results. */
ScrStr *scr_num_to_exponential_digits(double x, double fraction_digits);
ScrStr *scr_num_to_precision(double x, double precision);

/* Object.is over two numbers — the spec's SameValue on doubles: NaN
 * equals NaN, +0 differs from -0, everything else is ==. Never throws. */
bool scr_num_same_value(double a, double b);

/* Intl.NumberFormat("en-US").format(x) / x.toLocaleString("en-US") with
 * default options: decimal notation, 0–3 fraction digits rounded half-up
 * on the shortest round-tripping decimal (ICU's rounding input — NOT
 * toFixed's exact-value rounding), "," grouping every three integer
 * digits, "∞"/"NaN" texts, "-0" for negative inputs rounding to zero.
 * en-US is the one embedded locale. Result +1; never throws. */
ScrStr *scr_intl_num_format_en_us(double x);
/* Number formatting over the ICU 78.2 locale data (scr_nf.c): Number.prototype.toLocaleString and
 * Intl.NumberFormat(...).format. `kv` is a string[] of alternating option name and tagged value ('s' string,
 * 'n' number, 'b' boolean, 'u' undefined). +1, or NULL with a RangeError / TypeError pending. */
ScrStr *scr_nf_format_num(double x, ScrStr *locales, ScrArr *kv);
ScrStr *scr_nf_format_big(ScrStr *digits, ScrStr *locales, ScrArr *kv);
/* The checked-dynamic toLocaleString reaches the number formatter through these: scr_nf.c sets them when it is
 * linked (the compiler links it for every program whose dynamic dispatch can name toLocaleString). */
extern ScrStr *(*scr_nf_hook_dyn)(const ScrDyn *v, const ScrDyn *locales, const ScrDyn *opts);
/* The same with the options as a checked-dynamic value (an any / unknown typed bag): +1, or NULL with an exception. */
ScrStr *scr_nf_format_num_dyn(double x, ScrStr *locales, const ScrDyn *opts);
ScrStr *scr_nf_format_big_dyn(ScrStr *digits, ScrStr *locales, const ScrDyn *opts);

/* The environment's default locale as a BCP-47 tag — the value behind
 * Intl.DateTimeFormat().resolvedOptions().locale. A fact about the
 * MACHINE (the process.platform stance): win32 reads
 * GetUserDefaultLocaleName, POSIX reads LC_ALL / LC_MESSAGES / LANG in
 * ICU's own order, and the C/POSIX locale answers "en-US" like V8's
 * Intl::DefaultLocale. This is a locale NAME, not locale DATA — no ICU
 * tables come with it. Interned (ICU resolves its default once per
 * process too); +1 per read; never throws. scr_lib.c documents the two
 * declared gaps in the POSIX arm. */
ScrStr *scr_intl_default_locale(void);

/* ── Date, the composed slice (scr_lib.c) ─────────────────────────────
 * Date values HAVE a representation -- ScrDate { size_t rc; double ms },
 * declared below and constructed by scr_date_new (scr_date.c). What is
 * declared HERE is the composed slice only: Date.now(), toISOString over
 * a millisecond time value, the date-string parse, Date.UTC, and the
 * local-time getHours. The value constructors and the seven UTC field
 * reads are declared further down with the rest of the value surface. */
double scr_date_now(void); /* integer ms since epoch, like Node */
/* Node's exact ISO 8601 UTC format (expanded ±YYYYYY years outside
 * 0–9999). THROWS Node's "Invalid time value" RangeError on NaN or
 * |ms| > 8.64e15 and returns NULL; +1 otherwise. */
ScrStr *scr_date_to_iso(double ms);
/* new Date(dateString).getTime() and Date.parse(dateString): V8's date-string
 * parser (scr_lib.c), the time value V8 gives the string, NaN where V8 says NaN. */
double scr_date_parse_get_time(ScrStr *s);
/* Date.UTC over already-number arguments (frontend completes the spec's
 * defaults): MakeDay/MakeTime/TimeClip exactly — 0–99 maps to 1900+year,
 * month/date rollover, NaN for non-finite parts, out-of-range results,
 * and years past V8's ±1e6 MakeDay bound. Never throws. */
double scr_date_utc(double y, double mo, double d,
                    double h, double mi, double s, double ms);
/* new Date(ms).getHours(): HourFromTime(LocalTime(t)) — the LOCAL-time
 * hour 0..23, read through the HOST's own zone database (so DST and
 * historical offsets are the platform's answer, exactly as Node takes
 * ICU's). NaN for NaN / |ms| > 8.64e15, and for an instant the host's
 * time_t cannot express (scr_lib.c names that divergence). Never
 * throws. */
double scr_date_get_hours(double ms);

/* ── bitwise operators (scr_lib.c) ────────────────────────────────────
 * JS-exact ToInt32/ToUint32 semantics: NaN/±Infinity → 0, truncation
 * toward zero, modular wrap into 32 bits; the operation runs in 32-bit
 * space (shift counts mask to 5 bits, `>>` is an arithmetic shift spelled
 * portably — no C UB/implementation-defined shifts) and the result
 * returns to f64: `>>>` as Uint32, everything else as Int32. */
double scr_bit_and(double a, double b);
double scr_bit_or(double a, double b);
double scr_bit_xor(double a, double b);
double scr_bit_shl(double a, double b);
double scr_bit_shr(double a, double b);
double scr_bit_ushr(double a, double b);
double scr_bit_not(double a);

/* The same seven, INLINE, and the measurement that put them here. The C
 * backend emits a CALL for every `&`, and callgrind priced that call at
 * exactly 30 instructions per AND on x86_64-linux-gnu -- 33.89% of the
 * record-field bench scenario, 29.40% of closure-call-hoisted, 24.99% of
 * numeric-add. The disassembly says where the 30 go, and only ONE of them
 * is the AND:
 *
 *   12  the stack frame: push rbp/r15/r14/rbx, sub rsp, and the five pops
 *       plus ret -- the price of being out of line, nothing else
 *    9  the two ToUint32 range checks (andpd abs-mask, ucomisd, jbe, x2)
 *    4  two cvttsd2si, and two jmp over the cold path
 *    2  two movabs of the SLOW path's isfinite bit-masks, hoisted by the
 *       register allocator into the hot path where they are never read
 *    2  xorps + cvtsi2sd, the Int32 result back to double
 *    1  and %ebx,%eax
 *
 * 16 of the 30 exist only because the operation is a function call. These
 * inline twins delete that half and let the C compiler see through the
 * rest: `x & 7` folds the literal operand's ToUint32 away entirely, and a
 * loop-invariant mask hoists.
 *
 * WHY TWINS AND NOT `static inline double scr_bit_and(...)`. The LLVM
 * backend emits calls to the SYMBOL scr_bit_and (llvm/emitter.ts), so the
 * seven out-of-line definitions must keep both their names and their
 * external linkage. C99 `inline` cannot bridge the two either: an inline
 * definition with external linkage may not reference an identifier with
 * internal linkage (C11 6.7.4p3), which rules out sharing the static
 * ToUint32 core. So: one implementation, here, inline; scr_lib.c's seven
 * externs are one-line delegations to it, and the LLVM lane is untouched.
 */

/* ToUint32's COLD case: NaN, both infinities, and any |d| >= 2^32. Out of
 * line so the inline fast path below stays a compare and a convert. */
uint32_t scr_to_uint32_slow(double d);

/* SCR_FAST_UINT32=0 restores the general form for every value, which is how
 * the A/B that priced the fast path was run without editing a file between
 * builds. It is NOT a semantic switch: both arms answer the same u32. */
#ifndef SCR_FAST_UINT32
#define SCR_FAST_UINT32 1
#endif

/* For any d with |d| < 2^32 the whole of ToUint32 is ONE truncating
 * conversion: trunc(d) == (int64_t)d exactly, fmod(t, 2^32) is the identity
 * in this range, and the negative wrap IS conversion to an unsigned type.
 * NaN and both infinities fail both comparisons and fall to the cold path,
 * which still answers 0. The two boundary values +-2^32 are deliberately
 * EXCLUDED (the comparisons are strict) so the wrap is never at the edge of
 * the int64 conversion. */
static inline uint32_t scr_to_uint32_inl(double d) {
#if SCR_FAST_UINT32
  if (d > -4294967296.0 && d < 4294967296.0) return (uint32_t)(int64_t)d;
#endif
  return scr_to_uint32_slow(d);
}

/* The 32 bits as a SIGNED (Int32) JS number. */
static inline double scr_bits_as_int32_inl(uint32_t u) {
  return u >= UINT32_C(0x80000000)
             ? (double)(int32_t)(u - UINT32_C(0x80000000)) + (double)INT32_MIN
             : (double)u;
}

static inline double scr_bit_and_inl(double a, double b) {
  return scr_bits_as_int32_inl(scr_to_uint32_inl(a) & scr_to_uint32_inl(b));
}

static inline double scr_bit_or_inl(double a, double b) {
  return scr_bits_as_int32_inl(scr_to_uint32_inl(a) | scr_to_uint32_inl(b));
}

static inline double scr_bit_xor_inl(double a, double b) {
  return scr_bits_as_int32_inl(scr_to_uint32_inl(a) ^ scr_to_uint32_inl(b));
}

static inline double scr_bit_shl_inl(double a, double b) {
  return scr_bits_as_int32_inl(scr_to_uint32_inl(a)
                               << (scr_to_uint32_inl(b) & 31u));
}

static inline double scr_bit_shr_inl(double a, double b) {
  uint32_t u = scr_to_uint32_inl(a);
  uint32_t s = scr_to_uint32_inl(b) & 31u;
  uint32_t r = u >> s;
  if ((u & UINT32_C(0x80000000)) != 0 && s != 0) {
    r |= ~(UINT32_C(0xffffffff) >> s); /* arithmetic shift: sign-fill */
  }
  return scr_bits_as_int32_inl(r);
}

static inline double scr_bit_ushr_inl(double a, double b) {
  /* The one Uint32-typed result: (-1 >>> 0) === 4294967295. */
  return (double)(scr_to_uint32_inl(a) >> (scr_to_uint32_inl(b) & 31u));
}

static inline double scr_bit_not_inl(double a) {
  return scr_bits_as_int32_inl(~scr_to_uint32_inl(a));
}

/* ── typed arrays / Buffer (scr_bytes.c) ──────────────────────────────
 * ONE runtime representation for Uint8Array/Uint32Array/Float32Array,
 * Node's Buffer (a Uint8Array subclass), and DataView: a refcounted,
 * MUTABLE, fixed-length element buffer. An ScrBytes either OWNS its
 * storage (backing == NULL, byteOffset 0) or is a VIEW: its `data` points
 * INTO an owner's storage and its `backing` retains that owner (chain
 * depth is always exactly 1 — views over views resolve to the owner at
 * construction), so reads/writes through the view alias the source
 * JS-exactly. Views come from DataView (scr_dataview_new) and from
 * subarray()/Buffer-slice() (scr_bytes_subarray — Buffer's slice is
 * subarray's deprecated alias in Node); only the plain typed arrays'
 * slice() copies (scr_bytes_slice, matching JS).
 * Elements are scalars only and the backing edge is acyclic by
 * construction (owners point at nothing): never part of a cycle, no
 * trace. Element reads widen to double; writes coerce JS-exactly (ToUint8
 * / ToUint32 modular truncation, double→float rounding for f32).
 * Out-of-bounds ELEMENT access traps like arrays (JS returns undefined /
 * ignores the write — documented divergence); the Node-shaped operations
 * (construction lengths, set(), the read/write numeric families, the
 * DataView constructor and getters) THROW catchable RangeErrors exactly
 * where Node throws. */

typedef enum ScrBytesElem {
  SCR_BYTES_U8,  /* Uint8Array / Buffer */
  SCR_BYTES_U32, /* Uint32Array */
  SCR_BYTES_F32, /* Float32Array */
  SCR_BYTES_I32, /* Int32Array (reads sign-extend; writes ToInt32-wrap) */
  SCR_BYTES_F64, /* Float64Array (element IS the double — no coercion) */
  SCR_BYTES_I8,  /* Int8Array (reads sign-extend; writes ToInt8-wrap) */
  /* ArrayBuffer: the OPAQUE flavor. Same ScrBytes representation, so a
   * Uint8Array over it is the ordinary backing alias (chain depth 1) and
   * `.buffer` hands back the owner. `len` counts BYTES here, because the
   * element size is 1 and there are no elements to count -- an ArrayBuffer
   * has no index signature, so nothing reads through it. It exists as a
   * separate tag so `instanceof Uint8Array` can tell the two apart. */
  SCR_BYTES_BUF,
  /* The 16-bit pair, APPENDED after BUF on purpose: the emitter's
   * BYTES_ELEM_NUM table spells these tags as ordinals in the LLVM lane,
   * so inserting them beside their 8- and 32-bit neighbours would
   * renumber SCR_BYTES_BUF and every already-emitted `i32 6`. Reads
   * sign-extend (i16) or zero-extend (u16); writes take ToUint32's 2^32
   * residue narrowed to 16 bits, which is ToInt16/ToUint16 exactly. */
  SCR_BYTES_I16, /* Int16Array (PCM audio's element) */
  SCR_BYTES_U16, /* Uint16Array */
  /* Uint8ClampedArray, APPENDED after U16 (the same reason the 16-bit pair
   * is). Storage is one byte, like U8; the difference is the WRITE: ToUint8Clamp
   * (NaN and <= 0 to 0, >= 255 to 255, otherwise round half to even). The
   * inline fast paths test SCR_BYTES_U8 exactly, so this kind always takes
   * the function store, where the clamp lives. */
  SCR_BYTES_U8C,
  /* Float16Array, APPENDED after U8C. Storage is IEEE binary16 (2 bytes);
   * reads widen to the exact double, writes round to nearest, ties to even,
   * overflowing to infinity past 65504 (ECMA-262 Number::toFloat16). The
   * inline fast paths test U8 and F64 exactly, so this kind takes the
   * function accessors. */
  SCR_BYTES_F16,
  /* BigInt64Array and BigUint64Array, APPENDED after F16. Storage is eight
   * bytes, two's complement. Their elements are bigints, not doubles: reads
   * go through scr_bytes_get_big and writes through scr_bytes_set_big, both
   * defined in the gated bigint unit (scr_bigint.c). The double accessors
   * trap on these kinds: a double-typed access to a bigint view is a
   * lowering bug, never a value to return. */
  SCR_BYTES_I64,
  SCR_BYTES_U64,
} ScrBytesElem;

/* Buffer-ness, carried by the VALUE.
 *
 * SCR_BYTES_U8 serves Uint8Array AND Buffer -- ONE representation, which
 * is what makes every Buffer assignable to every Uint8Array slot for
 * free. The price is that `x.constructor` (the one question that
 * SEPARATES the two, where `instanceof Uint8Array` merely joins them) has
 * no static answer: the slot says Uint8Array while the value in it is a
 * Buffer. So the producer stamps the answer here and the read asks the
 * value.
 *
 * UNKNOWN is the default for u8, and it is the safety property, not an
 * oversight: a producer nobody has classified makes the READ refuse,
 * loudly, instead of guessing. A missed producer is then a fence at a
 * named site, never a silent wrong answer -- which matters because this
 * flag decides branches inside the funnel every crypto result and every
 * inbound frame passes through. Every other elem names exactly one
 * constructor, so those are PLAIN at construction. */
typedef enum ScrBytesFlavor {
  SCR_BF_UNKNOWN = 0,
  SCR_BF_PLAIN = 1,  /* the elem's own typed array (Uint8Array, Uint32Array, ...) */
  SCR_BF_BUFFER = 2, /* node:buffer's Buffer */
  /* DataView -- the THIRD u8 spelling, and the one that made this flag
   * more than a Buffer bit. types.ts maps DataView to bytes<u8> so a
   * view can alias its owner's storage for free, and that erases the one
   * thing `x instanceof Uint8Array` still had to answer: a DataView is
   * NOT a Uint8Array and Node says false. With no flavor of its own a
   * DataView was indistinguishable from a plain u8 and the test answered
   * TRUE -- no diagnostic, no fence, exit 0. Measured, not assumed
   * (estado-viewtype.md). Stamped by the ONE producer that knows,
   * lowerDataViewNew; read by scr_bytes_is_dataview. */
  SCR_BF_DATAVIEW = 3,
} ScrBytesFlavor;

/* OWN named properties of one bytes value (mysql2's MockBuffer writes a
 * noop over every Buffer.prototype method key of ONE buffer). Created on the
 * first non-index string write; NULL for every other value, so a buffer that
 * never takes one pays a single NULL test. Entries keep insertion order, which
 * is the order Object.keys and for-in report them in. Values are retained. */
typedef struct ScrBytesOwnEnt {
  char *key;
  size_t klen;
  ScrDyn *val;
} ScrBytesOwnEnt;

typedef struct ScrBytesOwn {
  size_t n;
  size_t cap;
  ScrBytesOwnEnt *ents;
  /* the symbol-keyed own properties (scr_symbol.c keeps them in ext.syms; only that member is used here) */
  ScrDynObjExt ext;
  /* the link this table displaced from ScrBytes.aux */
  struct ScrBytes *link;
} ScrBytesOwn;

typedef struct ScrBytes {
  size_t rc;
  size_t len; /* ELEMENT count, fixed at construction */
  ScrBytesElem elem;
  /* ScrBytesFlavor, widened to a byte: it lands in the padding `elem`
   * already carried before the pointer, so it costs no byte
   * of the header. */
  uint8_t flavor;
  /* Set once this value has ever been used as a WeakMap key, and never
   * cleared. It rides in the SAME padding `flavor` documented above. Its
   * only reader is scr_bytes_release, which uses it
   * to skip the weak-registry walk for the overwhelming majority of byte
   * values that are not keys — see the head of scr_weak.c for why the
   * eviction it guards has to happen in the free path and not later. */
  uint8_t weakkey;
  /* SCR_BYTES_IS_VIEW | SCR_BYTES_HAS_OWN: what `aux` holds. Also in the padding before `data`. */
  uint8_t links;
  uint8_t *data; /* len * elem_size bytes; owned unless the value is a view */
  /* ONE word for three rare-or-exclusive members, read ONLY through the accessors below (sizeof(ScrBytes) is 40: a 32-byte payload
   * lands in an 80-byte chunk). Without SCR_BYTES_HAS_OWN it is the LINK; with it, the ScrBytesOwn table, which then holds the link.
   * The link of a VIEW (DataView, subarray, Buffer slice, ArrayBuffer window) is the retained OWNER it aliases (chain depth is always
   * exactly 1: views over views resolve to the owner at construction) and its `data` points into that owner's storage -- released,
   * never freed. The link of an OWNER is a WEAK back-pointer to the ArrayBuffer window handed out by scr_bytes_array_buffer, so
   * `x.buffer === x.buffer`; never retained (the window retains the owner), cleared by the window when it dies. */
  void *aux;
} ScrBytes;
_Static_assert(sizeof(void *) != 8 || sizeof(ScrBytes) == 40, "ScrBytes: 40 bytes, one malloc class below the 56 it was");

#define SCR_BYTES_IS_VIEW 1u
#define SCR_BYTES_HAS_OWN 2u

static inline ScrBytes *scr_bytes_link(const ScrBytes *b) {
  return (b->links & SCR_BYTES_HAS_OWN) ? ((const ScrBytesOwn *)b->aux)->link : (ScrBytes *)b->aux;
}
static inline void scr_bytes_set_link(ScrBytes *b, ScrBytes *v) {
  if (b->links & SCR_BYTES_HAS_OWN) ((ScrBytesOwn *)b->aux)->link = v;
  else b->aux = v;
}
/* The owner a view aliases; NULL for an owner. */
static inline ScrBytes *scr_bytes_backing(const ScrBytes *b) { return (b->links & SCR_BYTES_IS_VIEW) ? scr_bytes_link(b) : NULL; }
/* The ArrayBuffer window cached on an owner; NULL for a view. */
static inline ScrBytes *scr_bytes_abuf(const ScrBytes *b) { return (b->links & SCR_BYTES_IS_VIEW) ? NULL : scr_bytes_link(b); }
static inline ScrBytesOwn *scr_bytes_own_of(const ScrBytes *b) { return (b->links & SCR_BYTES_HAS_OWN) ? (ScrBytesOwn *)b->aux : NULL; }
/* The emitted call-site split (both backends): no own property, and `flavor` 0 (any typed array), SCR_BF_PLAIN or SCR_BF_BUFFER. Borrows. */
bool scr_bytes_takes_native(const ScrBytes *b, double flavor);
/* The own-property table of `b`, made on first use (it takes the link over). */
ScrBytesOwn *scr_bytes_own_ensure(ScrBytes *b);
/* Makes `v` (fresh, not yet linked) a view of `owner`, whose reference the caller passes in. */
static inline void scr_bytes_set_backing(ScrBytes *v, ScrBytes *owner) {
  v->links |= SCR_BYTES_IS_VIEW;
  scr_bytes_set_link(v, owner);
}

size_t scr_bytes_elem_size(ScrBytesElem elem); /* 1, 2, 4, 8 */
/* The bounds-checked element index (the one every accessor uses). Traps as
 * the element accessors do. */
size_t scr_bytes_index_checked(const ScrBytes *b, double i);
/* BigInt64Array / BigUint64Array element accessors (scr_bigint.c, gated).
 * scr_bytes_get_big returns a fresh +1 bigint; scr_bytes_set_big reads the
 * value's low 64 bits, which is ToBigInt64 / ToBigUint64 exactly. */
ScrBigInt *scr_bytes_get_big(const ScrBytes *b, double i);
void scr_bytes_set_big(ScrBytes *b, double i, const ScrBigInt *v);
/* The bigint view methods, gated with the same unit: fill (value, range),
 * indexOf/includes by value (forwards from `from`), and the in-place sort. */
ScrBytes *scr_bytes_fill_big(ScrBytes *b, const ScrBigInt *v, double nargs, double from, double to);
double scr_bytes_index_of_big(const ScrBytes *b, const ScrBigInt *v, double from);
ScrBytes *scr_bytes_sort_big(ScrBytes *b);
double scr_bytes_last_index_of_big(const ScrBytes *b, const ScrBigInt *v, double from);
ScrArr *scr_bytes_big_array(const ScrBytes *b); /* the view as a bigint[] (rest destructuring), +1 */
/* Keyed access to a dynamic typed array's elements (scr_json.c). A bigint
 * view's elements are bigint boxes: its store converts with ToBigInt (the
 * gated unit installs both hooks in scr_big_dyn_install). */
extern void (*scr_dyn_bytes_big_store_fn)(ScrBytes *b, size_t idx, const ScrDyn *v);
extern ScrDyn *(*scr_dyn_bytes_big_load_fn)(const ScrBytes *b, size_t idx);
bool scr_dyn_bytes_is_big(const ScrBytes *b);
/* A SCR_DYN_BYTES box whose payload has this element (scr_json.c). */
bool scr_dyn_bytes_is(const ScrDyn *d, ScrBytesElem elem);
ScrDyn *scr_dyn_bytes_elem(const ScrBytes *b, size_t idx); /* a dyn element read of any view, +1 */
/* A bigint[] source of a bigint view (new BigInt64Array([...]), set([...])). */
ScrBytes *scr_bytes_from_bigs(ScrBytesElem elem, ScrArr *arr);

/* Own named properties of a bytes value. get: BORROWED value or NULL. set:
 * retains v (the caller keeps its reference). delete: true when an entry was
 * removed. free: releases every value; called by scr_bytes_release. */
/* The own named-property ops of a bytes value (scr_bytes_own.c, a gated unit). NULL until the program's install call
 * (scr_bytes_own_install) runs; a value only gets an own table through set, which the install call precedes. */
typedef struct ScrBytesOwnOps {
  ScrDyn *(*get)(const ScrBytes *b, const char *k, size_t kl); /* BORROWED value or NULL */
  void (*set)(ScrBytes *b, const char *k, size_t kl, ScrDyn *v); /* retains v; ignores canonical numeric names */
  bool (*del)(ScrBytes *b, const char *k, size_t kl);
  void (*free)(ScrBytes *b); /* releases every value and the table */
} ScrBytesOwnOps;
extern const ScrBytesOwnOps *scr_bytes_own_ops;
void scr_bytes_own_install(void);
/* `k in d` for a BYTES d (the literal-key `in` arm of both lanes; scr_json.c). */
bool scr_dyn_bytes_in(const ScrDyn *d, const char *k, size_t kl);

/* ── WeakMap ───────────────────────────────────────────────────────────
 * Reference-identity keys held WEAKLY: the table does not retain a key and
 * an entry disappears the instant its key's refcount reaches zero. Values
 * ARE held strongly. The whole argument — including why the eviction must
 * happen inside the key's free path rather than in a later sweep, and
 * which semantics (ephemerons) are deliberately NOT provided — is at the
 * head of scr_weak.c and should be read before touching any of this.
 *
 * Keys are restricted to kinds with a single refcount chokepoint the
 * runtime owns; today that is ScrBytes alone. Cycle-allocated kinds
 * (records, class instances) can die inside the collector without
 * passing through a release; a TRACED ARRAY is such a value and is
 * admitted anyway, because scr_cyc_free is now hooked and both of its
 * death routes end there. Records and class instances stay refused for
 * reasons of their own — see isSupportedWeakKey. */
typedef struct ScrWeakMap ScrWeakMap;

/* key_mark stamps a key so its own free path knows to consult the weak
 * registry. It is a FUNCTION POINTER and not a switch because the mark
 * lives in a different struct field per key kind, and writing the wrong
 * one would be a stray store into unrelated memory. The compiler knows the
 * key type statically and passes the matching stamp. */
ScrWeakMap *scr_weak_new(void *(*val_retain)(void *), void (*val_release)(void *),
                         void (*key_mark)(void *));
void scr_weak_set(ScrWeakMap *m, void *key, void *val); /* key borrowed, val retained */
void *scr_weak_get_ref(ScrWeakMap *m, const void *key); /* +1, NULL when absent */
int scr_weak_has(ScrWeakMap *m, const void *key);
int scr_weak_delete(ScrWeakMap *m, const void *key); /* true when present */
ScrWeakMap *scr_weak_retain(ScrWeakMap *m);
void scr_weak_release(ScrWeakMap *m);
void *scr_weak_retain_v(void *m);
void scr_weak_release_v(void *m);

/* Called from a key type's release at rc == 0, before the storage goes
 * back. Guarded at every call site by the type's own weak-key mark so a
 * non-key pays only a byte test. */
void scr_weak_key_died(void *key);

/* The death hook, reached through a POINTER rather than by name.
 * scr_bytes.c is linked into every binary and scr_weak.c only into ones
 * that construct a WeakMap, so a direct call would be an undefined symbol
 * in the common program even though `weakkey` guarantees the branch is
 * dead there. scr_weak_new installs it; it is NULL until then, which is
 * also the state in which no key can carry the mark. */
extern void (*scr_weak_died_hook)(void *key);
extern void (*scr_arr_idx_died_hook)(void *arr);

/* The per-kind key stamps, one per admitted key kind. Each lives with its
 * own type because each writes a field only that type has. */
void scr_bytes_weak_mark(void *key); /* scr_bytes.c */
void scr_arr_weak_mark(void *key);   /* scr_array.c -- UNTRACED arrays only */
/* scr_cycle.c -- every CYCLE-HEADERED key, whatever its type. This one is
 * shared where the other two are not, and that is not a violation of the
 * one-stamp-per-kind rule but the point of it: the field it writes lives
 * in the CYCLE HEADER, which sits at a fixed negative offset from every
 * cycle-allocated object regardless of what the object is. The rule is
 * "write only a field this pointer certainly has"; scr_cyc_hdr(obj)->blk
 * is such a field for every scr_cyc_alloc'd object and for no other.
 * Passing it a headerless value (an untraced array, an acyclic class
 * instance) would be the stray store the rule forbids, so the compiler
 * picks between this and scr_arr_weak_mark from the REAL trace fixpoint,
 * not from the type alone. */
void scr_cyc_weak_mark(void *key);

/* ── WeakMap over DYN keys ─────────────────────────────────────────────
 * `WeakMap<object, V>` — TypeScript's bare `object` is the NonPrimitive
 * intrinsic and mapType lowers it to the DYN, so such a table's key column
 * is a ScrDyn and its kind is a RUNTIME fact. The three entry points below
 * are what the emitter calls instead of scr_weak_set/get/has for that one
 * key type; everything under them is the same table.
 *
 * TWO THINGS SEPARATE THIS FROM EVERY OTHER KEY KIND.
 *
 * 1. THE KEY IS THE PAYLOAD, NEVER THE BOX — for the kinds that HAVE a
 *    payload. scr_dyn_strict_eq is the authority and this follows it arm
 *    for arm: a ScrDyn wrapping a Uint8Array is a boundary artifact, the
 *    JS value is the ScrBytes, and two boxes of one payload compare
 *    ===-equal. A table keyed on boxes would miss every lookup a program
 *    makes. For SCR_DYN_ARR and SCR_DYN_OBJ built in dyn-land there is no
 *    second representation, so strict_eq's default arm answers `a == b`
 *    and the BOX is the value — those key on themselves, and that is not
 *    an exception to the rule but the rule applied.
 *
 * 2. THE STAMP SWITCHES ON THE RUNTIME KIND. Every other key kind hands
 *    scr_weak_new a statically-chosen key_mark, precisely so a stray store
 *    into a struct without the field is impossible. A dyn key cannot: the
 *    kind is not known until the value arrives. So the switch is here, in
 *    ONE function, next to the address it just derived — scr_bytes_weak_mark
 *    for a ScrBytes payload, scr_arr_weak_mark or scr_cyc_weak_mark for an
 *    array origin (chosen from `elem_trace`, which is the trace fixpoint's
 *    own answer read off the object rather than recomputed), and
 *    scr_cyc_weak_mark for a dyn box, which is always scr_cyc_alloc'd.
 *    Each arm derives the address and the stamp TOGETHER, which is the
 *    invariant the function-pointer design was buying.
 *
 * set() REFUSES LOUDLY and get/has DO NOT, which is exactly Node: `wm.set(1, v)`
 * throws `TypeError: Invalid value used as weak map key` while `wm.get(1)`
 * answers undefined and `wm.has(1)` answers false. Two refusal families:
 * the PRIMITIVES (null, undefined, bool, number, string, bigint), where
 * Node's own text is reproduced verbatim because Node refuses them for the
 * same reason this does — there is no address; and the kinds that HAVE an
 * address but whose death this runtime cannot observe on every route (a
 * boxed class instance, a closure, a native handle, a promise, an island
 * value, a Map, an ArrayBuffer, and a RECORD or TUPLE boundary copy), which get their own text
 * naming the kind and the reason. Silently accepting either would be a
 * table holding an address the allocator is about to hand out again. */
void scr_weak_dyn_set(ScrWeakMap *m, ScrDyn *key, void *val);
void *scr_weak_dyn_get_ref(ScrWeakMap *m, const ScrDyn *key); /* +1 or NULL */
int scr_weak_dyn_has(ScrWeakMap *m, const ScrDyn *key);
int scr_weak_dyn_delete(ScrWeakMap *m, const ScrDyn *key);

/* The static object a boundary copy was made FROM, borrowed, or NULL when
 * this node is not a marked copy or its origin is gone. scr_dyn_origin_take
 * with the type-key question removed: the recovery needs to know the origin
 * is the right SHAPE, a weak key needs only its ADDRESS, and every tkey for
 * one node names one pointer.
 *
 * THE NODE'S KIND DOES NOT TELL YOU WHAT THE ORIGIN IS, and the obvious
 * belief that it does is false in exactly one place. dynCopyIsObservable
 * answers true for `array` and `record` and nothing else, and the crossing
 * lowers an array to SCR_DYN_ARR and a record to SCR_DYN_OBJ — except that
 * a TUPLE is an IR *record* whose to-dyn converter builds
 * `scr_dyn_new_arr()`, so a tuple crosses as an ARR node carrying a RECORD
 * struct as its origin. Reading that origin as an `ScrArr *` is a stray
 * store; the whole per-kind-stamp rule exists to make those impossible, and
 * this is the one pair where the two kinds disagree.
 *
 * So the caller is told, and it is told by the ORIGIN rather than by the
 * box: `*is_array` is set when the entry's recorded RELEASE FUNCTION is
 * `scr_arr_release_v` — the function that will actually free this object,
 * which is what "it is an ScrArr" means. Pass NULL only if you do not
 * intend to dereference the result. See the body for the measurement. */
void *scr_dyn_origin_peek(const ScrDyn *d, int *is_array);

/* Stamp a FRESHLY constructed value (+1, unaliased) with its Node flavor
 * and answer it unchanged — no copy, no refcount step. Marking an aliased
 * value would rewrite a flavor its other holders can see, so these belong
 * only on a construction expression. NULL passes through (a pending
 * exception from the constructor). Runtime-internal: producers here wrap
 * their OWN fresh allocation, keeping its single reference. */
ScrBytes *scr_bytes_stamp_buffer(ScrBytes *b);
ScrBytes *scr_bytes_stamp_plain(ScrBytes *b);
ScrBytes *scr_bytes_stamp_dataview(ScrBytes *b);

/* `x.buffer` on a typed array, a Buffer or a DataView: the ArrayBuffer over
 * the storage the value views (+1). An ArrayBuffer here is a BUF-element
 * ScrBytes whose `len` counts bytes; one is minted over an owner's storage
 * on first demand (it retains the owner and shares its data) and CACHED in
 * the owner's `abuf` weak slot, so identity holds across reads and across
 * views of the same buffer. An owner that already IS an ArrayBuffer (a
 * bytes<buf> value) answers itself. Never throws. */
ScrBytes *scr_bytes_array_buffer(ScrBytes *b);
/* `new <Typed>Array(arrayBuffer)`: a view over the buffer's storage, +1;
 * NULL with V8's RangeError pending when the byte length is not a multiple
 * of the element size. */
ScrBytes *scr_typed_view_over(ScrBytes *buf, ScrBytesElem elem);

/* The same stamp under the LIBCALL convention — argument BORROWED, result
 * OWNED (+1) — because that is what the emitter assumes of every libFn:
 * it releases the argument temp and keeps the result. Same pointer, one
 * retain. Getting this wrong frees the value the mark just stamped, which
 * is how the first draft of this failed. */
ScrBytes *scr_bytes_mark_buffer(ScrBytes *b);
ScrBytes *scr_bytes_mark_plain(ScrBytes *b);
ScrBytes *scr_bytes_mark_dataview(ScrBytes *b);

/* `x.constructor === Buffer` — the flavor the producer stamped. THROWS a
 * catchable Error naming `why` (the read site) when the value is
 * UNCLASSIFIED: no producer said, so there is no honest answer. Borrows. */
bool scr_bytes_is_buffer(const ScrBytes *b, const ScrStr *why);

/* The whole of `for (i = start; i < end; i++) out[base + (i - shift)] = s.charCodeAt(i)` when it is a plain copy: true after copying, false with nothing
 * written when any part of it is not (the caller then runs the loop). Borrows, never throws. */
bool scr_bytes_copy_ascii_loop(ScrBytes *out, double base, double shift, ScrStr *s, double start, double end);
/* The first counter value k in [from, end) where a[abase + (k - ashift)] and b[bbase + (k - bshift)] are not two equal bytes, or `end`;
 * `from` itself when any bound is not an integer. Reads only inside both values. Borrows, never throws. */
double scr_bytes_skip_equal(const ScrBytes *a, double abase, double ashift, const ScrBytes *b, double bbase, double bshift, double from,
                            double end);

/* `x instanceof Uint8Array` where the value COULD be a DataView -- the
 * companion read, and unlike is_buffer it never throws. An UNCLASSIFIED
 * value answers false here, which is exact rather than a guess: the
 * DataView flavor has exactly one producer, so a value nobody stamped
 * DATAVIEW is not a DataView. (is_buffer cannot do that, because both of
 * ITS answers have real producers and neither is the default.) Borrows. */
bool scr_bytes_is_dataview(const ScrBytes *b);

/* `x.constructor === Uint8Array` -- the POSITIVE half, and it has to be
 * its own read because the question is three-way. `!is_buffer` was the
 * old spelling and it answered TRUE for a DataView the moment DataView
 * got a flavor of its own. PLAIN is true; BUFFER and DATAVIEW are false;
 * UNCLASSIFIED takes is_buffer's throw, naming the same read. */
bool scr_bytes_is_plain_u8(const ScrBytes *b, const ScrStr *why);

/* node:string_decoder's StringDecoder (scr_bytes.c, beside the decoders
 * it shares): the decoder value is a record holding the CANONICAL
 * encoding name and an f64 packing the pending partial sequence (count +
 * up to 3 raw bytes — every encoding buffers at most 3); the compiler's
 * interned %strdec helpers thread both through these pure functions.
 * write answers the decoded complete prefix of pending+chunk, next the
 * packed new pending, end the buffered partial's flush (utf8 replacement
 * chars, base64's padded remainder, utf16le's held bytes; the stateless
 * latin1/ascii/hex flush nothing). Node-exact per encoding — utf8's
 * incomplete-tail walk, base64's mod-3 groups, utf16le's odd-byte and
 * trailing-lead-surrogate holds. None throws. */
ScrStr *scr_strdec_write(const ScrStr *enc, double pending, const ScrBytes *chunk);
ScrStr *scr_strdec_enc_of(const ScrDyn *v);
bool scr_dyn_obj_is_strdec(const ScrDyn *d);
ScrDyn *scr_strdec_obj_invoke(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, const char *what);
ScrDyn *scr_strdec_obj_last(ScrDyn *recv, const char *key);
ScrDyn *scr_arrlike_from(const ScrDyn *v);
ScrDyn *scr_arrlike_from_read(const ScrDyn *v);
/* Installed by scr_regex.c: the dyn String arm of split/replace/replaceAll/search/normalize/codePointAt/isWellFormed/toWellFormed/toLocale*Case.
 * Clears *handled for an argument shape it does not run. */
extern ScrDyn *(*scr_dyn_str_ext_hook)(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, bool *handled);
void scr_strdec_state_info(const ScrStr *enc, double pending, size_t *need, size_t *total, uint8_t last[4]);
double scr_strdec_next(const ScrStr *enc, double pending, const ScrBytes *chunk);
ScrStr *scr_strdec_end(const ScrStr *enc, double pending);

#ifdef SCR_DYNAMIC
/* Static → island typed-array marshal (scr_island.c; --dynamic builds
 * only): an engine typed array of the same element kind — a COPY, the
 * boundary's copy stance. Borrows; +1 cell, or NULL bridged. */
ScrJsval *scr_jsval_from_bytes(const ScrBytes *b);
#endif

/* `new Uint8Array(n)` / Buffer.alloc(n): zero-filled. n goes through
 * ToIndex like JS (NaN → 0, truncate toward zero; negative or > 2^53-1
 * THROWS Node's "Invalid typed array length" RangeError catchably and
 * returns NULL with the exception pending). */
ScrBytes *scr_bytes_new(ScrBytesElem elem, double n); /* +1 */

/* `new Uint8Array(src)` / Buffer.from(u8): a same-elem-kind copy (the
 * compiler fences cross-kind construction). Borrows src. Never throws. */
ScrBytes *scr_bytes_copy(const ScrBytes *src); /* +1 */

/* `new Uint8Array([1, 2, 3])` / Buffer.from(number[]): each f64 element
 * coerces per the element kind (ToUint8/ToUint32/float). Borrows arr
 * (SCR_ELEM_F64). Never throws. */
ScrBytes *scr_bytes_from_arr(ScrBytesElem elem, const ScrArr *arr); /* +1 */

/* `new Uint8Array(v)` over a CHECKED-DYNAMIC value (scr_json.c): the
 * runtime tag dispatch the constructor's overload set is -- a number is
 * the length, a typed array/Buffer is an element COPY, an array reads
 * each element through ToNumber, and everything else is Node's
 * ToObject-with-no-length, the empty array. Borrows d; +1, or NULL with
 * the exception pending. */
ScrBytes *scr_bytes_from_dyn(ScrBytesElem elem, const struct ScrDyn *d);
/* `new DataView(buffer, byteOffset?, byteLength?)` and `new
 * Uint8Array(buffer, byteOffset?, length?)` over a CHECKED-DYNAMIC first
 * argument (scr_json.c): the ArrayBuffer box `x.buffer` answers on an
 * untyped `x`. +1, or NULL with Node's TypeError/RangeError pending.
 * Borrow all three (undefined for an omitted argument). */
ScrBytes *scr_dyn_dataview_new(const struct ScrDyn *buf, const struct ScrDyn *off, const struct ScrDyn *len);
ScrBytes *scr_dyn_u8view_new(const struct ScrDyn *buf, const struct ScrDyn *off, const struct ScrDyn *len);

static inline ScrBytes *scr_bytes_retain(ScrBytes *b) {
  if (b->rc != SIZE_MAX) b->rc++;
  return b;
}
void scr_bytes_release(ScrBytes *b); /* NULL-tolerant */
void *scr_bytes_retain_v(void *b);
void scr_bytes_release_v(void *b);
#ifdef SCR_RC_AUDIT
long scr_bytes_live_count(void);
#endif

double scr_bytes_len(const ScrBytes *b);      /* element count */
double scr_bytes_byte_len(const ScrBytes *b); /* len * elem size */

/* `.byteOffset`: 0 for owners (scriptc typed arrays always own their
 * whole storage — SEMANTICS.md notes the divergence from Node's Buffer
 * pooling), the view's offset into its owner's storage for a DataView. */
double scr_bytes_byte_offset(const ScrBytes *b);

/* `new DataView(src.buffer, byteOffset?, byteLength?)` — src is the bytes
 * value whose `.buffer` the program named (any elem kind; a DataView src
 * resolves to ITS owner, so offsets stay relative to the one buffer,
 * exactly like JS). Both indices go through ToIndex (NaN → 0, truncate
 * toward zero); a bad offset THROWS Node's "Start offset %s is outside
 * the bounds of the buffer" and a bad/overflowing length "Invalid
 * DataView length %s" (catchable RangeErrors, NULL result with the
 * exception pending). has_len distinguishes an omitted byteLength (view
 * to the end of the buffer) from an explicit one. Borrows src; the
 * result retains the owner. */
ScrBytes *scr_dataview_new(ScrBytes *src, double byte_off, bool has_len, double byte_len); /* +1 */

/* DataView getters. LE flag false = big-endian (the JS default). The
 * BIGU64/BIGI64 kinds answer the composed Number(view.getBigUint64/
 * getBigInt64(...)) lowering: the 8-byte integer converted to double
 * (round-to-nearest-even — exactly Number(bigint)). Offsets go through
 * ToIndex; any invalid or out-of-range offset THROWS Node's "Offset is
 * outside the bounds of the DataView" RangeError catchably (0 result
 * with the exception pending). */
typedef enum ScrDataViewGet {
  SCR_DV_U8, SCR_DV_I8, SCR_DV_U16, SCR_DV_I16, SCR_DV_U32, SCR_DV_I32,
  SCR_DV_F32, SCR_DV_F64, SCR_DV_BIGU64, SCR_DV_BIGI64,
  /* APPENDED: the LLVM lane spells these tags as ordinals. getFloat16 /
   * setFloat16 (ES2025; Node v24 has them) reach the runtime only through
   * a dynamic receiver's dispatch (scr_dyn_invoke.c); the static lowering
   * has no Float16 spelling. */
  SCR_DV_F16,
} ScrDataViewGet;
double scr_dataview_get(const ScrBytes *b, double byte_off, ScrDataViewGet kind, bool le);

/* DataView setters (the integer/float kinds only — the BIG kinds never
 * lower: bigint arguments have no representation). Values coerce
 * JS-exactly: the integer kinds by modular truncation (ToUint32's residue
 * — the narrower widths store its low bytes, the same 2^width residue),
 * F32 by double→float round-to-nearest-even. Offsets go through ToIndex
 * with the getters' one RangeError. */
void scr_dataview_set(ScrBytes *b, double byte_off, double value, ScrDataViewGet kind, bool le);
/* The eight-byte accessors as RAW BITS (scr_bytes.c), for the BigInt
 * members of a DYNAMIC DataView receiver: same ToIndex, same constant
 * RangeError; false with the exception pending on a bad offset. */
bool scr_dataview_get_bits64(const ScrBytes *b, double byte_off, bool le, uint64_t *out);
bool scr_dataview_set_bits64(ScrBytes *b, double byte_off, uint64_t bits, bool le);
/* setBigUint64/setBigInt64: the same eight-byte scatter over a BigInt
 * value taken modulo 2^64 (both spellings store the same bits). Throws
 * the getters' constant RangeError on a bad offset. */
typedef struct ScrBigInt ScrBigInt; /* full definition below (C11 repeat) */
void scr_dataview_set_big(ScrBytes *b, double byte_off, const ScrBigInt *value, bool le);

/* Element read/write. An index naming no element — negative, fractional,
 * NaN, infinite or out of bounds — reads as NaN (the lowering asks
 * the index itself first wherever the program can tell NaN from the
 * `undefined` JS answers) and a write to it is ignored, never a trap.
 * Writes coerce
 * JS-exactly: u8/u32 by modular truncation (NaN/±Infinity → 0, truncate
 * toward zero, wrap mod 2^8/2^32), f32 by double→float rounding. */
double scr_bytes_get(const ScrBytes *b, double i);
void scr_bytes_set(ScrBytes *b, double i, double v);
/* The read for a value the program can observe as `undefined` (it is not only an arithmetic operand): an index naming no element answers
 * the NaN-marked undefined (scr_num_undef), and an f64 element is canonicalised. */
double scr_bytes_get_undef(const ScrBytes *b, double i);

/* ── the inlinable element accessors ───────────────────────────────────
 * `bytes[i]` lowers at exactly one emitter site per lane, and after
 * 92a76290 took libm out of the index check the two out-of-line bodies are
 * still 44 and 54 instructions where V8 inlines to a handful. On the real
 * zapo messaging bench send_group performs 516,760,658 typed-array element
 * accesses -- 97.4% of every one in the run -- and 92.1% of them are on a
 * SIXTEEN-ELEMENT buffer.
 *
 * That buffer is a Float64Array, NOT a Uint8Array. It is the GF(2^255-19)
 * field element of zapo's TypeScript X25519 -- `export type Fe =
 * Float64Array`, sixteen 16-bit limbs, tweetnacl style, in
 * src/crypto/math/fe.ts -- and feMul and feSqr alone carry 48 and 32
 * element-access sites, more than any other function in the program.
 *
 * This comment used to say "AES block state ... every one of those is
 * elem == SCR_BYTES_U8". That was an inference from the LENGTH histogram:
 * the census recorded `b->len` and nothing else, so a 16-ELEMENT row could
 * not be told from a 16-BYTE one. It is now measured. An element-kind split
 * in tests/perf/arrcensus (ARRCEN-PHELEM) reads, for send_group:
 *
 *     f64  311,527,696 get + 164,678,288 set   92.15%
 *     u8    14,883,540 get +  17,530,221 set    6.27%
 *     u32    5,024,016 get +   2,012,016 set    1.36%
 *     i8       505,046 get +     599,835 set    0.21%
 *
 * and the f64 counts equal the length-16 rows to the access.
 *
 * The cost of believing the u8 claim was a block's work. A u8-only fast arm
 * was priced at 20.1 instructions x 513M accesses = 10.63 G instructions
 * removed from send_group; the A/B measured 1.000x cycles, and that null was
 * read as evidence that the phase is stalled rather than instruction-bound.
 * It is neither. 6.27% of the accesses entered the arm, so about 0.67 G
 * instructions came out, and nothing moved because nothing was removed.
 *
 * Measured against the SHIPPING scr_bytes.c, compiled unmodified from this
 * tree and linked into an exact executed-instruction counter, on a 16-byte
 * u8 buffer walked a byte at a time with the indices read out of MEMORY so
 * the compiler cannot fold the window check away -- which it does when the
 * index is visibly a loop counter, and which the emitted program cannot
 * count on:
 *
 *   read  16 elements   750 -> 428 executed instructions   -42.93%
 *   write 16 elements   941 -> 513                         -45.48%
 *
 * That is 20.1 instructions off a read and 26.8 off a write, A/A control
 * exactly 0, and -DSCR_NO_FASTARM reproduces 750 and 941 to the
 * instruction.
 *
 * So the inline arm serves exactly that case and nothing else. It is a
 * strict SUBSET of what the out-of-line function accepts: only U8, only a
 * whole index inside the int-cast window, only in bounds -- and on that
 * subset scr_bytes_get's own answer is `(double)b->data[idx]`, the same
 * expression, and scr_bytes_set's is
 * `b->data[idx] = (uint8_t)scr_bytes_to_u32(v)`, whose fast arm is already
 * `(uint32_t)(int64_t)v` for any v an int64 holds, and the low byte of
 * that IS (uint8_t)(int64_t)v for negatives too (-1 -> 255). Every other
 * element kind, every bad index, NaN, both infinities and every value
 * outside the int64 window fall through to the call, unchanged -- so no
 * trap moves, no message changes, and the declining arm has done nothing
 * observable by the time it hands over.
 *
 * Under SCR_ARRCEN_ON (tests/perf/arrcensus) -- and under SCR_NO_FASTARM --
 * EVERY arm is compiled out and both accessors are a plain forward. The
 * census counts CALLS, and an instrument that stopped seeing 97.4% of the
 * accesses it exists to count would report a collapse and be believed.
 * SCR_NO_F64ARM is the narrower switch: it restores the u8-only shape and
 * leaves everything else, so an A/B of the f64 arm alone runs two binaries
 * whose emitted program text is identical and whose only difference is the
 * body of these two functions. */
#if defined(SCR_ARRCEN_ON) || defined(SCR_NO_FASTARM)
static inline double scr_bytes_get_inl(const ScrBytes *b, double i) {
  return scr_bytes_get(b, i);
}
static inline double scr_bytes_get_undef_inl(const ScrBytes *b, double i) {
  return scr_bytes_get_undef(b, i);
}
static inline void scr_bytes_set_inl(ScrBytes *b, double i, double v) {
  scr_bytes_set(b, i, v);
}
#else
#ifdef SCR_NO_F64ARM
/* THE A/B CONTROL: the u8-only shape, character for character as it stood
 * before the f64 arm. Nothing else in the program changes between the two
 * builds, so the emitted .ll hashes equal and only these bodies differ. */
static inline double scr_bytes_get_inl(const ScrBytes *b, double i) {
  if (b->elem == SCR_BYTES_U8 && i >= 0.0 && i < SCR_FAST_INT_MAX) {
    int64_t n = (int64_t)i;
    if ((double)n == i && (uint64_t)n < (uint64_t)b->len) return (double)b->data[n];
  }
  return scr_bytes_get(b, i);
}

static inline double scr_bytes_get_undef_inl(const ScrBytes *b, double i) {
  if (b->elem == SCR_BYTES_U8 && i >= 0.0 && i < SCR_FAST_INT_MAX) {
    int64_t n = (int64_t)i;
    if ((double)n == i && (uint64_t)n < (uint64_t)b->len) return (double)b->data[n];
  }
  return scr_bytes_get_undef(b, i);
}

static inline void scr_bytes_set_inl(ScrBytes *b, double i, double v) {
  if (b->elem == SCR_BYTES_U8 && i >= 0.0 && i < SCR_FAST_INT_MAX &&
      v >= SCR_FAST_I64_LO && v < SCR_FAST_I64_HI) {
    int64_t n = (int64_t)i;
    if ((double)n == i && (uint64_t)n < (uint64_t)b->len) {
      b->data[n] = (uint8_t)(int64_t)v;
      return;
    }
  }
  scr_bytes_set(b, i, v);
}
#else
/* The index check is ONE test for both kinds and it comes FIRST, because
 * every arm needs the same answer from it and only then differs in how it
 * reads the element. Written as two separate diamonds instead -- a u8 one
 * followed by an f64 one -- the compiler does not share it: measured on the
 * shipping toolchain the f64 path then re-ran the 2^53 bound, the sign
 * test, the truncate-and-compare and the length bound, 14 instructions, to
 * reach the same n it had already computed.
 *
 * Both arms accept a STRICT SUBSET of what the out-of-line functions accept
 * and answer what those functions answer on it:
 *
 *   f64 read   scr_bytes_get's own F64 case IS this memcpy.
 *   f64 write  scr_bytes_set's F64 case is this memcpy and no coercion --
 *              a Float64Array element is the double. So there is no value
 *              window on the write arm, and that is not an oversight: NaN
 *              (payload preserved, which a round trip through int64 would
 *              destroy), both infinities, -0.0 and every magnitude store
 *              the same eight bytes here as they do there. The u8 arm needs
 *              its window only because ToUint32 is not truncation outside
 *              it.
 *   u8         unchanged from the shape above.
 *
 * Every index either arm declines -- NaN, negative, fractional, both
 * infinities, |i| >= 2^53, and every out-of-range value -- falls through to
 * the full function and traps there with the same message and the same
 * text. No trap moves. -0.0 still reads element 0 (-0.0 >= 0.0 is true and
 * (double)(int64_t)-0.0 == -0.0 is true).
 *
 * memcpy and not a `double *` load because a subarray VIEW's data can start
 * at any byte offset of its owner, so the address need not be 8-aligned;
 * this is the same reason scr_bytes_get itself memcpys. */
static inline double scr_bytes_get_inl(const ScrBytes *b, double i) {
  if (i >= 0.0 && i < SCR_FAST_INT_MAX) {
    int64_t n = (int64_t)i;
    if ((double)n == i && (uint64_t)n < (uint64_t)b->len) {
      if (b->elem == SCR_BYTES_F64) {
        double v;
        memcpy(&v, b->data + n * 8, 8);
        return v;
      }
      if (b->elem == SCR_BYTES_U8) return (double)b->data[n];
    }
  }
  return scr_bytes_get(b, i);
}

/* The same arms for a read whose value the program can observe: the f64 element is canonicalised (a forged payload never becomes a marker) and an
 * index naming no element answers the NaN-marked undefined, both in the out-of-line function. */
static inline double scr_bytes_get_undef_inl(const ScrBytes *b, double i) {
  if (i >= 0.0 && i < SCR_FAST_INT_MAX) {
    int64_t n = (int64_t)i;
    if ((double)n == i && (uint64_t)n < (uint64_t)b->len) {
      if (b->elem == SCR_BYTES_F64) {
        double v;
        memcpy(&v, b->data + n * 8, 8);
        return scr_num_canon(v);
      }
      if (b->elem == SCR_BYTES_U8) return (double)b->data[n];
    }
  }
  return scr_bytes_get_undef(b, i);
}

static inline void scr_bytes_set_inl(ScrBytes *b, double i, double v) {
  if (i >= 0.0 && i < SCR_FAST_INT_MAX) {
    int64_t n = (int64_t)i;
    if ((double)n == i && (uint64_t)n < (uint64_t)b->len) {
      if (b->elem == SCR_BYTES_F64) {
        memcpy(b->data + n * 8, &v, 8);
        return;
      }
      if (b->elem == SCR_BYTES_U8 && v >= SCR_FAST_I64_LO && v < SCR_FAST_I64_HI) {
        b->data[n] = (uint8_t)(int64_t)v;
        return;
      }
    }
  }
  scr_bytes_set(b, i, v);
}
#endif
#endif

/* The raw Float64Array accessors of a function versioned by the compiler (ir/f64-raw.ts): the function tests `scr_bytes_f64_ok` ONCE at entry for
 * each Float64Array parameter it indexes at a proven-in-range index, and its fast copy reads and writes the elements with nothing but a load or
 * a store. `elem` and `len` of a ScrBytes never change after construction, so the entry test holds for the whole body. The element is a memcpy
 * for the reason the inline arm above gives (a subarray view's data need not be 8-aligned) and is the same eight bytes scr_bytes_get / _set
 * read and write for an F64 element. Under SCR_ARRCEN_ON / SCR_NO_FASTARM the test answers false, so the census still sees every access
 * and the A/B control still runs the old path everywhere. */
#if defined(SCR_ARRCEN_ON) || defined(SCR_NO_FASTARM)
static inline bool scr_bytes_f64_ok(const ScrBytes *b, size_t n) {
  (void)b;
  (void)n;
  return false;
}
#else
static inline bool scr_bytes_f64_ok(const ScrBytes *b, size_t n) {
  return b->elem == SCR_BYTES_F64 && b->len >= n;
}
#endif
/* A guarded numeric kernel is compiled twice, for the x86-64-v2 baseline and for AVX2 (never FMA: a fused multiply-add rounds differently), and
 * the dynamic loader picks once. Needs ifunc: x86-64 glibc. Everywhere else there is one body. */
#if defined(__x86_64__) && defined(__linux__) && defined(__GLIBC__) && defined(__has_attribute)
#if __has_attribute(target_clones)
#define SCR_KERNEL_CLONES __attribute__((target_clones("avx2", "default")))
#endif
#endif
#ifndef SCR_KERNEL_CLONES
#define SCR_KERNEL_CLONES
#endif

static inline double scr_f64_raw_get(const uint8_t *data, size_t i) {
  double v;
  memcpy(&v, data + i * 8, 8);
  return v;
}
static inline void scr_f64_raw_set(uint8_t *data, size_t i, double v) {
  memcpy(data + i * 8, &v, 8);
}

/* The same two arms under the LIBCALL convention, for the LLVM lane, which
 * cannot inline a diamond at an expression site AND has no knowledge of
 * this struct's field offsets -- putting them in the IR emitter would be a
 * second, unchecked copy of the layout.
 *
 * A call is NOT much worse than the inline here, because most of what
 * scr_bytes_get costs is the element switch and the double-domain bound
 * rather than the call itself. Measured against the shipping function on
 * the same sixteen-element u8 walk:
 *
 *                        inlined (C lane)   called (LLVM lane)
 *   read  16 elements     750 -> 428         750 -> 459
 *   write 16 elements     941 -> 513         941 -> 538
 *
 * -20.1 versus -18.2 instructions per read and -26.8 versus -25.2 per
 * write. Both are one implementation: these two forward to the inlines
 * above, exactly as scr_math_floor forwards to scr_floor.
 *
 * That the LLVM lane needs this at all is not a detail -- the real zapo
 * messaging bench compiles on it. It emits messaging.bench.ll and no .c,
 * so a C-lane-only element accessor would have reached none of the
 * 515,725,184 accesses the change exists for. */
double scr_bytes_get_fast(const ScrBytes *b, double i);
double scr_bytes_get_fast_undef(const ScrBytes *b, double i);
void scr_bytes_set_fast(ScrBytes *b, double i, double v);

/* TypedArray.prototype.slice(start, end): relative indices clamp like
 * string/array slice (ToIntegerOrInfinity, negatives from the end); the
 * result is a fresh same-kind copy. Never throws. */
ScrBytes *scr_bytes_slice(const ScrBytes *b, double start, double end); /* +1 */

/* ES2023 typed-array copying methods. Both preserve the receiver's element
 * kind and return a fresh +1 owner. with() raises Node's catchable
 * "Invalid typed array index" RangeError for an invalid relative index. */
ScrBytes *scr_bytes_to_reversed(const ScrBytes *b); /* +1 */
ScrBytes *scr_bytes_with(const ScrBytes *b, double index, double value); /* +1 */

/* Numeric typed-array iteration drained into number[], and Uint8Array.join.
 * Inputs borrowed; results fresh +1. */
ScrArr *scr_bytes_to_arr(const ScrBytes *b); /* +1 */
ScrStr *scr_bytes_join(const ScrBytes *b, const ScrStr *separator); /* +1 */

/* TypedArray.prototype.fill on non-u8 receivers: per-element fill with
 * the element write's coercion, slice-clamped relative indices; answers
 * the receiver +1 (chaining). Never throws. */
ScrBytes *scr_bytes_fill_elem(ScrBytes *b, double v, double start, double end); /* +1 */

/* TypedArray.prototype.subarray(start, end) — and Buffer's slice(), its
 * deprecated alias: a same-elem VIEW aliasing the receiver's storage
 * (mutations visible both ways, JS-exactly). The view retains the OWNER
 * (chain depth exactly 1, the DataView rule) and its byteOffset composes.
 * Same index clamping as slice; never throws. */
ScrBytes *scr_bytes_copy_within(ScrBytes *b, double target, double start, double end);
ScrBytes *scr_bytes_subarray(ScrBytes *b, double start, double end); /* +1 */

/* dst.set(src, offset): same-kind bulk copy (memmove — dst may be src).
 * offset goes through ToIntegerOrInfinity; a negative offset or
 * src.len + offset > dst.len THROWS Node's "offset is out of bounds"
 * RangeError catchably. */
void scr_bytes_set_from(ScrBytes *dst, const ScrBytes *src, double offset);

/* buf.toString(enc) on u8 bytes: "utf8" decodes with WHATWG per-maximal-
 * subpart U+FFFD replacement (Node-exact for invalid sequences), "hex" is
 * lowercase pairs, "base64"/"base64url" the standard/url alphabets (url
 * unpadded), "latin1" maps bytes to U+00XX, "ascii" masks to & 0x7f, and
 * "utf16le" decodes LE code units (surrogate pairs combine; a LONE
 * surrogate surfaces as U+FFFD — the documented divergence; an odd tail
 * byte drops). Aliases arrive NORMALIZED (the compiler folds "binary",
 * "ucs2", "utf-8", ...). Borrows both; +1 result. Never throws (the
 * compiler fences other encodings). */
ScrStr *scr_bytes_to_str(const ScrBytes *b, const ScrStr *enc);
/* String(bytes): by stamped flavor -- Buffer decodes utf8, a plain Uint8Array
 * joins its elements with ",", a DataView is "[object DataView]". An
 * UNSTAMPED value throws a catchable Error and answers NULL (no producer said
 * which, so there is no honest answer). Borrows; +1. */
ScrStr *scr_bytes_js_string(const ScrBytes *b);
ScrStr *scr_bytes_to_str_range(const ScrBytes *b, const ScrStr *enc, double start, double end);
/* buf.toString(enc, start, end) with a run-time encoding name and numeric bounds, Node's order: the window clamps
 * first (an empty one answers "" whatever the name is), then the name is matched (ERR_UNKNOWN_ENCODING). */
ScrStr *scr_bytes_to_str_enc(const ScrBytes *b, const ScrStr *enc, double start, double end);

/* WHATWG TextDecoder.decode over u8 bytes (utf-8, default options): the
 * same replacement decode as toString("utf8") with the leading BOM
 * stripped. Borrows; +1; never throws. */
ScrStr *scr_text_decode(const ScrBytes *b);
/* The decode under a decoder's flags (scr_bytes.c): fatal validates first and throws the TypeError ERR_ENCODING_INVALID_ENCODED_DATA; ignore_bom keeps a leading BOM. +1 string, or NULL with the exception pending. */
ScrStr *scr_text_decode_with(const ScrBytes *b, bool fatal, bool ignore_bom);
ScrStr *scr_text_decode_image(const uint8_t *in, size_t n, bool fatal, bool ignore_bom); /* the same over a raw byte image (scr_bytes.c) */
ScrStr *scr_text_decode_view(const ScrStr *codec, const ScrBytes *b); /* decode of ANY typed array / ArrayBuffer: its byte image (scr_json.c) */
/* The flagged decoder values and their decode (scr_json.c): flags bit 0 fatal, bit 1 ignoreBOM. */
ScrStr *scr_text_decoder_opt(double flags);
ScrStr *scr_text_decode_opt(const ScrStr *codec, const ScrBytes *b);
ScrStr *scr_text_decoder_named(const ScrStr *name, double flags); /* new TextDecoder(canonical name, flags) (scr_json.c): +1-free immortal codec */
ScrStr *scr_text_codec_encoding(const ScrStr *codec); /* the codec's canonical encoding name: +1 string */
ScrStr *scr_text_decoder_new(const ScrStr *name, double flags); /* a STORED decoder: a fresh heap codec (+1) */
ScrStr *scr_text_decode_state(const ScrStr *codec, const ScrBytes *b, double stream);
void scr_text_mb_install(void); /* the multi-byte decoders (scr_text_mb.c, link-gated; emitted main calls it) */ /* decode with the state (stream keeps it) */
ScrStr *scr_text_decode_state_dyn(const ScrStr *codec, const ScrDyn *v, double stream);
ScrStr *scr_text_decode_end(const ScrStr *codec, double stream); /* decode() / decode(undefined) */
ScrStr *scr_text_decode_fresh(const ScrStr *name, double flags, const ScrBytes *b); /* composed stream: a fresh decoder */
ScrStr *scr_text_decode_fresh_dyn(const ScrStr *name, double flags, const ScrDyn *v);
ScrStr *scr_text_decode_opt_dyn(const ScrStr *codec, const ScrDyn *v);
bool scr_text_decoder_fatal(const ScrStr *codec);
bool scr_text_decoder_ignore_bom(const ScrStr *codec);

/* Buffer.from(string, enc): "utf8" copies the bytes; "hex" parses pairs
 * and stops at the first invalid/odd tail (Node-lenient); "base64" and
 * "base64url" decode the standard AND url-safe alphabets, skipping
 * invalid bytes (Node-lenient); "latin1"/"ascii" write each UTF-16
 * unit's low byte (astral code points contribute their two surrogates');
 * "utf16le" writes LE code units, surrogate pairs included. Borrows
 * both; +1 u8 result. Never throws. */
ScrBytes *scr_bytes_from_str(const ScrStr *s, const ScrStr *enc);
ScrStr *scr_dyn_to_string_range_dyn(const struct ScrDyn *d, const struct ScrDyn *enc, struct ScrDyn *start, struct ScrDyn *end, const ScrStr *what); /* d.toString(enc, start, end) with a run-time encoding (scr_json.c) */
ScrBytes *scr_bv_from_dyn_enc(const struct ScrDyn *v, const struct ScrDyn *enc); /* direct Buffer.from(value, encoding) over untyped operands: +1 bytes, NULL with the exception pending (scr_buffer_val.c, the value path) */
ScrBytes *scr_bv_from_dyn3(const struct ScrDyn *v, const struct ScrDyn *a1, const struct ScrDyn *a2); /* direct Buffer.from(arrayBuffer, byteOffset, length): +1 u8 view sharing the ArrayBuffer, NULL with the exception pending (scr_buffer_val.c) */
ScrBytes *scr_bv_from_dyn(const struct ScrDyn *v); /* direct Buffer.from(dyn): +1 u8 bytes, NULL with the exception pending (scr_buffer_val.c, the value path) */
ScrBytes *scr_bytes_arg_chk(const struct ScrDyn *v, const ScrStr *name); /* checked Uint8Array argument: +1 same payload, throws ERR_INVALID_ARG_TYPE (scr_json.c) */
ScrBytes *scr_crypto_input_bytes(const struct ScrDyn *v);
ScrBytes *scr_crypto_input_bytes_enc(const struct ScrDyn *v, const ScrStr *enc);
ScrStr *scr_text_decode_dyn(const ScrDyn *v); /* TextDecoder.decode over a checked-dynamic value (scr_json.c): +1 string, or NULL with the exception pending */
ScrBytes *scr_text_dest_dyn(const ScrDyn *v); /* encodeInto's dest over a checked-dynamic value (scr_json.c): +1 u8 bytes, or NULL with the exception pending */ /* hash/hmac update input: +1 u8 bytes, throws ERR_INVALID_ARG_TYPE (scr_json.c) */

/* Buffer.byteLength(string, enc) — enc NORMALIZED like from_str — and
 * Buffer.isEncoding(name) (case-insensitive over Node's alias set).
 * Borrow; never throw. */
double scr_bytes_byte_length_str(ScrStr *s, const ScrStr *enc);
bool scr_bytes_is_encoding(const ScrStr *s);
const char *scr_bytes_enc_canon(const ScrStr *s); /* canonical name, or NULL: the one run-time encoding normaliser (scr_bytes.c) */
ScrStr *scr_error_no_message(void);
extern ScrStrLit0 scr_error_absent_message; /* the address is the fact "no message argument" (see scr_error.c) */
#define SCR_ERROR_ABSENT_MESSAGE ((ScrStr *)&scr_error_absent_message)
ScrStr *scr_error_message_dyn(const struct ScrDyn *v); /* new Error(m) over an untyped m: the absent-message marker (a valid immortal empty string) for undefined, else JS ToString; NULL with the exception pending (scr_dyn_ext.c) */
double scr_buffer_byte_length_dyn(const struct ScrDyn *v, const struct ScrDyn *enc); /* Buffer.byteLength over an untyped value (scr_dyn_ext.c) */
bool scr_buffer_is_encoding_dyn(const struct ScrDyn *v); /* Buffer.isEncoding over an untyped value (scr_dyn_ext.c) */

/* equals / compare / indexOf-lastIndexOf / fill / copy / swap / write on
 * u8 bytes, Node-exact (corpus 1663). compare and copy take nargs — the
 * count of PRESENT index args (defaults skip validation like Node);
 * their ladders and fill/write's mirror validateOffset ('an integer',
 * then '>= 0 && <= max' — Node spells '&&' here) and copy's C++ ladder
 * (fractionals truncate silently; targetStart/sourceEnd check only
 * >= 0). indexOf coerces byteOffset (NaN = search everything) and steps
 * by `align` (2 for utf16le needles — matches land on even offsets).
 * fill repeats the pattern over [offset, end) and answers the RECEIVER
 * (+1, chaining); the string form zero-fills on an empty pattern where
 * the bytes form throws Node's TypeError. swap reverses w-byte groups in
 * place (+1 receiver; ERR_INVALID_BUFFER_SIZE off the width). write
 * encodes and truncates at unit boundaries (whole UTF-8 code points,
 * even utf16le lengths), returning the bytes written. concat_len
 * truncates/zero-pads the concatenation to the validated total. */
bool scr_bytes_equals(const ScrBytes *a, const ScrBytes *b);
double scr_bytes_compare(const ScrBytes *src, const ScrBytes *target, double nargs,
                         double ts, double te, double ss, double se);
/* Node's validateOffset ladder (buffer.js): non-integers (±Infinity and
 * NaN included) throw the 'an integer' ERR_OUT_OF_RANGE RangeError, the
 * rest the '>= 0 && <= max' render; max < 0 drops the upper bound.
 * Returns false after arming the pending throw. */
bool scr_bytes_validate_off(const char *name, double value, double max);
/* The checked-dynamic compare/equals validators (scr_bytes_io.c): Node's
 * argument ladder over dyn-boxed arguments — a non-bytes value throws
 * ERR_INVALID_ARG_TYPE with the API's own argument name ("buf1"/"buf2",
 * "otherBuffer", "target"), non-number offsets ERR_INVALID_ARG_TYPE
 * "of type number", out-of-range numbers the validateOffset RangeError;
 * an undefined offset takes its Node default. All arguments BORROWED. */
double scr_buffer_compare_chk(const ScrDyn *a, const ScrDyn *b);
ScrBytes *scr_buffer_concat_dyn(const ScrDyn *list);
ScrBytes *scr_buffer_concat_dyn_len(const ScrDyn *list, const ScrDyn *total);
bool scr_bytes_equals_chk(const ScrBytes *recv, const ScrDyn *other);
double scr_bytes_compare_chk(const ScrBytes *src, const ScrDyn *target,
                             const ScrDyn *ts, const ScrDyn *te,
                             const ScrDyn *ss, const ScrDyn *se);
/* new Buffer(number, encoding)'s string-arm type error (always throws;
 * borrowed). */
ScrBytes *scr_buffer_new_string_fail(const ScrDyn *got);
/* fs._toUnixTimestamp over a dyn time value: numeric strings and finite
 * numbers coerce (negatives answer now/1000), the rest throw Node's
 * ERR_INVALID_ARG_TYPE. Borrowed. */
double scr_fs_to_unix_timestamp(const ScrDyn *t);
/* The fs argument-validation ladders (the fs.*Chk libCalls): Node-order
 * validation over dyn values with Node's exact typed errors; a pass
 * meets the real operation where one exists (mkdtempSync, macOS
 * lchmodSync) or the compiler-rendered fence. All borrowed; the Chk
 * forms without results always leave an exception pending. */
ScrDyn *scr_fs_exists_async(const ScrDyn *path, const ScrDyn *cb);
/* The callback fs forms (lib/fs.js argument order; the operation runs one loop turn later) */
ScrDyn *scr_fs_read_file_cb(const ScrDyn *path, const ScrDyn *opts, const ScrDyn *cb);
/* The callback forms of writeFile, appendFile (flag default 'a'), mkdir,
 * unlink and rename (scr_dyn_ext.c): each runs its checks now and the
 * operation one loop turn later; all answer the dyn undefined (+1). */
ScrDyn *scr_fs_write_file_cb(const ScrDyn *path, const ScrDyn *data, const ScrDyn *opts, const ScrDyn *cb);
ScrDyn *scr_fs_append_file_cb(const ScrDyn *path, const ScrDyn *data, const ScrDyn *opts, const ScrDyn *cb);
/* writeFile/appendFile with options, sync and fs/promises (`append` picks the default flag). */
void scr_fs_write_file_opts(const ScrDyn *path, const ScrDyn *data, const ScrDyn *opts, bool append);
ScrPromise *scr_fsp_write_file_opts(const ScrDyn *path, const ScrDyn *data, const ScrDyn *opts, bool append);
ScrDyn *scr_fs_mkdir_cb(const ScrDyn *path, const ScrDyn *opts, const ScrDyn *cb);
ScrDyn *scr_fs_unlink_cb(const ScrDyn *path, const ScrDyn *cb);
ScrDyn *scr_fs_rename_cb(const ScrDyn *oldp, const ScrDyn *newp, const ScrDyn *cb);
ScrDyn *scr_fs_open_cb(const ScrDyn *path, const ScrDyn *flags, const ScrDyn *mode, const ScrDyn *cb, double argc);
ScrDyn *scr_fs_close_cb(const ScrDyn *fd, const ScrDyn *cb);
ScrDyn *scr_fs_write_cb(const ScrDyn *fd, const ScrDyn *buffer, const ScrDyn *a2, const ScrDyn *a3, const ScrDyn *a4, const ScrDyn *cb);
ScrDyn *scr_fs_chmod_cb(const ScrDyn *path, const ScrDyn *mode, const ScrDyn *cb);
ScrDyn *scr_fs_mkdtemp_cb(const ScrDyn *prefix, const ScrDyn *opts, const ScrDyn *cb);
ScrDyn *scr_fs_mkdtemp_sync_opts(const ScrDyn *prefix, const ScrDyn *opts);
/* fs.readdir / fs.readdirSync over the option forms (scr_dyn_ext.c): +1 dyn listing or NULL with the exception pending. */
ScrDyn *scr_fs_readdir_dyn(const ScrDyn *path, const ScrDyn *opts);
ScrDyn *scr_fs_readdir_cb(const ScrDyn *path, const ScrDyn *opts, const ScrDyn *cb);
ScrDyn *scr_fs_read_cb(const ScrDyn *fd, const ScrDyn *buffer, const ScrDyn *a2, const ScrDyn *a3,
                       const ScrDyn *a4, const ScrDyn *a5, double argc);
ScrDyn *scr_fs_lchmod_cb(const ScrDyn *path, const ScrDyn *mode, const ScrDyn *cb);
void scr_fs_opendir_chk(const ScrDyn *path, const ScrDyn *opts, const ScrStr *fence);
void scr_fs_watch_file_chk(const ScrDyn *path, const ScrDyn *listener, const ScrStr *fence);
ScrDyn *scr_fs_lchmod_sync_chk(const ScrDyn *path, const ScrDyn *mode);
ScrPromise *scr_fsp_lchmod_chk(const ScrDyn *path, const ScrDyn *mode);
ScrPromise *scr_fsp_readdir_dyn(const ScrDyn *path, const ScrDyn *opts); /* fs/promises.readdir(path, options): a settled promise of the dyn listing */
void scr_fs_stream_opts_chk(const ScrDyn *path, const ScrDyn *opts, const ScrStr *fence);
/* The checked-dynamic max-listeners ladders (scr_events_emitter.c). */
ScrEmitter *scr_emitter_set_max_chk(ScrEmitter *em, const ScrDyn *n);
void scr_emitter_set_default_max_chk(const ScrDyn *n, const ScrStr *name);
double scr_bytes_index_of(const ScrBytes *b, const ScrBytes *needle, double off, double align, bool fwd);
double scr_bytes_index_of_num(const ScrBytes *b, double v, double off, bool fwd);
ScrBytes *scr_bytes_fill(ScrBytes *b, const ScrBytes *pattern, double nargs, double offset, double end);
ScrBytes *scr_bytes_fill_num(ScrBytes *b, double v, double nargs, double offset, double end);
ScrBytes *scr_bytes_fill_str(ScrBytes *b, const ScrStr *s, const ScrStr *enc,
                             double nargs, double offset, double end);
double scr_bytes_copy_into(const ScrBytes *src, ScrBytes *dst, double nargs,
                           double ts, double ss, double se);
ScrBytes *scr_bytes_swap(ScrBytes *b, double width);
double scr_bytes_write_str(ScrBytes *b, const ScrStr *s, const ScrStr *enc,
                           double offset, double len, bool has_len);
/* buf.write with a RUN-TIME encoding string: the offset/length validate, then the
 * name normalises (scr_bytes_enc_canon) or throws ERR_UNKNOWN_ENCODING. Borrows. */
double scr_bytes_write_str_dyn(ScrBytes *b, const ScrStr *s, const ScrStr *enc,
                               double offset, double len, bool has_len);
ScrBytes *scr_bytes_concat_len(const ScrArr *list, double total);

/* Buffer.concat(list): list is a SCR_ELEM_BYTES array of u8 bytes values;
 * the result is one fresh copy of their concatenation. Borrows the list.
 * Never throws. */
ScrBytes *scr_bytes_concat(const ScrArr *list); /* +1 */

/* ── util.inspect (scr_inspect.c — linked ONLY when the program calls
 * util.inspect/format; see cc.ts) ─────────────────────────────────────
 * The runtime half of the static inspect rendering: the compiler
 * synthesizes one traversal helper per static type; these entries own
 * Node's exact scalar formatting and the layout engine (frames,
 * break-length, grid grouping) for the DEFAULT options. All arguments
 * BORROWED; ScrStr results +1. Nothing here throws.
 *
 * The frame protocol, mirroring Node's formatRaw: a non-empty composite
 * calls begin(recurse+1) (indentation +2, currentDepth), renders each
 * child to a string and entry()s it (is_num drives the grid's
 * padStart/padEnd order), then end(base, brace0, brace1, recurse+1,
 * array_extras, trailing_more) reduces to one string at the parent
 * indentation. Empty composites and depth placeholders never touch the
 * stack (the frontend emits their literals directly). */
ScrStr *scr_insp_f64(double x);   /* JS ToString, except -0 → "-0" */
ScrStr *scr_insp_str(ScrStr *s);  /* the quoting ladder + line splitting */
ScrStr *scr_insp_regex(ScrRegex *re);  /* /source/flags */
ScrStr *scr_insp_buffer(ScrBytes *b);  /* <Buffer aa bb ...>, 50-byte cap */
ScrStr *scr_insp_typed(ScrBytes *b, ScrStr *name); /* Name(n) [ ... ], any non-Buffer double view */
ScrStr *scr_insp_typed_big(ScrBytes *b, ScrStr *name); /* BigInt64/BigUint64 view, gated (scr_bigint_inspect.c) */
/* The stackless error form: [Name: message] / [Name], plus the stamped
 * code slot as its one extra property ({ code: 'X' }); [Name] beyond
 * depth when a code makes it composite. */
ScrStr *scr_insp_error(ScrError *e, double recurse, double depth);
ScrStr *scr_insp_error_x(ScrError *e, double recurse, double depth, const ScrStr *extra); /* + the rendered entries of a subclass's declared fields, joined by 0x1F */
/* The checked-dynamic tree: shape lives in the value, so the whole
 * traversal is here. dyn-boxed bytes render in the checked-dynamic tree's documented
 * Uint8Array identity. */
ScrStr *scr_insp_dyn(ScrDyn *d, double recurse, double depth);
/* A format argument's REST-ARG conversion: dyn strings pass verbatim,
 * everything else inspects. Never throws (console.log's conversion). */
ScrStr *scr_insp_dyn_s(ScrDyn *d, double depth);
/* Sets a FUNC box's kind code (SCR_FNK_*) to the compiler's proven value. */
ScrDyn *scr_dyn_fn_code_set(ScrDyn *d, unsigned code);
/* util.format %o: scr_insp_dyn_s with showHidden on function values. */
ScrStr *scr_insp_dyn_h(ScrDyn *d, double depth);
/* format's %s conversion, which is NOT the one above: an object carrying
 * its OWN toString is String()-converted rather than inspected (Node's
 * hasBuiltInToString test). MAY THROW — the toString is user code. */
ScrStr *scr_insp_fmt_s(ScrDyn *d, double depth);
/* ── BigInt ────────────────────── */
/* Arbitrary-precision integers, sign-magnitude over base-2^32 limbs (little
 * endian, no leading zero limbs, sign 0 iff n == 0). Refcounted like every
 * heap value; scr_bigint.c is compiled only for programs that use bigint.
 * Every producer returns +1 and BORROWS its operands. */
typedef struct ScrBigInt {
  size_t rc;
  int sign;
  size_t n;
  size_t cap;
  uint32_t limbs[];
} ScrBigInt;

/* A bigint LITERAL the compiler built at compile time: an immortal (rc == SIZE_MAX) static, so its +1 and every release are no-ops
 * and no parse or allocation happens at run time. Like SCR_STR_LIT it is an anonymous struct cast to `ScrBigInt *`; the static
 * assert keeps the layout single-sourced with the real type. n >= 1 (a zero literal still owns one limb slot). */
#define SCR_BIG_LIT(n) struct { size_t rc; int sign; size_t n_; size_t cap; uint32_t limbs[n]; }
_Static_assert(offsetof(ScrBigInt, limbs) == offsetof(SCR_BIG_LIT(1), limbs), "SCR_BIG_LIT layout");

ScrBigInt *scr_big_retain(ScrBigInt *b);
void scr_big_release(ScrBigInt *b);
ScrBigInt *scr_big_zero(void);
/* The literal's own spelling without the `n` suffix (decimal or 0x/0o/0b). */
ScrBigInt *scr_big_parse(const char *s, size_t len);
/* BigInt(number) — integral doubles only, RangeError otherwise. */
ScrBigInt *scr_big_from_f64(double v);
double scr_big_to_f64(const ScrBigInt *a);
ScrStr *scr_big_to_str(const ScrBigInt *a, double radix);
ScrBigInt *scr_big_add(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_sub(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_mul(const ScrBigInt *a, const ScrBigInt *b);
/* `/` and `%` TRUNCATE toward zero; both throw RangeError on a zero divisor. */
ScrBigInt *scr_big_div(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_rem(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_pow(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_neg(const ScrBigInt *a);
/* Shifts and bitwise act on the INFINITE two's-complement representation:
 * `>>` floors, `~x == -x - 1`, and negative operands are defined. */
ScrBigInt *scr_big_shl(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_shr(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_and(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_or(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_xor(const ScrBigInt *a, const ScrBigInt *b);
ScrBigInt *scr_big_not(const ScrBigInt *a);
/* BigInt.asIntN / BigInt.asUintN — the value modulo 2^bits, read signed
 * or unsigned. `bits` is ToIndex (RangeError outside it); throws
 * catchably and answers zero, the family's convention. */
ScrBigInt *scr_big_as_n(const ScrBigInt *a, double bits, bool is_signed);
/* The same two operations over checked-dynamic operands, in the spec's order:
 * ToIndex(bits) (its RangeError), then ToBigInt(value) (its TypeError), then
 * the operation. Borrows both; +1. Used when the value is not a bigint, so
 * the width and the value conversions cannot be sequenced by the caller. */
ScrBigInt *scr_big_as_n_dyn(const ScrDyn *bits, const ScrDyn *value, bool is_signed);
/* The low 64 bits of the infinite two's complement — ToBigUint64 and
 * ToBigInt64 both, which store the same bits. Never throws. */
uint64_t scr_big_low_u64(const ScrBigInt *a);
int scr_big_cmp(const ScrBigInt *a, const ScrBigInt *b);
bool scr_big_eq(const ScrBigInt *a, const ScrBigInt *b);
bool scr_big_truthy(const ScrBigInt *a);
void *scr_big_retain_v(void *b);
void scr_big_release_v(void *b);
/* The RUNTIME-arity twin for console.log(...args): space-joins the
 * checked-dynamic rest array through scr_insp_dyn_s at depth 2. */
ScrStr *scr_insp_dyn_spread(ScrDyn *arr);
/* util.format over a RUNTIME argument list (scr_inspect.c): Node's formatWithOptionsInternal
 * over the checked-dynamic array. Borrows arr; +1, or NULL with a pending exception. */
ScrStr *scr_insp_format(ScrDyn *arr);
#ifdef SCR_DYNAMIC
/* Island `any` (scr_inspect_island.c — linked when a --dynamic build's
 * IR carries insp.* libCalls): the scalar kinds render exactly (typeof
 * dispatch); composites THROW a catchable TypeError (callers are
 * compiler-emitted pending checks). */
ScrStr *scr_insp_jsval(ScrJsval *v, double recurse, double depth);
#endif
void scr_insp_begin(double recurse);
/* util.inspect options (scr_inspect.c): opts_push installs an options object
 * (NULL or any value keeps Node's defaults) as the active set and saves the
 * previous one; opts_pop restores it. opt_depth / opt_max_array read the
 * active depth and maxArrayLength (Infinity when unbounded). Borrowed input. */
void scr_insp_opts_push(const ScrDyn *o);
ScrDyn *scr_insp_styles_table(void); /* util.inspect.styles (a live table, +1); needs -DSCR_INSP_COLORS */
ScrDyn *scr_insp_colors_table(void); /* util.inspect.colors (+1) */
void scr_insp_custom_register(ScrDyn *stylize, ScrDyn *inspect);
void scr_insp_custom_release(void);
/* The exit audit's extension point: the inspect translation unit registers its release here when (and only when) it is linked
 * in; scr_console.c calls it through the pointer so a program without inspect never references the inspect TU. Defined in
 * scr_string.c, which every program links. */
extern void (*scr_audit_release_hook)(void);
ScrDyn *scr_insp_custom_opts(ScrDyn *stylize);
ScrStr *scr_insp_custom_result(ScrDyn *r, double recurse, double depth);
void scr_insp_opts_pop(void);
double scr_insp_opt_depth(void);
/* shown(n): entries a composite of n emits; rem(n): n - maxLength (tail when > 0). */
double scr_insp_shown(double n);
double scr_insp_rem(double n);
void scr_insp_entry(ScrStr *s, bool is_num);
/* Circular references, Node-exact (<ref *N> / [Circular *N]): the
 * compiler-emitted helpers over CYCLE-CAPABLE composites call circ_check
 * FIRST (a value already on the traversal stack answers its circular id,
 * assigned in discovery order — the caller renders scr_insp_circular and
 * descends no further), seen_push after begin, and ref_wrap around end's
 * result (pops the stack; values in the circular map gain the "<ref *N> "
 * prefix). State resets at each top-level value's first frame
 * (scr_insp_begin(1)). ref_wrap BORROWS s and returns +1. */
double scr_insp_circ_check(const void *v);
void scr_insp_seen_push(const void *v);
ScrStr *scr_insp_circular(double id);
ScrStr *scr_insp_ref_wrap(const void *v, ScrStr *s);
ScrStr *scr_insp_more_items(double remaining); /* "... N more items" */
ScrStr *scr_insp_key(ScrStr *k); /* bare-or-quoted property-name ladder; +1 */
ScrStr *scr_insp_end(ScrStr *base, ScrStr *b0, ScrStr *b1, double recurse,
                     bool array_extras, bool trailing_more);

/* The buf.read* / buf.write* numeric families on u8 bytes, Node-exact:
 * boundsError's ladder (non-integer offset → 'It must be an integer', a
 * buffer shorter than the width → 'Attempt to access memory outside
 * buffer bounds', otherwise the '>= 0 and <= max' render — big Received
 * values carry Node's underscore separators) and checkInt's value gate
 * for the integer writes (range first, widths past 4 bytes in the
 * '2 ** N' form; NaN passes and writes zeros). All catchable. Fixed
 * widths take a kind + littleEndian flag; the variable-width family
 * (read/writeUIntLE-style) validates byteLength (1-6) first, then value
 * (writes), then offset. Writes return offset + width; float kinds skip
 * the value gate entirely (any double stores, f32 rounds to nearest). */
typedef enum {
  SCR_BN_U8,
  SCR_BN_I8,
  SCR_BN_U16,
  SCR_BN_I16,
  SCR_BN_U32,
  SCR_BN_I32,
  SCR_BN_F32,
  SCR_BN_F64,
} ScrBytesNumKind;
double scr_bytes_read_num(const ScrBytes *b, double offset, ScrBytesNumKind kind, bool le);
bool scr_bytes_rw_check_pub(const ScrBytes *b, double offset, size_t width);
extern int (*scr_dyn_big_store_fn)(const ScrDyn *v, bool is_signed, uint64_t *bits, char *shown, size_t cap);
double scr_bytes_write_num(ScrBytes *b, double value, double offset, ScrBytesNumKind kind, bool le);
double scr_bytes_read_var(const ScrBytes *b, double offset, double byte_length, bool sign, bool le);
double scr_bytes_write_var(ScrBytes *b, double value, double offset, double byte_length, bool sign, bool le);

/* fs.readFileSync(path) [no encoding] / writeFileSync(path, buf) — the
 * Buffer forms of scr_lib.c's utf8 pair, byte-exact and NUL-safe.
 * Failures THROW catchably (scr_fs_throw, Node-shaped messages). */
ScrBytes *scr_fs_read_file_bytes(ScrStr *path); /* +1 */
/* readFileSync's runtime-encoding form (scr_bytes_io.c's note): +1 dyn
 * value — a Buffer box for undefined/null, a string for utf8 — or NULL
 * with the exception pending. */
ScrDyn *scr_fs_read_file_sync_dyn(ScrStr *path, const ScrDyn *enc);
ScrBytes *scr_fs_read_fd_bytes(double fd);      /* +1; the fd form (scr_lib.c) */
void scr_fs_write_file_bytes(ScrStr *path, const ScrBytes *data);

/* fs/promises readFile(path) [no encoding]: the same read behind an
 * already-settled promise — failure REJECTS (catchable at the await). */
ScrPromise *scr_fsp_read_file_bytes(ScrStr *path); /* +1 */

/* crypto.randomBytes(n) → a real u8 Buffer. Out-of-range n THROWS Node's
 * RangeError catchably (same check as scr_crypto_random_string). */
ScrBytes *scr_crypto_random_bytes(double n);
ScrBytes *scr_crypto_random_fill_sync(ScrBytes *b, double offset, double size, bool has_size);
ScrDyn *scr_crypto_random_fill_dyn(ScrDyn *buf, double offset, double size, bool has_size);
/* crypto.getRandomValues(a) over a static integer typed array: fills it, answers it (+1). Throws Node's TypeMismatchError / QuotaExceededError. scr_webcrypto.c (gated). */
ScrBytes *scr_crypto_get_random_values(ScrBytes *b);
ScrPromise *scr_crypto_random_bytes_async(double n);
/* crypto.randomFill(buf, offset, size, cb): fills the range from the same
 * CSPRNG and defers `done` — the compiler's ZERO-argument thunk, which
 * already captured the callback and the (err, buf) arguments — onto the
 * CHECK phase, the station measured against Node (after the whole
 * tick/microtask checkpoint; scr_random_fill.c has the three candidates
 * and why the other two are wrong). A ZERO-length draw calls back in
 * line, which is Node's own answer. `has_size` false means the call
 * omitted the size and the fill runs to the end of the buffer (no numeric
 * sentinel can say that: every candidate is a value Node rejects with its
 * own error). Node's offset/size range errors, in Node's order, throw
 * catchably. `b` is borrowed and written through; `done` MOVES (the queue
 * takes it, the in-line arm calls and releases it, and a throwing path
 * releases it). */
void scr_crypto_random_fill_deferred(ScrBytes *b, double offset, double size,
                                     bool has_size, ScrClosure *done);
/* crypto.randomInt(min, max): a uniform integer in [min, max) by
 * rejection sampling; Node's range errors verbatim. */
double scr_crypto_random_int(double min, double max);
/* The two halves of randomInt: Node's range ladder (throws; true when the
 * range is admissible, `*range_out` = max - min) and the PURE draw the
 * worker pool runs (scr_crypto_async.c). */
bool scr_crypto_random_int_check(double min, double max, uint64_t *range_out);
double scr_crypto_random_int_draw(double min, uint64_t range);
/* The promisified forms ride the worker pool (scr_crypto_async.c): the
 * promise is PENDING on return and settles in the poll station. */
ScrPromise *scr_crypto_random_int_async(double min, double max);
/* PBKDF2-HMAC-SHA256 (RFC 8018) over scr_crypto_hmac_raw. Borrowed
 * inputs; +1 result. Throws Node's range errors. */
ScrBytes *scr_crypto_pbkdf2_sha256(const ScrBytes *password, const ScrBytes *salt,
                                   double iterations, double keylen);
/* PBKDF2's two halves: Node's range ladder (throws) and the PURE
 * derivation over raw pointers (no runtime object touched). */
bool scr_crypto_pbkdf2_sha256_check(double iterations, double keylen);
bool scr_crypto_pbkdf2_sha256_fill(const uint8_t *password, size_t pwlen, const uint8_t *salt, size_t saltlen,
                                   unsigned long iters, uint8_t *out, size_t want);
ScrPromise *scr_crypto_pbkdf2_sha256_async(const ScrBytes *password, const ScrBytes *salt,
                                           double iterations, double keylen); /* +1 */
/* HKDF-HMAC-SHA256 (RFC 5869) over the same one-shot HMAC. Borrowed
 * inputs; the result is the OPAQUE bytes flavor (+1), which is the
 * ArrayBuffer Node answers. Throws Node's length ladder. */
ScrBytes *scr_crypto_hkdf_sha256(const ScrBytes *ikm, const ScrBytes *salt,
                                 const ScrBytes *info, double keylen);

/* process.stdout/stderr.write(buf): the raw byte writes' Buffer overloads
 * (same streams and buffering as the string forms). Constantly true. */
bool scr_process_stdout_write_bytes(const ScrBytes *b);
bool scr_process_stderr_write_bytes(const ScrBytes *b);

/* The Node-shaped fs error thrower (scr_lib.c): formats "ENOENT: no such
 * file or directory, open 'x'" and throws it catchably. Shared with
 * scr_bytes.c's fs forms. */
void scr_fs_throw(int e, const char *op, const ScrStr *path);
/* The same error as a VALUE (+1), and its throw: the fs callback forms
 * deliver the value, the throwing forms throw it. */
ScrError *scr_fs_error_build(int e, const char *op, const ScrStr *path);
ScrError *scr_errno_error_build(int err_no, const char *code, const char *message, size_t len,
                                const char *syscall, const char *path, const char *dest);
void scr_throw_error_value(ScrError *e); /* takes its +1 */
void scr_throw_unhandled_event(ScrError *obj, ScrStr *msg, const char *code);
const char *scr_err_msg_code(const ScrStr *msg); /* the errno code a runtime message names, or NULL (scr_error.c) */

/* ── zlib (scr_zlib.c — compiled and linked with -lz only when the
 * program uses zlib, like scr_regex.c/libregexp; see cc.ts) ──────────
 * deflateSync/inflateSync over u8 bytes with Node's default options
 * (zlib format, default level/windowBits). deflate never throws (OOM
 * aborts); inflate of corrupt input THROWS Node's error catchably
 * ("incorrect header check", ...). Borrow their input; results +1. */
ScrBytes *scr_zlib_deflate(const ScrBytes *data);
ScrBytes *scr_zlib_inflate(const ScrBytes *data);
ScrBytes *scr_zlib_sync_dyn(double op, const ScrDyn *data, const ScrDyn *opts);
void scr_zlib_cb_dyn(double op, const ScrDyn *data, const ScrDyn *a1, const ScrDyn *a2);
/* The island's mode variants (0 zlib / 1 raw / 2 gzip; inflate adds
 * 3 = auto-detect) — scr_zlib_island.c bridges them into the embedded
 * engine's node:zlib shim. */
ScrBytes *scr_zlib_deflate_mode(const ScrBytes *data, double mode, double level);
ScrBytes *scr_zlib_inflate_mode(const ScrBytes *data, double mode);
/* node:zlib's gzip-container twins over the same codec (mode wrappers, so
 * each is ONE symbol taking just the data — the shape both backends map). */
ScrBytes *scr_zlib_gzip(const ScrBytes *data);
ScrBytes *scr_zlib_gunzip(const ScrBytes *data);
ScrBytes *scr_zlib_unzip(const ScrBytes *data);
/* The promisified twins (util.promisify): the codec runs synchronously
 * and answers an already-settled promise (the fs/promises stance). */
ScrPromise *scr_zlib_deflate_async(const ScrBytes *data);
/* The same, with node:zlib's { level } option honored (the level changes
 * the output bytes, so it is passed through rather than dropped). */
ScrPromise *scr_zlib_deflate_async_level(const ScrBytes *data, double level);
ScrPromise *scr_zlib_unzip_async(const ScrBytes *data);
/* The RAW twins: headerless DEFLATE (mode 1). */
ScrBytes *scr_zlib_deflate_raw(const ScrBytes *data);
ScrBytes *scr_zlib_inflate_raw(const ScrBytes *data);
ScrPromise *scr_zlib_deflate_raw_async(const ScrBytes *data);
ScrPromise *scr_zlib_inflate_raw_async(const ScrBytes *data);

/* ── node:zlib STREAMING decompression (scr_zlib_stream.c ─ its own TU,
 * linked only when a create* appears on the IR, because it bridges zlib
 * to scr_stream.c and a one-shot gunzipSync program must not owe the
 * linker the whole stream engine) ──────────────────────────
 * A Transform (+1) owning a z_stream that SURVIVES between writes, so a
 * deflate block split across chunk boundaries decompresses without the
 * caller ever holding the whole member. `mode` is scr_zlib_inflate_mode's
 * (0 zlib / 1 raw / 2 gzip / 3 auto-detect), so createInflate is 0,
 * createInflateRaw 1, createGunzip 2, createUnzip 3. Concatenated gzip
 * members are inflated in sequence (Node's gunzip does); a stream that
 * ends mid-member errors with Node's Z_BUF_ERROR "unexpected end of
 * file" at flush. */
/* The stream of any mode (0 inflate, 1 inflateRaw, 2 gunzip, 3 unzip, 4 deflate, 5 deflateRaw, 6 gzip) with Node's options
 * object (NULL = none). +1, or NULL with the throw pending. */
ScrStream *scr_zlib_create_stream(double mode, const ScrDyn *opts);
/* flush(kind, cb): kind < 0 is Node's default full flush. cb moves (NULL = none). */
void scr_zlib_flush(ScrStream *s, double kind, ScrClosure *cb);
void scr_zlib_params(ScrStream *s, double level, double strategy, ScrClosure *cb /*moves*/);
void scr_zlib_reset(ScrStream *s);
void scr_zlib_close(ScrStream *s, const ScrDyn *cb);
double scr_zlib_bytes_written(ScrStream *s);
/* The four the backends map, one symbol each over no arguments. */
ScrStream *scr_zlib_create_inflate(void);
ScrStream *scr_zlib_create_inflate_raw(void);
ScrStream *scr_zlib_create_gunzip(void);
ScrStream *scr_zlib_create_unzip(void);

void scr_zlib_island_install(void);

/* ── node:net (scr_net.c — compiled and linked ONLY when the program
 * uses the net surface, like scr_events.c; see cc.ts) ─────────────────
 * TCP servers and sockets over the unit's own readiness poller
 * (scr_platform.h: kqueue on macOS/BSD, epoll on Linux): refcounted handles
 * whose listeners MOVE in and drop at settlement (the ScrChild ownership
 * story), consumer-driven reads (the stdin discipline), deferred
 * 'listening'/'error'/'close' emits delivered by the loop's dispatch
 * hook. The emitted main calls scr_net_install() before %main; net-free
 * builds keep their exact link line. Full design note atop scr_net.c. */
typedef struct ScrNetServer ScrNetServer;
/* net.BlockList: a handle in the checked-dynamic tree. */
typedef struct ScrBlockList ScrBlockList;
ScrDyn *scr_net_blocklist_new(void);                /* +1 */
bool scr_net_blocklist_is(const ScrDyn *v);         /* net.BlockList.isBlockList */
typedef struct ScrNetSocket ScrNetSocket;
typedef void (*ScrNetConnFn)(ScrClosure *cb, ScrNetSocket *sock); /* sock +1 */
typedef void (*ScrNetDataFn)(ScrClosure *cb, ScrBytes *chunk);    /* borrowed */
/* A socket 'close' listener that asked for Node's `hadError` payload.
 * NULL in the adapter slot is the zero-argument shape. */
typedef void (*ScrNetCloseFn)(ScrClosure *cb, bool had_error);

/* The listener-list family (snapshot firing, once-before-run): owned by
 * scr_net.c, reused by scr_http.c for the request-body event lists. */
typedef struct {
  ScrClosure *cb; /* owned */
  void *fn;       /* adapter with the event's firing ABI */
  bool once;
} ScrNetL;

typedef struct {
  ScrNetL *ls;
  size_t n, cap;
} ScrNetLs;

void scr_net_ls_add(ScrNetLs *l, ScrClosure *cb, void *fn, bool once);
void scr_net_ls_drop(ScrNetLs *l);
size_t scr_net_ls_snapshot(ScrNetLs *l, ScrNetL **out);
void scr_net_fire0(ScrNetLs *l);
/* The receiver-binding twins: the emitting handle rides the pass as the
 * ambient receiver (scr_dyn_this_push — `this` in listener bodies).
 * `self` BORROWED; NULL binds undefined (= the plain spellings above). */
void scr_net_fire0_this(ScrNetLs *l, void *self, ScrDynHandleTag tag);
void scr_net_fire_err_this(ScrNetLs *l, ScrStr *msg, void *self, ScrDynHandleTag tag);

/* Protocol-layer (scr_http.c) hooks: a C-level connection consumer on
 * servers, and a C-level reader on sockets (counts as a consumer for
 * read-arming; the context BORROWS its socket and is freed with it). */
typedef void (*ScrNetNativeConnFn)(void *ctx, ScrNetSocket *sock);
typedef void (*ScrNetNativeDataFn)(void *ctx, const char *buf, size_t n);
typedef void (*ScrNetNativeEventFn)(void *ctx);
typedef bool (*ScrNetNativeErrFn)(void *ctx, ScrStr *msg); /* true = consumed */
void scr_net_server_set_native_conn(ScrNetServer *s, ScrNetNativeConnFn fn, void *ctx, void (*ctx_free)(void *));
/* The HTTP-parser ctx ALIAS: scr_http.c stamps its server ctx here so
 * late 'request' listener installs (scr_http_server_on_request) can
 * reach it even after a TLS wrap replaced the native-conn hook (the
 * https/http2 servers: scr_tls.c owns the native ctx, the http ctx sits
 * inside it). BORROWED — owned via the native-conn chain, valid while
 * the server lives; NULL on servers with no HTTP parser. */
void scr_net_server_set_http_ctx(ScrNetServer *s, void *ctx);
void *scr_net_server_get_http_ctx(ScrNetServer *s);
/* The protocol layer's settle hook: called once when the server settles
 * ('close' emitted, lists dropped) with the http_ctx alias — scr_http.c
 * drops its own request/upgrade/connect lists there (the settle-releases-
 * listeners story across the layer seam). */
void scr_net_server_set_proto_settle(ScrNetServer *s, void (*fn)(void *));
void scr_net_server_set_proto_close(ScrNetServer *s, void (*fn)(void *));
bool scr_net_server_settled(ScrNetServer *s); /* 'close' already emitted */
/* The dyn-dispatch hook for HTTP server events: scr_http.c registers it
 * at scr_http_dyn_install, and the netServer handle ops route
 * on('request', ...) (and future http events) through it — link gating
 * keeps scr_net.c from naming http entry points. Returns false for an
 * event the http layer does not model (the caller fences loudly). */
void scr_net_set_dynh_http_on(bool (*fn)(ScrNetServer *, const char *, const ScrDyn *, bool));
void scr_net_set_dynh_http_ls(ScrNetLs *(*fn)(ScrNetServer *, const char *));
void scr_net_sock_set_native_reader(ScrNetSocket *s, ScrNetNativeDataFn data, ScrNetNativeEventFn eof, ScrNetNativeEventFn closed, void *ctx, void (*ctx_free)(void *));
/* Node's http.Server#close() destroys IDLE connections (closeIdleConnections,
 * Node 19+). A protocol layer answers "is this connection idle?" for its
 * own ctx; the net layer asks it when a server closes. */
typedef bool (*ScrNetNativeIdleFn)(void *ctx);
void scr_net_sock_set_native_idle(ScrNetSocket *s, ScrNetNativeIdleFn idle);
size_t scr_net_epoch_now(void);

/* The upgrade handover: clear the reader's fn pointers, keep the ctx. */
void scr_net_sock_clear_native_reader(ScrNetSocket *s);
/* What Node itself listens for on this socket: nothing beyond a plain socket's, an HTTP server connection's, an HTTP
 * client socket's, or a pooled one's. */
enum { SCR_NET_ROLE_PLAIN, SCR_NET_ROLE_HTTP_SERVER, SCR_NET_ROLE_HTTP_CLIENT, SCR_NET_ROLE_HTTP_CLIENT_RESPONSE,
       SCR_NET_ROLE_HTTP_FREE,
       SCR_NET_ROLE_DIALED = 0x80 /* added to a role: a createConnection dialer made the socket, no Agent has it */ };
void scr_net_sock_set_role(ScrNetSocket *s, int role);
/* The accepting server (BORROWED; NULL on client sockets) — the protocol
 * layer's receiver for server-level fires ('request': this === server). */
ScrNetServer *scr_net_sock_server(ScrNetSocket *s);
/* socket.setEncoding(enc): utf8 flips 'data' delivery to strings (the
 * chunk-encoding window); real-but-unsupported encodings fence loudly;
 * unknown names throw Node's ERR_UNKNOWN_ENCODING. May throw. */
void scr_net_sock_set_encoding(ScrNetSocket *s, ScrStr *enc /*borrowed*/);
bool scr_net_sock_destroyed(ScrNetSocket *s); /* socket.destroyed */
void scr_net_sock_emit_free(ScrNetSocket *s); /* the HTTP client's 'free', on a connection it keeps */
bool scr_net_sock_writable(ScrNetSocket *s);  /* socket.writable */
void scr_net_sock_set_native_events(ScrNetSocket *s, ScrNetNativeEventFn timeout, ScrNetNativeErrFn err);
void scr_net_sock_write_native(ScrNetSocket *s, const char *buf, size_t n);
/* The protocol layer's deferred-emit hook: `pending` joins the loop's
 * liveness test, `sweep` runs at every net sweep top. */
void scr_net_set_proto_sweep(bool (*pending)(void), void (*sweep)(void));
void scr_net_fire_err(ScrNetLs *l, ScrStr *msg); /* unhandled => exit(1) */
/* The same fan-out carrying an EXPLICIT error object: an `(err) => …`
 * listener gets THAT object — identity, name, code and own properties
 * intact — instead of one rebuilt from the message text. Recognised by
 * the adapter pointer, so the shared (cb, ScrStr *) ABI is unchanged and
 * the always-linked units are untouched; see scr_net_fire_err_impl.
 * err borrowed; its message still travels the ABI, so a zero-parameter
 * listener and the no-listener exit path both read the right text. */
void scr_net_fire_err_obj(ScrNetLs *l, ScrError *err /*borrowed*/);
/* ...with the emitting handle bound as the ambient receiver, the
 * scr_net_fire_err_this shape. The teardown errors http owns are the
 * callers: they carry an errno code the MESSAGE adapter cannot recover
 * from their text ("aborted" contains no errno name), and a listener
 * that asked for the object must still see `this`. */
void scr_net_fire_err_obj_this(ScrNetLs *l, ScrError *err /*borrowed*/, void *self,
                                ScrDynHandleTag tag);

ScrNetServer *scr_net_server_retain(ScrNetServer *s);
void scr_net_server_release(ScrNetServer *s);
void *scr_net_server_retain_v(void *p);
void scr_net_server_release_v(void *p);
ScrNetSocket *scr_net_sock_retain(ScrNetSocket *s);
void scr_net_sock_release(ScrNetSocket *s);
void *scr_net_sock_retain_v(void *p);
void scr_net_sock_trace_v(void *o, ScrTraceVisit visit, void *ctx);
void scr_net_sock_release_v(void *p);

ScrNetServer *scr_net_create_server(ScrClosure *handler /*moves, nullable*/, ScrNetConnFn fn); /* +1 */
void scr_net_listen(ScrNetServer *s, double port, ScrClosure *cb /*moves, nullable*/);
/* listen({ port, host, ipv6Only }): host is an IP literal ("" = the
 * dual-stack any default); ipv6Only sets IPV6_V6ONLY before the bind. */
void scr_net_listen_opts(ScrNetServer *s, double port, ScrStr *host /*borrowed*/,
                          bool ipv6_only, ScrClosure *cb /*moves, nullable*/);
/* listen(port, host, backlog, callback) over run-time values (borrowed). */
void scr_net_listen_node(ScrNetServer *s, ScrDyn *port, ScrDyn *host, ScrDyn *backlog, ScrDyn *cb);
double scr_net_server_port(ScrNetServer *s); /* address().port */
/* address()'s null discriminator: Node answers the record while the handle
 * is bound, and null both before listen and after close. */
bool scr_net_server_listening(ScrNetServer *s);
ScrStr *scr_net_server_addr_ip(ScrNetServer *s);     /* +1 — address().address */
ScrStr *scr_net_server_addr_family(ScrNetServer *s); /* +1 — address().family */
void scr_net_server_close(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/);
/* The REAL close behind `wrapper.close.bind(wrapper)` — never consults
 * the override (the proxy-through idiom cannot recurse). */
void scr_net_server_close_direct(ScrNetServer *s, ScrClosure *cb /*moves, nullable*/);
/* wrapper.close = fn — the override MOVES in (a compiler-emitted
 * zero-arg wrapper); reassignment releases the old one. */
void scr_net_server_set_close_override(ScrNetServer *s, ScrClosure *ov /*moves*/);
void scr_net_server_on_error(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_net_server_on_close(ScrNetServer *s, ScrClosure *cb /*moves*/, bool once);
/* server.on('listening', cb): the deferred 'listening' list listen(port,
 * cb) rides — fires once per successful bind; late registrations on an
 * already-listening server never fire (Node's once-per-listen emit). */
void scr_net_server_on_listening(ScrNetServer *s, ScrClosure *cb /*moves*/, bool once);
void scr_net_server_on_connection(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once);
/* 'secureConnection' — the deferred-connection list (TLS handshake
 * timing); released unread on a server without deferral (a plain net
 * server never fires it, like Node). */
void scr_net_server_on_secure_connection(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once);
ScrNetSocket *scr_net_connect(double port, ScrStr *host /*borrowed, nullable*/, ScrClosure *cb /*moves, nullable*/); /* +1 */
/* connect with a validated autoSelectFamilyAttemptTimeout option: the
 * budget runs Node's validateInt32-from-1 ladder (ERR_OUT_OF_RANGE /
 * ERR_INVALID_ARG_TYPE) and is then inert — the single dial has nothing
 * to time. +1, or NULL with the throw pending. */
ScrNetSocket *scr_net_connect_attempt(double port, ScrStr *host /*borrowed*/, const ScrDyn *t /*borrowed*/);
ScrNetSocket *scr_net_connect_timed(double port, ScrStr *host /*borrowed, nullable*/, double ms, ScrClosure *cb /*moves, nullable*/); /* +1 */
/* net.connect/createConnection over a RUNTIME argument (a computed-key bag, a
 * value of unknown type): Node-order validation, then the dial. +1 socket, or
 * NULL with the exception pending. Borrowed. */
ScrNetSocket *scr_net_sock_connect_any(ScrNetSocket *s, const ScrDyn *a0, const ScrDyn *a1, const ScrDyn *a2);
ScrNetSocket *scr_net_connect_dyn(const ScrDyn *a0, const ScrDyn *a1, const ScrDyn *a2); /* net.connect(...args); trailing undefined = absent */
/* connect with a caller lookup (net.connect({ ..., lookup })): invokes
 * lookup(hostname, options, answer-closure) synchronously; answer_fn is
 * the emitted per-shape thunk that decodes the answer down to
 * scr_net_lookup_answer. Dials the answered addresses in order. */
/* Blocking first-answer hostname resolution for the CLIENT bridges (the
 * native fetch, the island's http/https client) — the dns.lookup
 * precedent: getaddrinfo at call time. +1: the resolved IP, or a retain
 * of `host` (already an IP literal / localhost / unresolvable — the dial
 * then delivers Node's exact getaddrinfo ENOTFOUND cause). */
/* connect(port, HOSTNAME) with Node's autoSelectFamily: getaddrinfo's
 * whole answer, dialed on Node's staggered attempt schedule (the
 * process-wide autoSelectFamilyAttemptTimeout per non-final candidate,
 * families alternating). The protocol clients that
 * dial by name use this instead of resolving first-answer themselves. */
ScrNetSocket *scr_net_connect_family(double port, ScrStr *host /*borrowed, nullable*/, const ScrDyn *family,
                                      ScrClosure *cb /*moves, nullable*/);
ScrNetSocket *scr_net_connect_host(double port, ScrStr *host /*borrowed, nullable*/,
                                    ScrClosure *cb /*moves, nullable*/);
ScrNetSocket *scr_net_connect_lookup(double port, ScrStr *host /*borrowed*/,
                                      ScrClosure *lookup /*moves*/, void *answer_fn); /* +1 */
void scr_net_lookup_answer(ScrClosure *self, bool has_err, ScrStr *msg /*borrowed, nullable*/,
                            ScrArr *ips /*borrowed, nullable*/);
void scr_net_lookup_answer_typed(ScrClosure *self, ScrUnion *err, ScrArr *addrs, int32_t null_tag, int64_t address_offset,
                                 void (*record_release)(void *));
void scr_net_sock_write_str(ScrNetSocket *s, ScrStr *data /*borrowed*/);
void scr_net_sock_write_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/);
void scr_net_sock_end(ScrNetSocket *s);
void scr_net_sock_end_str(ScrNetSocket *s, ScrStr *data /*borrowed*/);
void scr_net_sock_end_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/);
/* Checked-dynamic chunk forms (an untyped JS payload into a typed
 * socket): STR/BYTES dispatch; end() takes undefined/null as no chunk;
 * anything else throws Node's ERR_INVALID_ARG_TYPE chunk TypeError. */
void scr_net_sock_write_dynv(ScrNetSocket *s, const ScrDyn *d /*borrowed*/);
/* socket.destroy(err) from the static lowering: err borrowed; undefined or null destroys without an error (Node). */
void scr_net_sock_destroy_errv(ScrNetSocket *s, const ScrDyn *err);
void scr_net_sock_end_dynv(ScrNetSocket *s, const ScrDyn *d /*borrowed*/);
void scr_net_sock_destroy(ScrNetSocket *s);
/* Flow control (pause/resume — see the struct's flag comments), the
 * FIN-flushed destroy (destroySoon), TCP_NODELAY, the deferred write/
 * finish callbacks (write(chunk, cb) / end(cb) — sweep-fired), and the
 * counters/flags the compat surface reads. */
ScrNetSocket *scr_net_sock_pause(ScrNetSocket *s);            /* +1: chaining */
ScrNetSocket *scr_net_sock_resume(ScrNetSocket *s);           /* +1: chaining */
/* The http parser's backpressure on an unread message (not the program's pause()). */
void scr_net_sock_hold(ScrNetSocket *s, bool hold);
ScrNetSocket *scr_net_sock_set_nodelay(ScrNetSocket *s, bool enable); /* +1: chaining */
ScrNetSocket *scr_net_sock_idle_new(void); /* new net.Socket(): +1, no handle yet */
ScrNetSocket *scr_net_sock_connect(ScrNetSocket *s, double port, ScrStr *host /*borrowed, nullable*/); /* +1 */
ScrNetSocket *scr_net_sock_connect_cb(ScrNetSocket *s, double port, ScrStr *host /*borrowed, nullable*/, ScrClosure *cb /*moves, nullable*/); /* +1 */
ScrNetSocket *scr_net_sock_ref(ScrNetSocket *s); /* +1: chaining */
ScrNetServer *scr_net_server_ref(ScrNetServer *s); /* +1: chaining */
ScrNetServer *scr_net_server_unref(ScrNetServer *s); /* +1: chaining */
ScrNetSocket *scr_net_sock_unref(ScrNetSocket *s); /* +1: chaining */
ScrNetSocket *scr_net_sock_set_keepalive(ScrNetSocket *s, bool enable, double ms); /* +1: chaining */
ScrNetSocket *scr_net_sock_set_ref(ScrNetSocket *s, bool ref); /* +1: chaining */
void scr_net_sock_destroy_soon(ScrNetSocket *s);
void scr_net_sock_on_finish(ScrNetSocket *s, ScrClosure *cb /*moves*/);
void scr_net_sock_on_finish_opt(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_net_sock_on_write_flush(ScrNetSocket *s, ScrClosure *cb /*moves*/);
double scr_net_sock_bytes_written(ScrNetSocket *s);
bool scr_net_sock_readable(ScrNetSocket *s);
/* The deferred dial (the http agent's maxSockets queue): the socket
 * registers "connecting" and buffers writes; dial_start runs the dial. */
ScrNetSocket *scr_net_connect_deferred(double port, ScrStr *host /*borrowed, nullable*/); /* +1 */
void scr_net_sock_dial_start(ScrNetSocket *s);
/* Node's getTimerDuration(msecs, name): negative / NaN / infinite throws
 * ERR_OUT_OF_RANGE (name is the option's), a value above 2^31-1 defers a
 * TimeoutOverflowWarning and clamps *ms. False with the throw pending. */
bool scr_net_timer_duration(double *ms, const char *name);
void scr_net_sock_set_timeout(ScrNetSocket *s, double ms);
/* The expression forms: the socket answers (+1); NULL with a throw pending. */
ScrNetSocket *scr_net_sock_set_timeout_ret(ScrNetSocket *s, double ms);
ScrNetSocket *scr_net_sock_set_timeout_on(ScrNetSocket *s, double ms, ScrClosure *cb /*moves*/);
void scr_net_sock_on_timeout(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
ScrStr *scr_net_sock_remote_address(ScrNetSocket *s); /* +1 or NULL (undefined arm) */
bool scr_net_sock_encrypted(ScrNetSocket *s); /* true = TLS transport (false maps to the undefined arm) */
void scr_net_sock_pipe(ScrNetSocket *src, ScrNetSocket *dst);
void scr_net_sock_on_data(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once);
void scr_net_sock_on_end(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_net_sock_on_close(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrNetCloseFn fn,
                            bool once);
void scr_net_sock_on_error(ScrNetSocket *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_net_sock_on_connect(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_net_sock_drop_readers(ScrNetSocket *s);
void scr_net_sock_on_established(ScrNetSocket *s, ScrClosure *cb /*moves*/);
/* The paused-mode surface (the demux path: once('readable') + read(1) +
 * unshift + emit('connection')). 'readable' listeners are consumers —
 * arrived bytes buffer in the receive buffer and the event announces
 * them (and EOF, where read answers NULL). read(n) answers exactly n
 * buffered bytes (+1) or NULL — Node's less-than-n answer; n <= 0 drains
 * everything. unshift returns bytes to the FRONT of the stream, ahead of
 * anything still in the kernel. emit('connection', sock) routes a socket
 * into another server's protocol layer — the TLS target's 'connection'
 * defers to its handshake, the http target's parser drains the buffered
 * peek first. */
void scr_net_sock_on_readable(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
ScrBytes *scr_net_sock_read_bytes(ScrNetSocket *s, double n); /* +1 or NULL */
void scr_net_sock_unshift_bytes(ScrNetSocket *s, ScrBytes *data /*borrowed*/);
void scr_net_sock_set_side(ScrNetSocket *s, double which, bool value);
ScrNetSocket *scr_net_sock_option(ScrNetSocket *s, double code, double value); /* +1 */
ScrNetSocket *scr_net_sock_block_list(ScrNetSocket *s, const ScrDyn *v);    /* +1, NULL = threw */
ScrNetServer *scr_net_server_block_list(ScrNetServer *s, const ScrDyn *v);  /* +1, NULL = threw */
void scr_net_server_emit_connection(ScrNetServer *srv, ScrNetSocket *sock /*borrowed*/);
void scr_net_data_thunk0(ScrClosure *cb, ScrBytes *chunk);
void scr_net_data_thunk_bytes(ScrClosure *cb, ScrBytes *chunk);
void scr_net_data_thunk_str(ScrClosure *cb, ScrBytes *chunk);
/* The dynCheck-adapted listener's flavor: boxes the chunk as a
 * Buffer-flavored dyn (toString decodes utf8, Node's 'data' payload). */
void scr_net_data_thunk_dyn(ScrClosure *cb, ScrBytes *chunk);
void scr_net_close_thunk_bool(ScrClosure *cb, bool had_error);
void scr_net_close_thunk_dyn(ScrClosure *cb, ScrDyn *had_error);
void scr_net_conn_thunk0(ScrClosure *cb, ScrNetSocket *sock);
void scr_net_conn_thunk_sock(ScrClosure *cb, ScrNetSocket *sock);
void scr_net_install(void);
/* Registers the netSocket handle-dispatch ops (SCR_DYNH_NET_SOCKET) —
 * emitted main() calls this alongside scr_net_install exactly when the
 * net unit is linked, so the always-linked dyn core never references
 * this unit's entry points. */
void scr_net_dyn_install(void);

/* ── the socket TRANSPORT hooks (scr_tls.c — compiled only into
 * TLS-using binaries; scr_net.c stays transport-agnostic through this
 * ops table). A transport sits UNDER the socket kind: reads and writes
 * redirect through xread/xwrite once installed (read(2)/write(2) shapes —
 * >0 bytes, 0 EOF, -1 with errno, EAGAIN meaning retry on readiness),
 * writes buffer until the handshake establishes, and readiness events
 * drive `handshake` until it answers done (1) or failed (-1 — the
 * transport reports the failure itself via scr_net_sock_transport_error
 * first, Node-shaped message or NULL for the server's silent
 * tlsClientError default). `on_established` (nullable) lets a protocol
 * layer attach AFTER the handshake (the https parser); `pending` answers
 * whether decrypted bytes sit buffered inside the transport (the sweep
 * drains them — the poller can't see bytes that already left the kernel);
 * `shutdown_write` sends the close_notify before the FIN. The ops table
 * is static storage in the transport unit; tctx is freed via `free_fn`
 * when the socket handle dies. */
typedef struct ScrNetTransportOps {
  ssize_t (*xread)(void *tctx, char *buf, size_t n);
  ssize_t (*xwrite)(void *tctx, const char *buf, size_t n);
  int (*handshake)(void *tctx);
  void (*on_established)(void *tctx);
  bool (*pending)(void *tctx);
  void (*shutdown_write)(void *tctx);
  /* sends what the transport has taken and not yet put on the wire: 0 when nothing is left, -1 with errno otherwise (EAGAIN:
   * the transport has armed the writer) */
  int (*drain)(void *tctx);
  /* NAMED free_fn, NOT free, and the reason is mechanical rather than
   * stylistic: tests/perf/prof/scr_prof.h interposes the allocator with
   * `#define free(p) ...`, and the C preprocessor cannot tell a member
   * access from a call - so `ops->free(ctx)` expanded to
   * `ops->scr_prof_free(ctx, "file:line")` and scr_net.c did not compile
   * under any profiling lane. This was the only such collision in the
   * runtime, and ScrCycHdr already spells the same idea free_fn. */
  void (*free_fn)(void *tctx);
  /* optional: runs after the socket's 'connect' listeners (the secureConnect
   * event) at establishment, the point a TLS client's deferred 'session'
   * event is delivered (Node flushes its pending session after secureConnect). */
  void (*after_connect)(void *tctx);
  /* the cycle collector's view of the transport's own listeners: `trace` visits them, `forget` empties the lists without
   * releasing, before free_fn, when the collector took the socket */
  void (*trace)(void *tctx, ScrTraceVisit visit, void *ctx);
  void (*forget)(void *tctx);
  /* the socket is closed and its 'close' delivered: give back everything that moves bytes and keep what is still asked */
  void (*release)(void *tctx);
} ScrNetTransportOps;
void scr_net_sock_set_transport(ScrNetSocket *s, const ScrNetTransportOps *ops, void *tctx);
int scr_net_sock_fd(ScrNetSocket *s);
/* whether Node would still hold a handle: false once the socket is destroyed or closed */
bool scr_net_sock_has_handle(ScrNetSocket *s);
/* Drain up to n bytes of the socket's receive buffer (peeked/unshifted
 * bytes — the demux path); consumers call it before the fd. */
size_t scr_net_sock_take_buffered(ScrNetSocket *s, char *buf, size_t n);
/* What one writable event sends before the poller runs again, and what a large TLS write gathers into one send. */
#define SCR_NET_FLUSH_PER_EVENT ((size_t)64 * 1024)
/* Arm the write filter for a handshake send that hit EAGAIN. */
void scr_net_sock_transport_want_write(ScrNetSocket *s);
/* The socket's transport context, guarded by the ops table identity —
 * NULL when the socket carries no transport or a different one (the SNI
 * answer path re-finds its engine from the boxed socket). */
void *scr_net_sock_transport_ctx_for(ScrNetSocket *s, const ScrNetTransportOps *ops);
/* Re-drive a parked handshake (the asynchronous SNI answer arrived —
 * no fd readiness is coming: the client is waiting for the ServerHello). */
void scr_net_sock_transport_resume(ScrNetSocket *s);
/* Replay raw bytes at the FRONT of the receive buffer — the SNI
 * pre-parse handing the consumed ClientHello back to the TLS bio. */
void scr_net_sock_replay(ScrNetSocket *s, const char *data, size_t len);
/* Transport-level failure: msg (borrowed, Node's message shape) defers
 * 'error' + teardown to the sweep; NULL tears down silently — Node's
 * default for an unhandled server-side handshake failure. */
void scr_net_sock_transport_error(ScrNetSocket *s, const char *msg);
/* The same failure carrying its Error object (tls.connect's checkServerIdentity):
 * listeners receive `e` (moved) with its code. */
void scr_net_sock_transport_error_obj(ScrNetSocket *s, ScrError *e);
ScrError *scr_net_sock_pending_obj(ScrNetSocket *s);
/* Defer the server's 'connection' listeners to handshake completion —
 * tls.createServer's handler is the 'secureConnection' event, fired with
 * the socket only once the TLS layer stands (Node's timing). */
void scr_net_server_defer_connections(ScrNetServer *s);
/* The current native-connection hook (the https wrapper reads the http
 * parser installer it is about to wrap). */
void scr_net_server_get_native_conn(ScrNetServer *s, ScrNetNativeConnFn *fn, void **ctx, void (**ctx_free)(void *));

/* ── the checked-dynamic TLS-member hooks (scr_tls.c registers them when
 * linked — scr_net.c stays TLS-agnostic, the dynh_http_on precedent).
 * Each answers whether it HANDLED the member: `get` fills *out (+1, or
 * NULL for the undefined arm) for TLSSocket property reads (authorized,
 * authorizationError); `on` registers TLS event names ('secureConnect');
 * `invoke` claims TLSSocket method names (the honest per-member fences
 * for the not-yet-modeled surface). Unhandled members fall through to
 * the plain-socket dispatch unchanged. */
typedef struct ScrNetDynhTlsHooks {
  bool (*get)(ScrNetSocket *s, const char *key, struct ScrDyn **out);
  bool (*on)(ScrNetSocket *s, const char *event, const struct ScrDyn *cb, bool once);
  bool (*invoke)(ScrNetSocket *s, const char *method, struct ScrDyn *const *args, size_t argc,
                 struct ScrDyn **out);
} ScrNetDynhTlsHooks;
void scr_net_set_dynh_tls(const ScrNetDynhTlsHooks *hooks);

/* ── node:tls + node:https (scr_tls.c — compiled and linked, with the
 * vendored mbedTLS archive, only when the program uses them; design
 * note atop the file). tls.createServer returns an ORDINARY
 * ScrNetServer whose handler fires as 'secureConnection' (post-
 * handshake) with a socket that behaves exactly like a net socket;
 * https.createServer is http.createServer over the same transport;
 * https.request is the http client dialed through a client transport
 * (port 443 default, `ca` / rejectUnauthorized for local-CA flows —
 * cert/key/ca all arrive as borrowed PEM bytes). */
ScrNetServer *scr_tls_create_server(const char *cert, size_t cert_len, const char *key, size_t key_len, ScrClosure *handler /*moves, nullable*/, ScrNetConnFn fn); /* +1 */

/* ── RUNTIME tls/https options records (the divergence-66 stance: a
 * non-literal options value reads its members at runtime; members whose
 * literal forms are compile fences become runtime gates that THROW the
 * catchable fence instead of behaving differently; undocumented keys
 * drop exactly like Node drops them). cert/key values are PEM strings,
 * Buffers, or one-element arrays of those; `ca` (client side)
 * concatenates array entries into one trust-anchor bundle. The *_dyn
 * creators walk a dyn options record (the checked-dynamic JS lane's
 * shape) and mint the same servers the literal path mints; NULL returns
 * carry a pending exception. scr_tls_pem_from_dyn is the literal path's
 * runtime-valued cert/key extraction (`what` names the fence). */
ScrBytes *scr_tls_pem_from_dyn(const struct ScrDyn *v, const char *what); /* +1 or NULL+pending */
ScrNetServer *scr_tls_create_server_dyn(const struct ScrDyn *opts /*borrowed*/, ScrClosure *handler /*moves, nullable*/, ScrNetConnFn fn); /* +1 or NULL+pending */
/* The https twin (its ScrHttpReqFn parameter is declared with the http
 * section below): scr_https_create_server_dyn. */

/* ── tls.connect (scr_tls.c): the TLS client socket. Dials TCP like
 * net.connect and installs the client transport; the callback (and the
 * socket's 'connect'/'secureConnect' listeners) fires post-handshake —
 * Node's secureConnect timing. `port` < 0 reads the port from the
 * options record; `host` NULL/empty reads host (default "localhost").
 * Implemented option members: port, host, rejectUnauthorized (default
 * true; false runs the handshake with verification RECORDED, so
 * socket.authorized / authorizationError answer Node's split), ca,
 * servername (the SNI + verify name). Every other documented member
 * throws the runtime fence when present; unknown keys drop. */
ScrNetSocket *scr_tls_connect_dyn(double port, ScrStr *host /*borrowed, nullable*/, const struct ScrDyn *opts /*borrowed, nullable*/, ScrClosure *cb /*moves, nullable*/); /* +1 or NULL+pending */

/* The TLSSocket member surface on the socket kind (all no-ops / honest
 * defaults on plain sockets): authorized answers Node's verify verdict
 * (false on servers and unverified clients), auth_error the verify-
 * failure CODE STRING (+1; NULL = Node's null), on_secure_connect
 * registers at the establishment-fired conn list (released unread on a
 * plain socket — the event never fires there, like Node), on_session
 * registers the received-ticket event (fires once with the serialized
 * session as a Buffer; `fn` is the data-listener adapter ABI). */
bool scr_tls_sock_authorized(ScrNetSocket *s);
/* TLSSocket.isSessionReused() / getSession(): resumption of the offered session
 * (tls.connect's `session`). getSession answers +1 bytes or NULL (undefined). */
bool scr_tls_sock_session_reused(ScrNetSocket *s);
/* true when the connection was made by the first dial attempt (scr_net.c) */
bool scr_net_sock_first_attempt(ScrNetSocket *s);
/* send(2) with SIGPIPE suppressed (a closed peer is EPIPE, not a signal) */
ssize_t scr_net_write_nosig(int fd, const void *buf, size_t len);
ScrBytes *scr_tls_sock_get_session(ScrNetSocket *s);
/* TLSSocket.getPeerCertificate(detailed): the peer certificate object (+1), or {} */
ScrDyn *scr_tls_sock_peer_cert(ScrNetSocket *s, bool detailed);
ScrStr *scr_tls_sock_auth_error(ScrNetSocket *s); /* +1 or NULL */
void scr_tls_sock_on_secure_connect(ScrNetSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_tls_sock_on_session(ScrNetSocket *s, ScrClosure *cb /*moves*/, void *fn, bool once);

/* ── h2 over TLS (scr_tls.c ↔ scr_http2.c): the ALPN=h2 server wrap and
 * the https-authority client wrap. scr_http2.c calls both directly —
 * every http2-using binary links the TLS unit (the moduleUsesTls
 * switch), so no registration indirection is needed. */
void scr_tls_server_wrap_h2(ScrNetServer *s, const char *cert, size_t cert_len, const char *key, size_t key_len, ScrNetNativeConnFn h2_conn, void *h2_ctx /*moves*/, void (*h2_ctx_free)(void *));
void scr_tls_h2_client_wrap(ScrNetSocket *sock, ScrStr *host /*borrowed*/, bool reject_unauthorized, const char *ca /*borrowed, len 0 = none*/, size_t ca_len);

/* ── tls.SecureContext + the SNI callback (scr_tls.c) ─────────────────
 * A SecureContext is an opaque refcounted parsed cert/key pair
 * (tls.createSecureContext({ cert, key })). A server created with an
 * SNI callback parses each connection's ClientHello for the server_name
 * extension BEFORE the mbedTLS handshake begins (the callback may answer
 * asynchronously — cert generation on demand is the portless flow — and
 * mbedTLS's own f_sni must answer synchronously, so the runtime resolves
 * the name first and replays the hello bytes into the bio), invokes the
 * JS callback with (servername, answer-closure), and resumes the
 * handshake when scr_tls_sni_answer arrives: has_err tears the socket
 * down silently (Node's 'tlsClientError' default), a ctx serves its
 * cert/key via mbedtls_ssl_set_hs_own_cert, NULL serves the default
 * pair. `answer_fn` is the emitted per-shape thunk that decodes the
 * callback's program-interned unions down to this call — it becomes the
 * minted answer closure's fn (caps[0] boxes the socket). Connections
 * whose ClientHello carries no server_name skip the callback and serve
 * the default pair, exactly Node. */
typedef struct ScrSecureCtx ScrSecureCtx;
ScrSecureCtx *scr_tls_create_secure_context(const char *cert, size_t cert_len, const char *key, size_t key_len); /* +1 */
/* createSecureContext over a RUNTIME options record: Node's typed option
 * validations first, then the pem walk (+1, or NULL with the exception
 * pending). Borrowed. */
ScrSecureCtx *scr_tls_create_secure_context_dyn(const ScrDyn *opts);
/* tls.getCACertificates over a run-time value (scr_tls_ca.c): validateString,
 * then the real answer; +1 or NULL with the exception pending. */
struct ScrArr *scr_tls_ca_get_dyn(const ScrDyn *type);
/* tls.checkServerIdentity(hostname, cert) (Node's algorithm): undefined on a
 * match, else the ERR_TLS_CERT_ALTNAME_INVALID error object. +1, or NULL with
 * an exception pending (the malformed-altnames format error). Borrows both. */
ScrDyn *scr_tls_check_server_identity_dyn(const ScrStr *host, const ScrDyn *cert);
/* ── AbortSignal ──────────────────────────────────────────────────────
 * The fetch-cancellation slice's handle. Present so that a signal has a
 * TYPE: it is almost always an optional field on an options record the
 * program never reads, and without a representation those records (and
 * every class holding one) cannot compile at all.
 *
 * The value surface is not lowered yet -- the statics, the instance
 * members and AbortController all fence in the frontend -- so nothing
 * constructs one and these entry points exist for the ownership
 * bookkeeping a record field needs, nothing more. */
/* AbortController / AbortSignal (scr_abort.c — LINK-GATED on
 * moduleUsesAbortSignal: the unit is not in RUNTIME_SOURCES, so a binary
 * with no abortSignal/abortController-typed slot never carries it).
 *
 * BOTH handles are collector-headered, which is why they have real trace
 * entry points where the other opaque handles have none: a listener
 * closure that captures its own signal (or the controller owning it) is a
 * cycle ordinary code writes on purpose --
 *
 *     const onAbort = () => c.abort(signal.reason)
 *     signal.addEventListener('abort', onAbort, { once: true })
 *
 * -- and a refcount alone would leak it. The abort REASON is not traced:
 * no ScrDyn tracing exists anywhere in this runtime. */
typedef struct ScrAbortSignal ScrAbortSignal;
/* timers/promises setTimeout(delay, value, options) (scr_abort.c). kind: 0 f64 (num),
 * 1 bool (num != 0), 3 void, 4 ref (val owned, moved in; retain/release/trace are the
 * value type's helpers). sig nullable and borrowed; refed = Node's options.ref (default true). */
ScrPromise *scr_tp_set_timeout_v(double ms, int kind, double num, void *val,
                                 void *(*retain)(void *), void (*release)(void *), ScrTraceFn trace,
                                 ScrAbortSignal *sig, bool refed);
/* timers/promises setInterval as an async iterator (scr_tp_interval.c): open
 * arms the interval once at loop entry (sig borrowed, nullable); next returns
 * the promise for one tick (+1), rejecting with an AbortError on abort; close
 * clears the interval and releases the record (every loop exit). Handles are
 * the record address as f64. */
double scr_tp_interval_open(double ms, bool refed);
double scr_tp_interval_open_s(double ms, ScrAbortSignal *sig, bool refed);
ScrPromise *scr_tp_interval_next(double h);
void scr_tp_interval_close(double h);
/* The same close, answering a fulfilled promise for the for-await's awaited
 * IteratorClose (break, return, throw out of the body). */
ScrPromise *scr_tp_interval_close_p(double h);
bool scr_tp_interval_await_close(double h);
typedef struct ScrAbortController ScrAbortController;
ScrAbortSignal *scr_abort_signal_new(void);
ScrAbortSignal *scr_abort_signal_retain(ScrAbortSignal *s);
void scr_abort_signal_release(ScrAbortSignal *s);
void *scr_abort_signal_retain_v(void *p);
void scr_abort_signal_release_v(void *p);
void scr_abort_signal_trace_v(void *p, ScrTraceVisit visit, void *ctx);
bool scr_abort_signal_aborted(const ScrAbortSignal *s);
void scr_abort_signal_throw_if_aborted(const ScrAbortSignal *s); /* throws signal.reason when aborted */
ScrDyn *scr_abort_signal_reason(const ScrAbortSignal *s); /* +1 */
/* cb MOVES IN. A repeat of the same callback pointer is NOT a second
 * listener (EventTarget keys on (type, callback, capture)) and releases
 * it right back; so does an add after the abort already fired. */
void scr_abort_signal_add(ScrAbortSignal *s, ScrClosure *cb, bool once);
/* By callback IDENTITY, and it RELEASES the vector's reference — a remove
 * that only forgot the entry would keep the closure, and everything it
 * captured, alive forever. */
void scr_abort_signal_off(ScrAbortSignal *s, ScrClosure *cb);
/* A NATIVE 'abort' listener: a C function plus a borrowed context, kept in
 * the SAME vector as the JS listeners and carrying a sequence number off
 * the same counter, so it fires in true REGISTRATION order among them.
 * That ordering is observable and was measured against Node v25.9.0: a
 * user listener added BEFORE an http request reads req.destroyed === false
 * inside its own body, one added AFTER reads true, because Node's
 * ClientRequest registers its listener at construction. A hook fired
 * always-first or always-last gets one of those two cases wrong.
 *
 * ctx is BORROWED: the owner (scr_abort_http.c's client) holds the signal
 * +1 and removes its entry before it can die. Registration is keyed on
 * (fn, ctx) — a repeat is not a second listener, the JS rule. An add after
 * the abort has already fired is stored and never runs, exactly as the
 * closure form is; scr_abort_http.c never makes that call (it checks
 * `aborted` first, because Node destroys the request synchronously there).
 */
typedef void (*ScrAbortNativeFn)(void *ctx);
void scr_abort_signal_add_native(ScrAbortSignal *s, ScrAbortNativeFn fn, void *ctx);
void scr_abort_signal_off_native(ScrAbortSignal *s, ScrAbortNativeFn fn, void *ctx);
/* reason BORROWED; NULL or the dyn undefined mints the AbortError
 * DOMException (WebIDL legacy code 20). The FIRST abort wins: a second is
 * a no-op that does not change the reason. Fires listeners synchronously,
 * so it can leave an exception pending. */
void scr_abort_signal_abort(ScrAbortSignal *s, ScrDyn *reason);
ScrAbortController *scr_abort_controller_new(void);
/* AbortSignal.timeout(ms): +1; may throw ERR_OUT_OF_RANGE. AbortSignal.any(signals): +1; `signals` borrowed. */
ScrAbortSignal *scr_abort_signal_timeout(double ms);
ScrAbortSignal *scr_abort_signal_any(ScrArr *signals);
ScrAbortController *scr_abort_controller_retain(ScrAbortController *c);
void scr_abort_controller_release(ScrAbortController *c);
void *scr_abort_controller_retain_v(void *p);
void scr_abort_controller_release_v(void *p);
void scr_abort_controller_trace_v(void *p, ScrTraceVisit visit, void *ctx);
ScrAbortSignal *scr_abort_controller_signal(ScrAbortController *c); /* +1, stable identity */
void scr_abort_controller_abort(ScrAbortController *c, ScrDyn *reason);
/* Event (scr_event.c — LINK-GATED on moduleUsesEvent; the same gate defines
 * SCR_ABORT_EV for scr_abort.c, whose dispatch builds the abort Event).
 * Handle with a collector header: target/currentTarget are signals and a
 * listener can park the event in a closure the signal owns. Listener ABI
 * of an Event-taking closure: (closure, ScrEvent *) with the event +1
 * moved in. Members are Node v24.15's (see scr_event.c's header). */
typedef struct ScrEvent ScrEvent;
ScrEvent *scr_event_new(ScrStr *type, bool bubbles, bool cancelable, bool composed); /* type borrowed, +1 */
ScrEvent *scr_event_new_missing(void);                     /* throws ERR_MISSING_ARGS, NULL */
ScrEvent *scr_event_new_dyn(ScrStr *type, const ScrDyn *opts); /* both borrowed; may throw ERR_INVALID_ARG_TYPE, NULL */
ScrEvent *scr_event_new_abort(ScrAbortSignal *sig, bool dispatching); /* sig borrowed, +1 */
ScrEvent *scr_event_retain(ScrEvent *e);
void scr_event_release(ScrEvent *e);
void *scr_event_retain_v(void *p);
void scr_event_release_v(void *p);
void scr_event_trace_v(void *p, ScrTraceVisit visit, void *ctx);
void scr_event_end_dispatch(ScrEvent *e);
void scr_event_listener_returned(ScrEvent *e);
bool scr_event_stopped_immediate(const ScrEvent *e);
ScrStr *scr_event_type(const ScrEvent *e); /* +1 */
bool scr_event_default_prevented(const ScrEvent *e);
bool scr_event_cancelable(const ScrEvent *e);
bool scr_event_bubbles(const ScrEvent *e);
bool scr_event_composed(const ScrEvent *e);
bool scr_event_is_trusted(const ScrEvent *e);
double scr_event_timestamp(const ScrEvent *e);
double scr_event_phase(const ScrEvent *e);
bool scr_event_cancel_bubble(const ScrEvent *e);
bool scr_event_return_value(const ScrEvent *e);
ScrAbortSignal *scr_event_target(const ScrEvent *e);         /* +1, NULL when unset */
ScrAbortSignal *scr_event_current_target(const ScrEvent *e); /* +1, NULL when unset */
bool scr_event_has_target(const ScrEvent *e);
bool scr_event_has_current_target(const ScrEvent *e);
ScrArr *scr_event_composed_path(const ScrEvent *e);          /* +1 */
void scr_event_prevent_default(ScrEvent *e);
void scr_event_stop_propagation(ScrEvent *e);
void scr_event_stop_immediate(ScrEvent *e);
void scr_event_set_cancel_bubble(ScrEvent *e, bool v);
void scr_event_set_return_value(ScrEvent *e, bool v);
void scr_event_init(ScrEvent *e, ScrStr *type, bool bubbles, bool cancelable);
void scr_event_missing_type(void);
/* An Event-taking 'abort' listener (cb MOVES IN; resist = kResistStopPropagation). */
void scr_abort_signal_add_ev(ScrAbortSignal *s, ScrClosure *cb, bool once, bool resist);
ScrSecureCtx *scr_secure_ctx_retain(ScrSecureCtx *c);
void scr_secure_ctx_release(ScrSecureCtx *c);
void *scr_secure_ctx_retain_v(void *p);
void scr_secure_ctx_release_v(void *p);
/* Registers the SecureContext handle ops (SCR_DYNH_SECURE_CTX); emitted into main() exactly
 * when the tls surface links (moduleUsesTls, cc.ts's gate). */
void scr_tls_dyn_install(void);
/* Registers the KeyObject handle ops (SCR_DYNH_KEYOBJ); emitted into main()
 * whenever the program links scr_asym.c (moduleUsesAsym). */
void scr_keyobj_dyn_install(void);
ScrNetServer *scr_https_create_server_sni(const char *cert, size_t cert_len, const char *key, size_t key_len, ScrClosure *sni_cb /*moves, nullable*/, void *answer_fn); /* +1 */
void scr_tls_sni_answer(ScrClosure *self, bool has_err, ScrSecureCtx *ctx /*moves, nullable*/);

/* ── node:tls, the CA-store introspection slice (scr_tls_ca.c — its own
 * unit and link gate; plain PEM-block bookkeeping, NO mbedTLS, so a
 * getCACertificates-only binary never builds the archive; cc.ts also
 * compiles it whenever scr_tls.c does). The HOST bundle (the
 * /etc/ssl/cert.pem probe order scr_tls.c documents) stands in for both
 * Node's compiled-in Mozilla roots ('bundled', rootCertificates) and the
 * platform store ('system') — the established SEMANTICS divergence,
 * extended to introspection; 'extra' reads NODE_EXTRA_CA_CERTS. Arrays
 * are cached per type (+1 retained answers each call — Node's own
 * caching, and the identity the suite pins with strictEqual). */
ScrArr *scr_tls_ca_get(ScrStr *type); /* +1; throws ERR_INVALID_ARG_VALUE on unknown types */
ScrArr *scr_tls_ca_root(void);        /* +1; === getCACertificates("bundled") */
/* Replaces the 'default' set: entries filter to their PEM certificate
 * blocks (deduped byte-exactly — Node dedupes by X509 identity); a
 * non-empty array yielding no blocks throws Node's
 * ERR_CRYPTO_OPERATION_FAILED and leaves the set unchanged. Borrows. */
void scr_tls_ca_set_default(ScrArr *certs);
/* scr_tls.c's anchor consult: true iff setDefaultCACertificates ran;
 * *pem/*len then carry the concatenated NUL-terminated blocks (len 0 =
 * the empty set — verification fails, Node's own consequence), and *gen
 * a counter that bumps per set so the parsed chain re-parses on change. */
bool scr_tls_ca_default_override(const char **pem, size_t *len, uint64_t *gen);

/* ── node:http, the server slice (scr_http.c — compiled only when the
 * program uses it; rides scr_net.c wholesale, design note atop the
 * file). http.createServer returns an ORDINARY ScrNetServer (listen/
 * close/address/'error' reuse the net surface); req/res are lean
 * refcounted handles, listeners dropping at settlement like sockets. */
typedef struct ScrHttpReq ScrHttpReq;
typedef struct ScrHttpRes ScrHttpRes;
typedef void (*ScrHttpReqFn)(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res); /* both +1 */
/* 'upgrade' listeners, both sides: (req-or-res, socket, head) — all +1.
 * The parser steps aside (native reader cleared) and the socket is the
 * listener's raw stream; `head` carries bytes read past the 101/request
 * head. Requests with Connection: upgrade + an Upgrade header fire the
 * server list INSTEAD of 'request'; a 101 response fires the client list
 * INSTEAD of 'response'; either side with NO listener destroys the
 * socket, Node's default. */
typedef void (*ScrHttpUpgradeFn)(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);

ScrHttpReq *scr_http_req_retain(ScrHttpReq *r);
void scr_http_req_release(ScrHttpReq *r);
void *scr_http_req_retain_v(void *p);
void scr_http_req_release_v(void *p);
ScrHttpRes *scr_http_res_retain(ScrHttpRes *r);
void scr_http_res_release(ScrHttpRes *r);
void *scr_http_res_retain_v(void *p);
void scr_http_res_release_v(void *p);

/* ── the h2 compat seam (scr_http.c ⇄ scr_http2.c) ─────────────────────
 * Http2ServerRequest/Http2ServerResponse ARE the req/res handles above;
 * scr_http2.c (linked only when the real h2 surface is used) installs
 * the transport vtable — response write paths become HEADERS/DATA
 * frames — and the request-registration hook that routes
 * server.on("request", ...) on an h2-tagged server ctx to the h2
 * request list. scr_http.c links WITHOUT scr_http2.c, so the seam is a
 * pointer pair, never a hard symbol reference in that direction. */
typedef struct ScrHttpH2Ops {
  void *(*retain)(void *stream);
  void (*release)(void *stream);
  /* Serialize + send the response HEADERS frame: :status first, then the
   * set headers (connection-specific names dropped, h2's rule), then the
   * implicit date unless add_date is false (res.sendDate = false). */
  void (*respond)(void *stream, double status, ScrStr *const *names,
                  ScrStr *const *values, size_t nheaders, bool add_date);
  void (*write)(void *stream, const char *data, size_t n);
  void (*end)(void *stream, const char *data, size_t n); /* DATA + END_STREAM */
  void (*destroy)(void *stream);                          /* res.destroy: RST */
} ScrHttpH2Ops;

void scr_http_set_h2_ops(const ScrHttpH2Ops *ops);
void scr_http_set_h2_request_hook(void (*hook)(void *h2ctx, ScrClosure *cb /*moves*/,
                                               void *fn, bool once));

/* The compat pair, built by scr_http2.c per server stream. */
ScrHttpReq *scr_http_h2_req_new(ScrNetSocket *sock /*borrowed, nullable*/,
                                 void *stream /*borrowed, nullable*/); /* +1 */
void scr_http_h2_req_line(ScrHttpReq *r, ScrStr *method /*borrowed, nullable*/,
                           ScrStr *url /*borrowed, nullable*/);
void scr_http_h2_req_header(ScrHttpReq *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/);
void scr_http_h2_req_data(ScrHttpReq *r, const char *data, size_t n);
void scr_http_h2_req_end(ScrHttpReq *r);
void scr_http_h2_req_aborted(ScrHttpReq *r);
void scr_http_h2_req_close(ScrHttpReq *r);
ScrHttpRes *scr_http_h2_res_new(ScrNetSocket *sock /*borrowed, nullable*/,
                                 void *stream /*borrowed*/); /* +1 */
void scr_http_h2_res_close(ScrHttpRes *r);
bool scr_http_h2_res_finished(ScrHttpRes *r);
void scr_http_req_on_aborted(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once);
ScrStr *scr_http_req_http_version(ScrHttpReq *r); /* +1 — "1.0"/"1.1"/"2.0" */
double scr_http_req_http_version_major(ScrHttpReq *r);
double scr_http_req_http_version_minor(ScrHttpReq *r);
bool scr_http_req_aborted_flag(ScrHttpReq *r);
bool scr_http_req_complete(ScrHttpReq *r);

/* Registers the httpReq/httpRes handle-dispatch ops (SCR_DYNH_HTTP_REQ /
 * SCR_DYNH_HTTP_RES) — emitted main() calls this exactly when the http
 * unit is linked (the scr_net_dyn_install story). */
void scr_http_dyn_install(void);

ScrNetServer *scr_http_create_server(ScrClosure *handler /*moves, nullable*/, ScrHttpReqFn fn); /* +1 */
/* createServer({ headersTimeout, requestTimeout, connectionsCheckingInterval }):
 * flags bit 1 = requestTimeout given, 2 = headersTimeout, 4 = interval. Throws
 * Node's ERR_OUT_OF_RANGE at construction for invalid values. */
void scr_http_server_set_timeouts(ScrNetServer *s, double req, double hdr, double interval,
                                  double flags);
/* The unguarded h2-only stream call: throws Node's exact catchable
 * TypeError (member read on undefined). Borrows; never returns. */
void scr_http2_stream_undef_call(ScrStr *member);
/* Late 'request' listener install (server.on/once("request", ...)) — the
 * http2 allowHTTP1 server's handler route (created handler-less), and
 * http.Server's 'request' event. Listeners resolve at REQUEST time (the
 * emit), Node's dispatch. On a server with no HTTP parser (a plain net
 * server) the closure releases unregistered: 'request' never fires
 * there, like Node. */
void scr_http_server_on_request(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpReqFn fn, bool once);
void scr_http_server_set_timeout(ScrNetServer *s, double ms, ScrClosure *cb /*moves, nullable*/);
double scr_http_server_get_timeout(ScrNetServer *s);
ScrNetServer *scr_net_server_set_timeout_ret(ScrNetServer *s, double ms, ScrClosure *cb /*moves, nullable*/); /* +1 */
double scr_net_server_timeout_get(ScrNetServer *s);
ScrNetServer *scr_http_server_keepalive_new_ret(ScrNetServer *s, double ms); /* +1 or NULL (throw pending) */
ScrNetServer *scr_net_server_keepalive_set_ret(ScrNetServer *s, double ms); /* +1 */
double scr_net_server_keepalive_get(ScrNetServer *s);
ScrStr *scr_http_req_url(ScrHttpReq *r);      /* +1 */
ScrStr *scr_http_req_method(ScrHttpReq *r);   /* +1 */
ScrStr *scr_http_req_header(ScrHttpReq *r, ScrStr *name /*borrowed*/); /* +1 or NULL (undefined arm) */
void scr_http_req_on_data(ScrHttpReq *r, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once);
/* req.pipe(dest): the IncomingMessage body streams into the destination;
 * natural end ends it (Node's pipe default). Declared below the client
 * typedef for the ClientRequest leg. */
void scr_http_req_pipe_res(ScrHttpReq *r, ScrHttpRes *dst /*borrowed*/);
void scr_http_req_pipe_sock(ScrHttpReq *r, ScrNetSocket *dst /*borrowed*/);
void scr_http_req_on_end(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once);
void scr_http_res_set_header(ScrHttpRes *r, ScrStr *name /*borrowed*/, ScrStr *value /*borrowed*/);
/* RFC 9110 token; Node's set of characters a field value or reason phrase may not hold. */
bool scr_http_is_token(const ScrStr *s);
bool scr_http_has_bad_char(const ScrStr *s);
void scr_http_res_write_head(ScrHttpRes *r, double status);
void scr_http_res_write_head_n(ScrHttpRes *r, double status, ScrArr *names /*borrowed*/, ScrArr *values /*borrowed*/);
/* writeHead with a CHECKED-DYNAMIC headers object (borrowed): OBJ
 * entries setHeader in insertion order (string/number values), then the
 * head goes out; undefined/null = the plain head; may throw. */
void scr_http_res_write_head_dyn(ScrHttpRes *r, double status, const ScrDyn *headers);
void scr_http_res_write_str(ScrHttpRes *r, ScrStr *data /*borrowed*/);
void scr_http_res_write_bytes(ScrHttpRes *r, ScrBytes *data /*borrowed*/);
void scr_http_res_end(ScrHttpRes *r);
/* socket.pipe(res): raw source chunks become response body writes; EOF
 * ends the response (the extended-CONNECT bridge leg). Borrows both. */
void scr_http_sock_pipe_res(ScrNetSocket *src, ScrHttpRes *dst /*borrowed*/);
void scr_http_res_end_str(ScrHttpRes *r, ScrStr *data /*borrowed*/);
void scr_http_res_end_bytes(ScrHttpRes *r, ScrBytes *data /*borrowed*/);
/* Checked-dynamic chunk forms (the scr_net_sock_write_dynv story). */
void scr_http_res_write_dynv(ScrHttpRes *r, const ScrDyn *d /*borrowed*/);
void scr_http_res_end_dynv(ScrHttpRes *r, const ScrDyn *d /*borrowed*/);
bool scr_http_res_headers_sent(ScrHttpRes *r);
/* The res member surface: statusCode (200 until assigned; inert once the
 * head went out), statusMessage (the reason phrase — assigned value, or
 * the code's default), the header CRUD trio, and end(cb)'s finish slot
 * (fires deferred once the body went out — the res 'close' precedent). */
double scr_http_res_status_get(ScrHttpRes *r);
void scr_http_res_status_set(ScrHttpRes *r, double status);
ScrStr *scr_http_res_status_msg_get(ScrHttpRes *r); /* +1 */
void scr_http_res_status_msg_set(ScrHttpRes *r, ScrStr *msg /*borrowed*/);
ScrStr *scr_http_res_get_header(ScrHttpRes *r, ScrStr *name /*borrowed*/); /* +1 or NULL */
bool scr_http_res_has_header_named(ScrHttpRes *r, ScrStr *name /*borrowed*/);
void scr_http_res_remove_header(ScrHttpRes *r, ScrStr *name /*borrowed*/);
void scr_http_res_on_finish(ScrHttpRes *r, ScrClosure *cb /*moves*/);
/* createServer({ joinDuplicateHeaders: true }): repeated request-header
 * names read back joined ", " (Node's option; the default keeps first). */
void scr_http_server_join_duplicate_headers(ScrNetServer *s);
void scr_http_handler_thunk0(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res);
void scr_http_handler_thunk1(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res);
void scr_http_handler_thunk2(ScrClosure *cb, ScrHttpReq *req, ScrHttpRes *res);
/* server.on("connect", ...) — HTTP CONNECT, the upgrade twin: fired
 * INSTEAD of 'request' for CONNECT-method requests with (req, socket,
 * head); no listener destroys the socket. */
void scr_http_server_on_connect(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn,
                                 bool once);
void scr_http_server_on_upgrade(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once);
ScrArr *scr_http_req_raw_headers(ScrHttpReq *r); /* +1 — [name, value, ...], arrival order/case */
ScrArr *scr_http_req_header_pairs(ScrHttpReq *r); /* +1 — lowercased names, the headers snapshot */
ScrStr *scr_http_req_status_message(ScrHttpReq *r); /* +1 or NULL (undefined arm: server request) */
void scr_http_upgrade_thunk0(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);
void scr_http_upgrade_thunk1(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);
void scr_http_upgrade_thunk2(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);
void scr_http_upgrade_thunk3(ScrClosure *cb, ScrHttpReq *req, ScrNetSocket *sock, ScrBytes *head);

/* The member follow-ups (statusCode / socket / resume / destroy / the
 * error+close listener slots on requests; destroy / close / the
 * flat-pairs writeHead on responses). */
double scr_http_req_status(ScrHttpReq *r); /* < 0 = the undefined arm (server request) */
ScrNetSocket *scr_http_req_socket(ScrHttpReq *r); /* +1 */
void scr_http_req_resume(ScrHttpReq *r);
/* pause()/resume() hold and drain 'data'/'end' delivery (the parser keeps
 * consuming; the drain rides the emit queue); setTimeout delegates to the
 * socket's idle timer; the flags back req.destroyed/req.readable. */
void scr_http_req_pause(ScrHttpReq *r);
void scr_http_req_set_timeout(ScrHttpReq *r, double ms, ScrClosure *cb /*moves, nullable*/);
ScrHttpReq *scr_http_req_set_timeout_ret(ScrHttpReq *r, double ms, ScrClosure *cb /*moves, nullable*/); /* +1 or NULL (throw pending) */
bool scr_http_req_destroyed_flag(ScrHttpReq *r);
bool scr_http_req_readable(ScrHttpReq *r);
/* flushHeaders/cork/uncork/writableCorked, the res.req backref, the
 * socket-delegated setTimeout, and write(chunk, cb)'s deferred callback. */
void scr_http_res_flush_headers(ScrHttpRes *r);
void scr_http_res_cork(ScrHttpRes *r);
void scr_http_res_uncork(ScrHttpRes *r);
double scr_http_res_writable_corked(ScrHttpRes *r);
bool scr_http_res_destroyed_flag(ScrHttpRes *r);
void scr_http_res_set_req(ScrHttpRes *r, ScrHttpReq *req /*borrowed, nullable*/);
void scr_http_res_set_timeout(ScrHttpRes *r, double ms, ScrClosure *cb /*moves, nullable*/);
ScrHttpRes *scr_http_res_set_timeout_ret(ScrHttpRes *r, double ms, ScrClosure *cb /*moves, nullable*/); /* +1 or NULL (throw pending) */
void scr_http_res_on_write_flush(ScrHttpRes *r, ScrClosure *cb /*moves*/);
/* req.setEncoding(enc) — the socket twin's contract; may throw. */
void scr_http_req_set_encoding(ScrHttpReq *r, ScrStr *enc /*borrowed*/);
void scr_http_req_destroy(ScrHttpReq *r);
void scr_http_req_destroy_err(ScrHttpReq *r, ScrError *err /*borrowed*/);
void scr_http_req_destroy_dyn(ScrHttpReq *r, ScrDyn *d /*borrowed*/);
void scr_http_req_on_error(ScrHttpReq *r, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_http_req_on_close(ScrHttpReq *r, ScrClosure *cb /*moves*/, bool once);
void scr_http_res_destroy(ScrHttpRes *r);
/* res.destroy(err): nothing on a ServerResponse observes err. */
void scr_http_res_destroy_err(ScrHttpRes *r, const void *err /*borrowed, unread*/);
void scr_http_res_on_close(ScrHttpRes *r, ScrClosure *cb /*moves*/, bool once);
void scr_http_res_write_head_pairs(ScrHttpRes *r, double status, ScrArr *pairs /*borrowed*/);

/* ── an IncomingMessage IN a Readable slot (scr_http_body.c) ───────────
 * Node's `class IncomingMessage extends stream.Readable` is ONE object;
 * here the two are different structs (ScrHttpReq vs ScrStream), so the
 * conversion is an ADAPTER, not the pointer reinterpret the Duplex
 * widening is. scr_http_req_body_stream answers a native Readable whose
 * source is the request's body — memoized on the request, so a second
 * conversion answers the first stream.
 *
 * The two slot accessors below are all scr_http.c knows about it: the
 * view is OPAQUE and frees itself through the callback it installed, so
 * scr_http.o references no scr_stream_* symbol and an http program that
 * never spells the conversion links without scr_stream.c (the
 * scr_http_pipe.c gate, mirrored). */
ScrStream *scr_http_req_body_stream(ScrHttpReq *r); /* +1 */
void *scr_http_req_body_view(ScrHttpReq *r);        /* borrowed; NULL until the first conversion */
/* attach installs BOTH callbacks: `settle` is called when the request
 * settles (the 'close' emit, where every listener list drops) and makes
 * the view give up its STREAM, which is what keeps the ring
 * request -> view -> stream -> user listener -> response -> connection
 * -> request from surviving the exchange; `freefn` runs at the
 * request's own free and clears the view's borrowed back-pointer. */
void scr_http_req_attach_body_view(ScrHttpReq *r, void *view, void (*settle)(void *),
                                    void (*freefn)(void *));

/* node:http, the CLIENT slice (http.request/http.get over the net client
 * machinery — connections are kept for requests with no agent only; the
 * wire head is Node's exactly). The response arrives as a ScrHttpReq. */
typedef struct ScrHttpClientReq ScrHttpClientReq;
typedef void (*ScrHttpRespFn)(ScrClosure *cb, ScrHttpReq *res); /* res +1 */
ScrHttpClientReq *scr_http_client_retain(ScrHttpClientReq *c);
void scr_http_client_release(ScrHttpClientReq *c);
void *scr_http_client_retain_v(void *p);
void scr_http_client_trace_v(void *o, ScrTraceVisit visit, void *ctx);
void scr_http_client_release_v(void *p);
ScrHttpClientReq *scr_http_request(ScrStr *host /*borrowed*/, double port,
                                    ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                    double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                    bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                    ScrHttpRespFn fn); /* +1 */
/* The createConnection form: conn_cb (a `() => net.Socket` closure) runs
 * once, synchronously, and supplies the exchange's socket. */
ScrHttpClientReq *scr_http_request_conn(ScrClosure *conn_cb /*moves*/, ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/, double timeout_ms, ScrArr *header_pairs /*borrowed*/, bool auto_end, ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn); /* +1 */
void scr_http_client_write_str(ScrHttpClientReq *c, ScrStr *data /*borrowed*/);
void scr_http_client_write_bytes(ScrHttpClientReq *c, ScrBytes *data /*borrowed*/);
void scr_http_client_end(ScrHttpClientReq *c);
void scr_http_client_end_str(ScrHttpClientReq *c, ScrStr *data /*borrowed*/);
void scr_http_client_end_bytes(ScrHttpClientReq *c, ScrBytes *data /*borrowed*/);
/* Checked-dynamic chunk forms (the scr_net_sock_write_dynv story). */
void scr_http_client_write_dynv(ScrHttpClientReq *c, const ScrDyn *d /*borrowed*/);
void scr_http_client_end_dynv(ScrHttpClientReq *c, const ScrDyn *d /*borrowed*/);
void scr_http_client_set_timeout(ScrHttpClientReq *c, double ms);
void scr_http_client_set_timeout_cb(ScrHttpClientReq *c, double ms, ScrClosure *cb /*moves, nullable*/);
ScrHttpClientReq *scr_http_client_set_timeout_ret(ScrHttpClientReq *c, double ms, ScrClosure *cb /*moves, nullable*/); /* +1 or NULL */
void scr_http_client_destroy(ScrHttpClientReq *c);
/* readable.pipe(request): wraps the request in a native Writable adapter
 * and pipes into THAT, so the pipe's backpressure / end-propagation /
 * error semantics are the stream ones rather than a second copy. Answers
 * the request, which is what Node's pipe() returns. src/c borrowed. */
ScrHttpClientReq *scr_http_client_pipe_from(ScrStream *src, ScrHttpClientReq *c, bool end);
/* request.destroy(err): Node emits the GIVEN error object on the request
 * (identity, name, code and own properties intact), then 'close', and
 * suppresses the 'socket hang up' the bare destroy() would have raised.
 * A second destroy is a no-op — the first error wins. err borrowed. */
void scr_http_client_destroy_err(ScrHttpClientReq *c, ScrError *err /*borrowed*/);
/* request.destroy(value) with a checked-dynamic value: the stream lane's
 * destroy(dyn) rule (scr_stream_dyn.c). value borrowed. */
void scr_http_client_destroy_dyn(ScrHttpClientReq *c, ScrDyn *d /*borrowed*/);
bool scr_http_client_destroyed(ScrHttpClientReq *c);
bool scr_http_client_reused_socket(ScrHttpClientReq *c);
/* The ABORT SEAM. scr_http.c must not name an scr_abort.c symbol and
 * scr_abort.c must not name an scr_http.c one: the two units are
 * independently link-gated (abortSignal / http), and an abort-free http
 * program and an http-free abort program both have to link. So the
 * wiring lives in a THIRD unit, scr_abort_http.c (gated on the two
 * together, exactly as scr_cipher_key.c is gated on asym && cipher), and
 * the only thing the client holds is an opaque signal pointer plus the
 * detach it must run when it settles. `sig` moves in (+1, released by the
 * detach); `detach` runs at most once, at 'close' or at the handle's own
 * free, whichever comes first. */
typedef void (*ScrHttpAbortDetach)(void *sig, void *client);
void scr_http_client_set_abort(ScrHttpClientReq *c, void *sig /*moves*/, ScrHttpAbortDetach detach);
/* http.request's `signal` option (scr_abort_http.c): wires an AbortSignal
 * into an in-flight request and answers the SAME handle, +1 — a pass
 * through, so it composes with every request row rather than doubling
 * them. An already-aborted signal tears the request down now (the error
 * still arrives through the queue, which is Node's order). */
ScrHttpClientReq *scr_http_client_signal(ScrAbortSignal *s, ScrHttpClientReq *c);
void scr_http_client_on_response(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpRespFn fn, bool once);
void scr_http_client_on_error(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_http_client_on_timeout(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once);
void scr_http_client_on_close(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, bool once);
void scr_http_client_on_upgrade(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrHttpUpgradeFn fn, bool once);
void scr_http_req_pipe_client(ScrHttpReq *r, ScrHttpClientReq *dst /*borrowed*/);
void scr_http_resp_thunk0(ScrClosure *cb, ScrHttpReq *res);
void scr_http_resp_thunk_res(ScrClosure *cb, ScrHttpReq *res);
/* The transport-parameterized client constructor (scr_tls.c's https
 * entry): `wrap` (nullable) installs a transport on the freshly dialed
 * socket before any bytes go out (they buffer until the handshake
 * establishes), and `default_port` is the port the Host header omits
 * (80 for http, 443 for https — Node's rule). scr_http_request is this
 * with no wrap and port 80. */
/* http.request with no `agent` keeps its connection for the next request (Node's global agent). The hooks are scr_tls.c's. */
extern void (*scr_http_tls_pool_key)(ScrJsonBuf *b, const void *ctx);
extern void (*scr_http_tls_pool_drop)(void *ctx);
ScrHttpClientReq *scr_http_request_default_ex(ScrStr *host /*borrowed*/, double port,
                                               ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                               double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                               bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                               ScrHttpRespFn fn, int default_port,
                                               void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx);
ScrHttpClientReq *scr_http_request_ex(ScrStr *host /*borrowed*/, double port,
                                       ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                       double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                       bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                       ScrHttpRespFn fn, int default_port,
                                       void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx); /* +1 */
/* The URL-string client form (http.get('http://host:port/path')): parses
 * through the WHATWG unit; throws catchably on an unparsable input
 * ("Invalid URL") or a non-http scheme (ERR_INVALID_PROTOCOL) and
 * returns NULL with the exception pending. cb MOVES (nullable). */
ScrHttpClientReq *scr_http_request_url(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                        bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                        ScrHttpRespFn fn); /* +1 */
/* Node's three-argument request(url, options[, cb]): the same parse and
 * the same scheme check, plus the option slots the middle argument
 * fills (method, timeout, headers). The options that would REPLACE a
 * URL part (host/hostname/port/path) fence at the call. */
ScrHttpClientReq *scr_http_request_url_opts(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                            double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                            bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                            ScrHttpRespFn fn); /* +1 */
/* Its parse half, shared with scr_tls.c's https spelling: the scheme is
 * checked against `secure` (the calling module), so a mismatch is Node's
 * ERR_INVALID_PROTOCOL rather than a silent upgrade. false = the
 * exception is pending and no out-parameter was written. */
bool scr_http_url_parts(ScrStr *url /*borrowed*/, bool secure, ScrStr **host_out /*+1*/,
                         double *port_out, ScrStr **path_out /*+1*/,
                         bool *explicit_port_out /*nullable*/);
/* request(url, { agent, ... }[, cb]): the URL row threading an Agent. The
 * port is the URL's when the authority wrote one and the -1 sentinel
 * otherwise — Node's merge consults agent.defaultPort exactly then. */
ScrHttpClientReq *scr_http_request_url_agent(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                             double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                             bool auto_end, const struct ScrDyn *agent /*borrowed*/,
                                             ScrClosure *cb /*moves, nullable*/,
                                             ScrHttpRespFn fn); /* +1 */
/* ── the http Agent (new http.Agent(opts) — option surface, getName, and
 * the maxSockets queue over one-dial-per-request connections; keep-alive
 * POOLING is not modeled: keepAlive: true fences at construction).
 * agent_new answers the SCR_DYNH_HTTP_AGENT handle (+1 dyn) or throws.
 * max_sockets/max_free arrive < 0 for "unset" (Infinity / 256);
 * timeout_ms < 0 = no idle timer. request_agent_ex threads the agent dyn
 * (undefined/null = the default path; false = one-shot with Connection:
 * close; an Agent handle = queue accounting); port < 0 means "no port
 * option" — the agent's (settable) defaultPort, then the scheme's. */
bool scr_http_is_native_agent(const ScrDyn *d, bool secure);
ScrStr *scr_https_ca_text(const ScrDyn *ca /*borrowed*/);
ScrDyn *scr_http_agent_new(bool secure, bool keep_alive, double ka_msecs,
                            double max_sockets, double max_free, double timeout_ms,
                            double port /* < 0 = unset: the option-merge default */); /* +1 */
/* A request handed to an Agent-like agent keeps Node's ClientRequest state in
 * scr_http_ownreq.c; the native request calls it through this table, so
 * scr_http.c names no symbol of that unit. NULL ops = an ordinary request. */
typedef struct ScrHttpOwnOps {
  void (*write)(ScrHttpClientReq *c, const ScrDyn *chunk);
  void (*end)(ScrHttpClientReq *c, const ScrDyn *chunk /*nullable*/);
  void (*on)(ScrHttpClientReq *c, int event, ScrClosure *cb /*moves*/, void *fn, bool once);
  void (*response)(ScrHttpClientReq *c, ScrHttpReq *res /* +1 */);
  void (*error)(ScrHttpClientReq *c, ScrError *err /*borrowed*/);
  void (*close)(ScrHttpClientReq *c);
  void (*timeout)(ScrHttpClientReq *c);
  bool (*upgrade)(ScrHttpClientReq *c, ScrHttpReq *res, ScrNetSocket *sock, ScrBytes *head);
  void (*socket)(ScrHttpClientReq *c, ScrNetSocket *sock);
  /* keep-alive: the server will close this connection; whether a finished exchange gives its socket back; and, after the
   * request's 'close', the socket's 'free'. */
  void (*closes)(ScrHttpClientReq *c);
  bool (*keeps)(ScrHttpClientReq *c);
  void (*freed)(ScrHttpClientReq *c);
  /* a socket handed to a request destroyed before it got one: the agent gets it back unused */
  void (*unused)(ScrHttpClientReq *c, ScrNetSocket *sock /*borrowed*/);
  void (*settle)(ScrHttpClientReq *c);
  ScrDyn *(*invoke)(ScrHttpClientReq *c, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                    const char *what);
  ScrDyn *(*get)(ScrHttpClientReq *c, const char *key, size_t key_len);
  bool (*set)(ScrHttpClientReq *c, const char *key, size_t key_len, const ScrDyn *value);
  void (*free)(void *own, bool collected); /* collected: the traced values are already accounted for */
  void (*trace)(void *own, void (*visit)(void *, void *), void *ctx);
  ScrDyn *(*state)(const ScrHttpClientReq *c); /* borrowed: the object of its own properties */
} ScrHttpOwnOps;
/* The events ScrHttpOwnOps.on registers. */
enum { SCR_HTTP_EV_RESPONSE, SCR_HTTP_EV_ERROR, SCR_HTTP_EV_CLOSE, SCR_HTTP_EV_TIMEOUT, SCR_HTTP_EV_UPGRADE,
       SCR_HTTP_EV_SOCKET };
void scr_http_client_own_install(ScrHttpClientReq *c, const ScrHttpOwnOps *ops, void *own);
void *scr_http_client_own(const ScrHttpClientReq *c);
ScrHttpReq *scr_http_client_response(const ScrHttpClientReq *c); /* borrowed, NULL before the head */
void scr_http_client_own_set_ended(ScrHttpClientReq *c);
void scr_http_client_own_set_aborted(ScrHttpClientReq *c); /* abort() before the socket raises no hang-up */
void scr_http_client_own_set_method(ScrHttpClientReq *c, const ScrDyn *method);
/* A request whose constructor threw: off the registry, no events. */
void scr_http_client_discard(ScrHttpClientReq *c);
/* Node's ClientRequest constructor over the options addRequest receives;
 * false with the exception pending. */
bool scr_http_own_new(ScrHttpClientReq *c, const ScrDyn *opts, const ScrDyn *agent, bool keep, const char *protocol,
                      double default_port);
void scr_http_dynh_not_fn(const char *what);
ScrStr *scr_http_date_now(void); /* +1: utcDate() */

/* req.onSocket / the 'socket' event, and the agent-like dispatch. */
bool scr_http_client_response_complete(const ScrHttpClientReq *c);
void scr_http_client_on_socket_assign(ScrHttpClientReq *c, ScrNetSocket *sock /*borrowed, nullable*/,
                                      ScrError *err /*borrowed, nullable*/);
void scr_http_client_assign_socket(ScrHttpClientReq *c, ScrNetSocket *sock /*borrowed*/);
void scr_http_client_on_socket(ScrHttpClientReq *c, ScrClosure *cb /*moves*/, ScrNetConnFn fn, bool once);
ScrHttpClientReq *scr_http_request_socketless(ScrStr *host /*borrowed*/, double port,
                                              ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                              double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                              ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn,
                                              int default_port);
typedef ScrHttpClientReq *(*ScrHttpAgentLikeFn)(ScrStr *host, double port, ScrStr *path, ScrStr *method,
                                                double timeout_ms, ScrArr *header_pairs, bool auto_end,
                                                const ScrDyn *agent, ScrClosure *cb /*moves*/,
                                                ScrHttpRespFn fn, bool secure);
extern ScrHttpAgentLikeFn scr_http_agent_like;
/* A plain request's emitter for names it never emits itself (scr_http_ownreq.c installs both). */
extern ScrDyn *(*scr_http_client_custom_invoke)(ScrHttpClientReq *c, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc);
extern void (*scr_http_client_custom_drop)(void *custom);
void **scr_http_client_custom_slot(ScrHttpClientReq *c);
/* The request as a dynamic value, for onSocket, emit and listeners of the program's own event names (+1). */
ScrDyn *scr_http_client_events(ScrHttpClientReq *c);
/* The caller's header object as wire pairs (+1), NULL when there is nothing
 * to convert (or with an exception pending). */
extern ScrArr *(*scr_http_agent_pairs)(void);
/* scr_http_agentlike.c: keeps the caller's options (and URL, "" in the
 * options form) for the request this expression is an argument of; answers
 * the agent, +1. */
ScrHttpClientReq *scr_http_request_opts(const ScrDyn *options /*borrowed*/, bool secure, bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                        ScrHttpRespFn fn, void *tls_dial);
ScrHttpClientReq *scr_http_request_any(bool secure, const ScrDyn *input /*borrowed*/, const ScrDyn *options /*borrowed*/,
                                       const ScrDyn *cb /*borrowed*/, bool auto_end, ScrHttpRespFn fn, void *tls_dial);
ScrDyn *scr_http_agent_like_value(ScrDyn *agent /*borrowed*/, ScrDyn *options /*borrowed*/,
                                  ScrStr *url /*borrowed*/);
ScrHttpClientReq *scr_http_request_agent_ex(ScrStr *host /*borrowed*/, double port,
                                             ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                             double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                             bool auto_end, const ScrDyn *agent /*borrowed*/,
                                             ScrClosure *cb /*moves, nullable*/,
                                             ScrHttpRespFn fn, int default_port,
                                             void (*wrap)(ScrNetSocket *, void *), void *wrap_ctx); /* +1 */
ScrHttpClientReq *scr_http_request_agent(ScrStr *host /*borrowed*/, double port,
                                          ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                          double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                          bool auto_end, const ScrDyn *agent /*borrowed*/,
                                          ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn); /* +1 */

/* ── node:http2 (scr_http2.c — REAL HTTP/2: h2c server + client over
 * the net loop, with an in-tree RFC 7540 frame codec and RFC 7541 HPACK;
 * the design note atop scr_http2.c has the full story). Sessions and
 * streams are refcounted handles like the net pair; 'stream'/'response'
 * payloads cross as flat [name, value, ...] pairs arrays and the EMITTED
 * adapter closure builds the program-side headers record (the response
 * :status rides separately as a number — no string→number conversion
 * exists program-side). The srv-ctx `proto` tags (SCR_NET_PROTO_*) keep
 * the two parser families apart on the shared http_ctx alias slot. */
enum { SCR_NET_PROTO_HTTP1 = 1, SCR_NET_PROTO_H2 = 2 };

typedef struct ScrH2Session ScrH2Session;
typedef struct ScrH2Stream ScrH2Stream;

typedef void (*ScrH2StreamFn)(ScrClosure *cb, ScrH2Stream *st, ScrArr *pairs, double flags); /* st, pairs +1 */
typedef void (*ScrH2RespFn)(ScrClosure *cb, ScrArr *pairs, double status, double flags);     /* pairs +1 */
typedef void (*ScrH2SessionFn)(ScrClosure *cb, ScrH2Session *sess);                          /* sess +1 */
typedef void (*ScrH2ConnectFn)(ScrClosure *cb, ScrH2Session *sess, ScrNetSocket *sock);      /* both +1; sock nullable */
typedef void (*ScrH2GoawayFn)(ScrClosure *cb, double code, double last);
typedef void (*ScrH2SettingsFn)(ScrClosure *cb, ScrDyn *settings /*+1*/);

ScrH2Session *scr_http2_session_retain(ScrH2Session *s);
void scr_http2_session_release(ScrH2Session *s);
void *scr_http2_session_retain_v(void *p);
void scr_http2_session_release_v(void *p);
ScrH2Stream *scr_http2_stream_retain(ScrH2Stream *st);
void scr_http2_stream_release(ScrH2Stream *st);
void *scr_http2_stream_retain_v(void *p);
void scr_http2_stream_release_v(void *p);

/* server (an ordinary net server handle; listen/close/address/'error'
 * ride the net surface — the scr_http.c shape) */
ScrNetServer *scr_http2_create_server(void); /* +1 */
/* createServer(handler): the eager (req, res) COMPAT handler — the first
 * 'request' listener (Http2ServerRequest/Response over h2 streams). */
ScrNetServer *scr_http2_create_server_req(ScrClosure *handler /*moves*/, ScrHttpReqFn fn); /* +1 */
/* The REAL h2-over-TLS server (http2.createSecureServer({ cert, key })):
 * the same session machinery behind an mbedTLS handshake whose ALPN
 * advertises h2 alone — protocol-identical after establishment. */
ScrNetServer *scr_http2_create_secure_server(const char *cert, size_t cert_len, const char *key, size_t key_len); /* +1 */
/* createSecureServer(options, handler): the eager COMPAT handler as the
 * first 'request' listener over the ALPN=h2 server (the createServerReq
 * route, secured). */
ScrNetServer *scr_http2_create_secure_server_req(const char *cert, size_t cert_len, const char *key, size_t key_len, ScrClosure *handler /*moves, nullable*/, ScrHttpReqFn fn); /* +1 */
/* createSecureServer with a RUNTIME options record (the divergence-66
 * stance): allowHTTP1 picks the flavor at runtime, cert/key ride the
 * shared TLS server walk (out-of-bounds members throw the catchable
 * fence), h2 session-tuning keys drop like the literal walk ignores
 * them. +1, or NULL with the exception pending. */
ScrNetServer *scr_http2_create_secure_server_dyn(const struct ScrDyn *opts /*borrowed*/, ScrClosure *handler /*moves, nullable*/, ScrHttpReqFn fn);
/* The TLS server-options walk (scr_tls.c) — runtime-internal, shared
 * with scr_http2.c's createSecureServerDyn. */
bool scr_tls_srv_opts_walk(const struct ScrDyn *opts, const char *api, ScrBytes **cert_out, ScrBytes **key_out);
void scr_http2_server_on_stream(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrH2StreamFn fn, bool once);
void scr_http2_server_on_session(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrH2SessionFn fn, bool once);

/* client — h2c prior knowledge for http authorities, the TLS transport
 * with ALPN ["h2"] for https ones (ca len 0 = the system anchors;
 * reject_unauthorized false disables the verify gate — the local-CA
 * self-connect shapes); throws catchably on bad input */
ScrH2Session *scr_http2_connect(ScrStr *url /*borrowed*/, bool reject_unauthorized,
                                 const char *ca /*borrowed, len 0 = none*/, size_t ca_len,
                                 ScrClosure *cb /*moves, nullable*/,
                                 ScrH2ConnectFn fn); /* +1 */
/* end_stream: -1 = the method's payload-meaningless default, 0/1 explicit */
ScrH2Stream *scr_http2_session_request(ScrH2Session *s, ScrArr *pairs /*borrowed, nullable*/,
                                        double end_stream); /* +1; may throw */

/* session */
void scr_http2_session_close(ScrH2Session *s, ScrClosure *cb /*moves, nullable*/);
void scr_http2_session_destroy(ScrH2Session *s);
void scr_http2_session_on_close(ScrH2Session *s, ScrClosure *cb /*moves*/, bool once);
void scr_http2_session_on_error(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_http2_session_on_connect(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2ConnectFn fn, bool once);
void scr_http2_session_on_stream(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2StreamFn fn, bool once);
void scr_http2_session_on_goaway(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2GoawayFn fn, bool once);
/* The settings surface: session.settings(obj[, cb]) sends a SETTINGS
 * frame; local/remote listener lists fire with the settings record on
 * ACK/receipt; the property reads answer the tracked records. */
void scr_http2_session_settings(ScrH2Session *s, const ScrDyn *settings /*borrowed, nullable*/,
                                 ScrClosure *cb /*moves, nullable*/, ScrH2SettingsFn cbfn);
void scr_http2_session_on_settings(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2SettingsFn fn,
                                    bool once, bool local);
ScrDyn *scr_http2_session_settings_get(ScrH2Session *s, bool local); /* +1 */
bool scr_http2_session_pending_settings_ack(ScrH2Session *s);
ScrDyn *scr_http2_get_default_settings(void); /* +1 */
void scr_http2_settings_thunk(ScrClosure *cb, ScrDyn *settings);
void scr_http2_settings_thunk0(ScrClosure *cb, ScrDyn *settings);
void scr_http2_session_settings_dyncb(ScrH2Session *s, const ScrDyn *settings /*borrowed*/,
                                       const ScrDyn *cb /*borrowed*/);
void scr_http2_session_on_settings_dyn(ScrH2Session *s, const ScrDyn *cb /*borrowed*/,
                                        bool once, bool local);
bool scr_http2_session_closed(ScrH2Session *s);
bool scr_http2_session_destroyed(ScrH2Session *s);
bool scr_http2_session_encrypted(ScrH2Session *s);
double scr_http2_session_type(ScrH2Session *s); /* 0 server / 1 client */
ScrStr *scr_http2_session_alpn(ScrH2Session *s); /* +1 */
ScrNetSocket *scr_http2_session_socket(ScrH2Session *s); /* +1, NULL after teardown */

/* stream */
void scr_http2_stream_respond(ScrH2Stream *st, ScrArr *pairs /*borrowed, nullable*/, bool end_stream);
void scr_http2_stream_write_str(ScrH2Stream *st, ScrStr *data /*borrowed*/);
void scr_http2_stream_write_bytes(ScrH2Stream *st, ScrBytes *data /*borrowed*/);
void scr_http2_stream_end(ScrH2Stream *st);
void scr_http2_stream_end_str(ScrH2Stream *st, ScrStr *data /*borrowed*/);
void scr_http2_stream_end_bytes(ScrH2Stream *st, ScrBytes *data /*borrowed*/);
void scr_http2_stream_close(ScrH2Stream *st, double code, ScrClosure *cb /*moves, nullable*/);
void scr_http2_stream_destroy(ScrH2Stream *st);
void scr_http2_stream_set_encoding(ScrH2Stream *st, ScrStr *enc /*borrowed*/); /* may throw */
ScrH2Stream *scr_http2_stream_set_encoding_ret(ScrH2Stream *st, ScrStr *enc /*borrowed*/); /* +1; may throw */
void scr_http2_stream_resume(ScrH2Stream *st);
void scr_http2_stream_pause(ScrH2Stream *st);
void scr_http2_stream_on_data(ScrH2Stream *st, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once);
void scr_http2_stream_on_end(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once);
void scr_http2_stream_on_close(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once);
void scr_http2_stream_on_aborted(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once);
void scr_http2_stream_on_error(ScrH2Stream *st, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_http2_stream_on_response(ScrH2Stream *st, ScrClosure *cb /*moves*/, ScrH2RespFn fn, bool once);
double scr_http2_stream_id(ScrH2Stream *st);
double scr_http2_stream_rst_code(ScrH2Stream *st);
bool scr_http2_stream_destroyed(ScrH2Stream *st);
bool scr_http2_stream_closed(ScrH2Stream *st);
bool scr_http2_stream_aborted(ScrH2Stream *st);
bool scr_http2_stream_pending(ScrH2Stream *st);
ScrH2Session *scr_http2_stream_session(ScrH2Stream *st); /* +1 */

/* the emitted-adapter thunks (arity + record-building live program-side) */
void scr_http2_stream_thunk(ScrClosure *cb, ScrH2Stream *st, ScrArr *pairs, double flags);
void scr_http2_resp_thunk(ScrClosure *cb, ScrArr *pairs, double status, double flags);
void scr_http2_session_thunk(ScrClosure *cb, ScrH2Session *sess);
void scr_http2_session_thunk0(ScrClosure *cb, ScrH2Session *sess);
void scr_http2_connect_thunk2(ScrClosure *cb, ScrH2Session *sess, ScrNetSocket *sock);
void scr_http2_connect_thunk1(ScrClosure *cb, ScrH2Session *sess, ScrNetSocket *sock);
void scr_http2_connect_thunk0(ScrClosure *cb, ScrH2Session *sess, ScrNetSocket *sock);
void scr_http2_goaway_thunk2(ScrClosure *cb, double code, double last);
void scr_http2_goaway_thunk1(ScrClosure *cb, double code, double last);
void scr_http2_goaway_thunk0(ScrClosure *cb, double code, double last);

void scr_net_sock_set_native_established(ScrNetSocket *s, ScrNetNativeEventFn fn);

/* Registers the h2 session/stream dyn handle ops (the emitted main()
 * calls it when the unit is linked — the scr_net_dyn_install story). */
void scr_http2_dyn_install(void);


/* node:https (scr_tls.c — the http server/client over the TLS
 * transport; see the tls block above for the ownership story). */
ScrNetServer *scr_https_create_server(const char *cert, size_t cert_len, const char *key, size_t key_len, ScrClosure *handler /*moves*/, ScrHttpReqFn fn); /* +1 */
/* The runtime-options-record twin (the tls block's divergence-66 walk). */
ScrNetServer *scr_https_create_server_dyn(const struct ScrDyn *opts /*borrowed*/, ScrClosure *handler /*moves, nullable*/, ScrHttpReqFn fn); /* +1 or NULL+pending */
ScrHttpClientReq *scr_https_request(ScrStr *host /*borrowed*/, double port,
                                     ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                     double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                     bool auto_end, bool reject_unauthorized,
                                     const char *ca /*borrowed, len 0 = none*/, size_t ca_len,
                                     ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn); /* +1 */
/* The URL-string form (https.get('https://host/path')): scr_http.c's
 * shared parse, then the options form's dial with Node's no-options
 * defaults (verification on, the default trust anchors). Throws
 * catchably on an unparsable input or a non-https scheme. */
ScrHttpClientReq *scr_https_request_url(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                         bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                         ScrHttpRespFn fn); /* +1 */
/* The three-argument twin over TLS (scr_http_request_url_opts plus the
 * https extras the options record carries). */
ScrHttpClientReq *scr_https_request_url_opts(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                             double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                             bool auto_end, bool reject_unauthorized,
                                             const char *ca /*borrowed, len 0 = none*/,
                                             size_t ca_len, ScrClosure *cb /*moves, nullable*/,
                                             ScrHttpRespFn fn); /* +1 */
/* The URL row threading an Agent over TLS (scr_http_request_url_agent). */
ScrHttpClientReq *scr_https_request_url_agent(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                                              double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                              bool auto_end, bool reject_unauthorized,
                                              const char *ca /*borrowed, len 0 = none*/,
                                              size_t ca_len, const struct ScrDyn *agent /*borrowed*/,
                                              ScrClosure *cb /*moves, nullable*/,
                                              ScrHttpRespFn fn); /* +1 */
/* The agent-threaded twin (the scr_http_request_agent story over TLS). */
ScrHttpClientReq *scr_https_request_agent(ScrStr *host /*borrowed*/, double port,
                                           ScrStr *path /*borrowed*/, ScrStr *method /*borrowed*/,
                                           double timeout_ms, ScrArr *header_pairs /*borrowed*/,
                                           bool auto_end, bool reject_unauthorized,
                                           const char *ca /*borrowed, len 0 = none*/, size_t ca_len,
                                           const struct ScrDyn *agent /*borrowed*/,
                                           ScrClosure *cb /*moves, nullable*/, ScrHttpRespFn fn); /* +1 */
/* The fetch unit's https leg (defined in scr_tls.c): a client transport
 * context (SNI/verify against the URL hostname — the DIALED address may
 * be a resolved IP) plus the wrap hook scr_http_request_ex installs on
 * the fresh socket. The ctx moves into the transport at wrap time. */
void *scr_tls_fetch_client_ctx(ScrStr *host /*borrowed*/, bool reject_unauthorized);
void scr_tls_fetch_client_wrap(ScrNetSocket *sock, void *ctx);

/* ── fetch(), the STATIC lane (scr_fetch_static.c) ────────────────────
 * The WHATWG fetch surface for a build with NO embedded engine, over the
 * same client machinery scr_fetch.c drives for the island: scr_http's
 * HTTP/1.1 client, scr_tls's verified client transport, scr_net's dial
 * and DNS, and zlib for content-encoding. Link-gated on `fetchStatic`
 * (cc.ts) — a program that never writes `fetch` links none of it.
 *
 * `ScrResponse` is cycle-headered: it holds the parked body-consumer
 * promise, and a promise can reach a closure that reaches the response.
 * `ScrFetchHeaders` is not: every edge it owns is an ScrStr. */
typedef struct ScrFetchHeaders ScrFetchHeaders;
typedef struct ScrResponse ScrResponse;
/* `ScrFetchInit` is a RequestInit held as a VALUE — cycle-headered
 * through its signal edge. `ScrRequest` is a type with no values: the arm
 * the ambient fetch signature spells in its input union, declared so the
 * ownership machinery stays uniform, never allocated. */
typedef struct ScrFetchInit ScrFetchInit;
typedef struct ScrRequest ScrRequest;
/* A Date. A type with no values: mapped so that a record carrying a
 * `Date | undefined` member -- zapo voip's CallStateData is the measured
 * case -- has a representation at all. Every member still refuses by
 * name, and `new Date(...)` as a VALUE still refuses. See scr_date.c. */
typedef struct ScrDate ScrDate;
/* fs.Stats' cached Date member (scr_date.c; which 1..4 atime..birthtime). +1. */
ScrDate *scr_stats_date_of(ScrStats *s, double which);
void scr_stats_dyn_install(void); /* scr_date_dyn.c */
extern void (*scr_handle_forin_hook)(const ScrDyn *v, ScrDyn *out); /* scr_json.c; set by the handle unit */
extern bool (*scr_handle_inherited_has_hook)(const ScrDyn *v, const char *key, size_t key_len);
extern bool (*scr_handle_own_extra_hook)(const ScrDyn *v, const char *key, size_t key_len);

/* A named standard-library handle: Blob, PromiseConstructor. A type first, so a
 * union or record that mentions one has a representation at all; nothing builds
 * a Blob, and the PromiseConstructor is one immortal singleton. See scr_opaque.c. */
typedef struct ScrOpaque ScrOpaque;
/* The hidden key a Blob instance keeps its bytes under (scr_buffer_val.c), and the test for it (scr_opaque.c). */
#define SCR_BLOB_KEY_BYTES "\x01" "b"
/* The WebRTC data-channel handles. Types with no values today: mapped so
 * that a record with an `RTCPeerConnection | null` field, and the Map
 * holding that record, have a representation at all. Every member still
 * refuses by name. See scr_wrtc.c. */
typedef struct ScrRtcPeerConnection ScrRtcPeerConnection;
typedef struct ScrRtcDataChannel ScrRtcDataChannel;

/* Starts one transfer and answers the fetch() promise (+1), which
 * fulfills with an ScrResponse when the HEAD arrives — not when the body
 * ends, which is where Node settles it too. An unparsable URL, a
 * non-http(s) scheme and an already-aborted signal answer an
 * already-rejected promise: fetch never throws synchronously.
 * `header_pairs` is a flat [name, value, ...] string array. */
ScrPromise *scr_fetch_start(ScrStr *url /*borrowed*/, ScrStr *method /*borrowed*/,
                            ScrArr *header_pairs /*borrowed*/,
                            ScrBytes *body /*borrowed, nullable*/, bool body_text,
                            void *signal /*borrowed, nullable*/); /* +1 */

/* The two header-list builders the lowering emits in front of the call:
 * `_from_dyn` walks a checked-dynamic record/object (the
 * `Record<string, string>` VALUE form), `_normalize` folds a
 * caller-assembled pairs array (the OBJECT-LITERAL form). Both answer a
 * fresh +1 SCR_ELEM_STR array with lowercased names. */
ScrArr *scr_fetch_headers_from_dyn(const struct ScrDyn *d /*borrowed, nullable*/); /* +1 */
ScrArr *scr_fetch_headers_normalize(ScrArr *pairs /*borrowed*/);                   /* +1 */

/* A RequestInit VALUE. `_new` takes exactly what scr_fetch_start takes,
 * already folded (lowercased header pairs, a utf8-encoded string body with
 * body_text set) — the init carries no key this transfer cannot act on,
 * which is why the compiler answers no member read off one. `_start_init`
 * unpacks it into the one transfer path; a NULL init is fetch(url). */
ScrFetchInit *scr_fetch_init_new(ScrStr *method /*borrowed, nullable*/,
                                 ScrArr *header_pairs /*borrowed, nullable*/,
                                 ScrBytes *body /*borrowed, nullable*/, bool body_text,
                                 void *signal /*borrowed, nullable*/); /* +1 */
ScrFetchInit *scr_fetch_init_retain(ScrFetchInit *i);
ScrFetchInit *scr_fetch_init_with_dyn_dispatch(ScrFetchInit *i /*borrowed*/, ScrDyn *dispatcher /*borrowed*/);
ScrFetchInit *scr_fetch_init_with_redirect(ScrFetchInit *i /*borrowed*/, ScrStr *mode /*borrowed*/);
void scr_fetch_init_release(ScrFetchInit *i);
void *scr_fetch_init_retain_v(void *p);
void scr_fetch_init_release_v(void *p);
void scr_fetch_init_trace_v(void *p, ScrTraceVisit visit, void *ctx);
ScrPromise *scr_fetch_start_init(ScrStr *url /*borrowed*/,
                                 ScrFetchInit *init /*borrowed, nullable*/); /* +1 */
/* fetch(url, init) with an OPTIONAL init value (`RequestInit | undefined`):
 * the undefined arm is an absent init, not an empty one. */
ScrPromise *scr_fetch_start_init_opt(ScrStr *url /*borrowed*/, ScrUnion *init /*borrowed*/,
                                     int init_tag); /* +1 */
/* fetch(input, init) where the INPUT is the ambient signature's own union
 * (`string | Request | URL`) — a forwarding call inside a `typeof
 * fetch`-typed function. The arm tags are program-specific constants the
 * backends pass in (a negative tag means the union has no such arm); the
 * Request arm cannot be inhabited and answers a rejected promise rather
 * than being assumed away. */
ScrPromise *scr_fetch_start_union(ScrUnion *input, int str_tag, int url_tag,
                                  ScrFetchInit *init /*borrowed, nullable*/); /* +1 */
/* The `fetch`-as-a-VALUE entry: both arguments are unions — the one above
 * plus `RequestInit | undefined`. */
ScrPromise *scr_fetch_start_value(ScrUnion *input, int str_tag, int url_tag,
                                  ScrUnion *init, int init_tag); /* +1 */

/* `init.dispatcher = d` — undici's proxy engine, honoured rather than
 * dropped. The closure is the program's own `dispatch` member, read by the
 * lowering; `call_kind`/`ret_kind` are its C signature, PROVED by the
 * compiler (fetchDispatcherPlan) because a closure called through the
 * wrong signature is undefined behaviour rather than a diagnosable
 * failure. A NULL closure clears it, which is the `undefined` arm of an
 * optional slot — never a truthiness test, because every OTHER falsy
 * dispatcher is an error in Node and a truthiness test would dial DIRECT
 * on each one, silently bypassing the proxy. */
#define SCR_FD_CALL_REST 0 /* (...args: unknown[]) -- one dyn ARRAY param */
#define SCR_FD_CALL_TWO 1  /* (opts: unknown, handler: unknown) -- two dyn params */
#define SCR_FD_RET_DYN 0
#define SCR_FD_RET_BOOL 1
#define SCR_FD_RET_VOID 2
void scr_fetch_init_set_dispatch(ScrFetchInit *i, ScrClosure *dispatch /*borrowed, nullable*/,
                                 int call_kind, int ret_kind);
/* The same, ANSWERING the init (+1) so one lowered row serves both the
 * literal spelling and the statement one. */
ScrFetchInit *scr_fetch_init_with_dispatch(ScrFetchInit *i /*borrowed*/,
                                           ScrClosure *dispatch /*borrowed, nullable*/,
                                           int call_kind, int ret_kind);

/* One in-flight fetch, opaque. scr_fetch_dispatch.c drives a whole HTTP
 * response into one of these through the five entries below; everything
 * else about it stays private to scr_fetch_static.c. */
typedef struct FsTransfer ScrFetchXfer;
ScrFetchXfer *scr_fetch_xfer_retain(ScrFetchXfer *t);
void scr_fetch_xfer_release(ScrFetchXfer *t);
bool scr_fetch_xfer_live(const ScrFetchXfer *t);
bool scr_fetch_xfer_responded(const ScrFetchXfer *t);
/* The response head. `status_text` (+1, nullable) and `raw` (+1, a flat
 * [name, value, ...] array in wire case) both MOVE IN. A 3xx carrying a
 * Location is followed here, through the dispatcher again, exactly as
 * Node does it. */
void scr_fetch_xfer_head(ScrFetchXfer *t, int status, ScrStr *status_text, ScrArr *raw);
void scr_fetch_xfer_data(ScrFetchXfer *t, const uint8_t *data, size_t len);
void scr_fetch_xfer_end(ScrFetchXfer *t);
/* Every way a delegated request dies: onError, a throw out of `dispatch`,
 * and the abort. `code` may be NULL. */
void scr_fetch_xfer_fail(ScrFetchXfer *t, const char *code);
void scr_fetch_xfer_fail_cause(ScrFetchXfer *t, ScrDyn *cause /*borrowed*/);
/* The program dropped every handler member without answering. Node lets
 * the promise hang and exits 0; this leaves the registry silently so the
 * RC audit has nothing to count at exit. */
bool scr_fetch_xfer_orphan(ScrFetchXfer *t);
/* The two halves of the dispatcher SEAM, filled by scr_fetch_dispatch.c at
 * startup (cc.ts gates that unit on `fetchDispatch`, apart from
 * `fetchStatic`: the delegation drags the whole checked-dynamic object
 * surface and a fetch program with no dispatcher must not pay for it). */
void scr_fetch_dispatch_seam(void (*hop)(ScrFetchXfer *t, ScrStr *origin, ScrStr *path,
                                         ScrStr *method, ScrArr *header_pairs,
                                         ScrClosure *dispatch, int call_kind, int ret_kind, ScrDyn *dyn));
void scr_fetch_dispatch_abort_seam(void (*abort)(void *hop));
/* The dispatcher unit hands its per-hop state to the transfer so an abort
 * can reach the `abort` the dispatcher gave us through onConnect. MOVES a
 * reference in; the transfer drops it at settle. */
void scr_fetch_xfer_set_hop(ScrFetchXfer *t, void *hop, void (*release)(void *));
/* scr_fetch_dispatch.c's installer, emitted into main() when the gate is
 * on — the scr_fetch_abort_install pattern one unit over. */
void scr_fetch_dispatch_install(void);

/* The Request ownership pair. Dead code in every program: nothing
 * constructs a ScrRequest. */
ScrRequest *scr_request_retain(ScrRequest *r);
void scr_request_release(ScrRequest *r);
void *scr_request_retain_v(void *p);
void scr_request_release_v(void *p);

/* The named-handle ownership pair (scr_opaque.c, behind moduleUsesOpaque) and the
 * immortal PromiseConstructor singleton the global `Promise` value lowers to. */
ScrOpaque *scr_opaque_retain(ScrOpaque *p);
void scr_opaque_release(ScrOpaque *p);
void *scr_opaque_retain_v(void *p);
void scr_opaque_release_v(void *p);
bool scr_dyn_is_blob(const ScrDyn *d);
ScrOpaque *scr_opaque_promise_ctor(void);

/* The Date ownership pair. LIVE as of the Date-value slice:
 * scr_date_new below allocates, so these balance a real refcount. The
 * four functions are UNCHANGED -- they were always correct code, and
 * used to be dead. */
ScrDate *scr_date_retain(ScrDate *d);
void scr_date_release(ScrDate *d);
void *scr_date_retain_v(void *p);
void scr_date_release_v(void *p);

/* -- Date VALUES (scr_date.c, behind the moduleUsesDate link gate) -----
 * scr_date_new TimeClips its argument and comes back +1; the string form
 * runs the SAME parser scr_date_parse_get_time is, so
 * the value and composed forms cannot drift.  scr_date_value is
 * getTime()/valueOf() over a BORROWED receiver.  The seven UTC field
 * reads are pure arithmetic over the time value -- no host state, so no
 * platform can disagree about them -- and answer NaN on an invalid Date,
 * exactly as Node does.  None of them throws. */
ScrDate *scr_date_new(double ms); /* +1 */
ScrDate *scr_date_new_str(ScrStr *s); /* +1; borrowed string */
double scr_date_value(ScrDate *d); /* borrowed */
ScrStr *scr_insp_date(ScrDate *d); /* util.inspect: ISO form, or "Invalid Date"; +1 */
/* toLocale{,Date,Time}String(locales, options) (kind 4/5/6) and Intl.DateTimeFormat#format (kind 7) for every ICU
 * locale: locales text ("" or NULL = the default locale, tags joined by ","), option name / TAGGED value string[]
 * ('s' string, 'n' number, 'b' boolean, 'z' null, 'u' undefined). +1, or NULL with a pending RangeError/TypeError. */
ScrStr *scr_date_format_opts(double ms, double kind, ScrStr *locale, ScrArr *kv);
/* The same with the options (and the locales) read from checked-dynamic values; +1, or NULL with the exception pending. */
ScrStr *scr_date_locales_text(const ScrDyn *locales);
ScrStr *scr_date_format_opts_dyn(double ms, double kind, ScrStr *locale, const ScrDyn *opts);
void scr_jb_put_date(ScrJsonBuf *b, ScrDate *d); /* JSON.stringify: "iso" or null */
double scr_date_utc_full_year(double ms);
double scr_date_utc_month(double ms);
double scr_date_utc_date(double ms);
double scr_date_utc_hours(double ms);
double scr_date_utc_minutes(double ms);
double scr_date_utc_seconds(double ms);
double scr_date_utc_ms(double ms);
double scr_date_utc_day(double ms);
/* LOCAL time (scr_date.c): LocalTime(t) as a time value -- the local
 * field getters are the UTC getters over it -- and getTimezoneOffset.
 * NaN for an invalid Date. Host zone database: POSIX localtime/gmtime,
 * Windows SystemTimeToTzSpecificLocalTimeEx. Never throw. */
double scr_date_local_time(double ms);
double scr_date_tz_offset(double ms);
/* new Date(y, mo, d, h, mi, s, ms): LOCAL wall time, 2-digit-year rule, +1. */
ScrDate *scr_date_new_parts(double y, double mo, double d, double h, double mi, double s, double ms);
/* UTC of a local time value (scr_lib.c): the zone conversion both new Date(y, m, d, ...) and
 * the local date-time strings of Date.parse use. NaN when the zone cannot answer. */
double scr_date_local_to_utc(double tl);
/* Every setter (opcode table in scr_date.c): mutates the handle, returns the
 * new time value. Borrowed receiver; never throws. */
double scr_date_set(ScrDate *dt, double op, double argc, double a0, double a1, double a2, double a3);
/* Date.prototype.toString (+1; NULL with a catchable Error when the zone's
 * long name is not one this runtime can state -- see scr_date.c). */
ScrStr *scr_date_to_string(double ms);
/* The other Date formatters (kind table in scr_date_fmt.c); +1, never throws. */
ScrStr *scr_date_format(double ms, double kind);
/* Registers the Date handle ops (SCR_DYNH_DATE); emitted into main() under
 * the same moduleUsesDate gate that links scr_date.c. */
void scr_date_dyn_install(void);

/* The WebRTC ownership pairs. Dead code in every program: nothing
 * constructs either handle yet. */
/* Construction and the synchronous state surface. Nothing here touches
 * the network: the transport states answer "new" honestly because ICE,
 * DTLS and SCTP are not wired in yet. Every string is CAPTURED from node
 * v25.9.0 running @roamhq/wrtc, not taken from the spec -- binaryType
 * defaults to "arraybuffer" and readyState after close() is "closing",
 * both of which contradict the specification. */
ScrRtcPeerConnection *scr_rtc_peer_new(void);
ScrStr *scr_rtc_peer_signaling_state(ScrRtcPeerConnection *p);
ScrStr *scr_rtc_peer_ice_connection_state(ScrRtcPeerConnection *p);
ScrStr *scr_rtc_peer_ice_gathering_state(ScrRtcPeerConnection *p);
ScrStr *scr_rtc_peer_connection_state(ScrRtcPeerConnection *p);
void scr_rtc_peer_close(ScrRtcPeerConnection *p);
ScrRtcDataChannel *scr_rtc_peer_create_data_channel(ScrRtcPeerConnection *p,
                                                    ScrStr *label /*borrowed*/,
                                                    bool ordered);
ScrStr *scr_rtc_dc_label(ScrRtcDataChannel *c);
ScrStr *scr_rtc_dc_protocol(ScrRtcDataChannel *c);
bool scr_rtc_dc_ordered(ScrRtcDataChannel *c);
double scr_rtc_dc_buffered_amount(ScrRtcDataChannel *c);
ScrStr *scr_rtc_dc_ready_state(ScrRtcDataChannel *c);
ScrStr *scr_rtc_dc_binary_type(ScrRtcDataChannel *c);
void scr_rtc_dc_set_binary_type(ScrRtcDataChannel *c, ScrStr *v /*borrowed*/);
void scr_rtc_dc_close(ScrRtcDataChannel *c);

/* The joined half: the offer/answer exchange, the event handlers and
 * send. scr_wrtc_conn.c is the transport underneath. */
ScrStr *scr_rtc_peer_create_offer(ScrRtcPeerConnection *p);
/* Both answer an ALREADY-SETTLED promise, the fs/promises stance: a
 * validation failure throws and scr_promise_settled_void moves that
 * exception in as the REJECTION, which is what node does here -- these
 * two reject, they do not throw synchronously. */
ScrPromise *scr_rtc_peer_set_local_description(ScrRtcPeerConnection *p, ScrStr *type /*borrowed*/);
ScrPromise *scr_rtc_peer_set_remote_description(ScrRtcPeerConnection *p, ScrStr *type /*borrowed*/,
                                                ScrStr *sdp /*borrowed*/);
void scr_rtc_peer_on_ice_connection_state_change(ScrRtcPeerConnection *p, ScrClosure *cb /*+1*/);
void scr_rtc_peer_on_ice_gathering_state_change(ScrRtcPeerConnection *p, ScrClosure *cb /*+1*/);
void scr_rtc_peer_on_signaling_state_change(ScrRtcPeerConnection *p, ScrClosure *cb /*+1*/);
void scr_rtc_peer_on_connection_state_change(ScrRtcPeerConnection *p, ScrClosure *cb /*+1*/);
void scr_rtc_dc_on_open(ScrRtcDataChannel *c, ScrClosure *cb /*+1*/);
void scr_rtc_dc_on_close(ScrRtcDataChannel *c, ScrClosure *cb /*+1*/);
void scr_rtc_dc_on_error(ScrRtcDataChannel *c, ScrClosure *cb /*+1*/);
/* The message adapter, the scr_net_data_thunk_* shape: the pointer says
 * whether the listener WANTS the payload. A zero-parameter listener gets
 * the ignoring thunk rather than a NULL check at every delivery. */
typedef void (*ScrRtcMsgFn)(ScrClosure *cb, ScrBytes *payload /*borrowed*/);
void scr_rtc_dc_on_message(ScrRtcDataChannel *c, ScrClosure *cb /*+1*/, ScrRtcMsgFn fn);
void scr_rtc_msg_thunk0(ScrClosure *cb, ScrBytes *payload);
void scr_rtc_msg_thunk_bytes(ScrClosure *cb, ScrBytes *payload);
/* Both THROW InvalidStateError when the channel is not open -- the
 * oracle's message, captured: "RTCDataChannel.readyState is not 'open'". */
void scr_rtc_dc_send_str(ScrRtcDataChannel *c, ScrStr *data /*borrowed*/);
void scr_rtc_dc_send_bytes(ScrRtcDataChannel *c, ScrBytes *data /*borrowed*/);
ScrRtcPeerConnection *scr_rtc_peer_connection_retain(ScrRtcPeerConnection *p);
void scr_rtc_peer_connection_release(ScrRtcPeerConnection *p);
void *scr_rtc_peer_connection_retain_v(void *p);
void scr_rtc_peer_connection_release_v(void *p);
ScrRtcDataChannel *scr_rtc_data_channel_retain(ScrRtcDataChannel *c);
void scr_rtc_data_channel_release(ScrRtcDataChannel *c);
void *scr_rtc_data_channel_retain_v(void *p);
void scr_rtc_data_channel_release_v(void *p);

ScrResponse *scr_response_retain(ScrResponse *r);
void scr_response_release(ScrResponse *r);
void *scr_response_retain_v(void *p);
void scr_response_release_v(void *p);
void scr_response_trace_v(void *p, ScrTraceVisit visit, void *ctx);
double scr_response_status(ScrResponse *r);
bool scr_response_ok(ScrResponse *r);
ScrStr *scr_response_status_text(ScrResponse *r); /* +1 */
ScrStr *scr_response_url(ScrResponse *r);         /* +1 */
bool scr_response_redirected(ScrResponse *r);
bool scr_response_body_used(ScrResponse *r);
ScrFetchHeaders *scr_response_headers(ScrResponse *r); /* +1 */
/* The four body consumers. Each answers a +1 promise, or NULL with a
 * pending TypeError when the body was already read (Node throws there
 * rather than rejecting). json() rejects with JSON.parse's own
 * SyntaxError on malformed input. */
ScrPromise *scr_response_text(ScrResponse *r);
ScrPromise *scr_response_json(ScrResponse *r);
ScrPromise *scr_response_array_buffer(ScrResponse *r);
ScrPromise *scr_response_bytes(ScrResponse *r);

/* Response.body (scr_fetch_body.c): the stream value is the Response. */
typedef struct ScrWebReader ScrWebReader;
void scr_fetch_body_install(void);
ScrResponse *scr_response_body(ScrResponse *r); /* +1, NULL for a null body */
bool scr_web_stream_locked(ScrResponse *r);
ScrPromise *scr_web_stream_cancel(ScrResponse *r);
ScrWebReader *scr_web_stream_get_reader(ScrResponse *r); /* +1, NULL: thrown */
ScrWebReader *scr_web_reader_retain(ScrWebReader *rd);
void scr_web_reader_release(ScrWebReader *rd);
void *scr_web_reader_retain_v(void *p);
void scr_web_reader_release_v(void *p);
void scr_web_reader_trace_v(void *p, ScrTraceVisit visit, void *ctx);
ScrPromise *scr_web_reader_read(ScrWebReader *rd); /* bytes; empty = done */
void scr_web_reader_release_lock(ScrWebReader *rd);
ScrPromise *scr_web_reader_cancel(ScrWebReader *rd);
ScrPromise *scr_web_reader_closed(ScrWebReader *rd);

ScrFetchHeaders *scr_fetch_headers_retain(ScrFetchHeaders *h);
void scr_fetch_headers_release(ScrFetchHeaders *h);
void *scr_fetch_headers_retain_v(void *p);
void scr_fetch_headers_release_v(void *p);
/* headers.get: the ", "-joined value of every matching field (+1), or
 * NULL for the null arm. headers.has: the same walk, no allocation. */
ScrStr *scr_fetch_headers_get(ScrFetchHeaders *h, ScrStr *name /*borrowed*/);
bool scr_fetch_headers_has(ScrFetchHeaders *h, ScrStr *name /*borrowed*/);
ScrArr *scr_fetch_headers_pairs(ScrFetchHeaders *h); /* +1, [name, value, ...] */

/* The abort SEAM (scr_fetch_abort.c, gated on abortSignal && fetchStatic):
 * scr_abort.c and scr_fetch_static.c are independently link-gated, so
 * neither names the other. The conjunction unit installs these at
 * startup. */
/* `on`/`off` are the NATIVE listener pair (scr_abort_signal_add_native).
 * The dialled path never needs them — scr_http_client_signal owns that
 * teardown — but a hop DELEGATED to a dispatcher has no socket and no
 * client, so without a listener an aborted fetch would hang where Node
 * rejects. */
void scr_fetch_abort_seam(void *(*retain)(void *), void (*release)(void *),
                          void (*attach)(void *sig, ScrHttpClientReq *c),
                          bool (*aborted)(void *sig), ScrError *(*error)(void *sig),
                          void (*on)(void *sig, void (*fn)(void *), void *ctx),
                          void (*off)(void *sig, void (*fn)(void *), void *ctx));
/* Live transfers — the RC-audit counterpart of scr_abortsig_live_count. */
size_t scr_fetch_live_count(void);
/* scr_fetch_abort.c's installer, emitted into main() when both gates
 * are on. */
void scr_fetch_abort_install(void);
/* The loop-side registration (scr_async.c, always linked): `pending`
 * joins the exhaustion test (a live handle keeps the process alive, like
 * Node's active TCP handles), `dispatch` runs at every turn top like the
 * events hook, and `pollfd` exposes the unit's poller fd so the idle
 * poll(2) sleep wakes on socket readiness (-1 = no fd yet). */
void scr_loop_set_net(bool (*pending)(void), void (*dispatch)(void), int (*pollfd)(void));
void scr_loop_set_net_watching(bool (*fn)(void));
/* The HTTP connections checker (scr_http.c): due() answers the next tick
 * strictly after now (HUGE_VAL when none; a sleep cap only, never liveness),
 * sweep() runs the expiry pass when that tick has come. */
void scr_loop_set_http_timeouts(double (*due)(void), void (*sweep)(void));
/* win32: the poller backend's readiness-driven idle wait (scr_platform.h).
 * Registered from scrp_poller_new; NULL everywhere else. */
void scr_loop_set_netwait(bool (*fn)(double));
/* True when fibers are queued on the microtask ready queue — dispatch
 * hooks use it to yield between event batches so promise jobs interleave
 * (net's sweep/drain alternation). */
bool scr_loop_has_ready(void);
/* One macrotask boundary: the user tick queue, then the promise jobs, to
 * joint exhaustion (Node's callback-scope close). The loop's stations call
 * it between the callbacks they deliver. */
void scr_loop_drain_callback(void);
/* True once an exception is pending or a callback boundary decided a fatal
 * unhandled rejection: a station stops delivering and the loop exits. */
bool scr_loop_stopping(void);

/* ── node:dgram + node:dns (scr_dgram.c — compiled only when the program
 * uses either; design note atop the file). One lean refcounted handle
 * kind (the netSocket ownership story: listeners MOVE in and drop at
 * settlement); dns.lookup rides the same unit — getaddrinfo runs AT CALL
 * TIME and the callback defers to the next loop turn. Self-contained: no
 * symbol here requires scr_net.c to link. */
typedef struct ScrDgramSocket ScrDgramSocket;
/* The message adapter: msg and the rinfo parts arrive BORROWED (multiple
 * listeners see the same datagram); adapters retain what they keep. */
typedef void (*ScrDgramMsgFn)(ScrClosure *cb, ScrBytes *msg, ScrStr *addr, ScrStr *family, double port, double size);
/* The dns.lookup adapter: everything borrowed. errmsg set = the failure path
 * (address and family are undefined in Node); otherwise addr NULL = Node's
 * null address for an empty name, else the answer string with family 4/6. */
typedef void (*ScrDnsLookupFn)(ScrClosure *cb, ScrStr *errmsg, ScrStr *addr, double family);

ScrDgramSocket *scr_dgram_retain(ScrDgramSocket *s);
void scr_dgram_release(ScrDgramSocket *s);
void *scr_dgram_retain_v(void *p);
void scr_dgram_release_v(void *p);

ScrDgramSocket *scr_dgram_create(bool reuse_addr); /* +1 */
/* bind/connect: host borrowed; "" binds 0.0.0.0 (bind's Node default).
 * The callback (nullable, moves) registers as once('listening') /
 * once('connect'). Both THROW Node's state errors on a bound/connected/
 * closed socket; runtime failures (EADDRINUSE) are the async 'error'. */
void scr_dgram_bind(ScrDgramSocket *s, double port, ScrStr *host /*borrowed*/, ScrClosure *cb /*moves, nullable*/);
void scr_dgram_connect(ScrDgramSocket *s, double port, ScrStr *host /*borrowed*/, ScrClosure *cb /*moves, nullable*/);
void scr_dgram_send_str(ScrDgramSocket *s, ScrStr *data /*borrowed*/, double port, ScrStr *host /*borrowed*/);
void scr_dgram_send_bytes(ScrDgramSocket *s, ScrBytes *data /*borrowed*/, double port, ScrStr *host /*borrowed*/);
/* send(msg) on a CONNECTED socket: the destination is the one connect(2)
 * installed. On an unconnected socket these throw ERR_SOCKET_BAD_PORT,
 * which is what Node does -- it validates the absent port first. */
void scr_dgram_send_conn_str(ScrDgramSocket *s, ScrStr *data /*borrowed*/);
void scr_dgram_send_conn_bytes(ScrDgramSocket *s, ScrBytes *data /*borrowed*/);
/* send over dyn arguments (Node's signature shuffle, slice bounds, list/type contracts,
 * port/address validation, the connected-state errors), then the real send:
 * a single payload, a sliced view, or a LIST concatenated; a completion
 * callback fires one loop turn later with (null, bytes). Borrowed. */
void scr_dgram_send_dyn(ScrDgramSocket *s, const ScrDyn *buffer, const ScrDyn *a1,
                        const ScrDyn *a2, const ScrDyn *a3, const ScrDyn *a4, const ScrDyn *a5);
/* address() parts: ip THROWS "Not running" before bind/connect (+1
 * otherwise); family/port are only called after ip succeeded. */
ScrStr *scr_dgram_addr_ip(ScrDgramSocket *s);     /* +1, may throw */
ScrStr *scr_dgram_addr_family(ScrDgramSocket *s); /* +1 */
double scr_dgram_addr_port(ScrDgramSocket *s);
void scr_dgram_close(ScrDgramSocket *s, ScrClosure *cb /*moves, nullable*/); /* throws on closed */
void scr_dgram_unref(ScrDgramSocket *s);
void scr_dgram_ref(ScrDgramSocket *s);
void scr_dgram_on_message(ScrDgramSocket *s, ScrClosure *cb /*moves*/, ScrDgramMsgFn fn, bool once);
void scr_dgram_on_error(ScrDgramSocket *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once);
void scr_dgram_on_listening(ScrDgramSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_dgram_on_close(ScrDgramSocket *s, ScrClosure *cb /*moves*/, bool once);
void scr_dgram_on_connect(ScrDgramSocket *s, ScrClosure *cb /*moves*/, bool once);
/* The runtime-provided message adapters (zero/one-param listeners; the
 * two-param rinfo shape is emitted per record shape). */
void scr_dgram_msg_thunk0(ScrClosure *cb, ScrBytes *msg, ScrStr *addr, ScrStr *family, double port, double size);
void scr_dgram_msg_thunk1(ScrClosure *cb, ScrBytes *msg, ScrStr *addr, ScrStr *family, double port, double size);
/* dns.lookup: hostname borrowed, family 0 (AF_UNSPEC, the two-argument
 * form), 4 or 6, the callback moves. IP literals answer without the
 * resolver; a name runs getaddrinfo NOW (blocking — SEMANTICS.md).
 * Delivery defers to the next loop turn; literal answers queue first. */
void scr_dns_lookup(ScrStr *hostname /*borrowed*/, double family, ScrClosure *cb /*moves*/, ScrDnsLookupFn fn);
void scr_dns_thunk0(ScrClosure *cb, ScrStr *errmsg, ScrStr *addr, double family);
/* DEP0118's route into the process warning channel. scr_dgram.c never
 * references the channel's unit (scr_async_dyn.c): a dns-using program's
 * main installs scr_emit_warning here when that unit is linked, and
 * otherwise the default report is printed directly. */
typedef void (*ScrDnsWarnHookFn)(const char *name, const char *code, ScrStr *message);
void scr_dns_set_warn_hook(ScrDnsWarnHookFn fn);
/* The dns.lookup failure Error: message borrowed, code read from it. +1. */
ScrError *scr_dns_error_new(ScrStr *msg /*borrowed*/);
void scr_dgram_install(void);
ScrDyn *scr_dns_resolve_srv_dyn_value(void); /* dns.resolveSrv as a value (+1): the runtime's one immortal function box */
ScrDyn *scr_dns_set_servers_dyn_value(void);
ScrDyn *scr_dns_get_servers_dyn_value(void);
ScrDyn *scr_dns_lookup_dyn_value(void); /* dns.lookup as a value (+1) */
ScrDyn *scr_dns_resolver_ctor_dyn_value(void); /* dns.Resolver, the constructible class value (+1) */
#ifdef SCR_RC_AUDIT
long scr_dgram_live_count(void);
#endif
/* The loop-side registration (scr_async.c, always linked) — the net
 * hook's exact shape, one more nullable slot set. */
void scr_loop_set_dgram(bool (*pending)(void), void (*dispatch)(void), int (*pollfd)(void));
/* scr_wrtc.c's loop hook. No pollfd: the WebRTC transport owns its own
 * UDP socket and reads it inside the pump, so there is no readiness fd
 * for the loop to wait on. */
void scr_loop_set_wrtc(bool (*pending)(void), void (*dispatch)(void));
void scr_wrtc_install(void);

/* ── better-sqlite3 (scr_sqlite.c — compiled only when the program uses
 * it, ALONGSIDE the vendored SQLite amalgamation; design note atop the
 * file, which also lists the surface refused by name rather than served
 * partially).
 *
 * Two opaque refcounted handles. Every entry point BORROWS its arguments
 * and returns +1, the libCall convention; the ones that can raise leave
 * NULL with a catchable exception pending (SqliteError-shaped: an Error
 * whose `name` reads "SqliteError" and whose `code` is the extended
 * result code's name). The dyn-returning three answer the row shape,
 * because a row's members are a property of the SQL text and not of the
 * program's types. */
typedef struct ScrSqliteDb ScrSqliteDb;
typedef struct ScrSqliteStmt ScrSqliteStmt;

ScrSqliteDb *scr_sqlite_db_retain(ScrSqliteDb *d);
void scr_sqlite_db_release(ScrSqliteDb *d);
void *scr_sqlite_db_retain_v(void *p);
void scr_sqlite_db_release_v(void *p);
ScrSqliteStmt *scr_sqlite_stmt_retain(ScrSqliteStmt *s);
void scr_sqlite_stmt_release(ScrSqliteStmt *s);
void *scr_sqlite_stmt_retain_v(void *p);
void scr_sqlite_stmt_release_v(void *p);

ScrSqliteDb *scr_sqlite_open(const ScrStr *path, bool readonly, bool must_exist, double timeout);
ScrSqliteDb *scr_sqlite_close(ScrSqliteDb *db);
ScrSqliteStmt *scr_sqlite_prepare(ScrSqliteDb *db, const ScrStr *sql);
ScrSqliteDb *scr_sqlite_exec(ScrSqliteDb *db, const ScrStr *sql);
ScrDyn *scr_sqlite_pragma(ScrSqliteDb *db, const ScrStr *source, bool simple);
ScrStr *scr_sqlite_db_name(const ScrSqliteDb *db);
bool scr_sqlite_db_open(const ScrSqliteDb *db);
bool scr_sqlite_db_readonly(const ScrSqliteDb *db);
bool scr_sqlite_db_memory(const ScrSqliteDb *db);
bool scr_sqlite_db_in_transaction(const ScrSqliteDb *db);

/* The call site's ARGUMENT LIST — better-sqlite3's Binder walks the JS
 * `arguments` object, and this is that object as a checked-dynamic
 * array, built by one argsNew and one argsPush per argument written. */
/* node:sqlite (scr_node_sqlite.c): 0 the CommonJS exports object, 1 the ESM namespace, 2 DatabaseSync, 3 StatementSync, 4 Session, 5 constants,
 * 6 backup. +1. */
ScrDyn *scr_node_sqlite_value(double which);
/* 1 before and 0 after a `new` the compiler calls through a function slot. */
void scr_node_sqlite_constructing(double on);

ScrDyn *scr_sqlite_args_new(void);
ScrDyn *scr_sqlite_args_push(ScrDyn *args, ScrDyn *v);
/* A spread argument: the source's elements each become their own entry,
 * so the spread's run-time length is the call's argument count. May throw
 * the spread-call TypeError. */
ScrDyn *scr_sqlite_args_push_spread(ScrDyn *args, const ScrDyn *src, const ScrStr *what);

ScrDyn *scr_sqlite_run(ScrSqliteStmt *st, const ScrDyn *args);
ScrDyn *scr_sqlite_get(ScrSqliteStmt *st, const ScrDyn *args);
ScrDyn *scr_sqlite_all(ScrSqliteStmt *st, const ScrDyn *args);

ScrSqliteStmt *scr_sqlite_stmt_pluck(ScrSqliteStmt *st, bool use);
ScrSqliteStmt *scr_sqlite_stmt_expand(ScrSqliteStmt *st, bool use);
ScrSqliteStmt *scr_sqlite_stmt_raw(ScrSqliteStmt *st, bool use);
ScrSqliteStmt *scr_sqlite_stmt_safe_ints(ScrSqliteStmt *st, bool use);
ScrDyn *scr_sqlite_stmt_columns(ScrSqliteStmt *st);
ScrStr *scr_sqlite_stmt_source(const ScrSqliteStmt *st);
bool scr_sqlite_stmt_reader(const ScrSqliteStmt *st);
bool scr_sqlite_stmt_readonly(const ScrSqliteStmt *st);
bool scr_sqlite_stmt_busy(const ScrSqliteStmt *st);

/* ── better-sqlite3 as VALUES (scr_sqlite_value.c — compiled only when a
 * program reaches the package through an UNTYPED namespace; the typed
 * lane above needs none of it).
 *
 * `scr_sqlite_value_ctor` is the namespace's `default` / `module.exports`
 * export: a callable whose `new` (and whose bare call — the package's own
 * constructor re-enters itself when new.target is null) opens a database
 * and answers the object below. `scr_sqlite_value_error_class` is the
 * `SqliteError` export, present so `typeof` reads "function" like Node's.
 * `scr_sqlite_value_db` is the Database object itself, exported so the
 * typed lane can hand the same value out if a boxing site ever needs it.
 * All three answer +1. */
ScrDyn *scr_sqlite_value_ctor(void);
ScrDyn *scr_sqlite_value_error_class(void);
ScrDyn *scr_sqlite_value_db(ScrSqliteDb *db);

/* ── fs.watch (scr_watch.c — compiled only when the program uses it;
 * design note atop the file). FSWatcher handles over the unit's own
 * event backend (kqueue EVFILT_VNODE on macOS/BSD, inotify on Linux):
 * refcounted, listeners MOVE in (released at
 * close/exit — the child ownership story), an open watcher keeps the
 * loop alive until close() (Node's persistent default). */
typedef struct ScrWatcher ScrWatcher;
/* The event adapter: the name ("rename"/"change") arrives BORROWED
 * (static storage); adapters build what their listener declared. */
typedef void (*ScrWatchFn)(ScrClosure *cb, const char *event);

ScrWatcher *scr_watcher_retain(ScrWatcher *w);
void scr_watcher_release(ScrWatcher *w);
void *scr_watcher_retain_v(void *p);
void scr_watcher_release_v(void *p);

/* fs.watch(path, listener?) — path borrowed, the callback (nullable)
 * MOVES. Opens the path NOW and THROWS Node's fs error when it cannot
 * ("ENOENT: ..., watch 'x'" — the polling-fallback catch shape). +1. */
ScrWatcher *scr_fs_watch(ScrStr *path, ScrClosure *cb, ScrWatchFn fn);
void scr_watcher_close(ScrWatcher *w); /* idempotent */
/* The runtime-provided listener adapters (zero-param, and the one-param
 * (eventType: string) shape). */
void scr_watch_thunk0(ScrClosure *cb, const char *event);
void scr_watch_thunk_event(ScrClosure *cb, const char *event);
void scr_watch_install(void);
/* The loop-side registration (scr_async.c, always linked) — the net
 * hook's exact shape, one more nullable slot set. */
void scr_loop_set_watch(bool (*pending)(void), void (*dispatch)(void), int (*pollfd)(void));

/* ── the worker pool (scr_pool.c; design: docs/sonnet-queue.md "thr1 design")
 * ONE generic work queue behind every async API that Node runs on libuv's
 * threadpool. `run` executes on a WORKER thread and may touch ONLY the
 * job's raw memory (malloc'd bytes, buffer data pointers, plain ints) and
 * pure libc: no scr_* allocation, no retain/release (the refcounts are
 * NON-ATOMIC), no throw, no ScrStr/ScrDyn/ScrPromise. `done` runs on the
 * MAIN thread in the loop's poll station, after the whole tick+microtask
 * checkpoint of the previous callback: it settles the promise or calls the
 * callback, releases every buffer the main thread retained before submit,
 * and frees the job. ran=false means the job is being DROPPED at shutdown:
 * release only, never call JS. scr_work_submit is main-thread only. */
typedef struct ScrWork ScrWork;
struct ScrWork {
  ScrWork *next; /* pool-owned linkage */
  const char *name; /* census label (a string literal), or NULL */
  void (*run)(ScrWork *w);
  void (*done)(ScrWork *w, bool ran);
  bool slow; /* set by the submit call */
};
void scr_work_submit(ScrWork *w);
/* A job that can block for as long as a remote peer likes (getaddrinfo): it
 * runs on at most half of the threads, as libuv's slow I/O does. */
void scr_work_submit_slow(ScrWork *w);
/* The same, with the consumer's estimate of the job's CPU cost in
 * microseconds: a cheap job runs inline at submit (see scr_pool.c). */
void scr_work_submit_cost(ScrWork *w, double est_us);
/* A PENDING promise that takes `settled`'s outcome (+1, consumed) from the
 * poll station: Node's delivery time for threadpool APIs the runtime serves
 * with a blocking call whose outcome is already known (fs/promises, the
 * asymmetric-crypto promises). */
ScrPromise *scr_promise_settle_later(ScrPromise *settled);
/* The loop-side registration (scr_async.c, always linked): one table, so a
 * loop without a pool user pays for a single pointer. `wait` is the Windows
 * bounded sleep (NULL elsewhere: the poll(2) fd serves); teardown drops every
 * undelivered job (done(w,false)) after running ones finish. */
typedef struct {
  bool (*pending)(void);
  void (*dispatch)(void);
  int (*pollfd)(void);
  bool (*wait)(double ms);
  void (*teardown)(void);
} ScrPoolHooks;
void scr_loop_set_pool(const ScrPoolHooks *hooks);

/* ── node:test (scr_test.c — compiled only when the program imports it;
 * design note atop the file). Registration builds the test tree while
 * module bodies run (describe callbacks execute AT registration, Node's
 * collection phase); the first registration spawns the runner FIBER,
 * which parks one microtask hop and then runs every test sequentially
 * after main returns — sync bodies called on the fiber (its exception
 * cell isolates throws), async bodies awaited through their spawn
 * wrappers. Reporting is Node v24's spec-reporter shape on stdout;
 * durations are real (nondeterministic — harnesses normalize).
 * ScrStr arguments are BORROWED; closures MOVE. `mode`: 0 run, 1 skip,
 * 2 todo. `flags`: 1 = async body, 2 = body takes the TestContext,
 * 4 = { only: true }. `at` is "file:line:col" of the registration call
 * (the failing-section "test at" line), "" when unknown. */
typedef struct ScrTestCtx ScrTestCtx;
ScrTestCtx *scr_testctx_retain(ScrTestCtx *t);
void scr_testctx_release(ScrTestCtx *t);
void *scr_testctx_retain_v(void *t);
void scr_testctx_release_v(void *t);
void scr_test_register(ScrStr *name, double mode, ScrStr *msg, ScrClosure *cb, double flags, ScrStr *at);
void scr_test_suite(ScrStr *name, double mode, ScrStr *msg, ScrClosure *cb, ScrStr *at);
/* before/after/beforeEach/afterEach on the CURRENT registration parent
 * (`which`: 0 before, 1 after, 2 beforeEach, 3 afterEach). */
void scr_test_hook(double which, ScrClosure *cb, double flags);
/* t.test(...): registers under `t`, runs the subtest INLINE on the
 * runner fiber, and returns the settled promise the `await` consumes (+1). */
ScrPromise *scr_test_sub(ScrTestCtx *t, ScrStr *name, double mode, ScrStr *msg, ScrClosure *cb, double flags, ScrStr *at);
void scr_test_ctx_skip(ScrTestCtx *t, ScrStr *msg);
void scr_test_ctx_todo(ScrTestCtx *t, ScrStr *msg);
void scr_test_ctx_diagnostic(ScrTestCtx *t, ScrStr *msg);
ScrStr *scr_test_ctx_name(ScrTestCtx *t); /* +1 */
/* Main's epilogue (emitted when moduleUsesNodeTest): 1 when any non-todo
 * test failed, Node's exit contract. */
int scr_test_exit_code(void);
#ifdef SCR_RC_AUDIT
long scr_testctx_live_count(void);
#endif

/* ── node:assert (scr_assert.c; scr_assert_match lives in scr_regex.c —
 * it needs the matcher, and every assert.match site carries a regex, so
 * the regex link switch is already on). Failures throw a catchable
 * AssertionError (%Error with name "AssertionError", code
 * "ERR_ASSERTION"); the exception is pending on return, the fs pattern.
 * Generated messages are Node's assertion_error.js scalar forms exactly
 * (the design note atop scr_assert.c lists the documented divergences).
 * All ScrStr/ScrError/ScrRegex arguments are BORROWED. `has_msg`
 * distinguishes an omitted user message from an empty one (Node treats
 * them differently per operator). */
void scr_assert_fail_msg(ScrStr *message); /* takes ownership; always throws */
ScrStr *scr_assert_inspect_str(const ScrStr *s); /* util.inspect quoting; +1 */
void scr_assert_ok(bool pass, ScrStr *message);
bool scr_assert_same_value_f64(double a, double b); /* Object.is */
/* deepStrictEqual over cyclic values: pair memo (enter answers true for
 * a pair already being compared — Node's coinductive memo; leave pops).
 * The compiler-emitted helpers over cycle-capable types wrap with these. */
bool scr_assert_deq_enter(const void *a, const void *b);
void scr_assert_deq_leave(void);
void scr_assert_eq_f64(double a, double b, bool negated, bool deep, ScrStr *msg, bool has_msg);
void scr_assert_eq_str(ScrStr *a, ScrStr *b, bool negated, bool deep, ScrStr *msg, bool has_msg);
void scr_assert_eq_bool(bool a, bool b, bool negated, bool deep, ScrStr *msg, bool has_msg);
void scr_assert_deep_result(bool equal, bool negated, ScrStr *msg, bool has_msg);
/* deepStrictEqual's verdict over two typed-array/Buffer values of one
 * static elem kind: brands_eq (Node compares prototypes — Buffer vs
 * Uint8Array differ; a compile-time answer from the two arguments' checker
 * types) AND same element count AND byte-identical storage. Both sides
 * always evaluate (they are ordinary borrowed arguments), so a
 * compile-time brand mismatch still runs their side effects. Never
 * throws. */
bool scr_assert_bytes_deep_eq(const ScrBytes *a, const ScrBytes *b, bool brands_eq);
/* strictEqual/notStrictEqual over bytes values: reference identity
 * (Object.is on objects), with Node's object-comparison headers —
 * "Values have same structure but are not reference-equal:" when the
 * contents (and static brands) match, the reference-equal expectation
 * header otherwise. Header-only messages, the composite stance
 * (SEMANTICS.md 102). Borrows a/b/msg; throws on the failing verdict. */
void scr_assert_ref_eq_bytes(const ScrBytes *a, const ScrBytes *b, bool negated,
                             bool brands_eq, ScrStr *msg, bool has_msg);
/* strictEqual/notStrictEqual over function values: reference identity
 * with the same object-comparison headers (two distinct functions are
 * never structure-equal, so the failing equal form always expects
 * reference equality). Header-only messages (SEMANTICS.md 102). */
void scr_assert_ref_eq_fn(const ScrClosure *a, const ScrClosure *b, bool negated,
                          ScrStr *msg, bool has_msg);
/* The failing-EQUAL-operator message assembler (createErrDiff's scalar
 * slice): exported for the spoke files that carry their own value
 * inspection (scr_symbol.c's symbol comparison — the assert.match
 * precedent). `ia`/`ib` are the inspected actual/expected bytes;
 * `quotes` counts string-typed sides (2 quote chars each, excluded from
 * the 12-char short-form budget); `strings` enables the stacked form's
 * first-difference `^` indicator. Throws; borrows msg. */
void scr_assert_eq_fail(const char *ia, size_t la, const char *ib, size_t lb,
                        int quotes, bool both_zero, bool strings, bool deep,
                        ScrStr *msg, bool has_msg);
/* The failing NOT-equal-operator twin: `insp` is the inspected actual. */
void scr_assert_neq_fail(const char *insp, size_t ilen, bool deep,
                         ScrStr *msg, bool has_msg);
/* strictEqual/notStrictEqual/deepStrictEqual/notDeepStrictEqual where
 * either operand is a checked-dynamic value (the frontend boxes a static
 * side into the checked-dynamic tree first). Strict pair: SameValue over the dyn kinds —
 * Object.is numbers, byte-equal strings, units by kind, node identity
 * for arrays/objects/bytes, BOXED-CLOSURE identity for functions. Deep
 * pair: the structural dyn walk (per-element arrays, key-set objects,
 * brand-aware bytes via the buffer flavor bit, closure identity for
 * functions). Generated messages reproduce assertion_error.js — the
 * scalar simple/stacked forms byte-exactly, composite values rendered
 * compact:false/sorted through the checked-dynamic tree and diffed with the real myers
 * line printer (the design note atop scr_assert.c's dyn section lists
 * the divergences). Borrows everything; throws on the failing verdict. */
void scr_assert_eq_dyn(ScrDyn *a, ScrDyn *b, bool negated, bool deep,
                       ScrStr *msg, bool has_msg);
/* assert.throws / assert.rejects whose callback returned (or whose
 * promise fulfilled): "Missing expected exception|rejection" with Node's
 * details — ` (${expected.name})` when the expected class/shape carries a
 * name (has_ename), then `: message` or `.`. */
/* Node's expectsError over an error-INSTANCE expected: the expected dyn
 * error's keys (minus the %error marker) each deep-compare against the
 * caught value's; mismatches throw the deep-equal AssertionError. */
void scr_assert_expects_err_dyn(ScrDyn *actual, ScrDyn *expected, ScrStr *msg, bool has_msg);
void scr_assert_throws_none(bool rejection, ScrStr *ename, bool has_ename,
                            ScrStr *msg, bool has_msg);
void scr_assert_throws_mismatch(ScrStr *expected_name, ScrError *err,
                                ScrStr *msg, bool has_msg);
/* assert.throws(fn, <object shape>) — Node's expectedException over the
 * static error surface (name/message/code). A tiny per-call accumulator:
 * begin stashes the caught error, each slot call adds one expected key
 * (key ids: 0 code, 1 message, 2 name — inspect's SORTED render order),
 * and end runs the comparison, throwing Node's deep-equal Comparison
 * diff (byte-exact: the bounded key set makes the full rendering
 * enumerable) or the custom message. Regex-valued slots enter
 * through scr_regex.c (scr_assert_shape_re) which tests eagerly and
 * stores the verdict + rendered source, so this file stays libregexp-free;
 * scr_assert_shape_actual is its borrowed key-value getter (NULL =
 * absent). Straight-line calls between begin and end — no fiber
 * suspension, so the accumulator is safely a static. */
void scr_assert_shape_begin(ScrError *err);
void scr_assert_shape_str(int key, ScrStr *v);
void scr_assert_shape_slot_re(int key, bool matched, ScrStr *rendered /* moves */);
ScrStr *scr_assert_shape_actual(int key); /* borrowed; NULL = absent */
void scr_assert_shape_end(ScrStr *msg, bool has_msg);
/* assert.doesNotReject whose rejection MATCHED (or had no expected):
 * "Got unwanted rejection[: message].\nActual message: \"...\"". */
void scr_assert_unwanted_rejection(ScrError *err, ScrStr *msg, bool has_msg);
/* assert.ifError over the static surface: throws for ANY value the
 * frontend routes here (Node: everything but null/undefined, falsy
 * included) — "ifError got unwanted exception: " + the error's message
 * (its name when the message is empty — Node reads constructor.name,
 * identical for the builtin hierarchy, SEMANTICS.md 105's stance for
 * subclasses) or the value's inspection. */
void scr_assert_iferror_err(ScrError *err);
void scr_assert_iferror_f64(double x);
void scr_assert_iferror_str(ScrStr *s);
void scr_assert_iferror_bool(bool b);
/* The checked-dynamic argument: dyn-kind dispatch — units pass quietly,
 * %error-marked objects throw with the error's message, everything else
 * with the inspection. */
void scr_assert_iferror_dyn(const ScrDyn *v);
/* assert.match / assert.doesNotMatch (scr_regex.c): a fresh exec from
 * index 0 — Node's exec on a fresh regex; lastIndex statefulness is not
 * modeled (SEMANTICS.md's regex stance), so g/y-flagged regexes test like
 * their flag-free twins instead of aborting. */
void scr_assert_match(ScrStr *s, ScrRegex *re, bool negated, ScrStr *msg, bool has_msg);
/* assert.throws(fn, /regex/) whose thrown ERROR did not match: Node tests
 * String(actual) ("Name: message") and reports the regex-mismatch message
 * with the input inspected (scr_regex.c). Passing calls return. */
void scr_assert_throws_regex(ScrRegex *re, ScrError *err, ScrStr *msg, bool has_msg);
/* assert.throws(fn, {message: /re/, ...}): the regex-valued shape slot —
 * tests the stashed actual key eagerly, stores verdict + rendered
 * /source/flags into the accumulator (scr_regex.c). */
void scr_assert_shape_re(int key, ScrRegex *re);
/* assert.doesNotReject's regex predicate over String(error) — never
 * throws (scr_regex.c). */
bool scr_assert_regex_err_test(ScrRegex *re, ScrError *err);
/* strictEqual/notStrictEqual/deep twins over symbol values: pointer
 * identity (a symbol IS its identity), messages from the symbols'
 * "Symbol(desc)" rendering — string-style stacked diffs with the `^`
 * first-difference indicator, v24 exactly (scr_symbol.c). */
void scr_assert_eq_sym(ScrSym *a, ScrSym *b, bool negated, bool deep,
                       ScrStr *msg, bool has_msg);

/* ── console ──────────────────────────────────────────────────────────── */

typedef struct {
  enum { SCR_ARG_F64, SCR_ARG_STR, SCR_ARG_BOOL } tag;
  union {
    double f;
    ScrStr *s;
    bool b;
  } v;
} ScrLogArg;

/* Space-joined args + '\n', submitted before return. Borrows string args. */
void scr_console_log(size_t n, const ScrLogArg *args);
/* The stderr twin (console.error AND console.warn — one stream in Node):
 * identical formatting, with stdout settled first so merged (2>&1) output
 * keeps source order. */
void scr_console_error(size_t n, const ScrLogArg *args);

#endif /* SCR_RUNTIME_H */
