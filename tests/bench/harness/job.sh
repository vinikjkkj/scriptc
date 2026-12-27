#!/bin/bash
# job.sh <program>: everything one bench job does after the zapo tree is fetched (the workflow calls it; so can a box).
# Env in: WT_DIR (candidate tree, built), WT_BASE_DIR (optional base tree, built), BACKEND, VARIANTS (plain/census), REPS, NODE_REF, IR (callgrind messages, 0 = off),
#         MASSIF (massif messages, 0 = off), LAYOUT (none | order: instrumented build -> run once with SIGUSR1 where the work starts -> order.txt -> ordered build, A/B'd against plain),
#         EXTRA_ENV ("K=V;K=V", exported for the build AND the run; @LAB@ = the candidate tree, @OUT@ = the artifacts dir, @BENCHSRC@ = the repo root of the dispatched ref).
#         REPORT_TOP (functions per arm echoed to the log by report.mjs, default 40, 0 = off), PERF (1 = perf record per arm).
# Everything a run writes goes under $BENCH_WORK: out/<side>/ (logs, binaries), result/ (pmon, smaps, stdout/stderr, summary.md), artifacts/ (layout files and anything extra_env points at).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=${1:?program}
ART=$BENCH_WORK/artifacts; mkdir -p "$ART" "$BENCH_WORK/out" "$BENCH_WORK/result"
LAB=${WT_DIR:?}
BACKEND=${BACKEND:-c}; VARIANTS=${VARIANTS:-plain}; VARIANTS=${VARIANTS//,/ }; REPS=${REPS:-3}; LAYOUT=${LAYOUT:-none}
# extra_env: K=V pairs separated by ';', never evaluated; the key must be a plain identifier
IFS=';' read -ra _kv <<< "${EXTRA_ENV:-}"
for _p in "${_kv[@]}"; do
  [ -z "$_p" ] && continue
  _k=${_p%%=*}; _v=${_p#*=}
  [[ "$_k" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { echo "extra_env: bad key '$_k'"; exit 2; }
  _v=${_v//@LAB@/$LAB}; _v=${_v//@OUT@/$ART}; _v=${_v//@BENCHSRC@/$BENCH_ROOT}
  export "$_k=$_v"; echo "extra_env: $_k=$_v"
done
cli_of() { if [ "$1" = cand ]; then echo "$WT_DIR/packages/cli/dist/main.js"; else echo "$WT_BASE_DIR/packages/cli/dist/main.js"; fi; }
sides=(base cand); [ -z "${WT_BASE_DIR:-}" ] && sides=(cand)
summary() { # <result-dir>
  { echo "### $program ($BACKEND, layout=$LAYOUT)"; echo "candidate \`$(cat "$GITHUB_WORKSPACE/wt.sha" 2>/dev/null)\`$( [ -f "$GITHUB_WORKSPACE/wt-base.sha" ] && echo " base \`$(cat "$GITHUB_WORKSPACE/wt-base.sha")\`")"; echo; cat "$1/summary.md"; echo; echo '```'; cat "$BENCH_WORK"/out/*/build-summary.txt 2>/dev/null; echo '```'; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}
report() { # <result-dir>: top-N callgrind functions, non-collector Ir, cpu/wall medians vs Node, perf leaves; never fails the job
  [ "${REPORT_TOP:-40}" = 0 ] && return 0
  $BENCH_NODE "$BENCH_DIR/harness/report.mjs" "$1" --top "${REPORT_TOP:-40}" || echo "report.mjs failed (rc $?)"
}
labecho() { for _f in "$ART"/*.txt; do [ -f "$_f" ] || continue; echo "=== LABECHO $(basename "$_f") ($(wc -c < "$_f") bytes, first 30000 shown)"; head -c 30000 "$_f"; echo; echo "=== END LABECHO"; done; }
arms=()
# The job runs and prints every arm that built, and then FAILS if any arm did not build or did not run: the last lines of the log say which, one per arm.
# PLANT_BUILD_FAIL=<side> (positive control, through extra_env) gives that side's build a flag the compiler rejects.
BUILDS=(); FAILED=0; RAN=0
note_build() { # <arm> <rc> <build log>
  local n=0 first=""
  if [ "$2" != 0 ]; then
    FAILED=1
    n=$(grep -cE 'error SC[0-9]+|error:|Error:' "$3" 2>/dev/null)
    first=$(grep -m1 -E 'error SC[0-9]+|error:|Error:' "$3" 2>/dev/null)
    [ -n "$first" ] || first=$(grep -v '^rc=' "$3" 2>/dev/null | grep . | tail -1)
    [ -n "$first" ] || first="no build log"
  fi
  BUILDS+=("BUILD $1 rc=$2 errors=${n:-0}${first:+ ${first:0:300}}")
}
plant_of() { [ "${PLANT_BUILD_FAIL:-}" = "$1" ] && echo "--planted-build-failure" || true; }
# lab/dynmysql: TAILSCAN=1: every indirect jump of a built binary that reads its target from below the stack pointer (a tail call folded past the
# frame release), with its function; offsets over 0x80 are past the red zone
tailscan() { # <arm:binary>
  local l=${1%%:*} b=${1#*:}
  objdump -d --no-show-raw-insn "$b" | awk -v l="$l" -v p="$program" '/^[0-9a-f]+ <.*>:$/{f=$2} /jmp +\*-0x[0-9a-f]+\(%rsp/{n++; print "TAILSCAN " p " " l " " f " " $2 " " $3} END{print "TAILSCAN " p " " l " total=" n+0}'
}
finish() {
  local st=$? lines
  # lab/dynmysql: SCRIPTC_CLASSFLOW=report prints its lines in the build log; echo them, per build
  if [ -n "${SCRIPTC_CLASSFLOW:-}" ]; then
    for _l in "$BENCH_WORK"/out/*/*.build.log; do [ -f "$_l" ] || continue; echo "=== CLASSFLOW $program $(basename "$(dirname "$_l")") lines=$(grep -c '^\[classflow\]' "$_l")"; grep '^\[classflow\]' "$_l" | head -c 120000; grep -m3 -E 'classflow |%classflow|%discovery' "$_l"; done
  fi
  lines=$(printf '%s\n' "${BUILDS[@]}"; if [ "$RAN" = 1 ]; then $BENCH_NODE "$BENCH_DIR/harness/verdict.mjs" "$BENCH_WORK/result"; fi)
  if [ "$RAN" = 1 ]; then $BENCH_NODE "$BENCH_DIR/harness/verdict.mjs" "$BENCH_WORK/result" >/dev/null || FAILED=1; fi
  printf '%s\n' "$lines"
  { echo '```'; printf '%s\n' "$lines"; echo '```'; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  [ "$st" != 0 ] && exit "$st"
  exit "$FAILED"
}
trap finish EXIT
# lab/dynmysql: MEMCHECK=<file under the candidate tree>: build it with each side's compiler, run it under valgrind memcheck, print the reads of
# uninitialised memory it reports, and stop (the program's own output is compared between the sides)
if [ -n "${MEMCHECK:-}" ]; then
  sudo apt-get update -q >/dev/null && sudo apt-get install -y -q valgrind >/dev/null || { echo "MEMCHECK: no valgrind"; exit 1; }
  for side in "${sides[@]}"; do
    $BENCH_NODE "$(cli_of $side)" build "$WT_DIR/$MEMCHECK" --keep-c -o "$BENCH_WORK/mc-$side" > "$BENCH_WORK/mc-$side.build.log" 2>&1 || { tail -20 "$BENCH_WORK/mc-$side.build.log"; exit 1; }
    valgrind --track-origins=yes --log-file="$BENCH_WORK/mc-$side.vg" "$BENCH_WORK/mc-$side" > "$BENCH_WORK/mc-$side.out"; rc=$?
    { echo "MEMCHECK $side rc=$rc uninit_reports=$(grep -c 'uninitialised value(s)' "$BENCH_WORK/mc-$side.vg") output=$(tr '\n' '|' < "$BENCH_WORK/mc-$side.out")"
      grep -E -A3 'uninitialised value\(s\)' "$BENCH_WORK/mc-$side.vg" | head -30 | sed "s/^/MEMCHECK $side /"
      grep 'ERROR SUMMARY' "$BENCH_WORK/mc-$side.vg" | sed "s/^/MEMCHECK $side /"; } | tee -a "$ART/memcheck.txt"
    cp "$BENCH_WORK/mc-$side.vg" "$ART/"
    # the code at an invalid read: its disassembly, and the lines of the emitted C around the keyed set
    objdump -d --no-show-raw-insn --disassemble=scr_weak_dyn_set "$BENCH_WORK/mc-$side" > "$ART/weakset-$side.s"; [ "$side" = cand ] && sed "s/^/ASM /" "$ART/weakset-$side.s" | head -150
    find "$BENCH_WORK" -maxdepth 3 -name '*.c' -path "*mc-$side*" -exec cp {} "$ART/mc-$side.c" \; ; [ -f "$ART/mc-$side.c" ] || find . "$BENCH_WORK" /tmp -maxdepth 4 -name "*.c" -newer "$BENCH_WORK/mc-$side.build.log" 2>/dev/null | head -5
    [ "$side" = cand ] && [ -f "$ART/mc-$side.c" ] && grep -n -B12 -A4 "scr_weak_dyn_set(" "$ART/mc-$side.c" | head -60 | sed "s/^/CSRC /"
  done
  exit 0
fi
if [ "$program" = rest ]; then
  for side in "${sides[@]}"; do
    o=$BENCH_WORK/out/$side
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="$(plant_of $side)" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o"
    note_build "$side" $? "$o/zapo-rest-mysql-$BACKEND.build.log"
    [ -f "$o/zapo-rest-mysql-$BACKEND.bin" ] && arms+=("$side:$o/zapo-rest-mysql-$BACKEND.bin")
    if [ "$LAYOUT" = order ] && [ -f "$o/zapo-rest-mysql-$BACKEND.bin" ]; then
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-profile" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -prof
      rc=$?; note_build "$side-prof" $rc "$o/zapo-rest-mysql-$BACKEND-prof.build.log"; [ $rc = 0 ] || continue
      mkdir -p "$ART/layout/$side"
      $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$ART/layout/$side" --profile "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" || { echo "profile run of $side failed"; FAILED=1; continue; }
      $BENCH_NODE "$(cli_of $side)" layout-order "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" -o "$ART/layout/$side/order.txt" || { echo "layout-order of $side failed"; FAILED=1; continue; }
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -ordered
      rc=$?; note_build "$side-ordered" $rc "$o/zapo-rest-mysql-$BACKEND-ordered.build.log"; [ $rc = 0 ] || continue
      arms+=("$side-ordered:$o/zapo-rest-mysql-$BACKEND-ordered.bin")
    fi
  done
  [ ${#arms[@]} -gt 0 ] || { echo "no REST binary was built"; exit 1; }
  [ -n "${SCRIPTC_CLASSFLOW:-}" ] && exit 0
  [ -n "${TAILSCAN:-}" ] && { for a in "${arms[@]}"; do tailscan "$a"; done; exit 0; }
  # RESTREACH: the compiler's own diagnostics of each REST build (warnings, SC codes, fences, refusals) go to the log through LABECHO
  for side in "${sides[@]}"; do
    _bl=$BENCH_WORK/out/$side/zapo-rest-mysql-$BACKEND.build.log
    [ -f "$_bl" ] && bash "$BENCH_DIR/harness/diag.sh" "$_bl" > "$ART/diag-$side.txt"
  done
  _rf=(--smaps); [ "${IR:-0}" != 0 ] && { _rf+=(--ir); export RR_SLOW=${RR_SLOW:-60}; }
  RAN=1
  $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$BENCH_WORK/result" --reps "$REPS" "${_rf[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  [ "${PIPESTATUS[0]}" = 0 ] || { echo "rest-run.mjs failed"; FAILED=1; }
  [ "${IR:-0}" != 0 ] && $BENCH_NODE "$BENCH_DIR/harness/reach.mjs" "$BENCH_WORK/result" "$ART" || true
  summary "$BENCH_WORK/result"; report "$BENCH_WORK/result"; labecho; exit 0
fi
store=${program#messaging-}
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
for side in "${sides[@]}"; do
  o=$BENCH_WORK/out/$side
  for v in $VARIANTS; do
    suffix=""; [ "$v" = census ] && suffix="-census"
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="$(plant_of $side)" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" "$v"
    note_build "$side/$v" $? "$o/messaging-$store-$BACKEND$suffix.build.log"
    f=$o/messaging-$store-$BACKEND$suffix.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side$suffix:$f"); }
  done
  plain=$o/messaging-$store-$BACKEND.bin
  if [ "$LAYOUT" = order ] && [ -f "$plain" ]; then
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-profile" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -prof
    rc=$?; note_build "$side/plain-prof" $rc "$o/messaging-$store-$BACKEND-prof.build.log"; [ $rc = 0 ] || continue
    mkdir -p "$ART/layout/$side"
    $BENCH_NODE "$BENCH_DIR/harness/profile-run.mjs" "$store" "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" "$ART/layout/$side" || { echo "profile run of $side failed"; FAILED=1; continue; }
    $BENCH_NODE "$(cli_of $side)" layout-order "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" -o "$ART/layout/$side/order.txt" || { echo "layout-order of $side failed"; FAILED=1; continue; }
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -ordered
    rc=$?; note_build "$side/plain-ordered" $rc "$o/messaging-$store-$BACKEND-ordered.build.log"; [ $rc = 0 ] || continue
    f=$o/messaging-$store-$BACKEND-ordered.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-ordered:$f"); }
  fi
done
[ ${#arms[@]} -gt 0 ] || { echo "no binary was built"; exit 1; }
[ -n "${SCRIPTC_CLASSFLOW:-}" ] && exit 0
[ -n "${TAILSCAN:-}" ] && { for a in "${arms[@]}"; do tailscan "$a"; done; exit 0; }
# lab/dynmysql: LABDUMP=1 uploads the emitted C of each side and stops. LABPATCH=<script under harness/> rewrites a copy of the candidate's
# kept C by hand, rebuilds only the native stage (--from-kept) and A/Bs it as cand:patched against base:unpatched (same build).
if [ -n "${LABDUMP:-}" ]; then
  for side in "${sides[@]}"; do tar czf "$ART/c-$side.tar.gz" -C "$BENCH_WORK/out/$side/build" --exclude='*.bin' . && ls -l "$ART/c-$side.tar.gz"; done
  exit 0
fi
if [ -n "${LABPATCH:-}" ]; then
  o=$BENCH_WORK/out/cand; rm -rf "$o/patched"; cp -r "$o/build" "$o/patched"
  python3 "$BENCH_DIR/harness/$LABPATCH" "$o/patched" || { echo "patch script failed"; exit 1; }
  k=$(ls "$o/patched"/*.keep.json | head -1); s0=$(date +%s)
  (cd "$ZB_APP" && $BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$(cli_of cand)" build "$k" --from-kept -o "$o/patched.bin") > "$o/patched.build.log" 2>&1 || { tail -40 "$o/patched.build.log"; echo "patched build failed"; exit 1; }
  echo "patched rebuild secs=$(( $(date +%s) - s0 ))"; size "$o/messaging-$store-$BACKEND.bin" "$o/patched.bin"
  arms=("base:$o/messaging-$store-$BACKEND.bin" "cand:$o/patched.bin")
fi
if [ -n "${SITEC:-}" ]; then # lab/dynmysql: the site-cache variants of one emitted row loop: time (7 interleaved reps) and callgrind
  for v in 1 2 3 4; do $BENCH_NODE "$(cli_of cand)" build --from-c "$BENCH_DIR/micro/site$v.c" -o "$BENCH_WORK/site$v" || exit 1; done
  for r in 1 2 3 4 5 6 7; do for v in 1 2 3 4; do echo "T v$v $("$BENCH_WORK/site$v" 1000000 2>&1 >/dev/null)" | tee -a "$ART/site.txt"; done; done
  for v in 1 2 3 4; do
    valgrind --tool=callgrind --callgrind-out-file="$ART/site$v.callgrind" "$BENCH_WORK/site$v" 100000 >/dev/null 2>&1
    echo "IR v$v $(grep -m1 ^summary: "$ART/site$v.callgrind") text $(size "$BENCH_WORK/site$v" | awk 'NR==2{print $1}')" | tee -a "$ART/site.txt"
  done
  exit 0
fi
if [ -n "${MICROC:-}" ]; then # lab/dynmysql: build tests/bench/micro/$MICROC.c against the runtime, run it, upload its lines, and stop
  $BENCH_NODE "$(cli_of cand)" build --from-c "$BENCH_DIR/micro/$MICROC.c" -o "$BENCH_WORK/$MICROC" || exit 1
  "$BENCH_WORK/$MICROC" | tee "$ART/$MICROC.txt"; exit 0
fi
# lab/dynmysql: ALLOC="mimalloc jemalloc": copies of the candidate binary that load another malloc from the runner's Ubuntu archive (DT_NEEDED placed
# first by patchelf, so timed, callgrind and smaps runs all use it). The loader's own binding lines show, for each copy, where malloc and free resolve.
if [ -n "${ALLOC:-}" ]; then
  sudo apt-get update -q && sudo apt-get install -y -q patchelf libmimalloc2.0 libjemalloc2 || { echo "ALLOC: install failed"; exit 1; }
  src=${arms[0]#*:}
  for a in $ALLOC; do
    lib=$(ldconfig -p | awk -v n="lib$a.so.2" '$1==n{print $NF; exit}'); [ -n "$lib" ] || { echo "ALLOC: no lib$a.so.2"; exit 1; }
    out=$BENCH_WORK/out/cand/$program-$a.bin; cp "$src" "$out" && patchelf --add-needed "lib$a.so.2" "$out" && chmod +x "$out" || exit 1
    arms+=("cand-$a:$out")
  done
  : > "$ART/alloc-proof.txt"
  for arm in "${arms[@]}"; do
    l=${arm%%:*}; b=${arm#*:}
    $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" || exit 1
    (cd "$TREE" && LD_DEBUG=bindings LD_BIND_NOW=1 LD_DEBUG_OUTPUT="$BENCH_WORK/bind-$l" MIMALLOC_SHOW_STATS=1 MALLOC_CONF=stats_print:true ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=20 timeout 900 "$b" > "$BENCH_WORK/proof-$l.out" 2> "$BENCH_WORK/proof-$l.err"; echo "PROOF $l rc=$?") | tee -a "$ART/alloc-proof.txt"
    cat "$BENCH_WORK/bind-$l".* 2>/dev/null | grep -F "binding file $b " | grep -E "symbol .(malloc|calloc|realloc|free)'" | sed "s/^.*binding file/PROOF $l bind/" | tee -a "$ART/alloc-proof.txt"
    grep -E -m4 'heap stats|committed:|Allocated: |jemalloc statistics' "$BENCH_WORK/proof-$l.err" | sed "s/^/PROOF $l stat /" | tee -a "$ART/alloc-proof.txt"
    rm -f "$BENCH_WORK/bind-$l".*
  done
fi
flags=(--store "$store" --out "$BENCH_WORK/result" --reps "$REPS" --smaps)
[ "${NODE_REF:-true}" = true ] && flags+=(--node)
[ "${IR:-0}" != 0 ] && flags+=(--ir "$IR")
[ "${MASSIF:-0}" != 0 ] && flags+=(--massif "$MASSIF")
[ "${PERF:-0}" = 1 ] && flags+=(--perf)
[ "${THREADS:-0}" = 1 ] && export PMON_THREADS=1   # pmon samples every thread of the lane and of its child (report.mjs prints them)
# lab/dynmysql: COVER=<messages> (with SCENARIO): call counts per function, Node coverage against callgrind, then stops
if [ -n "${COVER:-}" ]; then
  export ART
  $BENCH_NODE "$BENCH_DIR/harness/cover.mjs" "$COVER" "${SCENARIO:-send_1to1}" "$store" "${arms[0]}" | tee "$BENCH_WORK/result-summary.txt"; cp "$BENCH_WORK/result-summary.txt" "$ART/cover.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/dynmysql: CENSUS=<reps>: cycle passes on/off on base, the census of cand, crypto call counts; then stops
if [ -n "${CENSUS:-}" ]; then
  mkdir -p "$BENCH_WORK/result"
  $BENCH_NODE "$BENCH_DIR/harness/cyc.mjs" "$CENSUS" "$store" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/dynmysql: MYSQLTOP=<reps>: stacks of the four phases in both lanes, after COUNTS=1 rep of the server counters; then stops
if [ -n "${MYSQLTOP:-}" ]; then
  mkdir -p "$BENCH_WORK/result"
  { $BENCH_NODE "$BENCH_DIR/harness/counts.mjs" 1 "$store" node "${arms[@]}" && $BENCH_NODE "$BENCH_DIR/harness/mysqltop.mjs" "$MYSQLTOP" "$store" "${arms[0]}"; } | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/dynmysql: ARMS=<reps>: hand-edited copies of mysql2's static row parser (arms_patch.py), one compiled binary per arm, send_group only; then stops
if [ -n "${ARMS:-}" ]; then
  d=$BENCH_WORK/rowarms; mkdir -p "$d"
  mapfile -t targets < <(find -L "$ZB_APP" "$TREE" -path '*mysql2/lib/parsers/static_binary_parser.js' -exec realpath {} + | sort -u)
  # the compiled lane builds mysql2 from the provenance copy of its source, not from node_modules: the arms must edit that one too
  mapfile -t prov < <(find "${SCRIPTC_PROVENANCE_CACHE:-$HOME/.cache/scriptc/provenance}" -path '*lib/parsers/static_binary_parser.js' | sort -u)
  [ ${#prov[@]} -gt 0 ] || { echo "ARMS: no provenance copy of static_binary_parser.js"; exit 1; }
  for t in "${prov[@]}"; do cmp -s "$t" "${targets[0]}" || { echo "ARMS: provenance parser differs from node_modules: $t"; exit 1; }; done
  targets+=("${prov[@]}")
  printf 'ARMTARGET %s\n' "${targets[@]}" | tee "$BENCH_WORK/result-summary.txt"
  cp "${targets[0]}" "$d/pristine.js"
  for a in ${ARM_LIST:-base a b c d}; do
    python3 -I "$BENCH_DIR/harness/arms_patch.py" "$a" "$d/pristine.js" "$d/$a.js" | tee -a "$BENCH_WORK/result-summary.txt" || continue
    for t in "${targets[@]}"; do cp "$d/$a.js" "$t"; done
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$d/out-$a" plain && cp "$d/out-$a/messaging-$store-$BACKEND.bin" "$d/$a.bin" || { echo "arm $a did not build"; tail -20 "$d/out-$a"/*.build.log; FAILED=1; }
    cp "$d/$a.js" "$ART/parser-$a.js"
    ls -l "$d/$a.bin" | awk -v a="$a" '{print "ARMBIN", a, $5}'
    echo "ARMHAS $a labType=$(grep -a -c labType "$d/$a.bin") labS64=$(grep -a -c labS64 "$d/$a.bin")"
    # the same control on the emitted C of the arm: lines naming each arm's own identifiers
    echo "ARMC $a files=$(find "$d/out-$a/build" -name '*.c' | wc -l) $(for k in labType labOwnCast labS64 labSync; do printf '%s=%s ' "$k" "$(find "$d/out-$a/build" -name '*.c' -exec cat {} + | grep -c "$k")"; done)" | tee -a "$BENCH_WORK/result-summary.txt"
  done
  for t in "${targets[@]}"; do cp "$d/pristine.js" "$t"; done
  sha256sum "$d"/*.bin | tee -a "$BENCH_WORK/result-summary.txt"
  ART="$ART" $BENCH_NODE "$BENCH_DIR/harness/arms.mjs" "$ARMS" "$store" "$d" "${targets[@]}" | tee -a "$BENCH_WORK/result-summary.txt"
  rc=${PIPESTATUS[0]}
  for t in "${targets[@]}"; do cp "$d/pristine.js" "$t"; done
  exit "$rc"
fi
# lab/dynmysql: PARAMS=1: what toPacket is given per phase (Node lane), then Ir per parameter kind from a compiled micro; then stops
if [ -n "${PARAMS:-}" ]; then
  : > "$BENCH_WORK/result-summary.txt"
  $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" || exit 1
  (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 $BENCH_NODE --require "$BENCH_DIR/harness/params.cjs" --import tsx "packages/fake-server/bench-messaging-$store/messaging.bench.ts") | grep '^PARAMS' | tee -a "$BENCH_WORK/result-summary.txt"
  cp "$BENCH_DIR/harness/param-micro.ts" "$ZB_APP/tree/packages/fake-server/bench-messaging-$store/param-micro.ts"
  (cd "$ZB_APP" && $BENCH_NODE --max-old-space-size=7000 "$(cli_of cand)" build "tree/packages/fake-server/bench-messaging-$store/param-micro.ts" --backend "$BACKEND" --provenance-sources --npm-static mysql2 -o "$BENCH_WORK/param-micro") || { echo "micro build failed"; exit 1; }
  for k in none int double str16 str4k buf32 buf8k u8a32; do
    KIND=$k N=400 valgrind --tool=callgrind --callgrind-out-file="$ART/micro-$k.callgrind" "$BENCH_WORK/param-micro" 2>/dev/null | tee -a "$BENCH_WORK/result-summary.txt"
    python3 -I "$BENCH_DIR/harness/paramir.py" "$k" "$ART/micro-$k.callgrind" 400 | tee -a "$BENCH_WORK/result-summary.txt"
  done
  exit 0
fi
# lab/dynmysql: COUNTS=<reps> (server counters per phase) and/or PERFPHASE=<scenario> (profile of that scenario), from extra_env; then stop
if [ -n "${COUNTS:-}${PERFPHASE:-}" ]; then
  : > "$BENCH_WORK/result-summary.txt"
  [ -n "${COUNTS:-}" ] && { $BENCH_NODE "$BENCH_DIR/harness/counts.mjs" "$COUNTS" "$store" node "${arms[@]}" | tee -a "$BENCH_WORK/result-summary.txt"; }
  # PERFPHASE may name several phases ("send_1to1 send_group"); PERFTHEN=1 goes on to the ordinary timed reps in the same job
  for _ph in ${PERFPHASE:-}; do $BENCH_NODE "$BENCH_DIR/harness/perfphase.mjs" "$_ph" "$store" node "${arms[@]}" | tee -a "$BENCH_WORK/result-summary.txt"; done
  [ -n "${PERFTHEN:-}" ] || exit 0
  cp "$BENCH_WORK/result-summary.txt" "$ART/perfphase.txt"
fi
RAN=1
$BENCH_NODE "$BENCH_DIR/harness/run.mjs" "${flags[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
[ "${PIPESTATUS[0]}" = 0 ] || { echo "run.mjs failed"; FAILED=1; }
summary "$BENCH_WORK/result"
# the figures that otherwise live only in the artifact, echoed to the job log (REPORT_TOP = how many functions per arm, 0 = off)
report "$BENCH_WORK/result"
# lab counters (extra_env pointing @OUT@/x.txt at a file) reach the log too: every *.txt under artifacts/, capped, between LABECHO markers
labecho
