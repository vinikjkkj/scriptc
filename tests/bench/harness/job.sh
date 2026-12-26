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
order_counts() { # how many program functions (sc_*) and runtime ones each order file of a side lists
  for _f in "$1"/order*.txt; do [ -f "$_f" ] && echo "ORDERCOUNT ${_f#$ART/layout/}: sc_ $(grep -c '^sc_' "$_f") scr_ $(grep -c '^scr_' "$_f") all $(grep -vc '^#' "$_f")" | tee -a "$ART/ordercounts.txt"; done
}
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
  # lab/xferorder: peak RSS, CPU and page faults of every rep
  $BENCH_NODE -e 'const fs=require("fs"),p=require("path");const walk=(d)=>fs.readdirSync(d,{withFileTypes:true}).flatMap((e)=>e.isDirectory()?walk(p.join(d,e.name)):[p.join(d,e.name)]);for(const f of walk(process.argv[1]).filter((f)=>f.endsWith("pmon.json")).sort()){const j=JSON.parse(fs.readFileSync(f,"utf8"));console.log("FAULTS",p.relative(process.argv[1],f),"rss_kb",j.rss_peak_kb,"cpu_ms",Math.round(j.cpu_ru_ms),"minflt",j.minflt,"majflt",j.majflt)}' "$BENCH_WORK/result" || true
  { echo '```'; printf '%s\n' "$lines"; echo '```'; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  [ "$st" != 0 ] && exit "$st"
  exit "$FAILED"
}
trap finish EXIT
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
      # lab/cpucore: PGO_WINDOWS=1 adds an arm ordered from the SAME profile with the signal's epochs ignored (window-count tiers)
      if [ "${PGO_WINDOWS:-0}" = 1 ]; then
        sed '1s/ epochs=[0-9]*/ epochs=1/' "$ART/layout/$side/profile.txt" > "$ART/layout/$side/profile-win.txt"
        $BENCH_NODE "$(cli_of $side)" layout-order "$o/zapo-rest-mysql-$BACKEND-prof.bin" "$ART/layout/$side/profile-win.txt" -o "$ART/layout/$side/order-win.txt" &&
          SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order-win.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -windows &&
          arms+=("$side-windows:$o/zapo-rest-mysql-$BACKEND-windows.bin")
      fi
      # lab/cpucore: PGO_CLI=1 adds the arm a user gets from the one command (--pgo-run, no signal), beside the harness's --layout-profile arms
      if [ "${PGO_CLI:-0}" = 1 ]; then
        printf '#!/bin/sh\nRR_NOSIG=1 exec %q %q --out %q --profile "$SCR_PGO_BIN" "$SCR_LAYOUT_PROFILE_OUT"\n' "$BENCH_NODE" "$BENCH_DIR/harness/rest-run.mjs" "$ART/layout/$side/cli" > "$ART/layout/$side/pgo-cmd.sh"; chmod +x "$ART/layout/$side/pgo-cmd.sh"
        SCC_CLI=$(cli_of $side) EXTRA_ARGS="--pgo-run $ART/layout/$side/pgo-cmd.sh --pgo-timeout 900 --layout-order-out $ART/layout/$side/order-cli.txt" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -cli &&
          arms+=("$side-cli:$o/zapo-rest-mysql-$BACKEND-cli.bin")
        order_counts "$ART/layout/$side"
      fi
    fi
  done
  # lab/xferorder: one arm per order transferred from OTHER programs' recordings (harness/transfer/<program>.<label>.txt)
  for side in "${sides[@]}"; do
    o=$BENCH_WORK/out/$side
    for t in "$BENCH_DIR/harness/transfer/$program".*.txt; do
      [ -f "$t" ] || continue
      label=${t##*/$program.}; label=${label%.txt}
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $t" bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -$label
      rc=$?; note_build "$side-$label" $rc "$o/zapo-rest-mysql-$BACKEND-$label.build.log"
      f=$o/zapo-rest-mysql-$BACKEND-$label.bin; [ $rc = 0 ] && [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-$label:$f"); }
    done
  done
  [ ${#arms[@]} -gt 0 ] || { echo "no REST binary was built"; exit 1; }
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
    if [ "${PGO_WINDOWS:-0}" = 1 ]; then
      sed '1s/ epochs=[0-9]*/ epochs=1/' "$ART/layout/$side/profile.txt" > "$ART/layout/$side/profile-win.txt"
      $BENCH_NODE "$(cli_of $side)" layout-order "$o/messaging-$store-$BACKEND-prof.bin" "$ART/layout/$side/profile-win.txt" -o "$ART/layout/$side/order-win.txt" &&
        SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $ART/layout/$side/order-win.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -windows
      f=$o/messaging-$store-$BACKEND-windows.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-windows:$f"); }
    fi
    if [ "${PGO_CLI:-0}" = 1 ]; then
      printf '#!/bin/sh\ncd %q && %q %q %q && ZAPO_BENCH_STORE=%q ZAPO_BENCH_JSON=1 exec "$SCR_PGO_BIN"\n' "$TREE" "$BENCH_NODE" "$BENCH_DIR/harness/resetdb.mjs" "$store" "$store" > "$ART/layout/$side/pgo-cmd.sh"; chmod +x "$ART/layout/$side/pgo-cmd.sh"
      SCC_CLI=$(cli_of $side) EXTRA_ARGS="--pgo-run $ART/layout/$side/pgo-cmd.sh --pgo-timeout 900 --layout-order-out $ART/layout/$side/order-cli.txt" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -cli
      f=$o/messaging-$store-$BACKEND-cli.bin; [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-cli:$f"); }
      order_counts "$ART/layout/$side"
    fi
  fi
  for t in "$BENCH_DIR/harness/transfer/$program".*.txt; do
    [ -f "$t" ] || continue
    label=${t##*/$program.}; label=${label%.txt}
    SCC_CLI=$(cli_of $side) EXTRA_ARGS="--layout-order $t" bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -$label
    rc=$?; note_build "$side-$label" $rc "$o/messaging-$store-$BACKEND-$label.build.log"
    f=$o/messaging-$store-$BACKEND-$label.bin; [ $rc = 0 ] && [ -f "$f" ] && { chmod +x "$f"; arms+=("$side-$label:$f"); }
  done
done
[ ${#arms[@]} -gt 0 ] || { echo "no binary was built"; exit 1; }
flags=(--store "$store" --out "$BENCH_WORK/result" --reps "$REPS" --smaps)
[ "${NODE_REF:-true}" = true ] && flags+=(--node)
[ "${IR:-0}" != 0 ] && flags+=(--ir "$IR")
[ "${MASSIF:-0}" != 0 ] && flags+=(--massif "$MASSIF")
[ "${PERF:-0}" = 1 ] && flags+=(--perf)
[ "${THREADS:-0}" = 1 ] && export PMON_THREADS=1   # pmon samples every thread of the lane and of its child (report.mjs prints them)
RAN=1
$BENCH_NODE "$BENCH_DIR/harness/run.mjs" "${flags[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
[ "${PIPESTATUS[0]}" = 0 ] || { echo "run.mjs failed"; FAILED=1; }
summary "$BENCH_WORK/result"
# the figures that otherwise live only in the artifact, echoed to the job log (REPORT_TOP = how many functions per arm, 0 = off)
report "$BENCH_WORK/result"
# lab counters (extra_env pointing @OUT@/x.txt at a file) reach the log too: every *.txt under artifacts/, capped, between LABECHO markers
labecho
