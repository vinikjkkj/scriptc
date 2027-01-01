/* The binary SIZE CLASSES, in one place because two suites weigh the same
 * artifacts for the same reason: island.test.ts pins that the embedded
 * engine never leaks into a static build, and regex.test.ts pins that
 * linking libregexp costs a library, not an engine.
 *
 * The absolute numbers are toolchain- and container-format-specific and
 * page-granular, so each platform is calibrated from a measurement and
 * given roughly one native page of headroom. What the bounds actually
 * protect is the DISTANCE between classes, which is the same everywhere:
 *
 *   static → regex   ≈ +135 KB   (libregexp + libunicode)
 *   static → engine  ≈ +620 KB   (the embedded QuickJS archive)
 *
 * Measurements:
 *   linux   Ubuntu 24.04 / clang (the canonical Sandbox): 387,600 static,
 *           540,232 with regex linked.
 *   darwin  Mach-O, ~353 KB static (segments round to 16 KB, so a few
 *           hundred bytes of new runtime can tip a whole page).
 *   win32   PE/COFF via `zig cc -target x86_64-windows-gnu`, 2026-08-08:
 *           626,688 static and 763,904 with regex — a +137,216 delta, the
 *           same library-sized step. The baseline is ~240 KB above the ELF
 *           one because mingw's CRT links statically; that is a constant
 *           of the container format, not runtime growth, and it cannot
 *           hide an engine-sized jump any more than the other two can.
 *
 * SUPERSEDED 2026-10-05 - READ THE 2026-10-05 ENTRY BELOW BEFORE THIS ONE.
 * The claim this paragraph makes was true when it was written and is FALSE
 * now: the anchors have since been re-recorded in the CROSS lane, and a
 * reader who trusts this paragraph measures host-native and sees a phantom
 * 8 KB regression. That happened on 2026-10-05.
 *
 * WHICH WIN32 BUILD THE RECORDED PAIR BELONGS TO, measured 2026-08-31.
 * The prose above names `zig cc -target x86_64-windows-gnu`, but the
 * RECORDED figures track the HOST-NATIVE zigcc build (SCRIPTC_TARGET
 * unset), and the two are not the same binary. One tree, one install, one
 * zig cache, the flag as the only variable, both columns run twice and
 * byte-stable:
 *
 *                     SCRIPTC_TARGET=x86_64-windows-gnu   unset (native)
 *   static hello-world              637,440                   650,752
 *   regex                           778,240                   793,088
 *   vs RECORDED                  -15,872 / -17,408        -2,560 / -2,560
 *
 * So the pair is GREEN natively and RED under the cross target, by about
 * four drift pages on each program. The equal -2,560 offset on two
 * unrelated programs is what identifies the configuration the anchors were
 * last recorded in; the unequal offsets in the other column are the
 * giveaway that it is not that one.
 *
 * THIS IS NOT A REGRESSION AND NOT A NUMBER TO NUDGE. `zig cc` with no
 * -target builds for the native CPU model and its own archive cache
 * flavor; the explicit triple builds baseline and a separate flavor (the
 * per-target flavor note on ensureEngineArchive). Both are correct
 * binaries. Neither anchor is moved here, because moving one would just
 * break the other configuration.
 *
 * WHAT EACH HALF WAS WITNESSED BY, since they differ. The REGEX floor was
 * run as this suite's own test with the flag unset and PASSED, so that
 * half is end-to-end. The static figure is a direct compile() measurement,
 * because island.test.ts additionally builds a --dynamic binary and the
 * NATIVE engine archive goes through the historical CMake recipe rather
 * than the cross recipe's four-TU `zig ar` pack -- on this box that recipe
 * produces no libqjs.a (`ENOENT ... copyfile ...libqjs.a`) and the test
 * dies after the static build it was going to weigh. The vendor cache here
 * holds only `-x86_64-windows-gnu` and `-aarch64-linux-gnu...` flavors and
 * no bare host one, which is the same fact from the other side. That is a
 * second reason a win32 brief pins SCRIPTC_TARGET, and it is why the two
 * floors cannot both be witnessed by the suite in one configuration on
 * this host.
 *
 * It matters because a brief that mandates SCRIPTC_TARGET -- several do,
 * because the differential lanes want a pinned triple -- makes BOTH floors
 * fire, and the complaint says "SHRANK by 15,872", which reads exactly like
 * a 16 KB regression somebody just introduced. It cost one block a full
 * base-vs-branch A/B to establish that its own diff moved neither floor by
 * a single byte. Before believing either floor, check whether
 * SCRIPTC_TARGET is set in the environment that produced the number.
 *
 * RECALIBRATED 2026-08-08, same toolchain, after SCR_DYN_OBJINST (the
 * class-instance dyn kind) landed in the always-linked dyn core: 632,320
 * static. Measured A/B on the same tree, the kind itself is +2,048 — one
 * page — and the other +3,584 is drift the win32 ceiling had already
 * absorbed since the calibration above (main measured 630,272 immediately
 * before this change, 1,728 under the old bound). Recording both halves
 * because the second is the one that will bite the next feature: the
 * headroom was nearly gone and the number did not say so.
 *
 * What these bounds protect is the DISTANCE between classes, and the
 * distances are untouched — a 2 KB kind cannot hide a 135 KB library or a
 * 620 KB engine. linux and darwin cannot be re-measured from this box, so
 * they move by exactly the +2,048 this change costs everywhere, which
 * preserves whatever headroom each had rather than inventing new headroom
 * for a platform nobody weighed.
 *
 * RECALIBRATED AGAIN 2026-08-09, same toolchain, after SCR_DYN_ARRBUF (the
 * ArrayBuffer dyn kind) joined the same always-linked core: 637,440 static,
 * over the 637,000 above. Measured A/B on two worktrees at the same commit,
 * the arithmetic is:
 *
 *   main (b165184)   635,904        <- 3,584 above the last calibration
 *   this change      637,440        <- +1,536 for the kind itself
 *
 * so of the 4,680 bytes of headroom the last recalibration left, 3,584 were
 * gone to unrelated merges BEFORE this change compiled a line, and the kind
 * spent the remaining 1,096 and 440 more. That is the second time running
 * that the ceiling was reached mostly by drift, which is the number worth
 * carrying forward: a dyn kind costs one page or less (+2,048 then, +1,536
 * now — this one is cheaper because only the ArrayBuffer half is always
 * linked; the child-stream handle ops live in the gated scr_dyn_handle.c
 * and a hello-world never links them), while the gap between calibrations
 * costs two.
 *
 * The REGEX class was measured SEPARATELY rather than moved by the static
 * delta, and it is as well, because it does not grow by the same amount:
 *
 *   main (b165184)   773,632        <- 368 bytes under the old 774,000
 *   this change      776,704        <- +3,072, TWICE the static delta
 *
 * Assuming the two classes move together would have set this bound 1,536
 * bytes too low and turned a green canary red for the next reader. Note
 * also how little room the regex ceiling had left: 368 bytes, against the
 * static one's 4,680 — the tighter of the two, and nothing said so.
 *
 * MEASURED AGAIN 2026-08-09, same toolchain, after SCR_DYN_BIG (the
 * bigint dyn kind) joined the same always-linked core — and this time
 * NOTHING MOVES, which is the point of writing it down:
 *
 *   this change   638,976 static   (+1,536 over the 637,440 above)
 *                 778,752 regex    (+2,048 over the 776,704 above)
 *
 * Both are UNDER the bounds already set (3,024 and 2,248 of headroom
 * left), so the win32 numbers stay where they are. Raising a ceiling one
 * has not reached only loosens the canary, and the previous two
 * recalibrations raised because they TIPPED, not as a ritual.
 *
 * The third dyn kind in a row costs a page or less (+2,048, +1,536,
 * +1,536), which is now enough of a series to plan against — and this
 * one is at the cheap end for a reason worth copying rather than
 * rediscovering: the bigint PAYLOAD behaviour (766 lines of digits) is
 * not here at all. scr_bigint.c stays gated on `opts.bigint`, and the
 * always-linked core reaches it through an installed five-entry ops
 * table (ScrDynBigOps), the arrangement scr_dyn_jsval_ops already used.
 * What a hello-world pays for is the switch arms and one static pointer.
 * That the gating is real rather than assumed is not a matter of taste
 * either: the first attempt called the GATED constructor from the
 * always-linked structuredClone arm, and this very hello-world failed to
 * link on `undefined symbol: scr_dyn_from_big` — the same failure mode
 * scr_big_low_u64 produced one change earlier. The accounting suite now
 * asserts it (bytes-table-accounting.test.ts).
 *
 * linux and darwin cannot be weighed from this box, so they DO move by
 * exactly what the kind costs here — +1,536 static, +2,048 regex — which
 * preserves whatever headroom each had rather than silently spending it
 * on a platform nobody can re-measure. Same rule the two calibrations
 * above applied, applied to the platforms that need it and not to the
 * one that does not.
 *
 * win32 therefore gets one honest page over each new measurement:
 * 637,440 + 4,096 -> 642,000 static, 776,704 + 4,096 -> 781,000 regex.
 * linux and darwin cannot be weighed from this box, so they move by
 * exactly what this change costs here — +1,536 static, +3,072 regex —
 * which preserves whatever headroom each had rather than inventing new
 * headroom for a platform nobody measured. The static->regex DISTANCE the
 * pair actually protects is untouched: a 3 KB kind cannot hide a 135 KB
 * library or a 620 KB engine.
 *
 * RECALIBRATED 2026-08-11, same toolchain, after the promise
 * payload-conversion MEMO (one pointer on ScrPromise plus three small
 * always-linked functions in scr_async.c). It tipped BOTH bounds, and it
 * is the first change here whose two classes move by the SAME amount:
 *
 *   main (e348a0c)   641,536 static   780,800 regex
 *   this change      642,048 static   781,312 regex
 *
 * +512 on each, against 464 bytes of static headroom and 200 of regex
 * headroom. Two things to carry forward. First, this change costs ONE
 * EIGHTH of a page and still tipped both ceilings: the calibrations above
 * left less room than their arithmetic suggests, for the third time
 * running. Second, the classes moved identically because the cost is
 * always-linked code in scr_async.c, which both lanes carry unchanged —
 * the warning above that regex does NOT move by the static delta is about
 * changes the regex lane duplicates, and this is not one. Measured
 * separately anyway, as that warning demands, rather than derived: the
 * static->regex DISTANCE is 139,264 bytes on BOTH sides, byte for byte,
 * which is the invariant this pair exists to protect.
 *
 * win32 gets one honest page over each new measurement: 642,048 + 4,096
 * -> 646,000 static, 781,312 + 4,096 -> 785,000 regex. linux and darwin
 * cannot be weighed from this box, so they move by exactly what the
 * change costs here — +512 each — which preserves whatever headroom each
 * had rather than inventing new headroom for a platform nobody measured.
 *
 * 2026-08-17 — THE BOUNDS DID NOT MOVE, AND THIS TIME THAT IS THE RESULT.
 *
 * Both win32 ceilings had been RED for days, and the pair above cannot say
 * why: a ceiling reports "651264 is not less than 646000" and names no
 * cause, no delta and no owner, so the only cheap response is to raise it.
 * Raising it is also the one response that clears the gate without testing
 * anything, and this pair had been raised four times in three days, three
 * of those times mostly for drift.
 *
 * Bisecting the static assertion over the 108 first-parent merges since the
 * 2026-08-11 calibration (which measured 642,048) names the crossing
 * exactly:
 *
 *   68556310   645,632   last revision under the bound — 368 bytes spare
 *   8eb37c53   649,216   +3,584, first over. Its 68f2e12b put 145 lines of
 *                        base-URL resolution into scr_url.c.
 *
 * scr_url.c was in RUNTIME_SOURCES — unconditional, in every binary the
 * project builds. So the bound was crossed by growing a translation unit
 * that a hello-world links and CANNOT REACH A LINE OF. Weighed:
 *
 *   static hello-world   654,336        16,384 of it scr_url.c (4 pages)
 *   regex program        794,624        16,896 of it scr_url.c
 *
 * and with the unit dropped from the link set both programs link CLEAN.
 * The unit is now link-gated on moduleUsesUrl (backend/cc.ts's `url`), so:
 *
 *   static   654,336 -> 637,952   bound 646,000, was 8,336 OVER, now 8,048 under
 *   regex    794,624 -> 777,728   bound 785,000, was 9,624 OVER, now 7,272 under
 *
 * Both bands go green with the numbers they already had. Note the regex
 * class moved 512 bytes MORE than the static one, exactly as the warning
 * further up this file says it does — measured separately, not derived.
 *
 * -ffunction-sections -fdata-sections -Wl,--gc-sections was tried FIRST and
 * refuted: it recovers 48 bytes of .rdata virtual size and zero bytes of
 * file size. The runtime is densely cross-referenced through static ops
 * tables, so its unreachable code is not linker-dead; it is dead by PROGRAM
 * reachability, which only a gate can see. Do not re-try the flags.
 *
 * Section attribution of the pre-gate 654,336, so the next reader does not
 * start from nothing (file-aligned raw sizes, every byte accounted):
 *
 *   .text 518,144 | .rdata 110,080 | .pdata 22,528 | headers 1,024
 *   .buildid 512 | .data 512 | .tls 512 | .reloc 1,024
 *
 * Of the .text, the 21 always-linked TUs contribute 325,215 bytes; the rest
 * is mingw's static CRT and the program TU. The four biggest always-linked
 * TUs are scr_json.o (105,845 .text), scr_lib.o (46,480), scr_bytes.o
 * (24,649) and scr_string.o (24,085). scr_json.c CANNOT be gated the way
 * scr_url.c was — it holds the scr_dyn_* core and a hello-world's link
 * fails on 16 undefined symbols without it. scr_console.o looks like 66 KB
 * and is not: 65,536 of that is .bss, which costs address space and zero
 * bytes on disk.
 *
 * Still on the table, measured but NOT taken here (one gate at a time, and
 * one is enough to make both bands green): dropping scr_bytes_io.c as well
 * links clean and takes the static class to 625,664, and scr_random_fill.c
 * on top of that to 624,640.
 */
import { readFileSync } from "node:fs";

const platform = process.platform;

/* 2026-10-20 -- THE LINUX CEILING WAS NEVER MEASURED ON LINUX. IT JUST
 * LOOKED LIKE IT WAS, BECAUSE IT HAD A NUMBER.
 *
 * Real CI (ubuntu-24.04, native clang, no SCRIPTC_CC/SCRIPTC_TARGET --
 * the tests job's own env block sets neither) measured the actual
 * static hello-world at 543,912 bytes (statSync total file size,
 * island.test.ts, shard 1/20, this branch, 2026-10-20) against a
 * STATIC_CLASS_MAX of 405,824 -- a 34% overshoot, "expected 543912 to be
 * less than 405824".
 *
 * git blame says why the ceiling was that far off. Every commit that has
 * ever touched this pair did one of two things to the linux branch:
 *   f7734a342  moved linux, win32 AND darwin by the IDENTICAL +5,632 --
 *              a win32 recalibration's own delta, replayed onto the other
 *              two slots to "preserve their headroom", not a separate
 *              linux measurement.
 *   266b827a58, 113f639282   moved ONLY the win32 literal; linux's
 *              405_824 / 559_848 passed through untouched.
 * No commit in this file's history has ever rebuilt and weighed a linux
 * binary to set this number. The original value (9321314e2a, 392_000) was
 * a round number near the header comment's one-time "canonical Sandbox"
 * measurement (387,600) -- already an estimate, not a recorded figure --
 * and every later change nudged it by someone else's platform's growth.
 * That is a single-platform number wearing a three-way ternary.
 *
 * THIS IS NOT THE PE/ELF CATEGORY ERROR IT COULD HAVE BEEN. STATIC_CLASS_MAX
 * is compared against `statSync(binaryPath).size` on every platform --
 * never against peTextVirtualSize's .text figure, on win32 or linux alike
 * -- so the ELF .text reader added alongside this fix is not implicated in
 * this failure and did not need to agree with PE's VirtualSize for this
 * check to make sense: whole-file byte count is the same kind of quantity
 * in any container format. (The two readers DO return the analogous
 * quantity to each other where it matters -- PE VirtualSize and ELF
 * sh_size are both exact, unrounded section sizes, cross-checked against
 * readelf/objdump -- but that question is orthogonal to this ceiling.)
 *
 * WHAT 543,912 IS NOT: a number I measured on this host. There is no
 * clang here and no Linux machine; `zig cc -target x86_64-linux-gnu` is
 * the only local approximation, and it is not a faithful one -- confirmed
 * with a plain `int main`, not just this runtime: zig cc embeds full
 * DWARF (.debug_info/.debug_loc/...) even with no -g and even with an
 * explicit -g0, which real clang does not do uninvited. Stripping every
 * debug and symbol section from the cross-built probe left 205,072 bytes
 * (.text 139,059) -- still less than half of CI's real 543,912, a gap
 * debug info alone does not explain, so the local probe is not used to
 * set or sanity-check this figure; it is UNMEASURABLE BY THIS METHOD on
 * this host. 543,912 is the live CI number itself, the only trustworthy
 * measurement of the real artifact anyone has taken.
 *
 * The margin below is this file's own win32 rule (CLASS_MAX = anchor + 2
 * x SIZE_DRIFT_PAGE), applied for consistency -- but linux has no
 * RECORDED pair watching it between CI runs the way win32 does, so this
 * headroom is weaker insurance than it looks: ordinary drift here will
 * not be caught at the one-page resolution win32 gets until the ceiling
 * itself is breached again. Flagging rather than solving that gap.
 *
 * REGEX_CLASS_MAX's linux branch is NOT a second live measurement --
 * there is no CI figure for it in hand. It is DERIVED from the real
 * static number plus the only same-platform static-to-regex delta this
 * file has ever recorded for linux, the original "canonical Sandbox" pair
 * in the header comment (387,600 static, 540,232 regex, delta +152,632):
 * 543,912 + 152,632 = 696,544, plus the same 2-page margin. That delta is
 * itself unvalidated by any later linux measurement, so this number is a
 * provisional estimate, not a floor -- the next live CI run of
 * regex.test.ts on linux supersedes it immediately, and almost certainly
 * will: at the old 559,848 ceiling a real regex-linked binary built from
 * today's real static size has no room to fit under it at all.
 *
 * darwin's branch (374_824 / 526_848) is left untouched. It has the exact
 * same lockstep provenance as linux did and no CI job reported it broken
 * here -- changing a number with no evidence behind it would repeat the
 * mistake this comment is correcting, just on a different platform. */
/** A default-built hello-world: no regex, no engine. */
export const STATIC_CLASS_MAX =
  platform === "linux" ? 61_440 : platform === "win32" ? 124_928 : 374_824;

/** A program that uses regex: libregexp + libunicode, never the engine.
 * linux: MEASURED 708,968 in CI (run 39492679940, ubuntu-24.04, regex.test.ts),
 * plus the file's rule of anchor + 2 x SIZE_DRIFT_PAGE. This replaces the
 * DERIVED 704,736 of caa01727, which was not a measurement and was already
 * too low when written: the same regex program weighs 709,088 at caa01727
 * itself (local clang 19, 2026-10-20), i.e. the ceiling failed from birth and
 * nothing grew afterwards. The derivation added a stale static-to-regex delta
 * (+152,632, from the 387,600-byte era) to the new static size; the real delta
 * is +165,208 (543,752 static, 708,960 regex, local clang 19 at 91c553a3).
 * The distance to the engine class (~+620 KB over static) is untouched. */
export const REGEX_CLASS_MAX =
  platform === "linux" ? 229_376 : platform === "win32" ? 259_072 : 526_848;

/* ── the ARMED half of the guard ───────────────────────────────────────
 *
 * The ceilings above protect the DISTANCE between size classes: a 2 KB dyn
 * kind must not be able to hide a 135 KB library or a 620 KB engine. They
 * are deliberately coarse, and being coarse is why they sat red for days
 * saying nothing.
 *
 * These RECORDED figures are the other half, and the loud one. They are
 * what the canonical programs actually weighed when last measured, and the
 * check is TWO-SIDED with a tolerance of one page: a full page of growth
 * fails, and so does a full page of shrink. A shrink matters because it is
 * the failure the ceiling structurally cannot see — this very change is a
 * 16 KB shrink, and no assertion in the suite would have noticed it.
 *
 * When one fails, the fix is never to nudge the number. It is to say in
 * this file what the page BOUGHT, the way every entry above does, and then
 * record the new measurement.
 *
 * win32 only. linux and darwin cannot be weighed from this box, and
 * inventing a figure for a platform nobody measured is the exact mistake
 * the calibrations above keep warning about. Whoever can weigh them should
 * record theirs here; until then they keep the ceilings alone. */
export const SIZE_DRIFT_PAGE = 4_096;

