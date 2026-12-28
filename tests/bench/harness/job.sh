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
# IRCENSUS=1 (lab): build the message program once with --emit-ir and count its union types; nothing is run
if [ -n "${IRCENSUS:-}" ] && [ "$program" != rest ]; then
  o=$BENCH_WORK/out/cand; store=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
  SCC_CLI=$(cli_of cand) EXTRA_ARGS=--emit-ir bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
  ir=$(ls "$o"/build/*.ir.json | head -1)
  python3 "$BENCH_DIR/harness/ircensus.py" "$ir" "$ART/union-census.json" || exit 1
  gzip -c "$ir" > "$ART/program.ir.json.gz"
  exit 0
fi
# PAGES=1 (lab, rest only): the resident pages of .rodata/.data/.bss by symbol, for the shipped binary and the profile-ordered one
if [ -n "${PAGES:-}" ] && [ "$program" = rest ]; then
  o=$BENCH_WORK/out/cand; L=$ART/layout; mkdir -p "$L"
  SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
  SCC_CLI=$(cli_of cand) EXTRA_ARGS="--layout-profile" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -prof || exit 1
  $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$L" --profile "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$L/profile.txt" || exit 1
  $BENCH_NODE "$(cli_of cand)" layout-order "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$L/profile.txt" -o "$L/order.txt" || exit 1
  SCC_CLI=$(cli_of cand) EXTRA_ARGS="--layout-order $L/order.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -ordered || exit 1
  $BENCH_NODE "$BENCH_DIR/harness/map.mjs" rest "$o/zapo-rest-mysql-$BACKEND.bin" "$o/zapo-rest-mysql-$BACKEND-ordered.bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  cp "$BENCH_WORK"/result/pages-*.json "$ART/" 2>/dev/null
  exit 0
fi
# COUNT=1 (lab): who reads the trees the static->dyn converters build (tdcount.c, count.mjs)
if [ -n "${COUNT:-}" ]; then
  o=$BENCH_WORK/out/cand
  mkdir -p "$BENCH_WORK/result"
  flags="${SCRIPTC_PROF_CFLAGS:-} -finstrument-functions -DSCR_POOL_BUDGET=0 -DSCR_DYN_FREE_MAX=0 -DSCR_JSON_KEY_POOL=0"
  cp "$BENCH_DIR/harness/tdcontrol.ts" "$BENCH_WORK/tdcontrol.ts"
  (cd "$BENCH_WORK" && SCRIPTC_PROF_CFLAGS="$flags" $BENCH_NODE "$(cli_of cand)" build tdcontrol.ts --backend "$BACKEND" -o "$BENCH_WORK/tdcontrol.bin") || echo "control build failed"
  if [ "$program" = rest ]; then
    SCC_CLI=$(cli_of cand) SCRIPTC_PROF_CFLAGS="$flags" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
    bin=$o/zapo-rest-mysql-$BACKEND.bin
  else
    store=${program#messaging-}
    bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
    SCC_CLI=$(cli_of cand) SCRIPTC_PROF_CFLAGS="$flags" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
    bin=$o/messaging-$store-$BACKEND.bin
  fi
  $BENCH_NODE "$BENCH_DIR/harness/count.mjs" "$program" "$bin" "$BENCH_WORK/result" "$BENCH_WORK/tdcontrol.bin" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  cp "$BENCH_WORK"/result/*.rep "$ART/" 2>/dev/null
  exit 0
fi
# LIVE=1 (lab): live bytes per session and per message in flight (live.mjs); messaging-memory only
if [ -n "${LIVE:-}" ]; then
  [ "$program" = messaging-memory ] || { echo "LIVE runs on messaging-memory only"; exit 1; }
  o=$BENCH_WORK/out/cand
  mkdir -p "$BENCH_WORK/result"
  bash "$BENCH_DIR/harness/mkbench.sh" memory messaging
  $BENCH_NODE "$BENCH_DIR/harness/ladder-inflight.mjs" "$TREE/packages/fake-server/bench-messaging-memory" || exit 1
  SCC_CLI=$(cli_of cand) SCRIPTC_PROF_CFLAGS="${SCRIPTC_PROF_CFLAGS:-} -DSCR_POOL_BUDGET=0" OUTSUFFIX="" bash "$BENCH_DIR/harness/build.sh" memory "$BACKEND" "$o" plain -hs || exit 1
  chmod +x "$o/messaging-memory-$BACKEND-hs.bin"
  $BENCH_NODE "$BENCH_DIR/harness/live.mjs" "$o/messaging-memory-$BACKEND-hs.bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# WAKE=1 (lab): idle windows of a connected session, the quiet drop against none (wake.mjs)
if [ -n "${WAKE:-}" ]; then
  o=$BENCH_WORK/out/cand
  mkdir -p "$BENCH_WORK/result"
  if [ "$program" = rest ]; then
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
    bin=$o/zapo-rest-mysql-$BACKEND.bin
  else
    store=${program#messaging-}
    bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
    $BENCH_NODE "$BENCH_DIR/harness/ladder-wake.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
    bin=$o/messaging-$store-$BACKEND.bin
  fi
  chmod +x "$bin"
  $BENCH_NODE "$BENCH_DIR/harness/wake.mjs" "$program" "$bin" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# SPARSE=1 (lab): one message every 500 ms after the scenarios (sparse.mjs)
if [ -n "${SPARSE:-}" ]; then
  o=$BENCH_WORK/out/cand
  store=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
  $BENCH_NODE "$BENCH_DIR/harness/ladder-sparse.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
  SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
  chmod +x "$o/messaging-$store-$BACKEND.bin"
  $BENCH_NODE "$BENCH_DIR/harness/sparse.mjs" "$program" "$o/messaging-$store-$BACKEND.bin" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# MAP=1 (lab): the peak map instead of the timed runs: the shipped binary plus an owners build (no typed pools, frame pointers; clang only, same -o path so the
# lowering is reused), then map.mjs
if [ -n "${MAP:-}" ]; then
  o=$BENCH_WORK/out/cand
  hsflags="${SCRIPTC_PROF_CFLAGS:-} -fno-omit-frame-pointer -DSCR_POOL_BUDGET=0"
  if [ "$program" = rest ]; then
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
    SCC_CLI=$(cli_of cand) SCRIPTC_PROF_CFLAGS="$hsflags" OUTTAG="" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -hs || exit 1
    plain=$o/zapo-rest-mysql-$BACKEND.bin; owners=$o/zapo-rest-mysql-$BACKEND-hs.bin
  else
    store=${program#messaging-}
    bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
    [ -n "${IDLEHEAP:-}" ] && { $BENCH_NODE "$BENCH_DIR/harness/ladder-inflight.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1; }
    if [ -n "${FTIME:-}" ]; then
      mkdir -p "$BENCH_WORK/ftime"
      SCC_CLI=$(cli_of cand) SCRIPTC_PROF_CFLAGS="${SCRIPTC_PROF_CFLAGS:-} -ftime-trace=$BENCH_WORK/ftime/ -ftime-trace-granularity=50" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
      python3 "$BENCH_DIR/harness/ftime.py" "$BENCH_WORK/ftime" | tee "$ART/ftime.txt"
    else
      SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
    fi
    SCC_CLI=$(cli_of cand) SCRIPTC_PROF_CFLAGS="$hsflags" OUTSUFFIX="" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -hs || exit 1
    plain=$o/messaging-$store-$BACKEND.bin; owners=$o/messaging-$store-$BACKEND-hs.bin
  fi
  chmod +x "$plain" "$owners"
  $BENCH_NODE "$BENCH_DIR/harness/$([ -n "${IDLEHEAP:-}" ] && echo idleheap.mjs || echo map.mjs)" "$program" "$plain" "$owners" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  cp "$BENCH_WORK"/result/hs-*.txt "$BENCH_WORK/result/ramap.json" "$BENCH_WORK/result/idle-heap.txt" "$BENCH_WORK/result/ramap.json.funcs.tsv" "$ART/" 2>/dev/null
  exit 0
fi
if [ "$program" = rest ]; then
  for side in "${sides[@]}"; do
    o=$BENCH_WORK/out/$side
    SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || echo "REST build of $side failed"
    [ -f "$o/zapo-rest-mysql-$BACKEND.bin" ] && arms+=("$side:$o/zapo-rest-mysql-$BACKEND.bin")
    if [ "$LAYOUT" = order ] && [ -f "$o/zapo-rest-mysql-$BACKEND.bin" ]; then
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-profile" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -prof || { echo "instrumented build of $side failed"; continue; }
      mkdir -p "$ART/layout/$side"
      $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$ART/layout/$side" --profile "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" || { echo "profile run of $side failed"; continue; }
      $BENCH_NODE "$(cli_of $side)" layout-order "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" -o "$ART/layout/$side/order.txt" || continue
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -ordered || { echo "ordered build of $side failed"; continue; }
      arms+=("$side-ordered:$o/zapo-rest-mysql-$BACKEND-ordered.bin")
      if [ -n "${RTORDER:-}" ]; then # the same profile, cut to the names a compiler release could ship (no emitted sc_* function)
        grep -v '^sc_' "$ART/layout/$side/order.txt" > "$ART/layout/$side/order-rt.txt"; echo "order: $(wc -l < "$ART/layout/$side/order.txt") lines, runtime-only $(wc -l < "$ART/layout/$side/order-rt.txt")"
        SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order-rt.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -rtorder && arms+=("$side-rtorder:$o/zapo-rest-mysql-$BACKEND-rtorder.bin")
      fi
    fi
  done
  [ ${#arms[@]} -gt 0 ] || { echo "no REST binary was built"; exit 1; }
  # RESTREACH: the compiler's own diagnostics of each REST build (warnings, SC codes, fences, refusals) go to the log through LABECHO
  for side in "${sides[@]}"; do
    _bl=$BENCH_WORK/out/$side/zapo-rest-mysql-$BACKEND.build.log
    [ -f "$_bl" ] && bash "$BENCH_DIR/harness/diag.sh" "$_bl" > "$ART/diag-$side.txt"
  done
  _rf=(--smaps); [ "${IR:-0}" != 0 ] && { _rf+=(--ir); export RR_SLOW=${RR_SLOW:-60}; }
  $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$BENCH_WORK/result" --reps "$REPS" "${_rf[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  [ "${IR:-0}" != 0 ] && $BENCH_NODE "$BENCH_DIR/harness/reach.mjs" "$BENCH_WORK/result" "$ART" || true
  summary "$BENCH_WORK/result"; report "$BENCH_WORK/result"; labecho; exit 0
fi
store=${program#messaging-}
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
# REF=1 (lab): bounded sends in flight and idle windows, read by refmem.py instead of the timed runs
[ -n "${REF:-}" ] && { $BENCH_NODE "$BENCH_DIR/harness/ladder-inflight.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1; }
for side in "${sides[@]}"; do
  o=$BENCH_WORK/out/$side
  for v in $VARIANTS; do
    SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" "$v" || echo "build of $side/$v failed"
    suffix=""; [ "$v" = census ] && suffix="-census"
    f=$o/messaging-$store-$BACKEND$suffix.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side$suffix:$f"); }
  done
  plain=$o/messaging-$store-$BACKEND.bin
  if [ "$LAYOUT" = order ] && [ -f "$plain" ]; then
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-profile" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -prof || { echo "instrumented build of $side failed"; continue; }
    mkdir -p "$ART/layout/$side"
    $BENCH_NODE "$BENCH_DIR/harness/profile-run.mjs" "$store" "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" "$ART/layout/$side" || { echo "profile run of $side failed"; continue; }
    $BENCH_NODE "$(cli_of $side)" layout-order "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile.txt" -o "$ART/layout/$side/order.txt" || continue
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -ordered || { echo "ordered build of $side failed"; continue; }
    f=$o/messaging-$store-$BACKEND-ordered.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-ordered:$f"); }
    if [ -n "${RTORDER:-}" ]; then
      grep -v '^sc_' "$ART/layout/$side/order.txt" > "$ART/layout/$side/order-rt.txt"; echo "order: $(wc -l < "$ART/layout/$side/order.txt") lines, runtime-only $(wc -l < "$ART/layout/$side/order-rt.txt")"
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order-rt.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -rtorder || continue
      f=$o/messaging-$store-$BACKEND-rtorder.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-rtorder:$f"); }
    fi
  fi
done
[ ${#arms[@]} -gt 0 ] || { echo "no binary was built"; exit 1; }
if [ -n "${REF:-}" ]; then
  python3 "$BENCH_DIR/harness/refmem.py" "$store" "$BENCH_WORK/result" "${arms[@]}" | tee "$ART/refmem.txt"
  labecho; exit 0
fi
flags=(--store "$store" --out "$BENCH_WORK/result" --reps "$REPS" --smaps)
[ "${NODE_REF:-true}" = true ] && flags+=(--node)
[ "${IR:-0}" != 0 ] && flags+=(--ir "$IR")
[ "${MASSIF:-0}" != 0 ] && flags+=(--massif "$MASSIF")
[ "${PERF:-0}" = 1 ] && flags+=(--perf)
[ "${THREADS:-0}" = 1 ] && export PMON_THREADS=1   # pmon samples every thread of the lane and of its child (report.mjs prints them)
$BENCH_NODE "$BENCH_DIR/harness/run.mjs" "${flags[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
summary "$BENCH_WORK/result"
# the figures that otherwise live only in the artifact, echoed to the job log (REPORT_TOP = how many functions per arm, 0 = off)
report "$BENCH_WORK/result"
# lab counters (extra_env pointing @OUT@/x.txt at a file) reach the log too: every *.txt under artifacts/, capped, between LABECHO markers
labecho
