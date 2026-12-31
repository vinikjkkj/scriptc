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
arms=()
if [ -n "${LAB_EXTRACT:-}" ]; then BENCH_WORK=$BENCH_WORK WT_DIR=$WT_DIR BACKEND=$BACKEND exec bash "$BENCH_DIR/harness/extract.sh" "$program"; fi
# PACE=build|run (lab): the paced-message lab: one binary, quiet-time actions on or off, Node beside
AUDIT=${SCRIPTC_CALLREUSE_AUDIT:-}
if [ -n "$AUDIT" ] && [ "${PACE:-}" = run ] && [ "${LAB_KIND:-}" != proof ]; then echo "audit run: no timing arm"; exit 0; fi
audit_gate() { # <rc>: the audit ends red on a difference, a failed control or no stats line
  [ -n "$AUDIT" ] && [ "${PACE:-}" = run ] || return "$1"
  if ! awk -v want=1 '/^scriptc callreuse: / { delete v; for (i = 3; i <= NF; i++) { split($i, a, "="); v[a[1]] = a[2] } seen = 1 }
  END { ok = seen && v["checked"] > 0 && v["full"] == v["checked"] && v["differ"] == "0" && v["epochmoved"] == "0" && v["planted"] == v["caught"] + v["equal"] && v["capplant"] > 0 && v["capcaught"] == v["capplant"]; exit !ok }' /tmp/stats-pc; then echo "AUDIT RED: the stats line is absent or a control of it fails"; return 1; fi
  return "$1"
}
# LAB (turn copy): LAB_TC=1|audit|plant. base = the reuse and the byte copy, m = the same and one pointer a turn; LAB_TC stands in for LAB_BC below
if [ -n "${LAB_TC:-}" ]; then LAB_BC=$LAB_TC; fi
# LAB (byte copy): LAB_BC=1|audit|plant. base = the reuse alone, m = the reuse and the copy; audit and plant run the proof rep only
if [ -n "${LAB_BC:-}" ] && [ "${PACE:-}" = run ] && [ "$LAB_BC" != 1 ] && [ "${LAB_KIND:-}" != proof ]; then echo "audit run: no timing arm"; exit 0; fi
if [ -n "${PACE:-}" ] && [ "$program" = rest ]; then
  o=$BENCH_WORK/out/cand
  io=; [ "$PACE" = build ] || io=1
  [ -n "${LAB_BC:-}" ] && export SCRIPTC_CALLREUSE=1
  [ -n "${LAB_TC:-}" ] && export SCRIPTC_BYTECOPY=1 SCRIPTC_TURNCOPY=0
  SCC_CLI=$(cli_of $([ "$PACE" = build ] && echo base || echo cand)) INSTALL_ONLY=$io bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
  v=$($BENCH_NODE -p "require('$BENCH_WORK/rest/node_modules/zapo-js/package.json').version")
  echo "ZAPO VERSION built: $v (wanted 1.14.0)"; [ "$v" = 1.14.0 ] || exit 1
  if [ "$PACE" = build ]; then
    cp "$o/zapo-rest-mysql-$BACKEND.bin" "$o/arm-base.bin"; cp "$o/arm-base.bin" "$o/arm-base2.bin"
    SCRIPTC_CALLREUSE=1 SCRIPTC_BYTECOPY=$([ -n "${LAB_TC:-}" ] && echo 1 || echo "${LAB_BC:-}") SCRIPTC_TURNCOPY=${LAB_TC:-} SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-m SCC_CLI=$(cli_of cand) OUTTAG=-on bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" -on || exit 1
    cp "$o/zapo-rest-mysql-$BACKEND-on.bin" "$o/arm-m.bin"; rm "$o/zapo-rest-mysql-$BACKEND-on.bin" "$o"/build-$BACKEND-on.bin
    size "$o/arm-base.bin" "$o/arm-m.bin"; stat -c '%n %s' "$o"/arm-base.bin "$o"/arm-m.bin; exit 0
  fi
  bin=$o/zapo-rest-mysql-$BACKEND.bin; chmod +x "$bin" "$o"/arm-*.bin
  [ -n "${LAB_BC:-}" ] && export SCRIPTC_BYTECOPY_STATS=$BENCH_WORK/result/bc.txt
  ( cd "$TREE" && REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server $BENCH_NODE --import tsx "$BENCH_DIR/harness/rest-pace.mts" "$bin" "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result-summary.txt"; rc=${PIPESTATUS[0]}; [ -f /tmp/stats-pc ] && cat /tmp/stats-pc | tee -a "$BENCH_WORK/result-summary.txt"
  [ -f "$BENCH_WORK/result/bc.txt" ] && { echo "BCSTATS:"; tail -n 6 "$BENCH_WORK/result/bc.txt"; } | tee -a "$BENCH_WORK/result-summary.txt"
  if [ -n "${LAB_BC:-}" ] && { [ "$LAB_BC" = 1 ] && [ "${LAB_KIND:-}" != proof ] || [ "${LAB_KIND:-}" = proof ]; }; then
    . "$BENCH_DIR/harness/bcgate.sh"
    if [ -n "${LAB_TC:-}" ]; then tc_gate "$LAB_TC" "$BENCH_WORK/result/bc.txt" "$BENCH_WORK" || exit 1; else bc_gate "$LAB_BC" "$BENCH_WORK/result/bc.txt" "$BENCH_WORK" || exit 1; fi
  fi
  audit_gate $rc; exit $?
fi
if [ -n "${PACE:-}" ]; then
  o=$BENCH_WORK/out/cand; store=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging || exit 1
  $BENCH_NODE "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
  if [ "$PACE" = build ]; then
    [ -z "${LAB_TC:-}" ] || export SCRIPTC_CALLREUSE=1 SCRIPTC_BYTECOPY=1 SCRIPTC_TURNCOPY=0 SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-b
    SCC_CLI=$(cli_of base) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
    cp "$o/messaging-$store-$BACKEND.bin" "$o/arm-base.bin" 2>/dev/null || cp "$o/build/messaging-$store-$BACKEND.bin" "$o/arm-base.bin" || exit 1
    cp "$o/arm-base.bin" "$o/messaging-$store-$BACKEND.bin"; cp "$o/arm-base.bin" "$o/arm-base2.bin"
    [ -z "${LAB_TC:-}" ] || export SCRIPTC_TURNCOPY=$LAB_TC SCRIPTC_CACHE_DIR=$BENCH_WORK/cache-m
    SCRIPTC_CALLREUSE=1 SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o-on" plain || exit 1
    on=$(ls "$o-on"/messaging-$store-$BACKEND.bin "$o-on"/build/messaging-$store-$BACKEND.bin 2>/dev/null | head -1); cp "$on" "$o/arm-m.bin" || exit 1
    size "$o/arm-base.bin" "$o/arm-m.bin"; stat -c '%n %s' "$o"/arm-base.bin "$o"/arm-m.bin
    ls -l "$o"; exit 0
  fi
  bin=$o/messaging-$store-$BACKEND.bin; chmod +x "$bin" "$o"/arm-*.bin
  [ -z "${LAB_TC:-}" ] || [ "${LAB_KIND:-}" != proof ] || { mkdir -p "$BENCH_WORK/result"; export SCRIPTC_BYTECOPY_STATS=$BENCH_WORK/result/bc.txt; }
  $BENCH_NODE "$BENCH_DIR/harness/pace.mjs" "$program" "$bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"; rc=${PIPESTATUS[0]}; [ -f /tmp/stats-pc ] && cat /tmp/stats-pc | tee -a "$BENCH_WORK/result-summary.txt"
  if [ -n "${LAB_TC:-}" ] && [ "${LAB_KIND:-}" = proof ]; then
    { echo "BCSTATS:"; grep -a '^scriptc turncopy' "$BENCH_WORK/result/bc.txt" | tail -n 3; } | tee -a "$BENCH_WORK/result-summary.txt"
    . "$BENCH_DIR/harness/bcgate.sh"; tc_gate "$LAB_TC" "$BENCH_WORK/result/bc.txt" "$BENCH_WORK" || exit 1
  fi
  audit_gate $rc; exit $?
fi
# DRAIN=1 (lab): the idle drain off | on in one binary, Node beside
if [ -n "${DRAIN:-}" ]; then
  o=$BENCH_WORK/out/cand; store=${program#messaging-}
  if [ "$DRAIN" = asan ]; then
    bash "$BENCH_DIR/harness/asan.sh" "$program" 2>&1 | tee "$BENCH_WORK/result-summary.txt"; rc=${PIPESTATUS[0]}
    cp "$BENCH_WORK"/result/*.err "$BENCH_WORK/result-summary.txt" "$ART/" 2>/dev/null
    exit $rc
  fi
  if [ "$program" = rest ]; then
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
    $BENCH_NODE "$BENCH_DIR/harness/drain-rest.mjs" "$o/zapo-rest-mysql-$BACKEND.bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  else
    bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
    $BENCH_NODE "$BENCH_DIR/harness/ladder-afteridle.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
    $BENCH_NODE "$BENCH_DIR/harness/ladder-drain.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
    if [ "${DRAIN_STAGE:-}" != run ]; then SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1; fi
    [ "${DRAIN_STAGE:-}" = build ] && exit 0
    bin=$o/messaging-$store-$BACKEND.bin; chmod +x "$bin"
    $BENCH_NODE "$BENCH_DIR/harness/drain.mjs" "$program" "$bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"
  fi
  cp "$BENCH_WORK"/result/summary.md "$BENCH_WORK"/result/runs.json "$BENCH_WORK/result-summary.txt" "$ART/" 2>/dev/null
  cat "$BENCH_WORK/result/summary.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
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
    fi
  done
  [ ${#arms[@]} -gt 0 ] || { echo "no REST binary was built"; exit 1; }
  $BENCH_NODE "$BENCH_DIR/harness/rest-run.mjs" --out "$BENCH_WORK/result" --reps "$REPS" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  summary "$BENCH_WORK/result"; report "$BENCH_WORK/result"; exit 0
fi
store=${program#messaging-}
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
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
  fi
done
[ ${#arms[@]} -gt 0 ] || { echo "no binary was built"; exit 1; }
flags=(--store "$store" --out "$BENCH_WORK/result" --reps "$REPS" --smaps)
[ "${NODE_REF:-true}" = true ] && flags+=(--node)
[ "${IR:-0}" != 0 ] && flags+=(--ir "$IR")
[ "${MASSIF:-0}" != 0 ] && flags+=(--massif "$MASSIF")
[ "${PERF:-0}" = 1 ] && flags+=(--perf)
$BENCH_NODE "$BENCH_DIR/harness/run.mjs" "${flags[@]}" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
summary "$BENCH_WORK/result"
# the figures that otherwise live only in the artifact, echoed to the job log (REPORT_TOP = how many functions per arm, 0 = off)
report "$BENCH_WORK/result"