/* 2026-08-18 — SCR_DYN_MAP (the Map/Set dyn kind) joined the same
 * always-linked dyn core, and THE BOUNDS DO NOT MOVE. Measured A/B on two
 * worktrees at the same commit, same toolchain (x86_64-windows-gnu, zig cc
 * 0.16.0, -O2), the two class programs built with default options:
 *
 *   base fb578bc0   637,440 static   777,216 regex
 *   this change     638,976 static   778,240 regex
 *                   +1,536           +1,024
 *
 * against ceilings of 646,000 and 785,000 — 7,024 and 6,760 bytes of
 * headroom left after the change. Neither is reached, and the file's own
 * rule applies: raising a ceiling one has not reached only loosens the
 * canary. So the MAX bounds below are untouched, as they were for
 * SCR_DYN_BIG.
 *
 * The fourth dyn kind in a row costs a page or less (+2,048 OBJINST,
 * +1,536 ARRBUF, +1,536 BIG, +1,536 here), which is now a series worth
 * planning against. This one is at the cheap end for the ARRBUF reason
 * rather than the BIG one: the ScrMap machinery scr_map.c was ALREADY in
 * RUNTIME_SOURCES for every binary, so what the kind adds is the switch
 * arms, three small functions and one payload struct — no new unit and no
 * ops table, because a gated table would have been indirection for a unit
 * that is never gated.
 *
 * The regex class moved 512 bytes LESS than the static one, not more —
 * the third time this pair has moved by different amounts, and the second
 * direction it has done it in. Measured separately, as the warning
 * further up this file demands, and NOT derived from the static delta.
 *
 * One number worth carrying that is nobody's change: base measures 637,440
 * here against the 637,952 RECORDED on 2026-08-17, i.e. main is 512 bytes
 * BELOW its own anchor. The drift page absorbed it silently in both
 * directions. The RECORDED figures below are re-anchored to THIS
 * measurement so the next reader's ±4,096 is measured from something true,
 * which is the whole lesson of the 2026-08-17 bisection above.
 *
 * linux and darwin cannot be weighed from this box. They keep the ceilings
 * alone (there is nothing to move: no bound tipped), for the reason every
 * calibration above gives.
 *
 * —— 2026-08-19, the ToUint32 fast path —————————————————————
 *
 * The regex band went RED and the static one did not, and the split of the
 * bytes is worth having in full because MOST of the red was not the change
 * that tripped it. Two worktrees at b602a066, same toolchain, same options:
 *
 *   base b602a066   642,048 static   781,824 regex
 *   this change     642,560 static   782,848 regex
 *                   +512             +1,024
 *
 * against the figures RECORDED on 2026-08-18, 638,976 and 778,240:
 *
 *   base is already +3,072 static and +3,584 regex above its own anchor.
 *
 * So the change contributes 1,024 of the 4,608 bytes the failure reports
 * and the other 3,584 arrived between the 2026-08-18 recording and
 * b602a066 without anyone re-recording — the drift page absorbed them
 * silently, exactly as the 2026-08-17 note warns it does, until a 1 KB
 * change tipped 0.875 of a page over 1.0. That is the whole reason the
 * ±4,096 has to be measured from something true rather than from an
 * anchor nobody has refreshed, and both numbers are written here so the
 * next reader can tell the 1,024 that is a change from the 3,584 that is
 * accumulated drift.
 *
 * WHAT THE 1,024 BOUGHT, attributed per-flag rather than argued (the three
 * parts of the change are each behind a -D, so each was weighed alone):
 *
 *   SCR_FAST_UINT32   +0 static  +1,024 regex
 *   SCR_CYC_LEAF_SKIP +0         +0
 *   header memset     +0         +0
 *   all three         +512       +1,024
 *
 * The ToUint32 fast path is the whole of it: a range compare and a
 * truncating convert inlined at every use of scr_to_uint32 (the seven
 * bitwise operators plus two charCodeAt paths), with the general form
 * moved out of line into scr_to_uint32_slow. The regex class carries more
 * of the runtime than the static one does, which is why it sees the 1,024
 * and the static class only sees the 512 that the three together round up
 * to at this linker's granularity — the same "these two classes do not
 * move together" the note above records for the fourth time.
 *
 * Headroom after: 3,440 static and 2,152 regex below ceilings of 646,000
 * and 785,000. Both still pass, so both MAX bounds are untouched, for the
 * same reason every calibration above gives: raising a ceiling one has not
 * reached only loosens the canary. The regex headroom is now the tighter
 * of the two and is worth watching — it is half a page.
 *
 * linux and darwin still cannot be weighed from this box. */

/* 2026-08-19 — THE toString SLOT, AND 3,584 BYTES THAT ARE NOT IT.
 *
 * The regex RECORDED check went red on the merge of block/slot with "the
 * regex program GREW by 4096 bytes" — exactly one page, on a program that
 * contains no record and cannot reach a line of the feature. Resolved by
 * four measurements in ONE worktree, same toolchain (x86_64-windows-gnu,
 * zig cc, -O2), a fresh SCRIPTC_CACHE_DIR for each so nothing was served
 * from cache:
 *
 *   fb578bc0  (the 2026-08-18 anchor)   638,976 static   778,240 regex
 *   179f1bc4  (block/slot branch point) 640,000          779,776
 *   b602a066  (main, 7 commits later)   642,048          781,824
 *   4cc01e73  (main + block/slot)       642,048          782,336
 *
 * So the page breaks down, on the regex class:
 *
 *   +1,536  drift already present when block/slot branched
 *   +2,048  main's own 7 commits after that — 7e0adfbe put a size-class
 *           pool in front of malloc and 5d2d3dbb named per-function CPU
 *           time, both always-linked runtime
 *   +  512  block/slot
 *   ------
 *    4,096  the tolerance, reached with 3,584 bytes of it spent before the
 *           feature compiled a line
 *
 * The fourth time this file records a bound reached mostly by drift — and
 * the first time the anchor itself was already stale when the branch that
 * tripped it was cut: 1,536 bytes of the page were gone on day one.
 *
 * WHAT THE SLOT ACTUALLY COSTS, unrounded. The hidden per-instance
 * sc_tostr member is emitted only under IrRecordShape.tostr (emit-shapes.ts
 * appends it as a conditional on s.tostr), so an UNARMED shape has no
 * member and no bytes — verified on the emitted C of a record program that
 * never stringifies: zero occurrences of sc_tostr, zero of scr_rec_tostr.
 * What every binary pays is CODE, not layout: three functions in
 * scr_json.c (scr_rec_tostr, scr_dyn_tostr_closure, scr_rec_tostr_dyn_fn).
 * Weighed as an object file rather than inferred from the binary:
 *
 *   scr_json.o .text   107,061 -> 107,445   = +384 bytes
 *
 * 384 is the honest number. It shows up as +512 on the regex class and as
 * +0 on the static one — the SAME bytes, rounded differently by PE's
 * 512-byte file alignment depending on where the preceding content left
 * the grain. Two classes moving by different amounts is the warning this
 * file has given three times; this is the first entry where the cause is
 * alignment rather than differing content, and the first where one of the
 * two amounts is zero.
 *
 * NOT GATED, and the reason is measured rather than assumed. scr_json.c is
 * always linked and cannot be gated the way scr_url.c was (the 2026-08-17
 * entry: a hello-world fails to link on 16 undefined symbols without it),
 * and in an unarmed binary the three functions are dead by PROGRAM
 * reachability, which that same entry establishes --gc-sections cannot
 * see. Recovering the 384 would take a new TU link-gated on "this module
 * has an armed shape" — for 384 bytes, one forty-second of what the
 * scr_url.c gate recovered. Recorded rather than gated, deliberately;
 * whoever needs the 384 back now knows exactly where it is.
 *
 * The MAX ceilings are UNTOUCHED. Neither is reached — 642,048 against
 * 646,000 and 782,336 against 785,000 — and this file's own rule is that
 * raising a ceiling one has not reached only loosens the canary. What
 * tripped is the two-sided RECORDED pair, and it tripped doing its job.
 *
 * Both figures below are re-anchored to 4cc01e73, the merge: to the tree
 * that exists after block/slot lands, so the next reader's plus-or-minus
 * 4,096 is measured from something true. On block/slot alone they read
 * 2,048 low, inside tolerance. linux and darwin cannot be weighed from
 * this box and keep the ceilings alone, as every calibration above says. */

/** The static hello-world, measured 2026-08-19 on 4cc01e73 (main +
 * block/slot; x86_64-windows-gnu, zig cc, -O2). main alone weighed 642,048
 * in the same run: the toString slot's 384 bytes fell inside existing
 * padding here and cost this class nothing. */
/* superseded below — the merged tree is measured after both changes. */
/** The regex program, same run, same tree. main alone weighed 781,824; the
 * +512 is the slot's 384 bytes rounded up by file alignment, and it is
 * deliberately NOT derived from the static delta — which was zero. */
/* superseded below — see the churn record. */
/* superseded below - see the hot-path-shortcut record. */

/* 2026-08-19 - three runtime hot-path shortcuts (the JSON object-key pool,
 * the Number->string integer fast path, the shared-left concat slack). Both
 * classes move, and both moves are BSS and code in always-linked TUs, so
 * every program pays them. Measured A/B in ONE run on ONE tree, the only
 * difference being the -D that compiles each change out, which is why the
 * OFF row reproduces the previous anchor to the byte:
 *
 *   OFF    (== base 52dcbf36)   642,560 static   782,848 regex
 *   KEY    only                 643,584          783,872     +1,024 / +1,024
 *   NUM    only                 644,096          783,872     +1,536 / +1,024
 *   SLACK  only                 642,560          782,848         +0 /     +0
 *   ALL    (shipped)            644,608          784,384     +2,048 / +1,536
 *
 * What the bytes bought, per change:
 *   KEY   a third ScrPool instance in scr_json.c's BSS (32 head pointers +
 *         32 counts = 384 bytes) plus scr_json_key_alloc/_free, against
 *         3,906,000 raw mallocs a messaging run no longer makes.
 *   NUM   the 201-byte two-digit decimal table plus scr_u64_digits, against
 *         1.38-1.53x on scr_f64_to_str for every integer a program prints.
 *   SLACK nothing at all: it is two extra lines inside an existing
 *         if/else chain and lands entirely inside padding.
 *
 * ALL is SMALLER than KEY+NUM summed (+2,048 against +2,560 on the static
 * class) because 512 bytes fall inside section/file alignment once both are
 * present. Deltas from separate trees do not add, which is the same trap
 * two blocks hit on 2026-08-18; these five figures come from one run.
 *
 * HEADROOM WARNING for whoever moves these next. Against the coarse
 * ceilings this leaves 646,000 - 644,608 = 1,392 bytes on the static class
 * and 785,000 - 784,384 = 616 bytes on the regex class. The ceilings are
 * deliberately coarse (they exist to catch a ~110 KB or ~620 KB class
 * jump), so at 616 bytes the NEXT ordinary kilobyte will trip the coarse
 * check and produce exactly the uninformative "less than 785000" message
 * the recorded pair was added to replace. Raising REGEX_CLASS_MAX is a
 * policy call this block deliberately did not make on its own. */
/* 2026-08-19 - SHA-256 on the x86 SHA extensions, with the scalar loop kept
 * as the CPUID-chosen fallback. Both classes move, because scr_lib.c is
 * always linked and every program therefore carries the vector arm whether
 * or not it ever hashes a byte.
 *
 * FOUR ROWS, ONE RUN, and the base row is the reason the other three are
 * readable. The precedent this file keeps is that a page of "growth" is
 * often drift already spent before the branch existed (the toString slot:
 * 1,536 stale in the anchor, 2,048 from main, 512 from the change), so the
 * base worktree at 8495b1af was built with its own install, its own dist
 * and its own caches, and weighed:
 *
 *   base 8495b1af             644,608 static   784,384 regex
 *   SCR_SHA256_NI=0 (mine)    644,608          784,896      +0 /   +512
 *   shipped (NI on)           646,144          786,432  +1,536 / +2,048
 *
 * BASE REPRODUCES BOTH RECORDED ANCHORS TO THE BYTE. There is no stale
 * drift in this move: all of it is this branch's, and it splits in two.
 *
 * What the bytes bought, per change:
 *   RESTRUCTURE  +0 static / +512 regex. scr_sha256_digest's inline block
 *         loop became scr_sha256_blocks, the ONE place the scalar and
 *         vector arms meet. It buys no speed; it exists so there is a
 *         single dispatch site and so SCR_SHA256_NI=0 restores the old
 *         path exactly. The static class does not notice it; the regex
 *         class pays half a kilobyte of alignment for it.
 *   SHA-NI  +1,536 on both. Read from the SHIPPED PDB, not the
 *         instrumented one (which reports the same function at 3,763
 *         bytes because -finstrument-functions un-inlines the intrinsics
 *         into it -- I quoted that number first and it was wrong):
 *              CTRL   scr_sha256_blocks   665 bytes  (the scalar
 *                     compression is inlined INTO it; there is no
 *                     scr_sha256_block symbol at -O2 on either side)
 *              NI     scr_sha256_blocks   810
 *                     scr_sha256_ni_blocks 1,025
 *         = 1,170 bytes of new code, which PE file alignment rounds up to
 *         the +1,536 the binary actually gains. scr_sha256_ni_probe and
 *         scr_cpuid are inlined away entirely in the shipped build. Against it: 1.645x wall / 1.737x CPU on the
 *         SEND 1:1 messaging scenario, 1.209x / 1.195x on RECV group,
 *         1.118x / 1.146x on RECV 1:1, and 4.9-9.8x on the digest function
 *         itself. Nothing on SEND group, which hashes once per 500 writes.
 *
 * The two deltas are NOT added to reach the shipped row: the shipped row
 * is measured. +512 and +1,536 happen to sum to +2,048 on the regex class
 * and NOT to the static one's +1,536, which is the alignment trap this
 * file has recorded twice.
 *
 * WHY THE MAX CEILINGS MOVE, WHICH IS NOT A THING TO DO LIGHTLY.
 * The RECORDED pair alone does NOT absorb this. Both old ceilings are
 * REACHED, not approached: 646,144 > 646,000 and 786,432 > 785,000, and
 * the suite printed `expected 646144 to be less than 646000` while both
 * two-sided RECORDED checks stayed silent (1,536 and 2,048 are under one
 * SIZE_DRIFT_PAGE). That is the exact inversion the previous block
 * predicted at 616 bytes of headroom: the COARSE check firing first with
 * the message the LOUD pair was added to replace.
 *
 * So the ceilings are not being loosened past a live signal; they are
 * being put back above the loud check. The rule adopted here, and it is a
 * rule rather than a nudge:
 *
 *     on win32, CLASS_MAX = CLASS_RECORDED + 2 x SIZE_DRIFT_PAGE
 *     654,336 = 646,144 + 8,192      794,624 = 786,432 + 8,192
 *
 * so a drift of one page always trips the RECORDED pair -- which says
 * GREW or SHRANK, by how much, and against what -- a full page before the
 * ceiling can say anything at all. A ceiling that fires first is a gate
 * that stops guarding, and that is what the old numbers had become.
 *
 * What MAX still protects, and why 646,000 stopped being the right number
 * for it: the ceilings exist to keep the CLASSES apart -- a 2 KB dyn kind
 * must not be able to hide a ~140 KB regex-library link or a ~620 KB
 * engine link. 646,000 was a round number set when the static class
 * weighed ~637 KB, i.e. roughly 8 KB of slack; twelve always-linked
 * additions since have eaten it to 1,392 bytes, which is a QUARTER of one
 * drift page, and at that width it stopped being a class bound and became
 * a byte budget nobody voted for. 654,336 restores the original
 * relationship and keeps the class property with two orders of magnitude
 * to spare. The class DISTANCE itself is asserted separately and
 * unconditionally in size-class-armed.test.ts (786,432 - 646,144 =
 * 140,288, required to sit between 100,000 and 200,000), so nothing about
 * this raise weakens the thing the ceilings are for.
 *
 * RECALIBRATED 2026-08-20, same toolchain, after the dyn object grew an
 * INTERNAL-SLOT table (`ScrDyn.v.obj.slots` and its two accessors in the
 * always-linked dyn core — the table fs.Dirent's %dtype and
 * StringDecoder's %pending now travel in instead of `entries`).
 * A/B on two worktrees, both at `4d25bf63`, same hello-world:
 *
 *   main (4d25bf63)   649,728     <- 3,584 above the recorded 646,144
 *   this change       650,752     <- +1,024 for the table
 *
 * so of the 4,096 bytes of tolerance the recorded figure carried, 3,584
 * were spent by unrelated merges BEFORE this change compiled a line, and
 * the table spent the remaining 512 and 512 more. That is the THIRD
 * recalibration in a row reached mostly by drift, and the ratio is worth
 * carrying forward again: the feature costs 1,024, the gap since the last
 * calibration costs 3,584.
 *
 * The 1,024 splits exactly in half, measured by removing one half at a
 * time on the same tree:
 *
 *   +512  the two accessors (scr_dyn_obj_set_slot / scr_dyn_obj_slot_get)
 *         in scr_json.c. A hello-world calls neither, and they are still
 *         in the binary: the win32 link line carries no
 *         -ffunction-sections and no --gc-sections (cc.ts:382 says so),
 *         so every line added to an always-linked TU costs every binary.
 *   +512  the extra `ScrDyn.v.obj` member plus the three lines that clear
 *         it on recycle, visit it in the trace, and release it.
 *
 * The regex class was measured SEPARATELY on the same two worktrees
 * rather than moved by the static delta, which is this file's standing
 * rule (the two classes have parted by 512 bytes before). This time they
 * did not part:
 *
 *   main (4d25bf63)   790,016     <- 3,584 above the recorded 786,432
 *   this change       791,040     <- +1,024, the same table
 *
 * The first draft of this note said REGEX_CLASS_RECORDED would stay put
 * because the regex program was "still inside its own page". It was not:
 * the same 4,608 had accumulated there too, and only measuring both said
 * so.
 *
 * The class DISTANCE, which is the whole point of these bounds, comes out
 * BYTE-IDENTICAL: 791,040 - 650,752 = 140,288, exactly the old pair's
 * 786,432 - 646,144. Both classes moved by the same 4,608 because both
 * pay the same always-linked bytes, which is the cleanest available
 * statement that this change is a runtime-core cost and not a library
 * link. size-class-armed.test.ts asserts that distance separately.
 *
 * RECALIBRATED 2026-08-22, same toolchain, after async generators landed:
 * `async function*` lowers onto a scr_agen_* resume protocol added to
 * scr_async.c, which is in RUNTIME_SOURCES and therefore linked into every
 * binary. Eleven functions and one two-word ScrGen field (`settle`,
 * `pending`), 284 lines. A hello-world can reach none of it and still pays
 * for all of it, for the reason this file has now recorded three times: the
 * win32 link line carries no -ffunction-sections and no --gc-sections
 * (cc.ts:382), so every line added to an always-linked TU costs every
 * program.
 *
 * The A/B is on ONE tree rather than two worktrees, which is a deliberate
 * departure from this file's standing rule and a STRICTER measurement for
 * this particular change, not a looser one. The whole runtime cost of async
 * generators is in two files, and a hello-world's emitted C is untouched by
 * the compiler half — so `git checkout main -- scr_async.c scr_runtime.h`,
 * rebuild, measure, restore reproduces main's binary EXACTLY while holding
 * the install, the caches, the toolchain and every other source file fixed.
 * It attributes the bytes with no cross-worktree drift to argue about.
 * Measured through the harness (island.test.ts / regex.test.ts), and the
 * CLI agreed to the byte on the two figures it can produce:
 *
 *                       base (main runtime)   this branch     delta
 *   static hello-world        653,312           655,872      +2,560
 *   regex-free program        653,312           655,872      +2,560
 *   regex program             794,112           796,672      +2,560
 *
 * BASE DOES NOT REPRODUCE THE RECORDED ANCHORS, and that is the first thing
 * to say about these numbers. The 2026-08-20 pair was 650,752 / 791,040;
 * base measures 653,312 / 794,112. So 2,560 static and 3,072 regex bytes
 * were spent by unrelated merges in the two days before this branch
 * compiled a line, and this branch spent 2,560 of its own on each. The
 * feature is HALF of the static complaint and less than half of the regex
 * one — the fourth recalibration in a row reached mostly by drift.
 *
 * The class DISTANCE is byte-identical across the change: 794,112 -
 * 653,312 = 140,800 and 796,672 - 655,872 = 140,800. Both classes pay the
 * same always-linked bytes, which is the cleanest available statement that
 * this is a runtime-core cost and not a library link. (The distance itself
 * has drifted 512 bytes from the recorded pair's 140,288 — again, not this
 * branch. size-class-armed.test.ts asserts it separately.)
 *
 * THE MAX CEILINGS MOVE, and the reason is a rule this file wrote down and
 * then did not apply. The 2026-08-20 recalibration adopted
 *
 *     on win32, CLASS_MAX = CLASS_RECORDED + 2 x SIZE_DRIFT_PAGE
 *
 * so that a one-page drift always trips the informative RECORDED pair a
 * full page before the coarse ceiling can say anything. It then moved
 * RECORDED to 650,752 / 791,040 and LEFT MAX at 654,336 / 794,624, which
 * are RECORDED + 8,192 for the pair BEFORE it (646,144 / 786,432). The
 * headroom that survived was 3,584 and 3,584 — under one drift page, so the
 * ceiling was once again positioned to fire first, which is precisely the
 * inversion the prose above says must never be allowed to recur. On this
 * branch both halves fired. The rule is applied here rather than restated:
 *
 *     664,064 = 655,872 + 8,192      804,864 = 796,672 + 8,192
 *
 * A ceiling that fires before the loud pair is a gate that has stopped
 * guarding, and that is twice now that it got there by a recalibration
 * moving one number of the pair.
 */
