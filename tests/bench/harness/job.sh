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
# lab/dynmysql: ROWARMS=<reps>: the mysql row loop around the sunk typeCast, three arms beside the built candidate, us/row of send_group and the table
# contents against Node's. a: hand-edited kept C (patch-rowarms.py a: next closure and i box not made); b: a + the six unread members not read
# (bound only, not exact); c: the source arm (arms_patch.py a) on the parser copies, rebuilt. Then stops.
if [ -n "${ROWARMS:-}" ]; then
  d=$BENCH_WORK/rowarms; mkdir -p "$d"; o=$BENCH_WORK/out/cand
  mapfile -t targets < <(find -L "$ZB_APP" "$TREE" -path '*mysql2/lib/parsers/static_binary_parser.js' -exec realpath {} + | sort -u)
  mapfile -t prov < <(find "${SCRIPTC_PROVENANCE_CACHE:-$HOME/.cache/scriptc/provenance}" -path '*lib/parsers/static_binary_parser.js' | sort -u)
  [ ${#prov[@]} -gt 0 ] || { echo "ROWARMS: no provenance copy of static_binary_parser.js"; exit 1; }
  for t in "${prov[@]}"; do cmp -s "$t" "${targets[0]}" || { echo "ROWARMS: provenance parser differs from node_modules: $t"; exit 1; }; done
  targets+=("${prov[@]}")
  cp "${targets[0]}" "$d/pristine.js"
  cp "$o/messaging-$store-$BACKEND.bin" "$d/base.bin"; cp "$d/pristine.js" "$d/base.js"
  for a in a b; do
    cp -r "$o/build" "$d/k-$a"
    python3 -I "$BENCH_DIR/harness/patch-rowarms.py" "$a" "$d/k-$a" || { echo "ROWARMS: patch $a failed"; exit 1; }
    k=$(ls "$d/k-$a"/*.keep.json | head -1)
    (cd "$ZB_APP" && $BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$(cli_of cand)" build "$k" --from-kept -o "$d/$a.bin") > "$d/$a.build.log" 2>&1 || { tail -40 "$d/$a.build.log"; echo "ROWARMS: rebuild $a failed"; exit 1; }
    cp "$d/pristine.js" "$d/$a.js"
  done
  python3 -I "$BENCH_DIR/harness/arms_patch.py" a "$d/pristine.js" "$d/c.js" || { echo "ROWARMS: source arm failed"; exit 1; }
  for t in "${targets[@]}"; do cp "$d/c.js" "$t"; done
  SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$d/out-c" plain && cp "$d/out-c/messaging-$store-$BACKEND.bin" "$d/c.bin" || { echo "ROWARMS: arm c did not build"; tail -20 "$d/out-c"/*.build.log; exit 1; }
  echo "ROWARMC c labType lines=$(find "$d/out-c/build" -name '*.c' -exec cat {} + | grep -c labType)"
  tar czf "$ART/rowc-c.tar.gz" -C "$d/out-c/build" --exclude="*.bin" . && tar czf "$ART/rowc-base.tar.gz" -C "$o/build" --exclude="*.bin" . # rowc-src: the source arm against ours, to name the remainder
  for t in "${targets[@]}"; do cp "$d/pristine.js" "$t"; done
  sha256sum "$d"/*.bin | tee "$BENCH_WORK/result-summary.txt"
  chmod +x "$d"/*.bin
  # reach of the hand paths: one short run per patched binary prints its counters
  for a in a b; do $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" && (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_SCENARIOS=send_group ZAPO_BENCH_MESSAGES=50 "$d/$a.bin" 2>&1 >/dev/null | grep labrowarm | sed "s/^/ROWREACH $a /") | tee -a "$BENCH_WORK/result-summary.txt"; done
  $BENCH_NODE "$BENCH_DIR/harness/contents.mjs" 3 "$store" node "base:$d/base.bin" "a:$d/a.bin" "b:$d/b.bin" "c:$d/c.bin" | tee -a "$BENCH_WORK/result-summary.txt"
  rc=${PIPESTATUS[0]}
  ART="$ART" $BENCH_NODE "$BENCH_DIR/harness/arms.mjs" "$ROWARMS" "$store" "$d" "${targets[@]}" | tee -a "$BENCH_WORK/result-summary.txt"
  rc2=${PIPESTATUS[0]}
  for t in "${targets[@]}"; do cp "$d/pristine.js" "$t"; done
  [ "$rc" = 0 ] && exit "$rc2"
  exit "$rc"
fi
# lab/dynmysql: ROWP=<reps>: the bound for typed Packet (a = P) and ColumnDefinition (b = P+C) fields by hand-edited kept C (patch-rowp.py): reach and
# the check against the original methods (LABCHECK, with a planted wrong offset as the control), table contents against Node's, us/row and instructions
# of send_group, and a profile of each arm. Then stops.
if [ -n "${ROWP:-}" ]; then
  d=$BENCH_WORK/rowp; mkdir -p "$d"; o=$BENCH_WORK/out/cand; : > "$BENCH_WORK/result-summary.txt"
  mapfile -t targets < <(find -L "$ZB_APP" "$TREE" -path '*mysql2/lib/parsers/static_binary_parser.js' -exec realpath {} + | sort -u)
  cp "${targets[0]}" "$d/pristine.js"
  cp "$o/messaging-$store-$BACKEND.bin" "$d/base.bin"; cp "$d/pristine.js" "$d/base.js"
  read -r -a rowp <<< "${ROWP_ARMS:-a b}"; rowpbins=()
  for a in "${rowp[@]}"; do
    cp -r "$o/build" "$d/k-$a"
    python3 -I "$BENCH_DIR/harness/patch-rowp.py" "$a" "$d/k-$a" | tee -a "$BENCH_WORK/result-summary.txt"
    [ "${PIPESTATUS[0]}" = 0 ] || { echo "ROWP: patch $a failed"; exit 1; }
    k=$(ls "$d/k-$a"/*.keep.json | head -1)
    (cd "$ZB_APP" && $BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$(cli_of cand)" build "$k" --from-kept -o "$d/$a.bin") > "$d/$a.build.log" 2>&1 || { tail -40 "$d/$a.build.log"; echo "ROWP: rebuild $a failed"; exit 1; }
    cp "$d/pristine.js" "$d/$a.js"; rowpbins+=("$a:$d/$a.bin")
  done
  sha256sum "$d"/*.bin | tee -a "$BENCH_WORK/result-summary.txt"
  chmod +x "$d"/*.bin
  for a in "${rowp[@]}"; do for mode in reach check plant; do
    envs=(); [ $mode = check ] && envs=(LABCHECK=1); [ $mode = plant ] && envs=(LABCHECK=1 LABPLANT=1)
    $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" && (cd "$TREE" && env "${envs[@]}" ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_SCENARIOS=send_group ZAPO_BENCH_MESSAGES=50 "$d/$a.bin" 2>&1 >/dev/null | grep labrowp | sed "s/^/ROWREACH $a $mode /") | tee -a "$BENCH_WORK/result-summary.txt"
  done; done
  $BENCH_NODE "$BENCH_DIR/harness/contents.mjs" 3 "$store" node "base:$d/base.bin" "${rowpbins[@]}" | tee -a "$BENCH_WORK/result-summary.txt"
  rc=${PIPESTATUS[0]}
  ART="$ART" $BENCH_NODE "$BENCH_DIR/harness/arms.mjs" "$ROWP" "$store" "$d" "${targets[@]}" | tee -a "$BENCH_WORK/result-summary.txt"
  rc2=${PIPESTATUS[0]}
  $BENCH_NODE "$BENCH_DIR/harness/perfphase.mjs" send_group "$store" node "base:$d/base.bin" "${rowpbins[@]}" | tee -a "$BENCH_WORK/result-summary.txt"
  [ "$rc" = 0 ] && exit "$rc2"
  exit "$rc"
fi
# lab/dynmysql: LABDUMP=1 uploads the emitted C of each side and stops. LABPATCH=<script under harness/> rewrites a copy of the candidate's
# kept C by hand, rebuilds only the native stage (--from-kept) and A/Bs it as cand:patched against base:unpatched (same build).
if [ -n "${CMPC:-}" ]; then cmpc build; exit 0; fi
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
# lab/dynmysql: CODEC=1 builds the codec-front hand patches a and b (harness/patch-codec.py) from the candidate's kept C and runtime, checks every
# encoded message of b against the unpatched writer (with a planted control), counts Ir, and leaves base, a, b for the MARG block below.
if [ -n "${CODEC:-}" ]; then
  o=$BENCH_WORK/out/cand; base=$o/messaging-$store-$BACKEND.bin; rt=$WT_DIR/packages/runtime/src
  cp "$base" "$o/base.bin"
  for a in a b; do
    rm -rf "$o/k-$a"; cp -r "$o/build" "$o/k-$a"
    python3 -I "$BENCH_DIR/harness/patch-codec.py" "$a" "$o/k-$a" "$rt" || { echo "CODEC: patch $a failed"; exit 1; }
    k=$(ls "$o/k-$a"/*.keep.json | head -1)
    (cd "$ZB_APP" && $BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$(cli_of cand)" build "$k" --from-kept -o "$o/$a.bin") > "$o/$a.build.log" 2>&1 || { grep -m20 'error' "$o/$a.build.log"; tail -20 "$o/$a.build.log"; echo "CODEC: rebuild $a failed"; exit 1; }
    chmod +x "$o/$a.bin"
  done
  chkrun() { (cd "$TREE" && env ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$1 "${@:2}" 2>&1 >/dev/null | grep LABCODEC || echo "LABCODEC none (exit ${PIPESTATUS[0]})"); }
  { echo "CODECCHECK a $(chkrun 500 "$o/a.bin")"; echo "CODECCHECK b $(chkrun 500 "$o/b.bin")"
    echo "CODECCHECK b-compare $(chkrun 500 LAB_CHECK=1 "$o/b.bin")"; echo "CODECCHECK b-planted $(chkrun 100 LAB_CHECK=1 LAB_PLANT=1 "$o/b.bin")"; } 2>&1 | tee "$ART/codec-check.txt"
  $BENCH_NODE "$BENCH_DIR/harness/run.mjs" --store "$store" --out "$BENCH_WORK/result-ir" --reps 1 --ir 200 "base:$o/base.bin" "a:$o/a.bin" "b:$o/b.bin" 2>&1 | tee "$ART/codec-ir.txt" || echo "CODEC: ir run failed"
  cp "$BENCH_WORK"/result-ir/*.callgrind.out "$ART"/ 2>/dev/null
  arms=("base:$o/base.bin" "a:$o/a.bin" "b:$o/b.bin")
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
# lab/cpucore: MARG=<a+b+c> (message counts) measures CPU per phase at each on this one runner, x REPS, then stops
if [ -n "${MARG:-}" ]; then
  $BENCH_NODE "$BENCH_DIR/harness/marg.mjs" "${MARG//+/,}" "$REPS" "$store" node "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# lab/cpucore: STEADY=<lo,hi> folds the stacks of the send phases at two session sizes (ours perf+dwarf, Node --cpu-prof) with CPU per thread,
# then the collector statistics at CYCSIZES, then stops
if [ -n "${STEADY:-}" ]; then
  o=$BENCH_WORK/out/cand
  SCRIPTC_PROF_CFLAGS="-include $BENCH_DIR/harness/cyc/scr_cyc_stat.h -I$BENCH_DIR/harness/cyc -DSCR_CYCSTAT_ON" SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -cyc || exit 3
  chmod +x "$o/messaging-$store-$BACKEND-cyc.bin"
  $BENCH_NODE "$BENCH_DIR/harness/steady.mjs" "${STEADY/+/,}" "${STEADY_REPS:-3}" "$store" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  # lab/dynmysql: MEMTOO=1 runs the memory program on the same runner, so that store minus memory does not compare machines
  if [ -n "${MEMTOO:-}" ]; then
    cp "$BENCH_WORK/result/steady.json.gz" "$ART/steady-$store.json.gz"
    bash "$BENCH_DIR/harness/mkbench.sh" memory messaging
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" memory "$BACKEND" "$o" plain || exit 3
    chmod +x "$o/messaging-memory-$BACKEND.bin"
    $BENCH_NODE "$BENCH_DIR/harness/steady.mjs" "${STEADY/+/,}" 3 memory "cand:$o/messaging-memory-$BACKEND.bin" | tee -a "$BENCH_WORK/result-summary.txt"
    cp "$BENCH_WORK/result/steady.json.gz" "$ART/steady-memory.json.gz"
    exit 0
  fi
  CYC=${CYCSIZES:-2000+8000}
  $BENCH_NODE "$BENCH_DIR/harness/growth.mjs" "${CYC/+/,}" "$store" "cyc:$o/messaging-$store-$BACKEND-cyc.bin" | tee -a "$BENCH_WORK/result-summary.txt"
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
