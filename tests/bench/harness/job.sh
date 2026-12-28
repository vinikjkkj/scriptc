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
finish() {
  local st=$? lines
  lines=$(printf '%s\n' "${BUILDS[@]}"; if [ "$RAN" = 1 ]; then $BENCH_NODE "$BENCH_DIR/harness/verdict.mjs" "$BENCH_WORK/result"; fi)
  if [ "$RAN" = 1 ]; then $BENCH_NODE "$BENCH_DIR/harness/verdict.mjs" "$BENCH_WORK/result" >/dev/null || FAILED=1; fi
  printf '%s\n' "$lines"
  { echo '```'; printf '%s\n' "$lines"; echo '```'; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  [ "$st" != 0 ] && exit "$st"
  exit "$FAILED"
}
trap finish EXIT
# CMPC=1: compare the emitted C of the two sides (build directory $1 under each side's out), nothing is run.
cmpc() {
  local a=$BENCH_WORK/out/base${1:+/$1} b=$BENCH_WORK/out/cand${1:+/$1} n=0 d=0 f name
  for f in "$b"/*.c "$b"/*.scrh; do
    [ -f "$f" ] || continue
    name=${f##*/}; n=$((n + 1))
    sed 's#/out/base/#/out/cand/#g' "$a/$name" 2>/dev/null | cmp -s - "$f" && continue
    d=$((d + 1)); echo "CMPC differs: $name"; diff <(sed 's#/out/base/#/out/cand/#g' "$a/$name") "$f" | head -20 | cut -c1-200
  done
  echo "CMPC $program files=$n differing=$d base_files=$(ls "$a"/*.c "$a"/*.scrh 2>/dev/null | wc -l)"
}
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
  # RESTREACH: the compiler's own diagnostics of each REST build (warnings, SC codes, fences, refusals) go to the log through LABECHO
  for side in "${sides[@]}"; do
    _bl=$BENCH_WORK/out/$side/zapo-rest-mysql-$BACKEND.build.log
    [ -f "$_bl" ] && bash "$BENCH_DIR/harness/diag.sh" "$_bl" > "$ART/diag-$side.txt"
  done
  [ -n "${CMPC:-}" ] && { cmpc ""; exit 0; }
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
# lab/dynmysql: LABDUMP=1 uploads the emitted C of each side and stops. LABPATCH=<script under harness/> rewrites a copy of the candidate's
# kept C by hand, rebuilds only the native stage (--from-kept) and A/Bs it as cand:patched against base:unpatched (same build).
if [ -n "${CMPC:-}" ]; then cmpc build; exit 0; fi
if [ -n "${LABDUMP:-}" ]; then
  for side in "${sides[@]}"; do tar czf "$ART/c-$side.tar.gz" -C "$BENCH_WORK/out/$side/build" --exclude='*.bin' . && ls -l "$ART/c-$side.tar.gz"; done
  exit 0