/* 2026-08-24 — the ENUMERABLE ACCESSOR (block/dynacc, the accessor SLOT).
 * `Object.defineProperty(o, k, { get, enumerable: true })` used to refuse;
 * the property now takes a descriptor in `hidden` and a position SLOT in
 * the member table, and TEN walks over that table had to learn to ask
 * about one.
 *
 * Measured through this file's own programs, run from the CLI on both
 * trees in the same shell (<blocks>/dynacc/lab/size/measure.mjs); the
 * branch's static figure agrees with island.test.ts's to the byte.
 *
 *                       base a9d2c599   this branch     delta
 *   static hello-world      658,944       664,064      +5,120
 *   regex program           799,744       804,864      +5,120
 *
 * BASE DOES NOT REPRODUCE THE RECORDED ANCHORS, and that is the first
 * thing to say, exactly as the 2026-08-21 entry below had to say it. The
 * recorded pair was 655,872 / 796,672; base measures 658,944 / 799,744, so
 * 3,072 bytes on each class were spent by unrelated merges before this
 * branch compiled a line. They stayed silent because 3,072 is under one
 * 4,096-byte page. This branch spent 5,120 of its own on each, and it is
 * the SUM — 8,192, exactly two pages — that the harness complained about.
 * So the feature is five eighths of the complaint, not all of it.
 *
 * The class DISTANCE is byte-identical across the change: 799,744 -
 * 658,944 = 140,800 and 804,864 - 664,064 = 140,800. Both classes pay the
 * same always-linked bytes, which is the available statement that this is
 * a runtime-core cost and not a library link — and it is also why the
 * regex-only TU's own growth (scr_assert.c, whose deepStrictEqual walk,
 * diff renderer and assert.throws shape all learned the slot) did not tip
 * an extra page of its own.
 *
 * WHAT THE FIVE PAGES BOUGHT, in always-linked TUs:
 *   scr_json.c        the slot singleton and its six readers
 *                     (scr_dyn_obj_entry_is_slot / _has_enum_acc /
 *                     _entry_read / _entry_listed / _enum_key_count /
 *                     _own_enum_read), the slot arm in each of
 *                     scr_dyn_objwalk, scr_dyn_json_write_raw,
 *                     scr_jb_put_dyn_raw, scr_sc_clone and
 *                     scr_dyn_assign_from, the fifth descriptor element,
 *                     and scr_dyn_obj_acc_fence — whose two message
 *                     literals are ~700 bytes of the total on their own,
 *                     which is the price of a refusal that names the
 *                     property and says which surfaces are exact.
 *   scr_inspect.c     the `[Getter]`/`[Setter]`/`[Getter/Setter]` arm.
 *   scr_dyn_invoke.c  dyn_redefine_accessor_flags and the generic-
 *                     descriptor arm, MINUS the ~450-byte refusal message
 *                     this branch deleted.
 *
 * THE MAX CEILINGS MOVE, by the rule this file adopted on 2026-08-20 and
 * has twice failed to apply: on win32, CLASS_MAX = CLASS_RECORDED + 2 x
 * SIZE_DRIFT_PAGE, so a one-page drift always trips the informative
 * RECORDED pair a full page before the coarse ceiling can say anything.
 * The ceilings this branch inherited were 664,064 and 804,864 — the
 * branch's own measurements to the byte, i.e. ZERO headroom, so
 * `toBeLessThan` would have fired on the very same page as the recorded
 * check. Applied here rather than restated:
 *
 *     672,256 = 664,064 + 8,192      813,056 = 804,864 + 8,192
 *
 * 2026-08-24 - ScrStr's header went from 24 bytes to 12 (three size_t to
 * three uint32_t), and BOTH CLASSES SHRINK. Measured A/B on two worktrees
 * at the same commit, same toolchain (x86_64-windows-gnu, zig cc 0.16.0,
 * -O2), the two class programs built with default options:
 *
 *   base a48fd411   664,064 static   805,376 regex
 *   this change     656,384 static   798,720 regex
 *                   -7,680           -6,656
 *
 * WHAT THE PAGES BOUGHT. Not the emitted literal table, which is the
 * tempting answer and the wrong one: the messaging bench's TU declares 64
 * literals, worth 64 x 12 = 768 bytes, and that binary shrank by 7,680 -
 * the SAME figure as a hello-world with three literals. A shrink identical
 * across two programs of very different literal counts is a constant of the
 * ALWAYS-LINKED RUNTIME, not of the program. It is two things:
 *
 *   scr_string.c's immortal statics   scr_ascii1 is 128 interned
 *     one-character strings, and sizeof(ScrChar1) went 32 -> 16 (a 26-byte
 *     struct aligned to 8, against a 14-byte one aligned to 4), so that
 *     array alone is -2,048. The other four immortals (empty, U+FFFD,
 *     "true", "false") are -16 each.
 *   code                              every s->len and s->cap read in the
 *     always-linked runtime is now a 32-bit load; the encodings are
 *     shorter and many lose their REX prefix. This is the larger half and
 *     it is not itemised here.
 *
 * The two figures being EXACTLY equal at 7,680 across two programs is PE
 * file alignment, not a coincidence worth reading into: 7,680 is 15 x 512,
 * and two different true deltas round to the same multiple.
 *
 * The classes move by DIFFERENT amounts (-7,680 against -6,656), which is
 * the reason this file says never to derive one from the other. Base drift
 * since the last calibration: static 0 bytes (664,064 on the nose), regex
 * +512 - both well inside the page, so the previous figures were honest.
 *
 * THE MAX CEILINGS MOVE with them, by the same rule:
 *
 *     664,576 = 656,384 + 8,192      806,912 = 798,720 + 8,192
 *
 * They come DOWN. A ceiling left 8 KB above a binary that no longer
 * weighs that much is exactly the loose canary the entries above keep
 * warning about, and this is the first entry in the file where the
 * measurement moved in that direction.
 *
 * 2026-08-25 - scr_utf16_units grew a pure-ASCII fast answer, and BOTH
 * CLASSES SHRINK AGAIN. Measured A/B on the two worktrees at the same
 * commit, same shell, same toolchain (x86_64-windows-gnu, zig cc 0.16.0,
 * -O2, SCRIPTC_NO_CACHE=1), the two class programs built with default
 * options (<blocks>/utf16len/lab/size/measure.mjs):
 *
 *   base 53c25c72   656,384 static   798,720 regex
 *   this change     653,312 static   795,648 regex
 *                    -3,072           -3,072
 *
 * BASE REPRODUCES BOTH RECORDED ANCHORS TO THE BYTE this time, which is
 * worth saying because it was not true an hour earlier. Measured against
 * 4e1fa8dc the same two programs weighed 655,360 and 797,184 -- 1,024 and
 * 1,536 under the anchors, silently, both inside the page. scr_cyc_alloc's
 * change (53c25c72) put them back exactly. The first draft of this entry
 * recorded 651,776 / 794,112 off that stale base and would have shipped a
 * pair 1,536 bytes low; re-measuring after the rebase is what caught it,
 * and it is the reason this file keeps insisting the base arm be weighed in
 * the same session as the branch arm.
 *
 * WHAT THE BYTES BOUGHT -- or rather, stopped paying for, because this is a
 * DE-DUPLICATION and not a deletion. The classification loop is still in
 * the binary; there is now ONE copy of it instead of five. Measured on the
 * x86_64-linux-gnu cross build of the same runtime, per-symbol from
 * `nm --print-size`, .text 139,251 -> 136,211 and .rodata unchanged:
 *
 *   scr_str_utf16_len     839 ->   169    -670
 *   scr_str_substring     983 ->   314    -669
 *   scr_str_index_of    1,713 -> 1,083    -630
 *   scr_str_slice       2,080 -> 1,424    -656
 *   scr_pad_impl        2,372 -> 1,021  -1,351
 *   scr_sidx_len            - >   936  (new, out of line)
 *
 * scr_sidx_len used to inline into every one of those five always-linked
 * callers, carrying the word loop, the popcount classification AND the
 * autovectorised tail with it each time. Adding the fast answer pushed the
 * function over the inliner's threshold, so LLVM emitted it once and the
 * five callers now call it. The .rodata figure is the check on that story:
 * the SSE tail loads three 16-byte constant vectors, and if the shrink were
 * the vectoriser giving up they would have gone with it. They did not.
 *
 * THE MAX CEILINGS MOVE with them, by the same rule:
 *
 *     661,504 = 653,312 + 8,192      803,840 = 795,648 + 8,192
 *
 * 2026-09-01, static 653,312 -> 657,408 (+4,096 crossed; +512 of file).
 * WHAT THE BYTES BOUGHT: the win32 loop idle sleep stopped being
 * nanosleep. mingw-w64's nanosleep cannot express a sub-tick wait -- a
 * 1 ms request costs a full 15.6 ms scheduler tick, and it is the one
 * primitive of four measured that ignores timeBeginPeriod (nanosleep
 * 15.611/15.584 ms default/boosted; Sleep(1) 15.531/1.186;
 * WaitForSingleObject 15.480/1.126; a HIGH_RESOLUTION waitable timer
 * 1.124/1.207). scr_async.c now uses the waitable timer, which is the
 * only one that reaches 1 ms with no process-wide side effect. Worth
 * 11.760 -> 1.296 ms per SEQUENTIAL socket round trip, ~9x, and 11.5x on
 * the worst phase of the zapo messaging bench (tests/perf/looplatency).
 *
 * ATTRIBUTED BY SECTION rather than believed, because 4,096 is one page
 * and the raw growth is nowhere near it:
 *     .text  +128   .rdata +120   .pdata +12   .reloc +12   .buildid -1
 *     RAW    +271 bytes, rounded to +512 by file alignment
 * The base already weighed 656,896 against the 653,312 recorded, i.e.
 * 3,584 of the 4,096 tolerance was consumed BEFORE this change existed.
 * 3,584 + 512 = 4,096 exactly, and since the file-alignment quantum IS
 * 512, any runtime growth at all crossed it. The change did not create
 * that condition; it is the first one to meet it.
 *
 * THE REGEX FIGURE DID NOT MOVE, and that is the entry above's point
 * made again: the same 271 bytes fit inside the regex program's existing
 * alignment padding without crossing a 512-byte boundary. Deriving one
 * class from the other would have been 512 bytes wrong here too.
 */
/* MEASURED 2026-09-01, block/wrtcjoin, after the WebRTC data-channel stack
 * was joined to the event loop (scr_wrtc_conn.c + a scr_loop_set_wrtc hook
 * in the ALWAYS-LINKED scr_async.c). NOTHING MOVES, and the reason is
 * worth more than the zero.
 *
 * The always-linked TU really did grow: scr_async.c's object went 202,837
 * -> 203,722 (+885, +0.44%, -O2, same flags, the TU at c16b2b2d against
 * the TU at HEAD). The LINKED classes did not move by one byte, in either
 * win32 configuration, because 885 bytes fit inside the existing
 * file-alignment padding of both programs:
 *
 *                     SCRIPTC_TARGET=x86_64-windows-gnu   unset (native)
 *   static base       657,408                             664,576
 *   static HEAD       657,408                             664,576
 *   regex  base       799,232                             806,912
 *   regex  HEAD       799,232                             806,912
 *
 * A/B on ONE tree, one install, one zig cache, with scr_async.c and
 * scr_runtime.h swapped to their base versions as the only variable, and
 * the cross column re-run for byte-stability.
 *
 * POSITIVE CONTROL, because a zero delta is exactly what a stale object
 * cache also looks like: planting a referenced `volatile unsigned char
 * [8192]` in scr_async.c moved the pair to 666,112 and 807,424 (+8,704 and
 * +8,192). The pipeline recompiles and the scale responds, so the zero
 * above is a measurement rather than a cache.
 *
 * THE TWO CONFIGURATIONS HAVE SWAPPED SINCE THE 2026-08-31 ENTRY ABOVE,
 * and the next reader needs this more than the zero. That entry says the
 * recorded pair tracks the NATIVE build and reads 15,872/17,408 low under
 * the cross target. Today it is the other way round:
 *
 *   cross   657,408 (EXACT) and 799,232 (+3,584, 0.88 of a page) -> green
 *   native  664,576 (+7,168) and 806,912 (+11,264)               -> RED
 *
 * Both columns are identical at base and at HEAD, so that is drift from
 * intervening merges and belongs to nobody here. NO ANCHOR IS MOVED:
 * moving one would just break the other configuration, which is the same
 * conclusion the 2026-08-31 entry reached from the opposite side. What
 * changed is WHICH column is green, and a brief that pins SCRIPTC_TARGET
 * -- most win32 briefs do -- now gets the GREEN one. Check which column
 * produced a number before believing either floor; last time that
 * ambiguity cost a block a full base-vs-branch A/B.
 *
 * THE REGEX CLASS HAS 512 BYTES OF HEADROOM under the cross target
 * (+3,584 against a 4,096 tolerance) and the file-alignment quantum IS
 * 512. The next always-linked byte tips it. Nothing here spent that
 * headroom, but nothing here leaves any either.
 *
 * WHAT THE WEBRTC STACK COSTS WHERE IT ACTUALLY LANDS. It is gated in
 * cc.ts at the LINK LINE (`...(wrtc ? [scr_wrtc.c, scr_wrtc_conn.c,
 * scr_wrtc_cert.c, scr_wrtc_fp.c, scr_sctp.c, scr_sctp_assoc.c] : [])`
 * plus the mbedTLS archive), so a program with no peer connection never
 * compiles those TUs at all -- a stronger gate than dead-strip, and one
 * --gc-sections never enters into. Measured both ways: the hello-world is
 * byte-identical to base and contains ZERO occurrences of `mbedtls`,
 * `RTCDataChannel` or `ice-ufrag`, while the WebRTC program contains
 * 9, 1 and 3. A program that DOES open a peer connection pays
 * 657,408 -> 1,490,944, attributed by section:
 *
 *     .text +572,416   .rdata +231,936   .pdata +23,040
 *     .reloc  +3,072   .data     +3,072
 *     TOTAL raw +833,536
 *
 * which is mbedTLS's ECDSA P-256 / AES-GCM / SHA-2 / X.509 / DTLS state
 * machine and its constant tables. Peak working set on the full live path
 * (handshake, association, channel open, send, receive) is 6.63 MB over
 * 3,387 samples; the same binary with no peer answering peaks at 5.80 MB,
 * so the established session itself is ~0.83 MB resident. *
 * TIPPED 2026-09-01, by the module-namespace mutation refusal
 * (scr_dyn_mark_module_ns / scr_dyn_module_ns_refuse in scr_json.c, an
 * ALWAYS-LINKED TU). This is the entry the paragraph above predicted:
 * "the next always-linked byte tips it."
 *
 * A/B on one host, one tree, one zig cache, SCRIPTC_TARGET=x86_64-windows-gnu,
 * backend c, sanitize off, the whole branch diff as the only variable:
 *
 *                    size-plain            size-regex
 *   BASE b5df95f1    657,408  (delta +0)   799,232  (delta +3,584)
 *   HEAD b6b44b1a    658,432  (+1,024)     800,256  (+4,608)
 *   this branch      +1,024                +1,024
 *
 * TWO NUMBERS, NOT ONE, and the split is the point. Only 1,024 of the
 * 4,608 belongs to this branch; the other 3,584 was already there at BASE
 * and is the drift the paragraph above recorded without spending. The
 * floor fired because 3,584 + 1,024 crosses 4,096, not because a kilobyte
 * of refusal text is expensive. A block that reads only the complaint
 * ("GREW by 4608") and re-records will attribute four times its own cost
 * to itself; the base column is what prevents that, and it costs one
 * revert-and-rebuild to get.
 *
 * WHAT THE BYTES BOUGHT. Two functions and one message in scr_json.c.
 * Node's module namespace is [[Set]]-proof and [[Delete]]-proof; the
 * static lane hands over a checked-dynamic SNAPSHOT of a module's exports,
 * and before this the two mutation guards accepted the write, left it on
 * the snapshot where nothing can observe it, and read 99 back where node
 * reads 1. The guards now refuse, with text that names the namespace
 * instead of the array/record boundary copy — whose advice ("give the
 * parameter a static type") a namespace has no spelling for.
 *
 * MEASURED, so the next reader does not have to guess whether the string
 * or the code is the cost: trimming the message from 1,018 source bytes to
 * 239 buys back exactly 512 on BOTH programs (+1,024 -> +512). It was NOT
 * taken. 512 does not clear a floor that is 3,584 in on its own, the
 * tolerance test is `Math.abs(delta) < page` so the trimmed +4,096 fails
 * too, and trading a refusal's only explanation for half a page is the
 * nudge the complaint text forbids.
 *
 * The uniform +1,024 on two unrelated programs is also the evidence that
 * `bool module_ns` did NOT grow ScrDyn: a struct-size change moves two
 * programs by different amounts, and these moved by the same.
 *
 * The static anchor is moved by the same +1,024 for the same reason.
 * BASE measured 657,408 against a recorded 657,408 — dead on, zero drift —
 * so the whole of its move is this branch's and none of it is inherited.
 * That also settles a stale note above: the recorded pair tracks the
 * CROSS-TARGET build on this host, not the host-native one. */
/* ── 2026-09-02: +4,608 on BOTH classes, the boxed member table ───────
 *
 * WHAT THE BYTES BOUGHT. The read paths for a class instance's MEMBER
 * TABLE once it is in a dyn slot — the walk that lets Object.keys,
 * util.inspect and both JSON writers answer for a boxed instance instead
 * of fencing. It lives in two ALWAYS-LINKED TUs.
 *
 * MEASURED, not reasoned: all 82 runtime TUs compiled at BOTH revisions
 * (cffe8dd8 and the merge that followed) under one identical flag set,
 * `zig cc -target x86_64-windows-gnu -Os -std=c11 -DNDEBUG -c`. Exactly
 * TWO moved, and every other TU was byte-identical:
 *
 *   scr_inspect.o  .text   14,201 -> 14,965   +764
 *   scr_json.o     .text   68,683 -> 68,995   +312
 *                  .pdata   4,056 ->  4,080    +24
 *                  .xdata   4,908 ->  4,932    +24
 *                                            ------
 *                                            +1,124
 *
 * Nine TUs do not compile standalone without vendor headers this
 * measurement did not stage (scr_asym, scr_fetch_static,
 * scr_inspect_island, scr_sqlite, scr_tls, scr_wrtc_cert, scr_wrtc_fp,
 * scr_wrtc_conn, scr_zlib). They failed IDENTICALLY on both revisions —
 * symmetric failure, so no delta hides in them — and not one is in a
 * static hello-world's link.
 *
 * It is the ALWAYS-LINKED-TU-GREW branch of the complaint above, not the
 * other one: the change adds no .c file at all (three files touched, all
 * modified, none added), so no program links a unit it did not link
 * before.
 *
 * THE 4x IS PE ALIGNMENT, NOT CODE. 1,124 bytes of object growth became
 * 4,608 bytes on disk, which is exactly 9 times the 512-byte file
 * alignment. That factor is obtained by DIFFERENCE (binary minus objects)
 * and is deliberately not decomposed further here. The two classes moved
 * by exactly the same 4,608, which is the signature of a shared
 * always-linked cost rather than a per-program one — the same reasoning
 * the 2026-08 entry above uses to rule out a struct-size change.
 *
 * THE COST, SAID PLAINLY, because it cuts against a standing objective
 * (binary size, and the ~20 MB RSS target): a hello-world that can never
 * box a class instance pays every one of these bytes. scr_inspect.c and
 * scr_json.c are always linked, and the member-table walk sits inside
 * them behind a RUN-TIME kind check rather than behind a link gate. If
 * the size budget outweighs the surface, the honest fix is a
 * reachable-only TU on the scr_inspect_island pattern — a smaller ceiling
 * would only hide it.
 *
 * Both ceilings tipped too and are raised by the same amount, keeping the
 * headroom each already had (3,072 static, 3,584 regex) and keeping the
 * class DISTANCE at 141,824 bytes on both sides, byte for byte. */
/* 2026-09-03 - THE INTEGER-DOMAIN FAST ARMS (Math.floor/trunc/ceil and the
 * typed-array element accessors) TIPPED BOTH CEILINGS, and the RECORDED
 * pair stayed silent while they did. Measured A/B on two worktrees, same
 * toolchain (x86_64-windows-gnu, zig cc 0.16.0, -O2), the two class
 * programs built with default options:
 *
 *   base 8a904d8d   665,600 static   807,424 regex
 *   this change     666,624 static   808,448 regex
 *                   +1,024           +1,024
 *
 * WHAT THE PAGE BOUGHT. scr_runtime.h gained inline arms that answer
 * Math.floor/trunc/ceil and `bytes[i]` in the integer domain instead of
 * calling mingw's statically linked software rounding or walking
 * scr_bytes_get's element switch. Those are header inlines and cost a
 * program nothing unless it uses the construct -- but each has a LIBCALL
 * FACE for the LLVM lane, which cannot inline a diamond at an expression
 * site, and those five functions live in ALWAYS-LINKED TUs:
 *
 *   scr_lib.c     scr_math_floor / scr_math_trunc / scr_math_ceil
 *   scr_bytes.c   scr_bytes_get_fast / scr_bytes_set_fast
 *
 * Every runtime TU compiled at both revisions under one identical flag set
 * (-std=c11 -O2 -fno-math-errno -fno-strict-aliasing -DSCR_LIB), 73 of
 * them, names exactly two movers and they are those two:
 *
 *   scr_bytes.o   134,121 -> 135,807   +1,686
 *   scr_lib.o     315,893 -> 318,173   +2,280
 *
 * with every other always-linked TU moving -8 to -28 bytes of debug and
 * string tables (-276 across the other seventeen), for +3,690 of object
 * landing as +1,024 in the binary after dead-strip and section alignment.
 * That last factor is obtained by DIFFERENCE, the way the 2026-08-31 entry
 * above obtains it, and is deliberately not decomposed further.
 *
 * The page is the BODIES and not the symbols, which is measurable rather
 * than argued: the same tree built with -DSCR_NO_FASTARM -- which keeps all
 * five functions and compiles only their fast arms out -- weighs 665,600
 * and 807,424, byte for byte the base revision.
 *
 * THE COST, SAID PLAINLY, because it cuts against a standing objective
 * (binary size, and the ~20 MB RSS target): a hello-world pays all 1,024
 * bytes and cannot reach one of them. Its own emitted TU contains ZERO
 * occurrences of scr_floor(, scr_trunc(, scr_ceil(, scr_bytes_get_inl( or
 * scr_bytes_set_inl( -- it uses neither construct -- so the bytes are
 * entirely always-linked runtime. The trade is deliberate, and it is a
 * trade rather than a footnote: 1 KB on every binary the project builds,
 * against roughly 10.7 G executed instructions off the zapo messaging
 * bench's send_group phase, where the element accessors alone answer
 * 515,725,184 accesses. If the size budget ever outweighs that, the honest
 * fix is the reachable-only-TU pattern the 2026-08-31 entry names, not a
 * looser ceiling.
 *
 * Both classes moved by exactly the same +1,024, which is the signature of
 * a shared always-linked cost rather than a per-program one, and the class
 * DISTANCE this pair exists to protect is 141,824 bytes on BOTH sides,
 * byte for byte.
 *
 * The figures recorded below are the change's BRANCH measured alone (on
 * c1a2f83c) and the same change MERGED into 8a904d8d, and the two are
 * byte-identical at 666,624 / 808,448 -- so the merge it arrived through
 * contributed nothing to either class and the recorded pair is right from
 * whichever side the gate runs.
 *
 * HOW MUCH OF IT WAS DRIFT, since this file keeps finding that it is most
 * of it: the recorded pair was 663,040 / 804,864 and the BASE revision
 * already weighed 665,600 / 807,424. So +2,560 on each was gone before
 * this change compiled a line, silently, because 2,560 is under one
 * SIZE_DRIFT_PAGE. Adding 1,024 takes the total to +3,584 -- STILL under a
 * page, so the loud RECORDED pair did not fire here either. What fired was
 * the coarse ceiling: 666,624 against 666,112, and 808,448 against a
 * REGEX_CLASS_MAX of exactly 808,448 (toBeLessThan fails on equal). That
 * is precisely the inversion this file has now diagnosed three times --
 * the ceiling speaking first, with the message the loud pair was added to
 * replace.
 *
 * THE MAX CEILINGS MOVE by the rule adopted 2026-08-20 and now failed to
 * apply for the THIRD time: on win32, CLASS_MAX = CLASS_RECORDED + 2 x
 * SIZE_DRIFT_PAGE. The ceilings this change inherited were RECORDED +
 * 3,072 and RECORDED + 3,584, both under one drift page, which is exactly
 * what let them fire first. Applied here rather than restated:
 *
 *     674,816 = 666,624 + 8,192      816,640 = 808,448 + 8,192
 *
 * linux and darwin cannot be weighed from this box, so their ceilings move
 * by exactly what the change costs here, +1,024 each, which preserves
 * whatever headroom each had rather than inventing new headroom for a
 * platform nobody measured.
 *
 * ONE MEASUREMENT TRAP, written down because it cost this block a wrong
 * conclusion in a report before it cost anyone a gate: chocolatey's `zig`
 * on this box is 0.15.2 and every calibration in this file is 0.16.0, the
 * one under <zapo-work>/tools/zig. They are not the same compiler --
 * 0.15.2 builds the static class at 645,632 where 0.16.0 builds it at
 * 665,600, a ~20 KB gap. Measured with the wrong one, a ceiling that has
 * genuinely tipped reads as a 17 KB SHRINK against the recorded figure,
 * and an A/B meant to settle it compares two builds that are BOTH ~17 KB
 * under the anchor, which looks like agreement and is not. Before
 * believing any figure in this file, check `zig version` as well as
 * SCRIPTC_TARGET. */
/* 2026-09-05, the fiber-stack pool's decay (scr_async.c). The pool kept a
 * burst's worth of idle fiber stacks for the life of the process --
 * scr_fiber_pool_teardown runs at process exit -- which is 22.4 MiB of
 * working set and 133.6 MiB of commit charge held after any burst that
 * touches the 4096-entry cap, measured and tabulated at the knob's own
 * definition. The decay is a low-water-mark trim on the loop's sleep seam,
 * plus a cap on that sleep while the pool still has entries to free.
 *
 * WHAT THE BYTES BOUGHT, and both halves are named because only their SUM
 * tripped the guard:
 *
 *                       recorded   BASE 958b912f   with the decay
 *     static class       666,624       669,696         671,232
 *     regex class        808,448       812,032         813,056
 *
 * The BASE column is this change's own control: scr_async.c reverted to
 * 958b912f in an otherwise identical tree, same box, same zig. So +3,072
 * and +3,584 were already gone before this change compiled a line, silent
 * because each is under one SIZE_DRIFT_PAGE, and the decay's OWN cost is
 * +1,536 and +1,024. The two are not equal, which is section rounding, not
 * two different costs -- the source is one always-linked TU.
 *
 * THE PRINTF THAT WASN'T WORTH 33,280 BYTES. The first version of the stat
 * line used fprintf("%zu"). Every other diagnostic in scr_async.c is
 * fputs/fwrite and the only other fprintf is behind SCR_LOOP_WHY, so that
 * one conversion was the sole printf in the always-linked runtime: it grew
 * the static class by 33,280 bytes -- EIGHT drift pages -- for a line no
 * default build ever prints. It is a hand-rolled decimal now. Anyone adding
 * a diagnostic to an always-linked TU should weigh a hello-world before and
 * after; this one was caught by the guard rather than by the author.
 *
 * Ceilings move by the win32 rule (RECORDED + 2 x SIZE_DRIFT_PAGE):
 *
 *     679,424 = 671,232 + 8,192      821,248 = 813,056 + 8,192
 *
 * linux and darwin cannot be weighed from this box, so theirs move by
 * exactly what the change costs here (+1,536 static, +1,024 regex), which
 * preserves each platform's existing headroom rather than inventing new
 * headroom for a platform nobody measured.
 *
 * Measured with zig 0.16.0 (<zapo-work>/tools/zig) and
 * SCRIPTC_TARGET=x86_64-windows-gnu, per the trap recorded above: 0.15.2
 * builds this same base at 649,728, ~20 KB under, and reading either
 * column with it would invert the sign of this entry. */
/* 2026-09-06 - +5,632 STATIC OVER FIVE MERGES, AND NOT ONE BYTE OF IT IS A
 * NEW TRANSLATION UNIT. The pair fired twice with the same complaint
 * (island.test.ts's "static hello-world" and regex.test.ts's "regex-free
 * program" are the same `console.log("hello","world")` weighed by two
 * suites), reporting +4,608 against an anchor that four feature merges had
 * landed on top of; a fifth (the cycle-arena rewrite) landed while this was
 * being bisected and is accounted for at the end. The first job was to find
 * out how much of the page was any of them. Bisected first-parent over the
 * merges and then inside the one that moved, one build per revision, dist
 * rebuilt at each, both classes weighed:
 *
 *                                            static    regex
 *   c605b623  the recorded anchor           671,232  813,056
 *   9cf90415  base of the four merges       673,792  816,128   +2,560/+3,072
 *   9cd9bffa  WeakMap (the runtime)         673,792  816,128       +0/+0
 *   3e2da583  startsWith with a position    674,816  816,640   +1,024/+512
 *   57e47cbb  Uint8Array.copyWithin         675,840  817,152   +1,024/+512
 *   ac387d76  untraced arrays as weak keys  675,840  817,152       +0/+0
 *   22e9110f  the merge of those four       675,840  817,152       +0/+0
 *   1eae4328  closure-in-Map + valueOf      673,792  816,128       +0/+0
 *   a7f960cb  createUnzip / scr_zlib_stream 675,840  817,152       +0/+0
 *   0c5e3821  AsyncIterator                 675,840  817,152       +0/+0
 *   e7fde0b0  main, when the pair fired     675,840  817,152
 *   bc266f01  the cycle-arena rewrite       676,864  818,176   +1,024/+1,024
 *
 * THE ANCHOR REPRODUCES TO THE BYTE on both classes, which is what makes
 * the rest of the table readable: there is no toolchain difference between
 * this run and the run that recorded 671,232 / 813,056, so every delta
 * above is somebody's code.
 *
 * The split, said plainly:
 *
 *   +2,560 static / +3,072 regex   DRIFT, spent before any of the four
 *                                  merges existed, silent because each is
 *                                  under one SIZE_DRIFT_PAGE
 *   +2,048 static / +1,024 regex   two features, in two commits
 *   +1,024 static / +1,024 regex   the cycle-arena rewrite
 *   ------
 *   +5,632 / +5,120
 *
 * The fifth time this file records a bound reached mostly by drift, and
 * the ratio is the same as every previous time: the features cost half of
 * what the gap since the last recording cost.
 *
 * WHERE THE DRIFT WENT, because "drift" with no owner is how this pair
 * stopped meaning anything before. Per-TU, anchor vs. the base of the four
 * merges, comparing the object files the hello-world actually links (one
 * fresh SCRIPTC_CACHE_DIR per revision, so each obj/ directory holds
 * exactly that program's units and nothing else):
 *
 *   scr_async.o   .text 36,329 -> 38,268   +1,939   .bss +56
 *   scr_cycle.o   .text  3,755 ->  3,890     +135   .bss +8
 *
 * and nothing else moved by a byte. That is the fiber-pool decay's
 * follow-ups (4df29af9 turning it off by default, faced718 retiming the
 * window, dae1f8f0 separating live stacks from pooled ones) plus the cycle
 * arena's budget (5b5d2266). Both are always-linked TUs; a hello-world
 * pays them and cannot reach them, same as everything else here.
 *
 * WHERE THE FEATURES WENT, same method, base of the four merges vs. main:
 *
 *   scr_bytes.o   .text 31,873 -> 32,657   +784   .bss +8
 *   scr_string.o  .text 26,360 -> 27,148   +788
 *   scr_array.o   .text 12,847 -> 12,923    +76
 *
 * +1,648 bytes of always-linked .text, which PE file alignment plus the
 * matching .pdata/.xdata/.rdata turns into the +2,048 the binary gains.
 * THE UNIT SETS ARE IDENTICAL on both sides -- twenty objects, the same
 * twenty names -- so no program that could not reach a unit started
 * linking one. Per function, sized from sorted .text addresses:
 *
 *   scr_bytes_copy_within    NEW   624   the whole of 57e47cbb
 *   scr_str_starts_with_at   NEW   704   the whole of 3e2da583
 *   scr_bytes_release         96 -> 128  +32   \  the WeakMap death hook,
 *   scr_arr_release          240 -> 272  +32   |  and the two key stamps
 *   scr_bytes_weak_mark      NEW    16         |  it needs; 104 bytes that
 *   scr_arr_weak_mark        NEW    16         |  cost the binary ZERO --
 *   scr_weak_died_hook       NEW     8 (.bss)  /  they land in padding
 *
 * (The three "growths" a naive symbol diff also reports -- scr_strdec_tail
 * +112, scr_str_decode_uri_component +84, scr_arr_trap_oob +28 -- are each
 * the LAST text symbol in their object and grew by exactly the tail
 * alignment. They are not code. Check for that before attributing bytes to
 * a function nobody touched.)
 *
 * WHERE THE CYCLE-ARENA REWRITE WENT, measured the same way after it
 * landed as bc266f01 (625 changed lines in scr_cycle.c, the arena handing
 * chunks back to the allocator instead of holding them behind a budget):
 *
 *   scr_cycle.o   .text 3,890 -> 4,586   +696   .data +328   .bss -16
 *
 * and, again, nothing else moved and no unit appeared or disappeared. 696
 * bytes of code plus 328 of data is the +1,024 both classes gain.
 *
 * The arena block measured its own branch at +512 on the static class and
 * called the guard passed. That is not wrong so much as not transferable:
 * it branched from 9cf90415, without the four merges above, and those
 * merges left the always-linked .text on a different 512-byte grain. The
 * same source change is +512 there and +1,024 here. This file has recorded
 * the same trap from the other side three times (deltas measured on
 * different trees do not add); it holds for a single delta measured on the
 * wrong tree too. Weigh a size change on the tree it will merge INTO.
 *
 * THE WeakMap GATE IS REAL, AND IT WAS CHECKED IN BOTH DIRECTIONS rather
 * than believed. scr_weak.c is link-gated on moduleUsesWeakMap (cc.ts's
 * `weak`), and the claim to test was that a program which cannot construct
 * a WeakMap does not link it. Negative control: the hello-world's obj
 * cache holds twenty units and scr_weak.o is not among them. Positive
 * control, which is the half that makes the negative one mean anything:
 * tests/corpus/7782-weakmap-uint8array-identity-keys.ts through the same
 * compile() builds twenty-two units and scr_weak.o IS there, 1,806 bytes
 * of .text and 8 of .bss. A program that uses the feature pays for it and
 * a program that cannot reach it does not. This is a COST, not the defect
 * the failure message invites you to look for.
 *
 * ONE CLAIM IN THE SOURCE WAS WRONG, and it is corrected in nodes.ts
 * beside this. moduleUsesWeakMap's doc comment said a program with no
 * WeakMap "keeps its exact link line and pays zero bytes -- and ... its
 * scr_bytes_release stays byte-identical to the pre-WeakMap runtime as
 * well." The link line half is true and now proven. The byte-identical
 * half is false: the death-hook test compiles into scr_bytes_release
 * unconditionally (only the hook's INSTALLATION is gated, which is the
 * whole point of reaching it through a pointer), and the function is 96
 * bytes before and 128 after. It cost the binary nothing because 104 bytes
 * fit in the padding that was already there -- but "fell inside padding"
 * and "byte-identical" are different statements, and only one of them
 * survives the next TU that shifts the grain.
 *
 * WHAT THE 2,048 BOUGHT, since that is the question this file exists to
 * answer. scr_str_starts_with_at (704 bytes) is String.prototype.startsWith
 * with a position argument, which is a UTF-16 index and not a byte offset:
 * it clamps and converts through scr_sidx/scr_u16_to_byte_c exactly the way
 * scr_str_index_of does, because `startsWith(n, p)` and `indexOf(n, p) == p`
 * are the same question and a program can ask it both ways. Most of the 704
 * is those two helpers inlined, not the seven lines of logic.
 * scr_bytes_copy_within (624 bytes) is Uint8Array.prototype.copyWithin, an
 * overlapping in-place memmove with three relative-index clamps -- again,
 * mostly scr_bytes_rel_index inlined three times.
 *
 * NEITHER IS GATED, on this file's standing precedent rather than by
 * default: the win32 link line carries no -ffunction-sections and no
 * --gc-sections (the 2026-08-17 entry established that the flags recover 48
 * bytes and that this runtime's dead code is dead by PROGRAM reachability,
 * which only a gate can see), so recovering 704 or 624 bytes would take a
 * new link-gated TU per method. The scr_url.c gate recovered 16,384; the
 * toString slot's 384 was recorded rather than gated for the same reason.
 * These two sit in the same bracket. Recorded, deliberately, and whoever
 * needs them back now knows the function names and the byte counts.
 *
 * THE REGEX HALF WAS OVER TOO, AND NOBODY SAW IT. At the revision that
 * fired, 817,152 - 813,056 = 4,096 exactly, and recordedSizeComplaint fails
 * at `>= page`, so the regex figure was as red as the static one; it is
 * 5,120 over by bc266f01. It never printed: regex.test.ts asserts the
 * STATIC complaint on the line before the regex one and vitest stops a test
 * at its first failed expect, so the louder failure masked its neighbour.
 * Both are re-anchored here. If a future reader fixes a static overrun by
 * nudging one number, this is the trap -- measure the second class before
 * assuming it is green.
 *
 * The two classes moved by DIFFERENT amounts again (+5,632 against +5,120),
 * for the fifth time in this file, so neither figure below is derived from
 * the other; both were weighed at every revision in the table. The class
 * DISTANCE the ceilings protect is 141,312 bytes, untouched by any of this
 * -- a 2 KB feature cannot hide a 140 KB library or a 620 KB engine.
 *
 * Ceilings move by the win32 rule (RECORDED + 2 x SIZE_DRIFT_PAGE), which
 * this file has now failed to apply four times and paid for it each time:
 *
 *     685,056 = 676,864 + 8,192      826,368 = 818,176 + 8,192
 *
 * The ceilings this change inherited were RECORDED + 8,192 for the pair
 * BEFORE this one, i.e. RECORDED + 2,560 and RECORDED + 3,072 as of
 * bc266f01 -- both already inside a drift page of firing first with the
 * uninformative message the loud pair exists to replace.
 *
 * linux and darwin cannot be weighed from this box, so theirs move by
 * exactly what this costs here (+5,632 static, +5,120 regex), which
 * preserves each platform's existing headroom rather than inventing new
 * headroom for a platform nobody measured. Every byte identified above is
 * always-linked C those platforms compile too; only the rounding is win32's.
 *
 * Measured with zig 0.16.0 (<zapo-work>/tools/zig) and
 * SCRIPTC_TARGET=x86_64-windows-gnu, per the trap recorded above -- and
 * that trap is why the anchor was re-measured at c605b623 first instead of
 * trusting the recorded number: chocolatey's 0.15.2 on this box builds the
 * same tree ~20 KB smaller, and a bisect run with it would have put every
 * revision in the table under the anchor and read as a shrink.
 *
 * 2026-09-07 -- A SIXTH ERROR CLASS COSTS NOTHING, AND THE +512 THAT SHOWED
 * UP WITH IT IS SOMEBODY ELSE'S. `%ReferenceError` is a real runtime class
 * now (kind 5, base %Error): one more `ScrVt` row in `scr_error_vts`, one
 * more entry in `scr_error_names`, and two more interval stamps in every
 * program's main(). That reads like always-linked growth, so it was
 * weighed rather than assumed -- TWO WORKTREES, one variable:
 *
 *                                            static    regex
 *   874e78b8  merged main, without it       677,376  818,176
 *   37781755  the same tree, with it        677,376  818,176   +0/+0
 *
 * Zero on both classes. The ScrVt row and the name entry are about forty
 * bytes and land inside padding the 512-byte PE file alignment was already
 * carrying; the stamps are a few instructions in one function. Same box,
 * same zig 0.16.0, same SCRIPTC_TARGET, separate SCRIPTC_CACHE_DIR per tree
 * so each compiled its own runtime.
 *
 * THE RECORDED FIGURES DO NOT MOVE, and that is the finding rather than an
 * omission. Both trees sit 512 bytes above the recorded 676,864 static, so
 * that drift was spent in main BEFORE this change and is inherited, not
 * bought; re-anchoring on it would hand the next reader a fresh 4,096-byte
 * budget for growth nobody has explained. It is an eighth of a page and
 * `recordedSizeComplaint` is right to stay quiet.
 *
 * [2026-09-07: THE STATIC FIGURE HAS SINCE MOVED, 676,864 -> 677,888, and
 * this paragraph's 676,864 is the historical value. The inherited 512 this
 * entry names is now inside the anchor, together with a second 512 from
 * `036479ce` that landed ONE COMMIT AFTER this entry was written and that
 * this entry therefore could not have seen. Its measurement is
 * reproducible today to the byte and its +0/+0 conclusion stands.]
 *
 * THE REGEX CLASS IS THE CONTROL, and it is why the +512 can be called code
 * rather than toolchain: 818,176 reproduces the bc266f01 anchor TO THE BYTE
 * on both trees. A toolchain difference cannot move one class 512 bytes and
 * leave the other exactly where it was recorded a week earlier. (The class
 * DISTANCE is 140,800 here against the 141,312 recorded -- the same +512,
 * on the static side, and nowhere near a library.)
 *
 * [2026-09-07: THE CONTROL SENTENCE ABOVE IS RETRACTED. 818,176 does not
 * reproduce on `SCRIPTC_TARGET=x86_64-windows-gnu` and did not on the day
 * this entry was written either -- the regex program measures 818,688 at
 * `874e78b8` itself. The entry's OTHER half is unaffected and was
 * reproduced to the byte: static 677,376 on both trees, +0/+0 for
 * `%ReferenceError`. So the conclusion stands and only the control's
 * premise falls. See the top of the next dated group.] */