fi
# lab/cpucore: LABVARS=v1+v2+v3 patches the candidate's kept C once per variant (intidx_patch.py), checks the "check" variant, then marginal CPU of
# Node, the unpatched binary and every variant on one runner, and callgrind Ir of each binary on send_group; then stops
if [ -n "${LABVARS:-}" ]; then
  o=$BENCH_WORK/out/cand
  k=$(ls "$o/build"/*.keep.json | head -1)
  varms=("base:$o/messaging-$store-$BACKEND.bin")
  for v in check ${LABVARS//+/ }; do
    rm -rf "$o/p-$v"; cp -r "$o/build" "$o/p-$v"
    python3 -I "$BENCH_DIR/harness/intidx_patch.py" "$o/p-$v" "$v" || { echo "patch $v failed"; exit 1; }
    (cd "$ZB_APP" && $BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$(cli_of cand)" build "$o/p-$v/$(basename "$k")" --from-kept -o "$o/p-$v.bin") > "$o/p-$v.log" 2>&1 || { tail -40 "$o/p-$v.log"; echo "build $v failed"; exit 1; }
    [ "$v" = check ] || varms+=("$v:$o/p-$v.bin")
  done
  (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=200 ZAPO_BENCH_SCENARIOS=send_group timeout 900 "$o/p-check.bin" > "$o/check.out" 2> "$o/check.err"); echo "LAB check exit=$? $(grep -c 'LAB ' "$o/check.err") complaint(s)"; grep 'LAB ' "$o/check.err" | head -3
  $BENCH_NODE "$BENCH_DIR/harness/marg.mjs" 2000,4000 "$REPS" "$store" node "${varms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  for a in "${varms[@]}"; do
    (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=100 ZAPO_BENCH_SCENARIOS=send_group valgrind --tool=callgrind --callgrind-out-file="$o/cg-${a%%:*}" "${a#*:}" > /dev/null 2> "$o/cg-${a%%:*}.err")
    echo "LAB ir ${a%%:*} exit=$? $(grep -m1 '^summary' "$o/cg-${a%%:*}")" | tee -a "$BENCH_WORK/result-summary.txt"
    callgrind_annotate "$o/cg-${a%%:*}" | grep -E "writeAscii|writeCanonicalUtf8|computePhashV2|PROGRAM TOTALS" | sed "s/^/LAB fn ${a%%:*} /" | cut -c1-200 | tee -a "$BENCH_WORK/result-summary.txt"
  done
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
flags=(--store "$store" --out "$BENCH_WORK/result" --reps "$REPS" --smaps)
[ "${NODE_REF:-true}" = true ] && flags+=(--node)
[ "${IR:-0}" != 0 ] && flags+=(--ir "$IR")
[ "${MASSIF:-0}" != 0 ] && flags+=(--massif "$MASSIF")
[ "${PERF:-0}" = 1 ] && flags+=(--perf)
[ "${THREADS:-0}" = 1 ] && export PMON_THREADS=1   # pmon samples every thread of the lane and of its child (report.mjs prints them)
# lab/dynmysql: COUNTS=<reps> (server counters per phase) and/or PERFPHASE=<scenario> (profile of that scenario), from extra_env; then stop
# lab/cpucore: TRACE=1 runs one recv_1to1 per arm with the main thread under strace (trace.mjs), then stops
if [ -n "${TRACE:-}" ]; then
  $BENCH_NODE "$BENCH_DIR/harness/trace.mjs" "$store" node "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/cpucore: CEIL=1 runs the codec ceiling programs (ceil.sh) with the first side's compiler, then stops
if [ -n "${CEIL:-}" ]; then
  bash "$(dirname "${BASH_SOURCE[0]}")/ceil.sh" "$(cli_of ${sides[0]})" | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/cpucore: CYCWHITE=1 builds each side with the collector statistics, runs recv_1to1 once and lists what the collector freed (cycwhite.sh)
if [ -n "${CYCWHITE:-}" ]; then
  for side in "${sides[@]}"; do
    SCC_CLI=$(cli_of $side) bash "$(dirname "${BASH_SOURCE[0]}")/cycwhite.sh" "$store" "$side" "$BENCH_WORK/out/$side"
  done | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# lab/cpucore: CALLS=<reps> counts the server calls of a recv_1to1 run per arm (calls.mjs, redis and postgres), then stops
if [ -n "${CALLS:-}" ]; then
  $BENCH_NODE "$BENCH_DIR/harness/calls.mjs" "$CALLS" "$store" node "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/cpucore: CONTENTS=<reps> compares the final table contents with Node (contents.mjs), then stops
if [ -n "${CONTENTS:-}" ]; then
  $BENCH_NODE "$BENCH_DIR/harness/contents.mjs" "$CONTENTS" "$store" node "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/cpucore: PERFRUN=<reps> profiles whole runs from launch and cuts them by phase (perfrun.mjs), then stops; needs perf=1
if [ -n "${PERFRUN:-}" ]; then
  $BENCH_NODE "$BENCH_DIR/harness/perfrun.mjs" "$PERFRUN" "$store" node "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/cpucore: STRCHECK=<messages> builds the candidate with the cached-hash check, and again with one hash planted wrong, and runs each once
if [ -n "${STRCHECK:-}" ]; then
  o=$BENCH_WORK/out/cand
  for v in check plant; do
    f="-DSCR_STRHASH_CHECK"; [ "$v" = plant ] && f="$f -DSCR_STRHASH_PLANT"
    SCRIPTC_PROF_CFLAGS="$f" SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -$v || exit 3
    (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$STRCHECK "$o/messaging-$store-$BACKEND-$v.bin" > /dev/null 2> "$o/str-$v.err"); echo "STRCHECK $v exit=$? $(grep -E "^STR(HASH|KEYS)" "$o/str-$v.err" | tr "\n" " ")" | tee -a "$ART/strcheck.txt"
  done
  # the grown-and-looked-up row, built by both compilers and timed three times each
  t=$WT_DIR/tests/corpus/27990-a-string-grown-while-it-is-looked-up.ts
  if [ -f "$t" ] && [ -n "${WT_BASE_DIR:-}" ]; then
    mkdir -p "$o/grow"
    for side in base cand; do
      [ "$side" = base ] && c=$WT_BASE_DIR || c=$WT_DIR
      (cd "$c" && $BENCH_NODE "$(cli_of $side)" build tests/corpus/27990-a-string-grown-while-it-is-looked-up.ts -o "$o/grow/$side.bin") > "$o/grow/$side.log" 2>&1 || { [ "$side" = base ] && cp "$t" "$WT_BASE_DIR/tests/corpus/" && (cd "$c" && $BENCH_NODE "$(cli_of $side)" build tests/corpus/27990-a-string-grown-while-it-is-looked-up.ts -o "$o/grow/$side.bin") > "$o/grow/$side.log" 2>&1; } || { tail -5 "$o/grow/$side.log"; continue; }
      for r in 1 2 3; do /usr/bin/time -f "GROW $side rep=$r secs=%e maxrss_kb=%M" "$o/grow/$side.bin" > "$o/grow/$side.out" 2> "$o/grow/$side.time"; echo "$(tail -1 "$o/grow/$side.time") sum=$(md5sum < "$o/grow/$side.out" | cut -c1-12)" | tee -a "$ART/strcheck.txt"; done
    done
  fi
fi
# lab/cpucore: MARG=<a+b+c> (message counts) measures CPU per phase at each on this one runner, x REPS, then stops
if [ -n "${MARG:-}" ]; then
  $BENCH_NODE "$BENCH_DIR/harness/marg.mjs" "${MARG//+/,}" "$REPS" "$store" node "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  # BPATCH=1: beside the marginal, on the same runner: retain/release calls per message, the audit's live counts and a perf table per side, ASan on the candidate
  if [ -n "${BPATCH:-}" ]; then
    command -v valgrind > /dev/null || { sudo apt-get update -q && sudo apt-get install -y -q valgrind; } > "$ART/valgrind-install.log" 2>&1
    run() { (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$1 ZAPO_BENCH_SCENARIOS=send_group "${@:2}"); }
    say() { echo "BPATCH $*" | tee -a "$BENCH_WORK/result-summary.txt"; }
    for side in base cand; do
      d=$BENCH_WORK/out/bp-$side; mkdir -p "$d"
      build() { SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$d" plain "$1"; }
      SCRIPTC_BPATCH_LOG="$ART/bpatch-$side.txt" SCRIPTC_PROF_CFLAGS="-g -fno-inline" build -dbg || { say "$side dbg build failed"; continue; }
      for n in 100 200; do run $n valgrind --tool=callgrind --compress-strings=no --compress-pos=no --callgrind-out-file="$d/rc-$n.cg" "$d/messaging-$store-$BACKEND-dbg.bin" > /dev/null 2> "$d/rc-$n.err"; done
      say "$side $(python3 -I "$BENCH_DIR/harness/rcsites.py" "$d/rc-100.cg" "$d/rc-200.cg" 100 "$d/build" | head -1)"
      SCRIPTC_RC_AUDIT=1 build -audit || { say "$side audit build failed"; continue; }
      for n in 100 200; do run $n "$d/messaging-$store-$BACKEND-audit.bin" > /dev/null 2> "$d/audit-$n.err"; say "$side audit msgs=$n exit=$? $(grep -iE 'leak|audit|live' "$d/audit-$n.err" | tail -6 | tr '\n' ' ')"; done
      SCRIPTC_PROF_CFLAGS="-g" build -prof || { say "$side prof build failed"; continue; }
      for r in 1 2 3; do
        run 4000 sudo -E perf record -F 1999 -o "$d/perf-$r.data" "$d/messaging-$store-$BACKEND-prof.bin" > /dev/null 2> "$d/perf-$r.err"
        sudo perf report -i "$d/perf-$r.data" --no-children --sort sym -F overhead,period,sym --percent-limit 0.01 2>/dev/null > "$ART/perf-$side-$r.txt"
        say "$side perf rep=$r $(grep -m1 'Event count' "$ART/perf-$side-$r.txt")"
      done
    done
    d=$BENCH_WORK/out/bp-cand
    EXTRA_ARGS="--sanitize" SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$d" plain -san && { run 200 env ASAN_OPTIONS=detect_leaks=0 "$d/messaging-$store-$BACKEND-san.bin" > /dev/null 2> "$d/san.err"; say "cand asan exit=$? $(grep -m3 -E 'ERROR|AddressSanitizer|SUMMARY' "$d/san.err" | tr '\n' ' ')"; }
  fi
  exit 0
fi
# lab/cpucore: STEADY=<lo,hi> folds the stacks of the send phases at two session sizes (ours perf+dwarf, Node --cpu-prof) with CPU per thread,
# then the collector statistics at CYCSIZES, then stops
if [ -n "${STEADY:-}" ]; then
  o=$BENCH_WORK/out/cand
  SCRIPTC_PROF_CFLAGS="-include $BENCH_DIR/harness/cyc/scr_cyc_stat.h -I$BENCH_DIR/harness/cyc -DSCR_CYCSTAT_ON" SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -cyc || exit 3
  chmod +x "$o/messaging-$store-$BACKEND-cyc.bin"
  $BENCH_NODE "$BENCH_DIR/harness/steady.mjs" "${STEADY/+/,}" 3 "$store" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  CYC=${CYCSIZES:-2000+8000}
  $BENCH_NODE "$BENCH_DIR/harness/growth.mjs" "${CYC/+/,}" "$store" "cyc:$o/messaging-$store-$BACKEND-cyc.bin" | tee -a "$BENCH_WORK/result-summary.txt"
  # RCSITES=<lo+hi>: release calls by call site on send_group (two callgrind runs of a -g build), then the peak of live strings
  if [ -n "${RCSITES:-}" ]; then
    lo=${RCSITES%+*} hi=${RCSITES#*+}
    command -v valgrind > /dev/null || { sudo apt-get update -q && sudo apt-get install -y -q valgrind; } > "$o/valgrind-install.log" 2>&1
    EXTRA_ARGS="--keep-c" SCRIPTC_PROF_CFLAGS="-g ${RCFLAGS:-}" SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -dbg || exit 3
    chmod +x "$o/messaging-$store-$BACKEND-dbg.bin"
    for n in "$lo" "$hi"; do
      (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$n ZAPO_BENCH_SCENARIOS=send_group valgrind --tool=callgrind --compress-strings=no --compress-pos=no --callgrind-out-file="$o/rc-$n.cg" "$o/messaging-$store-$BACKEND-dbg.bin" > /dev/null 2> "$o/rc-$n.err")
      echo "RCSITES run msgs=$n exit=$? $(grep -m1 '^summary' "$o/rc-$n.cg")" | tee -a "$BENCH_WORK/result-summary.txt"
    done
    python3 -I "$BENCH_DIR/harness/rcsites.py" "$o/rc-$lo.cg" "$o/rc-$hi.cg" $((hi - lo)) "$o/build" | tee -a "$BENCH_WORK/result-summary.txt"
    python3 -I "$BENCH_DIR/harness/fncalls.py" "$o/rc-$lo.cg" "$o/rc-$hi.cg" $((hi - lo)) > "$ART/fncalls.txt"
    cp "$o"/build/*-dbg.bin.c "$ART/" 2>/dev/null || cp "$o"/build/*.c "$ART/" 2>/dev/null || true
    sed -i 's/^  scr_live_strings++;$/  if (++scr_live_strings >= scr_live_strings_peak + 200) { scr_live_strings_peak = scr_live_strings; fprintf(stderr, "LIVESTR peak=%ld\\n", scr_live_strings_peak); }/; s/^static long scr_live_strings = 0;$/static long scr_live_strings = 0, scr_live_strings_peak = 0;/' "$WT_DIR/packages/runtime/src/scr_string.c"
    grep -c scr_live_strings_peak "$WT_DIR/packages/runtime/src/scr_string.c"
    SCRIPTC_RC_AUDIT=1 SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -audit || exit 3
    for n in "$lo" "$hi"; do
      (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$n ZAPO_BENCH_SCENARIOS=send_group "$o/messaging-$store-$BACKEND-audit.bin" > /dev/null 2> "$o/live-$n.err"); echo "LIVESTR msgs=$n exit=$? $(grep 'LIVESTR' "$o/live-$n.err" | tail -1)" | tee -a "$BENCH_WORK/result-summary.txt"
    done
  fi
  exit 0
fi
# lab/cpucore: GROWTH=<lo,hi> (message counts, "," written as +) profiles per message what grows with the session, then stops
if [ -n "${GROWTH:-}" ]; then
  o=$BENCH_WORK/out/cand
  SCRIPTC_PROF_CFLAGS="-include $BENCH_DIR/harness/cyc/scr_cyc_stat.h -I$BENCH_DIR/harness/cyc -DSCR_CYCSTAT_ON" SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -cyc || exit 3
  chmod +x "$o/messaging-$store-$BACKEND-cyc.bin"
  $BENCH_NODE "$BENCH_DIR/harness/growth.mjs" "${GROWTH/+/,}" "$store" node "${arms[@]}" "cyc:$o/messaging-$store-$BACKEND-cyc.bin" | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
if [ -n "${COUNTS:-}${PERFPHASE:-}" ]; then
  : > "$BENCH_WORK/result-summary.txt"
  [ -n "${COUNTS:-}" ] && { $BENCH_NODE "$BENCH_DIR/harness/counts.mjs" "$COUNTS" "$store" node "${arms[@]}" | tee -a "$BENCH_WORK/result-summary.txt"; }
  [ -n "${PERFPHASE:-}" ] && { $BENCH_NODE "$BENCH_DIR/harness/perfphase.mjs" "$PERFPHASE" "$store" node "${arms[@]}" | tee -a "$BENCH_WORK/result-summary.txt"; }
  exit 0
fi
RAN=1
$BENCH_NODE "$BENCH_DIR/harness/run.mjs" "${flags[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
[ "${PIPESTATUS[0]}" = 0 ] || { echo "run.mjs failed"; FAILED=1; }
summary "$BENCH_WORK/result"
# the figures that otherwise live only in the artifact, echoed to the job log (REPORT_TOP = how many functions per arm, 0 = off)
report "$BENCH_WORK/result"
# lab counters (extra_env pointing @OUT@/x.txt at a file) reach the log too: every *.txt under artifacts/, capped, between LABECHO markers
labecho