/* 2026-09-07 — READ THIS BEFORE YOU TRUST `REGEX_CLASS_RECORDED`: IT DOES
 * NOT REPRODUCE, AND IT IS THE ONLY FIGURE IN THIS FILE THAT DOES NOT.
 *
 * Built at four revisions today — `874e78b8`, `37781755`, `036479ce`,
 * `7adee17b` — one worktree, one install, a separate `SCRIPTC_CACHE_DIR`
 * per revision, zig 0.16.0, `SCRIPTC_TARGET=x86_64-windows-gnu`. The regex
 * program is **818,688 at all four**, including `874e78b8`, which is
 * BEFORE any commit the entry below discusses. The recorded 818,176 is one
 * file-alignment unit low, and the claim two entries up that it
 * "reproduces the `bc266f01` anchor TO THE BYTE" does not hold today.
 *
 * That claim was being used as the CONTROL proving there is no toolchain
 * difference between runs, which is the worst possible number to be wrong
 * about, so it gets the top of the entry rather than a footnote.
 *
 * A HYPOTHESIS, AND IT IS UNPROVEN. This file's own preamble says the
 * regex floor was witnessed by running the suite with `SCRIPTC_TARGET`
 * UNSET while the static figure was a direct `compile()` measurement, and
 * the trap above prices that configuration difference at ~15 KB. A 512
 * could have entered there. NOT ESTABLISHED — nobody has rebuilt the
 * native flavour to check, and it is recorded as the next question rather
 * than as the answer.
 *
 * THE FIGURE IS DELIBERATELY NOT MOVED. Anchoring it would record a
 * discrepancy as if it were growth, which is the one thing an anchor must
 * never do; the static class beside it IS anchored today because its
 * change is explained to the byte. Whoever settles the configuration
 * question can then move this in one honest line. Until then the class
 * still guards: `REGEX_CLASS_MAX` is unaffected, and
 * `recordedSizeComplaint` measures against a figure known to sit one unit
 * low, which errs toward complaining early. */

/* 2026-09-07 — DYN WEAKMAP KEYS COST 208 BYTES OF CODE, AND THE FILE MOVES
 * 512 ON ONE CLASS AND 0 ON THE OTHER. This is the entry that separates
 * those two sentences, because reading only the file sizes gets it wrong.
 * those two sentences, because reading only the file sizes gets it wrong.
 *
 *   base `7adee17b`   static 677,888   regex 818,688
 *   block/weakdyn     static 677,888   regex 819,200
 *                            +0               +512
 *
 * THE CODE GREW BY THE SAME AMOUNT IN BOTH. Section-by-section, and the two
 * programs agree to the byte:
 *
 *              .text     .rdata   .pdata
 *   static    +208        +8       +12
 *   regex     +208        +8       +12
 *
 * All 208 bytes are `scr_json.c`, which is always linked. Compiled in
 * isolation (`zig cc -O2 -target x86_64-windows-gnu -c`) its `.text` goes
 * 122,240 -> 122,448, the same +208, and removing one addition at a time
 * splits it exactly:
 *
 *   scr_dyn_origin_peek           176 bytes  (122,448 -> 122,272 without it)
 *   the weak-key hook in
 *     scr_dyn_release              32 bytes  (122,448 -> 122,416 without it)
 *
 * The 32 bytes are a test of `ScrCycHdr::blk`'s top bit, a clear, and an
 * indirect call through `scr_weak_died_hook` — the give-back route
 * `scr_cyc_free` cannot see, because a dead `ScrDyn` is PARKED on a
 * freelist rather than freed (docs/estado-weakmap-cycle-keys.md §2d). The
 * 176 are a hash lookup that answers which static object a static->dyn
 * boundary copy was made from, which is where a `WeakMap<object, V>` key's
 * identity lives.
 *
 * `scr_weak.c` GREW BY 316 LINES AND COSTS BOTH PROGRAMS NOTHING, which is
 * the gate (`opts.weak`, from `moduleUsesWeakMap`) doing its job: neither
 * of these programs constructs a WeakMap, and neither binary contains one
 * byte of the unit. Checked rather than assumed — both are stripped, so
 * `nm` has nothing to say, and a byte scan that only ever answers zero has
 * proved nothing, so it was POSITIVE-CONTROLLED against corpus 7787, which
 * does construct one:
 *
 *                                          7787  static  regex
 *   "Invalid value used as weak map key"      1      0      0
 *   "a tuple is a RECORD that converts"       1      0      0
 *   "an ACYCLIC class is emitted with ..."    1      0      0
 *
 * Three strings the kind switch cannot run without, present where the unit
 * is linked and absent where the gate keeps it out. The whole phase was
 * written into that file for this reason even
 * though `ScrDyn` lives elsewhere.
 *
 * SO WHY DOES ONE FILE MOVE AND THE OTHER NOT? PE file alignment is 512 and
 * the two programs had different amounts of slack under it. Raw file
 * offsets, base tree:
 *
 *   static  .text ends 537,638, next section starts 538,112   474 spare
 *   regex   .text ends 624,086, next section starts 624,128    42 spare
 *
 * +208 fits in 474 and does not fit in 42. In the static program every
 * section after `.text` keeps its file offset and the image is byte-for-byte
 * the same size; in the regex program `.text`'s rounded end moves one unit
 * and all five sections after it shift by exactly 512. The +512 is CARRY,
 * not code. Anyone deriving one class's delta from the other's here would
 * be 512 bytes wrong in whichever direction they went, which is the same
 * trap the 2026-08-24 entry records from the other side.
 *
 * THE BASE DRIFT, BISECTED — AND ONLY ONE CLASS EVER MOVED. A first draft
 * of this paragraph said "BOTH classes picked up 512 bytes between
 * `37781755` and `7adee17b`", inferred from two numbers rather than
 * measured, and half of it was wrong. Built at four revisions in one
 * worktree, one `pnpm install`, a SEPARATE `SCRIPTC_CACHE_DIR` per
 * revision, zig 0.16.0, `SCRIPTC_TARGET=x86_64-windows-gnu`:
 *
 *                      static    regex    .text delta
 *   874e78b8          677,376  818,688
 *   37781755          677,376  818,688    +0        (%ReferenceError)
 *   036479ce          677,888  818,688    +48
 *   7adee17b          677,888  818,688    +0        (merge)
 *
 * TWO FINDINGS, and they point in different directions.
 *
 * 1. THE STATIC +512 IS `036479ce`, and it is 48 BYTES of code. The fix
 *    that gave `%ReferenceError` a prototype and turned a contiguous-range
 *    test into a membership test grew `scr_json.c` — always linked — by 48
 *    bytes of `.text` in BOTH programs. It landed one commit AFTER the
 *    entry above was written, so that entry never saw it and nothing is
 *    wrong with its method: it weighed `874e78b8` against `37781755` and
 *    correctly found +0/+0. It measured a tree that did not yet contain
 *    the commit that moved the number.
 *
 * 2. THE REGEX CLASS NEVER MOVED, AND ITS RECORDED FIGURE DOES NOT
 *    REPRODUCE. 818,688 at all four revisions, including `874e78b8` —
 *    before any commit in the range. So the entry above is right that
 *    `%ReferenceError` cost regex nothing, and wrong that the number was
 *    818,176: on this configuration it was 818,688 before that branch
 *    started. `REGEX_CLASS_RECORDED` is therefore an anchor nobody can
 *    reproduce on the cross target, off by one file-alignment unit. Its
 *    own preamble says the regex floor was historically witnessed with
 *    `SCRIPTC_TARGET` UNSET while the static figure was a direct
 *    `compile()` measurement — a configuration difference the trap two
 *    entries up already records as worth ~15 KB — which is the most likely
 *    place for a 512 to have entered. Named rather than corrected: this is
 *    the reproducible fact, not the explanation.
 *
 * THE STATIC COLUMN IS THE CONTROL THAT MAKES THE REGEX ONE CREDIBLE.
 * 677,376 at `874e78b8` reproduces the entry above TO THE BYTE, on this
 * box, this toolchain, today. A rig that reproduces one recorded column
 * exactly and misses the other by exactly one alignment unit is not a rig
 * that is measuring wrong.
 *
 * AND THE TWO CHANGES ARE MIRROR IMAGES, which is the arithmetic anyone
 * reading a file-size delta here needs. Slack under the 512-byte boundary
 * is small and uncorrelated between the two programs:
 *
 *                  .text ends   boundary   slack    +48      +208
 *   static @37781755   537,590    537,600      10  CARRIES     fits
 *   regex  @37781755   624,038    624,128      90     fits  CARRIES
 *
 * 48 bytes moved the static file 512 and the regex file 0; 208 bytes moved
 * the regex file 512 and the static file 0. NEITHER CLASS'S FILE DELTA IS
 * ITS CODE DELTA, and neither can be derived from the other — the same
 * warning the 2026-08-24 entry gives, arrived at from the opposite side.
 *
 * THE PAIR IS DELIBERATELY SPLIT, and a first draft of this paragraph got
 * that wrong too: it left BOTH figures alone on the grounds that splitting
 * them made the pair less legible. That reasoning weighs tidiness against
 * the rule the file exists for, and loses. The two figures are not the
 * same kind of thing:
 *
 *   STATIC  is GROWTH, explained to the byte with a named commit, so it is
 *           ANCHORED (676,864 -> 677,888; see the constant's own note).
 *           Leaving it out would hand every future block 512 bytes of head
 *           start inside the drift page for growth nobody explained.
 *   REGEX   is a figure that DOES NOT REPRODUCE — 818,688 at four
 *           revisions including one before this whole range. Anchoring it
 *           would record a discrepancy as growth. It stays until somebody
 *           settles the configuration question, and then it is one line.
 *
 * THE RECORDED FIGURES DO NOT MOVE, and for the reason the entry above
 * gives rather than in spite of it. The 512 THIS branch adds is explained
 * to the byte and could be anchored honestly; the 1,024 static and 512
 * regex it inherits are not, and re-anchoring would bake those in and hand
 * out a fresh 4,096-byte budget for them. Both classes end at +1,024 over
 * their anchors, a quarter of the drift page, and `recordedSizeComplaint`
 * is right to stay quiet. `STATIC_CLASS_MAX` and `REGEX_CLASS_MAX` keep
 * 7,168 bytes of headroom each.
 *
 * Measured on one box, zig 0.16.0 (<zapo-work>/tools/zig) with
 * `SCRIPTC_TARGET=x86_64-windows-gnu`, a SEPARATE `SCRIPTC_CACHE_DIR` per
 * variant — without that the second build reuses the first's compiled
 * runtime objects and the delta reads zero by construction — and each
 * column run twice and byte-stable. */

/** The static hello-world's recorded size. MOVED 2026-09-07, 676,864 ->
 * 677,888, and it carries its own justification because an anchor that
 * does not is how this guard stops meaning anything.
 *
 * The 1,024 is TWO separate 512s and both are now explained:
 *
 *   +512  spent in main before 2026-08-31 and named "inherited" by the
 *         entry that found it. Still unattributed to a commit, but it is
 *         inside the figure either way — the alternative is leaving it as
 *         a standing head start, which is worse than recording it.
 *   +512  `036479ce`, bisected today: the fix that gave `%ReferenceError`
 *         a prototype and replaced a contiguous-range test with a
 *         membership test grew `scr_json.c` — ALWAYS LINKED — by 48 bytes
 *         of `.text` in both size programs. 48 bytes carried the static
 *         file a whole unit because its `.text` ended 10 bytes under the
 *         boundary; the same 48 bytes moved the regex file 0, because
 *         its slack was 90.
 *
 * WHY IT WAS NOT CAUGHT: the entry that weighed `%ReferenceError` measured
 * `874e78b8` against `37781755` and correctly found +0/+0 — reproduced
 * today, to the byte. `036479ce` landed ONE COMMIT LATER. That is a
 * PROCESS gap, not a measurement error: the size entry was committed
 * before the branch was finished. Nothing about the rig needs fixing;
 * what needs fixing is weighing a branch at its tip rather than mid-way.
 *
 * Anchoring rather than leaving it: a growth that IS explained belongs in
 * the figure. Left out, every future block inherits 512 bytes of head
 * start inside the 4,096 drift page for growth nobody has explained, which
 * is the exact failure this guard exists to prevent. Its sibling
 * REGEX_CLASS_RECORDED is deliberately NOT moved, for the opposite reason
 * — see the entry at the top of this group. */
/* 2026-10-02 - STATIC moves 677,888 -> 684,544, and the two terms are split
 * because only one of them belongs to the branch that moved it.
 *
 * MEASURED BY READING THE PE SECTION TABLE of the static hello-world at each
 * revision, not from this guard's own complaint:
 *
 *     merge base 53cdae32b    681,472     +3,584 before this branch existed
 *     this branch             684,544     +3,072 on top of that
 *
 * THE 3,584 IS MAIN'S OWN DRIFT against the figure recorded here. Checking a
 * branch against the recorded number rather than against a BUILT merge base
 * charges that drift to whoever notices it last - this branch was initially
 * blamed for 36,864 on exactly that mistake, and 3,584 of it was never its
 * doing. Build the base and subtract; the guard cannot do it for you.
 *
 * THE 3,072 IS THIS BRANCH: the cycle arena's chunks come off an owned
 * reservation (SCR_CYC_ARENA_VM - compiled in, runtime default off). 2,560 of
 * it is the reservation code itself, isolated with -DSCR_CYC_ARENA_VM=0 on
 * this same tree; the rest is section alignment. That is shipped capability
 * with the mechanism proved, which is the kind of growth that belongs in the
 * figure.
 *
 * WHAT IS DELIBERATELY NOT IN IT, and why this is +3,072 rather than +33,280:
 * the same branch's scr_async.c diagnostics were worth 30,208 bytes, because
 * two fprintf calls guarded by nothing but a getenv were the only printf in
 * the always-linked runtime and dragged the whole formatting path into every
 * binary. They now sit behind SCR_ASYNC_STAT. Verified in both directions on
 * this tree, which is also the control proving the gate is what moved it:
 *
 *     gate off (default)             684,544
 *     gate on  -DSCR_ASYNC_STAT=1    714,752
 *
 * A growth nobody explains is how this pair stopped meaning anything. This
 * one is explained - and 30,208 of the 33,280 turned out to be a diagnosis
 * no default build ever prints, which is not growth worth banking. Anchoring
 * the remaining 3,072 rather than leaving it out, for the reason the entry
 * above gives: an unbanked explained growth hands the next block a head start
 * inside the drift page. */
/* 2026-10-03 - STATIC moves 684,544 -> 685,056, and MAX one page above it.
 * The two move for DIFFERENT reasons and the commit keeps them apart.
 *
 * RECORDED moves because 512 bytes of real, always-linked code entered, and
 * they are named: the SQLite idle-release tenant in scr_async.c. It is one
 * file-alignment unit of .text and nothing else -- .rdata, .pdata and every
 * other section are byte-identical to the merge base, which is what says this
 * is the tenant's own logic and not a formatting path or a layout shift.
 *
 * It is NOT the growth that first tripped this guard. That was 28,672 bytes,
 * and the section table named it on sight: .text +25,088, .rdata +3,072,
 * .pdata +512, from a single fprintf dragging libc's formatting path into the
 * always-linked runtime. 91dbe6b85 had already priced two of those in this
 * same file at 30,208 bytes. Converting the line to fputs plus scr_utoa
 * recovered 27,136 and gating the block behind SCR_ASYNC_STAT a further
 * 1,024; this 512 is what honestly remains, and it cannot be made smaller,
 * only made zero -- any always-linked code at all costs one alignment unit.
 *
 * MAX moves for the reason the regex class's entry above gives, applied to
 * the sibling that was left out. It sat at 685,056 against a recorded 684,544
 * -- 512 bytes, one alignment unit, so under toBeLessThan a tolerance of
 * effectively zero, and the first byte anyone added was going to fail it
 * whatever that byte was. One page restores the margin the design intended.
 * The DISTANCE property the ceiling protects is untouched: island linkage is
 * a ~620 KB jump above this class, so one page cannot let it hide.
 *
 * MEASURED by building the same hello-world at four revisions with only
 * packages/runtime/src swapped, into ONE output path because the binary
 * embeds its -o-derived PDB name:
 *
 *     5367ce8f4   684,544   merge base
 *     45be81090   713,216   +28,672, all of it in one commit (the fprintf)
 *     a9ee25126   685,056   after the recovery -- .text +512, nothing else
 */
export const STATIC_CLASS_RECORDED = platform === "win32" ? 120_832 : null;

/* 2026-09-26 - +4,608 on the REGEX class only, and the bytes are accounted
 * for: non-owning intern entries (SCR_STRING_INTERN_WEAK; the default since 2026-11-16).
 *
 * WHAT BOUGHT THEM, measured rather than inferred. Compiling scr_string.c
 * ALONE at the two revisions, same flags, same target:
 *
 *     d36638ed6   scr_string.o   112,145 bytes
 *     b4c29d19a   scr_string.o   115,416 bytes   +3,271
 *
 * That is the whole of it. scr_string.c is ALWAYS LINKED, so this is the
 * benign one of the two causes this guard names - a TU that grew, not a new
 * TU pulled in by a program that cannot reach it. The 3,271 bytes are
 * scr_str_intern_forget (a new function: one FNV over the bytes, then a
 * scan of the set), the cached scr_str_intern_weak accessor with its getenv
 * and literal, and the guard at five call sites, three of which inline it.
 * The linked image moves 4,608 rather than 3,271 because section alignment
 * rounds it up - 1.13 of the 4,096-byte drift page, which is why the guard
 * fired at all.
 *
 * WHY ONLY THE REGEX CLASS. The same 3,271 bytes land in both programs, but
 * the static image absorbed them inside its page and the regex image did
 * not; STATIC_CLASS_RECORDED's own check passed untouched in the same run.
 * That is the two-classes-do-not-move-together property the sibling comment
 * below already records, seen from the other side: this time the static
 * figure is the one that should NOT move, and it does not.
 *
 * REGEX_CLASS_MAX is unaffected - 822,784 is still under its 826,368. */

/* 2026-10-03 - RECORDED 822,784 -> 826,368 and MAX 826,368 -> 830,464, and
 * the two moves have different reasons.
 *
 * The guard failed as "expected 826368 to be less than 826368": the regex
 * program had reached MAX exactly, and toBeLessThan fails on equal. That is
 * the sharp edge the entry above already names.
 *
 * ATTRIBUTION, measured by building the same program at four revisions into
 * the SAME output path -- a per-arm path changes the embedded PDB name and
 * therefore the size -- reverting one commit at a time off this branch's tip:
 *
 *     825,856  main (e53b807c5)
 *        +512  1656267b2, the stack-overflow check in the prologues
 *          +0  3410464b4, the link-time margin pin
 *          +0  6cdbc38fa, the margin symbol's own TU
 *     826,368  total, equal to the ceiling it had to be under
 *
 * The branch is exactly main plus those commits, so the 825,856 arm IS main:
 * 3,072 of the 3,584 this figure had fallen behind by were ALREADY SHIPPED
 * on main before any of this work, and only 512 belong to the branch that
 * tripped the guard. The pin and the leaf TU weigh nothing, which is what
 * the one-pointer-per-TU prediction said and what the measurement confirms:
 * eight bytes vanish inside the page the image is already padded to. The
 * reverted arm rebuilt for real (13.9s against a 508ms cache hit) and
 * returned the same number, so the zero is a measurement and not a cache.
 *
 * WHY RECORD. RECORDED states what SHIPS. Left at 822,784 it sits 3,584
 * behind reality on bytes that are not this branch's, so the next byte
 * anyone adds makes the guard complain about a debt they did not incur.
 * Recording acknowledges the state; it does not forgive growth -- the 512
 * is named above and stays named.
 *
 * WHY MAX MOVES ONE PAGE. The tolerance exists to absorb variation, and
 * under toBeLessThan a tolerance exactly reached is a tolerance of zero.
 * 830,464 gives back the 4,096 the design intended. The DISTANCE property
 * the ceiling actually protects is untouched: regex linkage is a ~110 KB
 * jump over the static class and the engine a ~620 KB one, so one page of
 * headroom cannot let either hide.
 *
 * The 512 is capacity that ships, and capacity that ships pays for itself:
 * it buys a catchable RangeError in both lanes where the process used to
 * die 0xC00000FD -- which is where node throws. */
/** The regex program, same run, same tree. Deliberately NOT derived from
 * the static delta - and the 2026-08-24 entry is why: that change moved the
 * two classes by -7,680 and -6,656, so deriving either from the other would
 * have been 1,024 bytes wrong. */
/* RE-RECORDED 2026-10-21 (pooldyn): 211,456 -> 211,968 (+512, one alignment unit; .text +32, inside its anchor
 * tolerance). Measured with the zig windows-gnu cross build (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu), which
 * reproduced main's recorded 211,456 byte-exact on origin/main bb2a04bf, on the test's own regex program. The static
 * hello-world did NOT move (116,736 on main and on this branch): under gcsections the Symbol/Date dyn handles are not linked
 * into it. Cause of the regex program's unit: the always-linked dyn string/JSON paths now test for a Symbol handle. */
/* RE-RECORDED 2026-10-23 (refusedops): 211,968 -> 212,992 (+1,024, two alignment units for the +496 bytes of .text
 * recorded above). Same cross build and program; the static hello-world stayed at 116,736. */
/* RE-RECORDED 2026-10-27 (typed-array growth): 212,992 -> 217,088 (+4,096, one page). WHAT THE BYTES BOUGHT, measured by
 * building the test's own regex program with the zig windows-gnu cross build (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu,
 * the RECORDED_LANE above), four trees, the same flags, file size and PE section sizes:
 *
 *   tree                                         file size   .text      .rdata (delta vs the one before)
 *   cc21b109b  (the green base the anchor followed)   216,576   0x20a66    0x12524
 *   17bbae41a  (main: + bufproto, Buffer BigInt)      216,576   0x20a66    0x125a4  (+0x80, main's own growth)
 *   5d4be0d26  (+ Uint8ClampedArray, Float16Array,
 *               inspect and gap commits)              216,576   0x20a66    0x125b4  (+0x10)
 *   eb5fd414e  (+ BigInt64Array / BigUint64Array)     217,088   0x20a66    0x12644  (+0x90)
 *
 * .text is byte-identical across all four, so no code grew in the regex program's units: the growth is read-only data, and it is
 * CUMULATIVE. Main's +0x80 and the typed-array +0x10 and +0x90 are each under a page alone; together they cross the 4,096-byte
 * file-size granule, which is why the file size moved one page while no single commit moved it past one. The anchor was already
 * 3,584 below the cc21b109b tree before the typed-array work (212,992 against 216,576 measured here), so the 212,992 figure was
 * recorded on a different zig build. The 217,088 figure is the one this branch's CI reports for the regex program. */
/* 2026-11-15 (cloufunc1, a closure is its own dyn function value): RE-RECORDED 217_088 -> 220_672 (+3_584). SOURCE: CI Windows 3/20 of run 43712282700 on ccbdee537,
 * "expected 220672 to be less than 219648" (the ceiling check, reached once the text figure above had been re-recorded; the recorded check passes inside its page).
 * The always-linked closure core grew the regex program's .text by 1_648 and its sections by the rest; the ceiling below moves one page-multiple with it. */
/* 2026-11-19 (cpu2, the dyn member indexes): RE-RECORDED 220_672 -> 225_792 (+5_120). SOURCE: CI Windows 3/20 of run 44496656611 on 75c2ef42e, "the regex program GREW by 5120 bytes:
 * 225792 against the recorded 220672" (reached once the .text figure above had been re-recorded), and the local zig 0.16.0 windows-gnu cross build of the probe measures 225,792 for
 * the same tree. The .text grew 2,240 (see REGEX_CLASS_TEXT_RECORDED); the rest is the file-size granule of the sections (the PE file alignment), the same shape as the entry above. */
/* 2026-12-25 (lever 1, literal-pattern replace): RE-RECORDED 225_792 -> 229_376 (+3_584). Only +1_024 of it is this change (file 228,352 on main 089064064, 229,376 here, zig
 * 0.16.0 x86_64-windows-gnu cross build; .text +416, see REGEX_CLASS_TEXT_RECORDED, the rest is file alignment); +2_560 is main's own drift, under one page and so silent.
 * The sum reached REGEX_CLASS_MAX exactly, so the win32 ceiling moves by the file's rule, RECORDED + 2 x SIZE_DRIFT_PAGE. */
/* 2026-12-26 (errcache-r1): RE-RECORDED 229_888 -> 233_984 (+4_096), .text 142_822 -> 142_966 (+144). Measured on this PC, same lane as CI
 * (x86_64-windows-gnu, zig cc, --backend c): the parent 1bebef95e9 already stood at 233_472 (+3_584, .text 142_822 = recorded), one 512-byte
 * file granule under the tolerance; this change adds .text +144, .rdata +24, .data +16, .pdata +12, the error changes in the always-linked
 * scr_error.c (headers, the trace of err->props, the release hook). The error pairing itself is NOT linked: no scr_error_pairing_init in the program. */
/* 2026-12-27 (sixth wave, small-integer strings): RE-RECORDED 233_984 -> 250_880 (+16_896). SOURCE: CI Windows row 52066739939 on 1d54eeb5db,
 * "the regex program GREW by 16896 bytes". All of it is the static table of String(n) for n < 1000 in scr_string.c (.rdata +16_016 and its
 * file alignment), per-commit sections in 52057436416; .text passes its own record. Filling the table on first use instead took the bytes back
 * but cost +0.047% Ir on messaging-mysql (52058822591), so the table stays. The win32 ceiling
 * follows by the file's rule, RECORDED + 2 x SIZE_DRIFT_PAGE. */
export const REGEX_CLASS_RECORDED = platform === "win32" ? 250_880 : null;

/** The complaint a recorded-figure check makes, or null when the size is
 * within one page of what was recorded. A string rather than a thrown
 * error so the caller supplies the assertion — and so this function is
 * itself testable, which is what "armed" means: size-class-armed.test.ts
 * plants a page and requires a complaint back. */
/* 2026-10-05 - THE ANCHORS ARE IN THE CROSS LANE, AND THE 2026-08-31
 * PARAGRAPH AT THE TOP OF THIS FILE SAYS THEY ARE NOT.
 *
 * Nothing recorded here moved. What moved is the claim about WHICH
 * configuration the numbers belong to, which had gone stale and cost an
 * afternoon: a block measured the static anchor at 693,248 against the
 * recorded 685,056, read "+8,192, 2.00 of one page", and opened a
 * regression hunt on a merge that had not grown a byte.
 *
 * Measured at 266b827a5 ITSELF - the commit whose message records 685,056 -
 * in its own worktree, three configurations, one host, one tree, the
 * toolchain as the only variable:
 *
 *                                      size-plain    vs recorded    size-regex
 *   SCRIPTC_TARGET=x86_64-windows-gnu    685,056         +0           826,880
 *   unset (host-native), zig 0.16.0      691,712      +6,656          833,536
 *   unset (host-native), zig 0.15.2      678,400      -6,656          820,224
 *
 * The cross cell is BYTE-EXACT on the static anchor and +512 on the regex
 * one. That is the identification: the recorded pair is the cross lane.
 * The 2026-08-31 paragraph above says host-native, and it was right then -
 * the anchors have been re-recorded since and the paragraph was not.
 *
 * The two host-native cells also answer the other question that hunt asked:
 * zig 0.15.2 and 0.16.0 differ by 13,312 bytes on the same tree, so "which
 * zig" is a second axis this pair is sensitive to and the recorded figure
 * carries an answer to it too. The chocolatey 0.15.2 is FIRST on this
 * host's default PATH, which is how a lane gets chosen by accident.
 *
 * NOT THE OUTPUT PATH, which was the other hypothesis and is refuted:
 * varying the output DIRECTORY by 120 characters and the output BASENAME by
 * 36 moved the binary zero bytes in every arm. The PE embeds only the pdb
 * BASENAME, and even that does not change the size. The per-arm-path
 * caution recorded elsewhere in this file is about something else; it does
 * not apply to these two programs, whose basenames the suite fixes.
 *
 * REAL DRIFT SINCE THE RECORDING, same lane, same worktree, commit as the
 * only variable: 266b827a5 685,056 -> main 31b5e9c9a 687,104, so +2,048 on
 * both anchors for everything merged in between. Half a drift page, equal on
 * two unrelated programs, which is what always-linked drift looks like.
 * NOTHING IS RE-RECORDED HERE: the figures are green in their own lane and
 * moving them would just break that lane to flatter another one.
 *
 * recordedSizeComplaint now prints the lane it ran in beside the lane the
 * anchors were recorded in, so the next reader gets this in the failure
 * instead of in an afternoon. */

/** The build configuration the RECORDED anchors were last taken in. Measured,
 * not assumed - see the 2026-10-05 entry above. */
export const RECORDED_LANE =
  "SCRIPTC_TARGET=x86_64-windows-gnu with SCRIPTC_CC=zigcc on zig 0.16.0";

export function recordedSizeComplaint(
  what: string,
  actual: number,
  recorded: number | null,
  page: number = SIZE_DRIFT_PAGE,
): string | null {
  if (recorded === null) return null;
  const delta = actual - recorded;
  if (Math.abs(delta) < page) return null;
  const dir = delta > 0 ? "GREW" : "SHRANK";
  return (
    `${what} ${dir} by ${Math.abs(delta)} bytes: ${actual} against the recorded ${recorded} ` +
    `(tolerance one ${page}-byte page; this is ${(Math.abs(delta) / page).toFixed(2)} of one).\n` +
    `This is not a number to nudge. Find what the bytes bought — an always-linked runtime TU that ` +
    `grew, or a new one that a program which cannot reach it now links — and WRITE IT IN ` +
    `tests/harness/size-class.ts beside the other calibrations, then record the new figure. ` +
    `A ${dir === "GREW" ? "growth" : "shrink"} nobody explains is how this pair stopped meaning ` +
    `anything before.\n` +
    // THE LANE, in the complaint itself. The recorded anchors belong to ONE
    // build configuration and read red in every other one, which has now cost
    // two blocks an A/B apiece to rediscover from scratch. Saying it here turns
    // that into one line of the failure. See RECORDED_LANE above.
    `LANE: this number was produced with SCRIPTC_TARGET=${process.env["SCRIPTC_TARGET"] ?? "(unset, host-native)"} ` +
    `and SCRIPTC_CC=${process.env["SCRIPTC_CC"] ?? "(unset, clang)"}. The recorded figures were taken in ` +
    `${RECORDED_LANE}. A mismatch here is the FIRST thing to rule out — it is not a code change.`
  );
}

/** An --dynamic build that actually enters an island carries the engine.
 * A floor rather than a ceiling — the assertion is that the engine IS
 * there, which is true by a wide margin on every container format. */
export const ENGINE_CLASS_MIN = 500_000;

/* ── the SECTION anchor, added 2026-10-05 ──────────────────────────────
 *
 * WHY A SECOND MEASURE AT ALL. Everything above anchors on FILE size, and a
 * PE's file size is quantised to the 512-byte file-alignment granule. That is
 * not only a blind spot below one granule -- it MISREPORTS at one. Measured
 * on this tree, two entries above are wrong about their own bytes:
 *
 *   266b827a5's entry says the SQLite idle-release tenant was "512 bytes of
 *   real always-linked code ... one file-alignment unit of .text and nothing
 *   else". The .text growth was 304 bytes; the granule rounded it up.
 *
 *   c07c4cd38 (the tick poison) reads as -512 of file. Its .text moved -128.
 *   The file figure overstates it by 4x.
 *
 * Neither number was dishonest; the instrument could not resolve them.
 *
 * WHAT THIS DOES NOT BUY, SAID PLAINLY. Section size does NOT drift less than
 * file size, so it does not license a tighter tolerance by being quieter.
 * Measured across the 13 commits from the recording to main, same lane, one
 * output path, commit the only variable:
 *
 *     5367ce8f4  file 684,544   .text 541,974
 *     266b827a5  file 685,056   .text 542,278    (the RECORDING)
 *     040d22982  file 685,056   .text 542,278
 *     ac5d7a232  file 687,104   .text 543,830
 *     31b5e9c9a  file 687,104   .text 543,830
 *     c07c4cd38  file 686,592   .text 543,702
 *     c4259352d  file 686,592   .text 543,702
 *     e03bdf0aa  file 686,592   .text 543,702    (main)
 *
 * Total drift +1,536 file against +1,424 .text -- the same magnitude. The
 * gain is RESOLUTION, not quiet.
 *
 * THE TOLERANCE IS CHOSEN FROM THAT TABLE, NOT INHERITED. Per-merge .text
 * steps above are 0, 0, 0, 0, +304, -128, +1,552. The largest INCIDENTAL step
 * (layout, no new code) is 128; the smallest REAL always-linked code step is
 * 304. 256 sits in that gap: it tolerates incidental movement and fires on
 * code. It is deliberately NOT one page -- a page here would reproduce
 * exactly the blindness this anchor exists to remove.
 *
 * WHAT IT CATCHES, AND WHAT IT STILL DOES NOT. Controls planted in an
 * always-linked TU (scr_console.c), referenced from a live path behind a
 * volatile global so neither the compiler nor --gc-sections could strip them:
 *
 *     plant     file        d file      .text       d .text
 *     clean     686,592         -       543,702         -
 *     N=4       687,104      +512       543,846      +144
 *     N=20      687,104      +512       544,086      +384
 *     N=60      687,616     +1024       544,758     +1056
 *
 * N=4 and N=20 produce the SAME +512 of file size for a 144-byte and a
 * 384-byte change: the file anchor cannot tell them apart, and both sit far
 * under its one-page tolerance, so both pass it silently. The 384-byte one
 * fires this anchor. The 144-byte one still does not, and that is the honest
 * limit -- below 256 bytes nothing here complains.
 *
 * LANE. These figures are as lane-bound as the file ones; see RECORDED_LANE.
 * Taken at e03bdf0aa with SCRIPTC_TARGET=x86_64-windows-gnu, SCRIPTC_CC=zigcc,
 * zig 0.16.0. The static FILE figure reproduced 685,056 at 266b827a5 and
 * 687,104 at 31b5e9c9a in this same lab, which is two independent
 * confirmations that the lane was right before any .text number was read out
 * of it. */

/** The size of the binary's .text section, read from whichever container
 * format the FILE actually is -- NOT from process.platform, which can
 * disagree with a cross-compiled artifact. Dispatch is on the magic bytes
 * at offset 0: `MZ` routes to the PE/COFF reader below, `\x7fELF` routes
 * to the ELF64-little-endian reader below. Anything else is refused rather
 * than guessed at.
 *
 * The two readers measure DIFFERENT quantities, named here so a caller
 * never treats them as interchangeable:
 *
 *   PE:  SectionHeader.VirtualSize -- exact, not rounded to the 512-byte
 *        file-alignment granule (see the comment preserved on
 *        peTextVirtualSizePe below).
 *   ELF: Shdr.sh_size for a SHT_PROGBITS section -- also exact. ELF carries
 *        no separate raw/virtual split for .text the way PE does (that
 *        split exists on PE because its file alignment and section
 *        alignment can differ; ELF's sh_size already is the byte count,
 *        with sh_addr merely naming where it loads). So the ELF number is
 *        the analogous exact quantity, not a lookalike that merely shares
 *        the name: neither reader is a rounded-up file size.
 */
export function peTextVirtualSize(binaryPath: string): number {
  const d = readFileSync(binaryPath);
  if (d.length >= 4 && d[0] === 0x7f && d[1] === 0x45 && d[2] === 0x4c && d[3] === 0x46) {
    return elfTextSize(d, binaryPath);
  }
  if (d.length >= 2 && d[0] === 0x4d && d[1] === 0x5a) {
    return peTextVirtualSizePe(d, binaryPath);
  }
  throw new Error(
    `${binaryPath}: unrecognized image format (first bytes are neither "MZ" nor "\\x7fELF")`,
  );
}

/** The .text VirtualSize of a PE, which unlike the file size is exact rather
 * than rounded to the 512-byte file-alignment granule. VirtualSize, not
 * SizeOfRawData: the raw size is itself aligned and carries the same blind
 * spot the file size does. Unchanged from before the ELF dispatch above was
 * added -- this is the exact function that produced every win32 figure
 * calibrated elsewhere in this file, now reached through one extra magic
 * check rather than called directly. */
function peTextVirtualSizePe(d: Buffer, binaryPath: string): number {
  const pe = d.readUInt32LE(0x3c);
  if (d.toString("latin1", pe, pe + 2) !== "PE") {
    throw new Error(`${binaryPath}: not a PE image (no PE signature at e_lfanew)`);
  }
  const nsec = d.readUInt16LE(pe + 6);
  const optsz = d.readUInt16LE(pe + 20);
  const tbl = pe + 24 + optsz;
  for (let i = 0; i < nsec; i++) {
    const off = tbl + 40 * i;
    // Section names are NUL-padded to 8 bytes, not space-padded.
    const name = d.toString("latin1", off, off + 8).split("\u0000")[0];
    if (name === ".text") return d.readUInt32LE(off + 8);
  }
  throw new Error(`${binaryPath}: no .text section`);
}

/** The .text sh_size of an ELF64 little-endian image. ELF32 and big-endian
 * are refused explicitly (EI_CLASS / EI_DATA, offsets 4 and 5 of e_ident)
 * rather than mis-parsed: every artifact this project can actually produce
 * -- `zig cc -target x86_64-linux-gnu` and `-target aarch64-linux-gnu` --
 * is ELF64-LE (confirmed by building both and reading e_ident back), so
 * those are the only two combinations this reader has ever been asked to
 * handle, and refusing the rest is safer than a silent wrong answer on a
 * triple nobody has tried.
 *
 * sh_addr (offset +16) is read in the layout comment below for completeness
 * but not used: for a SHT_PROGBITS section like .text, sh_size already is
 * the exact loaded byte count, so sh_addr contributes nothing this function
 * needs -- it would matter for computing a span across sections, not the
 * size of one. */
function elfTextSize(d: Buffer, binaryPath: string): number {
  const eiClass = d[4];
  const eiData = d[5];
  if (eiClass !== 2) {
    throw new Error(
      `${binaryPath}: ELF32 is not supported by this reader (EI_CLASS=${eiClass}); ` +
        `only ELF64 little-endian is handled`,
    );
  }
  if (eiData !== 1) {
    throw new Error(
      `${binaryPath}: big-endian ELF is not supported by this reader (EI_DATA=${eiData}); ` +
        `only ELF64 little-endian is handled`,
    );
  }
  // ELF64 header layout (relevant fields only): e_shoff at 0x28 (8 bytes),
  // e_shentsize at 0x3a (2), e_shnum at 0x3c (2), e_shstrndx at 0x3e (2).
  const eShoff = Number(d.readBigUInt64LE(0x28));
  const eShentsize = d.readUInt16LE(0x3a);
  const eShnum = d.readUInt16LE(0x3c);
  const eShstrndx = d.readUInt16LE(0x3e);
  if (eShoff === 0 || eShnum === 0) {
    throw new Error(`${binaryPath}: ELF has no section header table (stripped?)`);
  }
  // Elf64_Shdr is 64 bytes: sh_name +0 (4), sh_type +4 (4), sh_flags +8 (8),
  // sh_addr +16 (8), sh_offset +24 (8), sh_size +32 (8), sh_link +40 (4),
  // sh_info +44 (4), sh_addralign +48 (8), sh_entsize +56 (8).
  const shstrHdr = eShoff + eShstrndx * eShentsize;
  const shstrOff = Number(d.readBigUInt64LE(shstrHdr + 24));
  for (let i = 0; i < eShnum; i++) {
    const h = eShoff + i * eShentsize;
    const nameIdx = d.readUInt32LE(h);
    const nameStart = shstrOff + nameIdx;
    const nameEnd = d.indexOf(0, nameStart);
    const name = d.toString("latin1", nameStart, nameEnd === -1 ? undefined : nameEnd);
    if (name === ".text") return Number(d.readBigUInt64LE(h + 32));
  }
  throw new Error(`${binaryPath}: no .text section`);
}

/** Tolerance for the section anchor. 256, derived above: above the largest
 * incidental step measured (128) and below the smallest real always-linked
 * code step measured (304). Deliberately not SIZE_DRIFT_PAGE. */
export const TEXT_DRIFT_TOLERANCE = 256;

/* 2026-10-15 -- Math.imul joins the static Math surface, and BOTH section
 * anchors move by 336 bytes. Re-recorded:
 *   STATIC_CLASS_TEXT_RECORDED  543_702 -> 543_958
 *   REGEX_CLASS_TEXT_RECORDED   630_182 -> 630_438
 *
 * WHAT THE BYTES ARE, MEASURED, NOT INFERRED. The whole delta is one
 * symbol in one object. Every runtime object compiled at c17a17ca0 was
 * diffed against the same object compiled with the change, same lane,
 * same flags, at COFF section level:
 *
 *   scr_lib.o  .text   51,168 -> 51,504   (+336)
 *   every other runtime object's .text  IDENTICAL, byte for byte
 *
 * and inside scr_lib.o the COFF symbol table attributes all 336 to one
 * new function: NEW scr_math_imul 336 (new=1 gone=0 moved=0). The
 * remaining movement in that object is unwind and literals the function
 * brings with it: .xdata +20, .pdata +12, .rdata +32.
 *
 * 336 bytes for a four-line function is not a typo. scr_math_imul calls
 * scr_bit_or(x, 0.0) TWICE for its two ToUint32 wraps, and at -O2 each
 * one inlines the whole double->uint32 conversion out of scr_bit_or_inl
 * in scr_runtime.h. The same expansion is what its neighbours in this
 * object cost: scr_bit_and 304, scr_bit_xor 304, scr_bit_shl 304,
 * scr_bit_ushr 304, scr_bit_shr 320, scr_math_clz32 208 (ONE wrap, not
 * two). imul is two wraps, a 32-bit multiply and the signed round-trip.
 *
 * WHY EVERY BINARY PAYS. scr_lib.c is in RUNTIME_SOURCES (cc.ts), so
 * scr_lib.o links into every program unconditionally, and the link line
 * carries no -ffunction-sections and no --gc-sections -- the same fact
 * scr_abort.c's gate in cc.ts's unit table exists for. Nothing in a
 * hello-world references scr_math_imul and it is linked anyway; the +336
 * on the static class IS that proof, not an illustration of it.
 *
 * COULD IT BE MADE PAY-FOR-USE? Three routes. The first is measured, and
 * it fails:
 *
 *   (1) -ffunction-sections -fdata-sections -Wl,--gc-sections, appended
 *       through SCRIPTC_PROF_CFLAGS so no source changes at all.
 *       MEASURED, and the answer is NO. The flags reach the compiles --
 *       scr_lib.o goes from 1 .text section to 224, and from 9 sections
 *       to 1103 -- and the linked .text comes back 543,958, IDENTICAL to
 *       the byte. zig's linker strips nothing here on this target. The
 *       cheapest route buys exactly zero.
 *
 *   (2) Gate the unit, the scr_abort.c shape: scr_math_imul moves into
 *       its own TU compiled only when the IR says a program uses it.
 *       Price: a new UnitOpts flag, a moduleUsesMathImul bit on the IR, a
 *       new .c file, a row in cc.ts's unit table and its gate test --
 *       five files and a new always-optional unit, to recover 336 bytes.
 *
 *   (3) Lower it with no runtime symbol at all. The C tier already emits
 *       scr_bit_or_inl directly for the bitwise six (emit-exprs.ts), so
 *       it can spell the ToUint32 product inline; the LLVM tier can emit
 *       two calls to the ALREADY-linked @scr_bit_or, one `mul i32` and
 *       one `sitofp`, which is the shape its i32 native-argument path
 *       uses today. Price: one line in emit-exprs.ts, about ten in
 *       llvm/emitter.ts, scr_lib.c and scr_runtime.h untouched, and the
 *       LIB_FN_SYMS row -- with it this libFn's seat in the
 *       llvm-libcall-abi prototype audit -- goes away. Permanent cost:
 *       ZERO. A caller pays the expansion in its own TU.
 *
 * (3) IS THE BETTER CHANGE AND THIS IS NOT IT. It replaces the lowering
 * on BOTH backends with two hand-written expansions no oracle run has
 * been through, where what is recorded here is a C function that has. It
 * is a second candidate with its own gate, not the completion of this
 * one. Written down so the next reader does not re-derive it: these 336
 * bytes are recoverable, by route (3), for about eleven lines.
 *
 * THE DELTA IS 336, NOT THE 256 THE FAILURE PRINTED. The old anchors were
 * taken at e03bdf0aa, 344 commits back, and the tree had drifted -80
 * bytes under them before Math.imul touched anything. Measured in this
 * lane, in three fresh worktrees, none with a vendor object cache:
 *
 *              e03bdf0aa    c17a17ca0    +Math.imul
 *   static      543,702      543,622      543,958
 *   regex       630,182      630,102      630,438
 *
 * e03bdf0aa reproduces BOTH old anchors to the byte, and that is what
 * licenses reading the middle column as drift rather than as a broken
 * instrument. Of the -80: -48 is scr_string.o's .text (object diff, every
 * other runtime object identical), and the remaining -32 is linker-
 * contributed, not attributable to any runtime TU. Both are incidental
 * movement well inside the 128-byte largest incidental step this section
 * records, and re-recording absorbs them.
 *
 * THE REGEX ANCHOR MOVES BY THE SAME 336 AND WAS MASKED. regex.test.ts
 * checks the regex-FREE program against STATIC_CLASS_TEXT_RECORDED
 * first, so that expect fired and the regex-program check two lines below
 * it never ran. Both figures are re-recorded here; only one of them had
 * ever been seen to fail.
 *
 * THE FILE ANCHORS ARE NOT TOUCHED. 686,592 -> 687,104 static and
 * 827,904 -> 828,416 regex, one 512-byte granule each, which leaves both
 * at exactly 0.50 of their one-page budget against STATIC_CLASS_RECORDED
 * and REGEX_CLASS_RECORDED. Neither complains, and a figure that is not
 * failing does not get nudged.
 *
 * LANE. x86_64-windows-gnu, SCRIPTC_CC=zigcc, zig 0.16.0 from
 * G:/tools/zig -- RECORDED_LANE -- in fresh worktrees with no
 * packages/runtime/vendor/.cache, which is the condition the 2026-10-06
 * entry below makes mandatory for taking a figure here. */

/** .text VirtualSize of the canonical static hello-world. RE-RECORDED
 * 2026-10-19, 543,958 -> 544,342 (+384), measured in RECORDED_LANE with
 * packages/runtime/vendor/.cache cleared first (this file's own mandatory
 * condition for taking a figure here), reproduced twice. WHY IT MOVED:
 * the sc_bad_key/catchable-throw runtime change (packages/runtime/src/
 * scr_error.c's scr_throw_error_fmt_code and the throw-conversion
 * machinery it needs, plus the matching scr_runtime.h declarations) links
 * into scr_error.o, which -- like scr_lib.o in the 2026-10-15 entry above
 * -- is in RUNTIME_SOURCES (cc.ts) and links into EVERY program
 * unconditionally with no -ffunction-sections/--gc-sections on this
 * target, so a hello-world with no record-key read anywhere pays the
 * whole new function's code, same mechanism as Math.imul's +336, not
 * independently re-derived here. The 543,958 it replaces was measured at
 * the Math.imul commit (2026-10-15 entry above) and reproduces there.
 * win32 only, for the reason the file figures are win32 only: a platform
 * nobody weighed gets no invented number. */
/* RE-RECORDED 2026-10-21: 544,342 -> 544,022 (-320), the Windows lane of CI
 * run 39557985446 on the nobesteffort branch (island.test.ts and regex.test.ts:
 * ".text SHRANK by 320 bytes: 544022 vs recorded 544342 (tolerance 256)").
 * The branch deletes scr_fence_fatal from scr_error.c, which is in
 * RUNTIME_SOURCES and links into every program unconditionally on this target,
 * so a hello-world no longer carries it. REGEX_CLASS_TEXT_RECORDED is NOT
 * touched: regex.test.ts checks this anchor first and masks the regex one, so
 * the regex figure has not been seen. INFERRED to move by the same -320 (same
 * always-linked object); re-record it from the next Windows run if it fails. */
/* RE-RECORDED 2026-10-21 for the composed tree (main + sqlesc): 544,022 ->
 * 544,406, MEASURED by the Windows lane of CI run 39629571866 ("the static
 * hello-world .text GREW by 384 bytes: 544406 against the recorded 544022").
 * sqlesc adds +64 to the static text, hidden by the tolerance when it was
 * measured alone. */
/* RE-RECORDED 2026-10-21: 72,438 -> 72,694 (+256), MEASURED by the Windows
 * lane of CI run 39685294142 (attempt 1 and 2) and reproduced with the local
 * zig windows-gnu cross build (.text 0x11ae6 -> 0x11be6). What the bytes bought
 * (refusedops, measured on the Linux twin with nm -S): process.exitCode and
 * uncaughtException exit semantics, always linked: scr_exitcode_at_exit (47 B),
 * scr_exit_code_hint_get (7 B) and their data words; scr_error_reld 111 -> 259 B
 * (releases the fs-error errno/syscall/path extension chain); scr_init 55 -> 67 B. */
/* RE-RECORDED 2026-11-12 for the box train (main 0df2193a8 + descvt2 + sharedbox1): 72,694 -> 72,950 (+256). MEASURED by the Windows lane of CI
 * run 43146520353 on descvt2 ("the static hello-world .text GREW by 256 bytes: 72950 against the recorded 72694") and reproduced with the
 * local zig 0.16.0 windows-gnu cross build (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu): main 0df2193a8 measures 72,902 there (208 above the
 * record, inside the tolerance), the box train 72,950 (+48 over main; sharedbox1 adds no always-linked text beyond what descvt2 did). WHAT THE BYTES
 * BOUGHT (INFERRED from the diff, not measured per function): the page-return sweep's per-chunk bookkeeping in scr_cycle.c (the skip test and the
 * two-sweep candidate mask), always linked; scr_box_new_objd / scr_armvt_enc and the descriptor-decoding release and retain paths in scr_closure.c;
 * the static shared-box tables' constructors checks in scr_union_new_f64 / scr_union_new_bool. Against that, a box and a union no longer store three
 * function pointers each. */
/* 2026-12-26 (perf(runtime), the cycle collector waits longer after passes that free next to nothing): STATIC_CLASS_TEXT_RECORDED 72_998 -> 73_238 (+240; win32 only).
 * MEASURED with the local zig 0.16.0 windows-gnu cross build, --backend c, the test's own program: 73_094 without the change (+96 of drift already there), 73_238 with it
 * (+144). The same cross build read 73_334 for the first form of the change, the figure CI reported. The collector and the string allocator are linked into every program, so
 * the bytes cannot leave this one: the pass decision (between-turns trigger, yield bookkeeping) and a counter of large string storage. What they bought, bench run
 * 51918251979 on the first form: messaging-memory cpu_self 0.614x, redis 0.944x, sqlite 0.969x, peak RSS unchanged. */
/* 2026-12-26 (wave 5: the equal-long-concatenation memo and its companions): STATIC_CLASS_TEXT_RECORDED 73_238 -> 73_510 (+272; win32 only). MEASURED, local zig 0.16.0 x86_64-windows-gnu cross build
 * (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu --backend c, PE .text VirtualSize) of the hello program: main 4d9e18a8d1 73_302 (+64 on the record, drift), emoji-r1 73_350 (+48), this stack
 * 73_510 (+160). WHAT THE BYTES BOUGHT (INFERRED, not measured per symbol): the always-linked part of scr_string.c, where a concatenation of 1-64 KiB equal to a recent one now answers that string
 * instead of building it (probe, find, forget at release and regrow; 10 MB of equal SQL texts on the mysql bench with the application pool). */
/* 2027-01-01 (perf(runtime), the collector cuts its work buffers back after a large pass): STATIC_CLASS_TEXT_RECORDED 73_510 -> 73_862 (+352; win32 only). SOURCE: CI Windows
 * pre-flight 53092617552 on b82d7a7e25, "the regex-free program .text GREW by 352 bytes: 73862 against the recorded 73510". 208 of it was already on main before this change
 * (73_718 on 5810b29080, run 53078613543); the change itself is 144: one cold helper in scr_cycle.c that shrinks the worklist and the white set, and its one call. WHAT
 * THE BYTES BOUGHT: redis at 50 in flight holds 1.1 to 1.9 MB less resident in paced traffic and in silence (runs 53074343964..53074398711, 53084671311..53084695350). */
export const STATIC_CLASS_TEXT_RECORDED = platform === "win32" ? 73_862 : null;

/** .text VirtualSize of the canonical regex program, same commit, same lane.
 * Recorded separately rather than derived: the two classes do not move
 * together, which is why the file figures are separate too.
 *
 * RE-RECORDED 2026-10-21: 630,742 -> 631,430 (+688), the win32 CI lane's own
 * figure (CI run 39561251697, sqlesc c189b2e7: "GREW by 688 bytes: 631430").
 * Cause: regex exec/test became stateful (lastIndex field, scr_regex_run,
 * scr_regex_clone, scr_regex_exec), all in scr_regex.c, which this program
 * links. Not re-measured on this host (Linux, no win32 lane). nobesteffort
 * is expected to shift this anchor by -320 when it lands; re-record then.
 *
 * RE-RECORDED 2026-10-19: 630,438 -> 630,742 (+304), measured in
 * RECORDED_LANE with packages/runtime/vendor/.cache cleared first, in the
 * SAME run as STATIC_CLASS_TEXT_RECORDED's 2026-10-19 re-record above --
 * the SAME sc_bad_key/catchable-throw runtime addition (scr_error.o,
 * unconditionally linked, RUNTIME_SOURCES), but +304 here against +384 on
 * the static class: the two classes do not move together (this file's own
 * standing rule, re-demonstrated, not assumed -- this was MEASURED
 * separately, not inferred as the same delta). This one was masked by the
 * STATIC check failing first until that anchor was corrected two commits
 * up; it had never been SEEN to fail on its own before now.
 *
 * RE-RECORDED 2026-10-15: 630,182 -> 630,438, the same +336 the static
 * class took, for the same reason, measured in the same run. This one had
 * never been SEEN to fail: regex.test.ts checks the regex-free program
 * against STATIC_CLASS_TEXT_RECORDED two lines earlier, and vitest stops a
 * test at its first failed expect.
 *
 * RE-RECORDED 2026-10-06: 630,150 -> 630,182. The previous figure did not
 * reproduce at the commit it names. Measured at e03bdf0aa in a fresh
 * worktree with NO packages/runtime/vendor/.cache, in RECORDED_LANE with
 * the knob absent, the regex program is 630,182 while the hello-world is
 * 543,702 -- exact. Same tree, same lane, same run: one figure reproduces
 * and the other is 32 bytes out.
 *
 * WHAT THE 32 BYTES WERE. Not a code change. e03bdf0aa, main and the
 * sync-generator branch all measure 630,182 today, so there is no step in
 * the history to attribute them to. The regex program links libregexp and
 * libunicode and the hello-world links neither, and a stale vendor object
 * cache for exactly those two libraries was measured the same day moving
 * this program by 144 bytes and the hello-world by zero -- under an
 * UNCHANGED cache key, because the key names the source hash, variant,
 * driver and target but not the compiler that built the object. The
 * recording session had its own vendor objects. That is a mechanism of the
 * right shape and the right selectivity, not a reconstruction of a session
 * that is gone.
 *
 * WHY RE-RECORDING IS RIGHT HERE AND WAS WRONG BEFORE. It was refused
 * earlier on the grounds that it would erase an unexplained number before
 * anyone could ask what it meant, and that was correct while the 32 bytes
 * were UNATTRIBUTED. The measurement above attributed them, and it could
 * have come out the other way: had e03bdf0aa reproduced 630,150, the gap
 * would have been a real code step and this constant would not have moved.
 * The ban lifted because attribution arrived, not because it got
 * inconvenient.
 *
 * AND WHY IT HAD TO MOVE. The anchor's budget is TEXT_DRIFT_TOLERANCE, 256
 * bytes. Holding a figure 32 bytes off left the test 12.5% less room to
 * catch a real regression than its own comment claimed, for a reason
 * nothing in this file recorded.
 *
 * TAKING A FIGURE HERE: build in RECORDED_LANE with the vendor object
 * cache ABSENT, or you may be measuring another toolchain's objects. The
 * lane assert on `zig version` does not protect you -- it pins what you
 * compile now, not what a cache already holds, and vendor/.cache is
 * gitignored so git status, the dirty-worktree guard and the treehash are
 * all blind to it. See docs/stackless-sync-generator-results.md 13.2-15.1.
 */
/* RE-RECORDED 2026-10-21: 630,742 -> 630,422 (-320), measured by the Windows
 * lane of CI run 39561275700 on the nobesteffort branch (regex.test.ts: "the
 * regex program .text SHRANK by 320 bytes: 630422 against the recorded
 * 630742"). Same cause as the static anchor: scr_fence_fatal left the
 * always-linked scr_error.o. */
/* RE-RECORDED 2026-10-21 for the composed tree: 630,422 -> 631,110 (+688),
 * the growth measured by the Windows lane of CI run 39612689572 on the sqlesc
 * branch (regex program .text GREW by 688 bytes: 631430 against 630742; global
 * regex lastIndex state and string-pattern replace). Composed value is
 * INFERRED (630742 - 320 + 688); the land-batch9 CI run measures it. */
/* RE-RECORDED 2026-10-23 (refusedops): 131,622 -> 132,118 (+496). Measured with the zig windows-gnu cross build
 * (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu) on the composed tree over the test's own regex program; the same
 * build reproduced the recorded static 72,694 byte-exact. What the bytes bought, all in always-linked units the regex
 * program carries: the dyn dispatch arms for the Proxy kind (typeof, truthy, call, construct, key get/set/has/delete,
 * the JSON form and the own-key walk reach the gated Proxy table through one pointer), the array `length` write in the
 * dyn key setter, the errno/syscall/path/dest chain in the error-to-dyn conversion, and the Buffer rendering of the
 * inspect-lite form. The Proxy operations themselves, the fs callback forms and the Buffer/loose-equality/errno reads
 * sit in gated units and are not in this figure. */
/* RE-RECORDED 2026-10-23 (land-js: date2 + jslane + jslane2): 132,118 -> 132,406 (+288). Measured with the zig windows-gnu
 * cross build (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu, zig 0.16.0) over the test's own regex program: land-js
 * 25698ae34 = 132,406 (CI 40019862062 measured the same figure); main 76bf25342 alone = 132,310 locally, i.e. date2 had
 * already used 192 of the 256-byte tolerance and jslane/jslane2 added 96 more. The regex-free program moved 72,726 -> 72,790
 * (+64, inside tolerance). What the bytes bought, all in always-linked units: the error expando-bag teardown hook and its
 * two NULL-guarded drops in scr_error.c, the class-table property read/write pair (scr_cls_props_read/set) in
 * scr_dyn_invoke.c, and the Buffer.from(dyn) / checked-Uint8Array / crypto-input helpers in scr_json.c. The URL setters and
 * stream done-packers are in gated units and are not in this figure. */
/* RE-RECORDED 2026-10-23 (dynbuiltins): 132,406 -> 132,806 (+400; the file figure above did not move: 214,528 against
 * 212,992 is inside its page). Same cross build (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu, --backend c) over the
 * test's own two programs, measured against main b547b323a built the same way: regex .text 132,486 -> 132,806 (+320,
 * main itself already 80 over the old record), file 213,504 -> 214,528; the regex-free program 72,790 -> 72,822 (+32) and
 * 117,760 -> 118,272, inside both of its anchors. What the bytes bought, all in always-linked units the regex program
 * carries: the dyn string constructor's two-load test for the TextEncoder/TextDecoder strings, the named-property table's
 * release/trace/recycle arms on dyn arrays, and the ScrDynObjExt slot they hang off. Everything else in this series is
 * gated by link: the codec section links only into a program that evaluates `new TextEncoder()`, exec on a dynamic regex
 * installs only into a program that links the dyn dispatch unit (an unconditional install measured +12,624 .text here). */
/* 2026-10-24 (arrident): NOT re-recorded. The live array view (scr_dyn_view.c) first landed in the always-linked scr_json.c and
 * grew the regex program's .text by 1,504 bytes (132,838 -> 134,342, zig windows-gnu cross build, --backend c, main e9a9ab3e5
 * against the branch; CI measured 134,358). It is now its own unit, linked and installed only into a module that converts a
 * number/boolean/string/dyn-element array to dyn (moduleUsesDynView); the always-linked residue is a pointer test per reader.
 * Same build: regex .text 132,838 -> 132,870 (+32), regex-free 72,854 -> 72,854, files 215,552 -> 215,552. */
/* 2026-10-24 (dynprop): RE-RECORDED 132_806 -> 133_526 (+720; +656 over main 965533ca1's measured 132,870; zig x86_64-windows-gnu
 * cross build, --backend c; the regex-free program stays 72,854). What is gated: everything that needs a program CLASS (writes,
 * deletes, class values, Error-rooted members, the class constructors) is scr_dyn_class.c, linked and installed (scr_dyn_class_install)
 * only into a module that declares a boxable class (moduleUsesDynClass); first measured un-gated it was +784 over e9a9ab3e5's
 * 132,838 and gating moved only part of it, because the remainder is not class code. What stays always-linked, measured per
 * function on scr_json.c (-Os, windows-gnu): (1) behaviours a CLASS-FREE program reaches through an Error caught into an untyped
 * slot -- `e.stack` read and write on an error encoding (scr_dyn_obj_key_get +209, scr_dyn_key_set arm), `e.constructor` of one,
 * and the constructor option's non-enumerable `cause` (scr_dyn_from_error +89, scr_error_prop_get +48, scr_error_set_cause +107
 * where linked); (2) the pointer tests that send an OBJINST to the class unit from the keyed readers/writers (has_key, has_own,
 * key_delete, objwalk, to_string, fn_get, construct, instanceof: 40-100 bytes each at -Os, the call and its argument setup),
 * plus the absent marker (13) and the registry accessor (23). An inline wrapper through the ops table was tried for the
 * error-rooted test and saved only 39 bytes. Not gated further because (1) is the brief's own defect class for class-free code. */
/* 2026-10-28 (tlssess): RE-RECORDED 133_526 -> 133_782 (+256 against the old record).
 * Measured on the tlsident base d1854f673 (zig 0.16.0 x86_64-windows-gnu, --backend c, the same lane): the base's regex .text is
 * 133,750 (inside tolerance of 133,526 already, from the tlsident series) and the tip's is 133,782 (+32 over the base).
 * What the 32 bytes buy, all in always-linked units the regex program carries (scr_json.c, scr_inspect.c, scr_net.c, and the
 * ScrDynEntry layout): the dyn object writer's enter/leave bracket and edge naming (a cycle in a user value throws V8's
 * "Converting circular structure to JSON" instead of overflowing the stack, a defect in every program with dyn objects, so it
 * cannot be gated by link); the inspector's circular check and ref wrap for dyn objects (Node's [Circular *N]/<ref *N>); and
 * the per-socket first-dial test plus the transport's after-connect hook (scr_net.c, the TLS session event). The wider
 * ScrDynEntry (value_borrowed, a non-owning member for the certificate's self-link) is part of the layout, not extra code.
 * Inherent to the defect fixes, so the figure is re-recorded rather than gated. */
/* 2026-10-28 (aggregate): RE-RECORDED 133_782 -> 133_814 (+32). AggregateError is a runtime error kind (SCR_ERR_AGGREGATE): its
 * name-table entry, its ScrVt, and the kind's prototype rule are in the always-linked scr_error.c and scr_json.c. Inherent to the
 * kind, measured on the same zig 0.16.0 x86_64-windows-gnu lane, --backend c. */
/* 2026-10-28 (tlssess, rebased onto main f099273b2): RE-RECORDED 133_814 -> 133_750 (-64). Main f099273b2 itself measures 133,686 on
 * this lane (zig x86_64-windows-gnu via SCRIPTC_CC=zigcc and SCRIPTC_TARGET, --backend c, the one-line regex probe the
 * suite builds), so the old 133,814 record was already 128 high before this change. What the 64 bytes buy, all in
 * always-linked scr_net.c and scr_error.c: the connect-error fields and the timed-out attempt's own Error (dial_log, the
 * attempt-timeout builder that answers a verdict the kernel already holds, the chain-length aggregate condition), and the
 * win32 errno row for ETIMEDOUT. The loopback SIO_TCP_INITIAL_RTO ioctl in scr_w32_connect measured 0 bytes on this lane
 * (the tip before that commit, 27860480b, also measures 133,750). NOT in this figure: pgwebcrypto's commits. The combined
 * landing tree land-b89 (23727deb8) measures 134,118 on this lane (the figure its CI reported); that record belongs to
 * whichever landing combines the two, and this tree's figure would fail it by 368. */
/* 2026-11-06 (dbconn22 composed onto main d55cf6051 as land-b180 a832e6141): RE-RECORDED 133_750 -> 133_478 (-272). SOURCE: the CI
 * log of run 42168887145, job "test (Windows, 3/20)" (zig 0.16.0, SCRIPTC_TARGET=x86_64-windows-gnu, SCRIPTC_CC=zigcc, --backend c):
 * "the regex program .text SHRANK by 272 bytes: 133478 against the recorded 133750 (tolerance 256)". The tolerance is unchanged. NOT
 * confirmed on a local Windows lane: this box's figures for the same probe have differed from CI's, so the CI log is the figure.
 * WHAT THE BYTES WERE (INFERRED, not measured per function): the always-linked own-`toString` lookup of a function value. The stack
 * first put a call of scr_dyn_fn_own_tostring into scr_fn_to_string (a function's ToString runs its own `toString` before its source
 * text), which pulled the dyn call machinery into every program that renders a function -- +23,872 bytes on this class when it ran
 * (CI, against the recorded figure) -- and 5c54e2927 then reached that lookup through a hook the first function property table
 * installs, so a regex program carries one pointer test where it carried the lookup and its callees. The 272 are what that change left
 * below the old record: the old 133,750 was measured before the renderer and its neighbours (scr_json.c's function-text arm) were
 * reshaped, and the composition's figure sits that much under it. A later change that grows the class by more than the tolerance
 * moves this record again, with its own measured cause. */
/* 2026-11-12 (the box train, see STATIC_CLASS_TEXT_RECORDED above): RE-RECORDED 133_478 -> 133_798 (+320). SOURCE: the local zig 0.16.0 windows-gnu
 * cross build of this probe, which reproduced CI's static-class figure exactly for the same tree (72,950): main 0df2193a8 measures 133,702 there (224 above
 * the record), the box train 133,798 (+96 over main). The regex program carries the same always-linked growth as the hello-world plus the arm descriptors
 * of its union arms. NOT yet seen in a CI Windows log. */
/* 2026-11-14 (post-collection trim of parked dyn buffers, idletrim2): RE-RECORDED 133_798 -> 134_118 (+320). SOURCE: CI Windows 3/20 of run 43621360482 on b2dadab58
 * (the branch on main 5780f92e5, whose own figure is inside the old record), "the regex program .text GREW by 320 bytes: 134118 against the recorded 133798".
 * The growth is the always-linked trim in scr_json.c (a walk over the two parked lists) plus the hook call at the end of scr_collect_cycles. */
/* 2026-11-15 (the property-table plain-entry train, propsfind2): RE-RECORDED 134_118 -> 134_374 (+256). SOURCE: the local zig 0.16.0 windows-gnu cross build
 * of this probe (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu --backend c, the PE .text section's VirtualSize), which reproduced CI's figure exactly
 * for the first head of the train (134,774, "the regex program .text GREW by 656 bytes", CI Windows 3/20 of run 43719017748): main d425029fe measures
 * 134,214 there (96 above the record), the train 134,374 (+160 over main) after the plain-entry sum became one cold out-of-line function (it was two inlined
 * loops, +560). The always-linked growth is scr_json.c's table-teardown accounting: the flag test and call in the dyn object release and in the collector's
 * teardown, that function, and the delete arm's table check. The hello-world program is unchanged (73,190 on main and on the train). */
/* 2026-11-15 (cloufunc1, a closure is its own dyn function value): RE-RECORDED 134_374 -> 136_022 (+1_648, the measured size of this change on its own base 134_118 -> 135_766, added to the propsfind2 figure above). SOURCE: CI Windows 3/20 of run 43708699383 on 580a09625,
 * "the regex program .text GREW by 1648 bytes: 135766 against the recorded 134118"; the sum is an ESTIMATE until a CI Windows 3/20 log of the combined head reports the real figure. The growth is the always-linked closure core: the ext side table
 * (lookup, insert, erase), scr_closure_free_dead shared with scr_dyn_release, the embedded-closure arms of the FUNC release and the descriptor readers, and
 * scr_fn_box. It is the price of removing one 48-byte function node per boxing; the hello-world class stayed inside its tolerance. */
/* 2026-11-19 (cpu2, the dyn member indexes): RE-RECORDED 136_022 -> 138_262 (+2_240). SOURCE: CI Windows 3/20 of run 44474569099 on 63e002889, "the regex program .text GREW by
 * 2240 bytes: 138262 against the recorded 136022"; the local zig 0.16.0 windows-gnu cross build of this probe (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu --backend c, the
 * PE .text VirtualSize) reproduces 138,262 exactly for the final tree, and 136,246 with -DSCR_OBJ_NOIDX (the same tree with every index compiled out; main's own drift since the
 * 136,022 record is the 224 between that and 136,022). The always-linked growth is scr_json.c's hash index of a large dyn object (the hash, build, probe, the appender's
 * and remover's hooks and the tail-called big-table read), the per-descriptor hash of a large class's member table and its probe, the registry-position memo painted once for
 * scr_dyn_objinst_class_of, and the keyed [[Get]] fast path. The hello-world class stayed inside its tolerance. It buys -10% Ir on messaging-redis and -3.2% on messaging-mysql. */
/* 2026-11-20 (cap2, rebase of the refuse chain onto main 4d951ec39): REGEX_CLASS_TEXT_RECORDED 137_782 -> 138_918 (+1_136; win32 only). Refuse chain helpers linked into regex
 * programs; +1,136 vs 137,782. MEASURED locally, zig 0.16.0 x86_64-windows-gnu cross build (SCRIPTC_CC=zigcc SCRIPTC_TARGET=x86_64-windows-gnu --backend c, objdump -h .text Size) of
 * this probe: main 4d951ec39 137,798 (anchor +16, so the method is faithful), this head 138,918. The same chain was already accepted once as +1,040 (137,510 -> 138,550, CI run
 * 44700774999); the attribution to the chain (not to the absent-capture commits, which moved the regex probe -32 on the same base) is INFERRED. hello stays 72_998: it measured
 * 73,078 (+80, inside its tolerance). */
/* 2026-12-25 (lever 1, perf(runtime) literal-pattern replace that finds nothing): REGEX_CLASS_TEXT_RECORDED 138_918 -> 139_334 (+416; win32 only). MEASURED in CI run 51831932111,
 * job 160243129561 (Windows 3/20; x86_64-windows-gnu, zigcc, zig 0.16.0): 139,334. The local cross build of this probe reads main 089064064 138,902 and this change 139,318 (the
 * same +416). All of it is scr_replace_impl (the literal check and the byte search, inlined; 1,356 -> 1,787 bytes in the object). What it bought, bench run 44825761231 /
 * 44825908625 (callgrind Ir, vs main 88b60ad18): REST app -1.414%, messaging-mysql -0.405%, messaging-redis -0.642%; lre_exec halves on all three. hello does not move. */
/* 2026-12-25 (lever 2, perf(runtime) literal pattern and a replacement without '$' swapped on the stored bytes): REGEX_CLASS_TEXT_RECORDED 139_334 -> 139_942 (+608 on the record;
 * +624 over lever 1's 139,318 read by the same method; win32 only). MEASURED locally, zig 0.16.0 x86_64-windows-gnu cross build; CI read this probe 16 above the local build for
 * lever 1. scr_replace_impl grew 1,787 -> 2,254 bytes in the object (the swap loop and a second inlined byte search). Keeping the search out of line saves 208 bytes and was not
 * taken: it adds a call per occurrence on the measured path. What it bought, bench run 44833046118 (callgrind Ir, vs lever 1): REST app -1.439%, lre_exec 30.7M -> 0.48M.
 * hello does not move. File size 229,376 -> 229,888 (+512, one file alignment unit). */
/* 2026-12-26 (wave 2, perf(runtime) e4ff79a778, the shared small-integer box handed out when a number is made): REGEX_CLASS_TEXT_RECORDED 139_942 -> 140_246 (+304; win32 only).
 * MEASURED in CI run 51921227952 (Windows 3/20; x86_64-windows-gnu, zigcc, zig 0.16.0): 140,246. Local cross builds of this probe: main ef7f74485c 140,022 (+80 on the record, drift
 * inside the tolerance), the sampled joins of the wave up to 41319ba57f 140,022, from e4ff79a778 to the head 140,230 (+208, the whole step of the wave). The bytes are the table lookup
 * inlined where a number is made (scr_smallint_of, it was out of line at the store sites). Out of line again it would add a call to every number made. What it bought, with the
 * commits that followed it: dyn allocations on the timed workload mysql 180M -> 73.1M (number boxes 149.3M -> 42.2M) and redis 62M -> 26.9M (census runs 51897549381 and
 * 51903670199); a shared box costs 1.5 ns (C) / 2.8 ns (LLVM) against 2.6 / 3.8 for an allocated one (run 51900700192). */
/* 2026-12-26 (wave 2 and the cycle pacing above): REGEX_CLASS_TEXT_RECORDED 139_942 -> 140_406 (+464; win32 only). Same cross build, --backend c, the test's own program:
 * 140_246 before the pacing change (CI run 51921227952 reported the same: the shared small-integer box inlined where a number is made, e4ff79a778, plus 80 of earlier drift),
 * 140_406 with it (+160). */
/* 2026-12-26 (fix(runtime), lone surrogate halves pair into their character): REGEX_CLASS_TEXT_RECORDED 140_406 -> 142_502 (+2_096; win32 only). SOURCE: CI Windows 3/20 of run
 * 51985271146 on 610aa884fc, "the regex program .text GREW by 2096 bytes: 142502 against the recorded 140406"; the local zig 0.16.0 x86_64-windows-gnu cross build of the probe
 * measures the same 142_502. Main 4d9e18a8d1 measures 140_470 there (+64 of drift), so the change itself is +2_032. WHAT THE BYTES BOUGHT: scr_regex.c keeps a surrogate pair
 * whole across non-unicode regex operations (scr_jb_finish_halves, scr_jb_put_part, the halves read back by scr_to_utf16), where each half used to become U+FFFD. Marking the two
 * helpers noinline and cold saves 48 bytes, so they stay as they are. The static class does not move (73_286 on main, 73_334 here). */
/* 2026-12-26 (wave 5): REGEX_CLASS_TEXT_RECORDED 142_502 -> 142_822 (+320; win32 only). Same cross build of the regex program: emoji-r1 142_502 (the record), this stack 142_822. WHAT THE BYTES
 * BOUGHT (INFERRED): the concatenation memo recorded at STATIC_CLASS_TEXT_RECORDED, plus the runtime changes of the stack a regex program links (exact room for a spread array literal). */
/* 2026-12-27 (wave 6): REGEX_CLASS_TEXT_RECORDED 142_966 -> 143_398 (+432; win32 only). SOURCE: CI Windows 3/20 of run 52041107115 on d8de9646e8; .text of this program per commit
 * of the stack from run 52047052024, main fec486e426 142_838 (-128 of drift from the record). WHAT THE BYTES BOUGHT (+560 over main): +224 perf(runtime) 60c99fc4f9, an ascii run
 * is decoded with one scan and one copy; +144 the error/node pairing that replaced the process-wide table of boxed errors (32ebfbe505, 15a56b15b4: the table pinned every
 * error); +128 fix(runtime) c7fa7d4c2b, the exit collection runs until the teardowns of each pass are collected too (a leak report otherwise), bounded so that a collector
 * defect reports itself instead of hanging; +64 perf(runtime) 83d861203b, String(n) of a small integer is static data. All four are reached by this program. */
/* 2026-12-27 (perf(runtime), anchored character-class test): REGEX_CLASS_TEXT_RECORDED 143_398 -> 144_854 (+1_456; win32 only). SOURCE: CI Windows 3/20 of run 52133413758,
 * "the regex program .text GREW by 1456 bytes: 144854 against the recorded 143398"; main 95620e7ca3 passes the same check (52127242487), so it sits within 256 of the old record.
 * WHAT THE BYTES BOUGHT (INFERRED, the stack's only change to a TU this program runs): scr_regex.c answers test() of an anchored character class with a scan instead of the engine.
 * The static class does not move. */
export const REGEX_CLASS_TEXT_RECORDED = platform === "win32" ? 144_854 : null;

/* 2026-10-21 -- THE LINK NOW COLLECTS DEAD SECTIONS, and every figure above moves.
 * The numbers in this block, and the two ceilings (STATIC_CLASS_MAX and
 * REGEX_CLASS_MAX), were re-recorded together; the history above them describes
 * a toolchain that linked every always-linked runtime unit whole.
 *
 * What changed: every compile now carries -ffunction-sections -fdata-sections
 * and the link is given the target's collector (backend/cc.ts, gcSections*).
 * On x86_64-windows-gnu the collector is only reachable without the PDB, so the
 * zig lane links with -Wl,--strip-all (SCRIPTC_KEEP_PDB=1 opts back out, at the
 * price of the collector): zig hands lld-link /DEBUG, /DEBUG turns /OPT:REF off,
 * and zig rejects -Wl,/opt:ref. That is why the 2026-08-17 note ("the flags
 * recover 48 bytes ... do not re-try") measured nothing: it was measuring the
 * PDB, not the runtime.
 *
 * Measured in RECORDED_LANE (zig 0.16.0, SCRIPTC_TARGET=x86_64-windows-gnu),
 * the exact programs of island.test.ts and regex.test.ts, --backend c, fresh
 * vendor caches (the "-gc" flavors):
 *
 *                              before (7b6e86af)    after
 *   static hello  .text            544,246           72,438
 *   static hello  file             687,104          116,736
 *   regex program .text            630,646          131,622 (re-measured on main 54be70ea; 131,350 at 7b6e86af)
 *   regex program file             828,416          211,456
 *
 * The local lane is the CI lane: at 01a74941 (CI run 39629571866 measured the
 * static .text as 544,406) the same local build gives 544,406, byte for byte.
 * The regex figures were not checked against a CI number (INFERRED equal).
 *
 * The classes keep their order, and the distances shrink because the old
 * ones included dead code: static -> regex was +86.4 KB of .text / +141.3 KB of
 * file and is now +58.9 KB / +94.7 KB (libregexp + libunicode, collected per
 * function). A hello-world no longer pays for any unit it cannot reach, so a
 * landing that adds code to an always-linked unit moves these figures only by
 * the functions the program can call. The engine class is still >500 KB
 * (island.test.ts's ENGINE_CLASS_MIN holds: a --dynamic island build measures
 * 1,295,872 bytes on the Windows lane and 1,232,208 on linux/clang).
 *
 * Linux has no RECORDED figures (null: the CI lane's compiler differs from
 * every box this was measured on), only the two ceilings above. They were
 * 552,104 / 717,160 against binaries of 543,784 / 709,488 and are now 61,440 /
 * 229,376 against 47,080 / 177,056 (host clang 19), i.e. +30% of headroom for
 * a different clang and glibc rather than 1.5 pages. */

/** The section-anchor complaint, or null when within tolerance. Same shape as
 * recordedSizeComplaint -- a string, so the caller owns the assertion and this
 * stays testable, which is what "armed" means. */
export function recordedTextComplaint(
  what: string,
  actual: number,
  recorded: number | null,
  tolerance: number = TEXT_DRIFT_TOLERANCE,
): string | null {
  if (recorded === null) return null;
  const delta = actual - recorded;
  if (Math.abs(delta) < tolerance) return null;
  const dir = delta > 0 ? "GREW" : "SHRANK";
  return (
    `${what} .text ${dir} by ${Math.abs(delta)} bytes: ${actual} against the recorded ${recorded} ` +
    `(tolerance ${tolerance} bytes, chosen from measured drift -- see the section-anchor entry in ` +
    `tests/harness/size-class.ts).\n` +
    `This is the EXACT delta, not a granule: file size would have reported it rounded to a ` +
    `512-byte boundary, or not at all. Find what the bytes bought and WRITE IT IN that file ` +
    `beside the other calibrations, then record the new figure.\n` +
    `LANE: produced with SCRIPTC_TARGET=${process.env["SCRIPTC_TARGET"] ?? "(unset, host-native)"} ` +
    `and SCRIPTC_CC=${process.env["SCRIPTC_CC"] ?? "(unset, clang)"}; recorded in ${RECORDED_LANE}. ` +
    `A mismatch here is the FIRST thing to rule out.`
  );
}

/* 2026-11-19 -- THE x86-64-v2 BASELINE (user decision; cc.ts X86_V2_CLANG / X86_V2_ZIG; branch v2base) re-records the win32 section anchors. Measured here with the zig
 * x86_64-windows-gnu lane on main aeef7af96, PE section sizes, the same tree with the baseline switched off (SCRIPTC_PROF_CFLAGS=-march=x86_64 appended, which reproduces
 * the base to the byte: 73,190 / 138,086) against the default:
 *
 *   static hello-world   .text 73,190 -> 72,646  (-544)   .rdata 41,908 -> 42,724 (+816)   file 120,320 -> 120,832 (+512)
 *   regex program        .text 138,086 -> 137,510 (-576)                                   file 225,280 -> 225,792 (+512)
 *
 * WHAT THE BYTES BOUGHT. .text SHRANK: with SSE4.1 every Math.floor / ceil / trunc is one roundsd (llvm.floor.f64 on the LLVM lane, libm floor lowered by clang on the C
 * lane), where the SSE2 magic-number sequences cost 12-17 instructions per site (scr_floor / scr_ceil / scr_trunc inline in every caller, the runtime's own uses included);
 * v2 also lets clang use SSE4.1 blends and POPCNT in always-linked runtime code. .rdata GREW by 816 bytes (INFERRED, not measured per symbol: the v2 vectoriser's constant
 * pools, shuffle and blend masks for always-linked loops); the file rounds to 512-byte granules, so the +272 net lands as +512, which puts the hello-world exactly one page
 * (4,096) over the OLD recorded file figure 116,736 -- that figure was itself 3,584 stale against the lane (the base measures 120,320), so it is re-recorded to the lane's
 * own 120,832 rather than nudged. The regex file anchor (225,792) is unchanged: the new binary measures exactly it. Both .text anchors move by the measured amount: the
 * base sat inside their tolerance (+240 and -176 against 72,950 / 138,262), the change sits outside it (-304 and -752). */

/* 2026-11-21 -- THE WORD-AT-A-TIME INTERNING HASH (branch prof1-concat, scr_str_ihash) re-records both .text anchors. Measured on the zig x86_64-windows-gnu lane (SCRIPTC_CC=zigcc
 * SCRIPTC_TARGET=x86_64-windows-gnu, PE .text VirtualSize), the hash source file as the only variable, the same two programs regex.test.ts builds:
 *
 *   regex-free program (console.log("hello", "world"))   base 72,518   hash 72,998   (+480)   file 120,832 -> 121,344
 *   regex program                                        base 137,638  hash 137,782  (+144)   file 225,792 -> 226,304
 *
 * The local figure for the hash equals the CI lane's own number to the byte (72,998 read from the failing island.test / regex.test message of run 44784669926), so these two
 * values are the lane's, not estimates. THE BASE SAT INSIDE the old tolerance (-128 and +128 against 72,646 / 137,510); the change sits outside it (+352 and +272).
 * WHAT THE BYTES BOUGHT: scr_str_intern_get / put / forget and the regrow rehash all hash the string they probe, 5 Ir per byte as byte-at-a-time FNV; the 8-bytes-per-step hash
 * with overlapping tail loads is always linked (scr_string.c carries concat), ~380 bytes of function against ~80. A/B (bench Ir, ir 250, base the branch below the hash,
 * runs 44784676803 mysql / 44784687613 redis): scr_str_concat -107.8M / -171.3M, scr_str_intern_forget -205.6M / -309.3M, the new out-of-line scr_str_ihash +218.5M / +282.8M, net
 * -94.9M (mysql) and -197.8M (redis) Ir at function level; total Ir -0.082% / -0.269% against A/A -0.140% / +0.127% (not resolved at the total). Smaller variants were measured
 * and rejected: a byte-assembled tail (+160 hello but +944 regex), an accumulator tail (+336 / +1,472), and noinline forms (+784..1,344 hello): none got both programs inside the old
 * tolerance, and the overlapping-load form is also the fastest (hash 94.2M -> 38.3M Ir in a concat micro against 67.6M for the byte-assembled one). The file anchors (120,832 / 225,792)
 * are NOT moved: the files grew one 512-byte granule, inside the one-page file tolerance. */
