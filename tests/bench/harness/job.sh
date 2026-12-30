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
# lab_arms <keepfile> <outdir> <plain binary> <cwd>: the plain binary relinked from the kept LLVM IR, then one binary per patched arm, each from a fresh copy of it
lab_arms() {
  local k=$1 o=$2 plain=$3 cwd=${4:-$PWD} dir ll a
  dir=$(dirname "$k"); ll=$dir/$(basename "$k" .keep.json).ll
  [ -f "$ll" ] || { echo "no kept LLVM IR: $ll"; return 1; }
  mkdir -p /tmp/lab-keep; cp "$k" "$ll" /tmp/lab-keep/
  ( cd "$cwd" && $BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$(cli_of cand)" build "$k" --from-kept -o "$plain" ) || return 1
  for a in ${LAB_ARMLIST:-m b v vv pb pv}; do
    cp /tmp/lab-keep/* "$dir"/; rm -f "$dir/lab.c"
    python3 -I "$BENCH_DIR/harness/labll.py" "$dir" $a || return 1
    ( cd "$cwd" && $BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$(cli_of cand)" build "$k" --from-kept -o "$o/arm-$a.bin" ) || return 1
    echo "arm $a built: $(sha256sum "$o/arm-$a.bin" | cut -c1-16)"
  done
  cp /tmp/lab-keep/* "$dir"/; rm -f "$dir/lab.c"
}
arms=()
# PACE=build|run (lab): the paced-message lab: one binary, quiet-time actions on or off, Node beside
if [ -n "${PACE:-}" ] && [ "$program" = rest ]; then
  o=$BENCH_WORK/out/cand
  io=; [ "$PACE" = build ] || io=1
  SCC_CLI=$(cli_of cand) INSTALL_ONLY=$io bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
  v=$($BENCH_NODE -p "require('$BENCH_WORK/rest/node_modules/zapo-js/package.json').version")
  echo "ZAPO VERSION built: $v (wanted 1.14.0)"; [ "$v" = 1.14.0 ] || exit 1
  if [ "$PACE" = build ]; then
    k=$(ls "$o"/*.keep.json) || exit 1; echo "keep: $k"
    lab_arms "$k" "$o" "$o/zapo-rest-mysql-$BACKEND.bin" "" || exit 1
    ls -l "$o"; exit 0
  fi
  bin=$o/zapo-rest-mysql-$BACKEND.bin; for f in "$o"/*.bin; do cp "$f" "$f.cp" && mv "$f.cp" "$f"; done; chmod +x "$bin" "$o"/arm-*.bin
  ( cd "$TREE" && REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server $BENCH_NODE --import tsx "$BENCH_DIR/harness/rest-pace.mts" "$bin" "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result-summary.txt"; rc=${PIPESTATUS[0]}
python3 -I - "$BENCH_WORK/result" <<'PY'
import glob, struct, sys
for f in glob.glob(sys.argv[1] + "/cnt-*.c"):
    v = struct.unpack("<64Q", open(f, "rb").read()[:512])
    for L, name in ((0, "types"), (1, "values")):
        s = v[L * 32:L * 32 + 32]
        pct = lambda x: "%.1f%%" % (100.0 * x / s[1]) if s[1] else "-"
        print("COUNT %s statements=%d turns=%d turns/statement=%.1f notarray=%d" % (name, s[0], s[1], s[1] / max(s[0], 1), s[29]))
        print("COUNT %s equal-any-P=%d (%s) by P1..8: %s" % (name, s[2], pct(s[2]), " ".join(pct(x) for x in s[3:11])))
        print("COUNT %s runs=%d mean=%.1f by length 1,2,3-4,5-8,9-16,17-64,65-256,257+: runs %s | turns %s" % (name, s[11], s[12] / max(s[11], 1), list(s[13:21]), list(s[21:29])))
PY
  exit $rc
fi
if [ -n "${PACE:-}" ]; then
  o=$BENCH_WORK/out/cand; store=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging || exit 1
  $BENCH_NODE "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
  if [ "$PACE" = build ]; then
    SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
    k=$(ls "$o"/build/*.keep.json) || exit 1
    lab_arms "$k" "$o" "$o/messaging-$store-$BACKEND.bin" "$ZB_APP" || exit 1
    ls -l "$o"; exit 0
  fi
  bin=$o/messaging-$store-$BACKEND.bin; for f in "$o"/*.bin; do cp "$f" "$f.cp" && mv "$f.cp" "$f"; done; chmod +x "$bin" "$o"/arm-*.bin
  $BENCH_NODE "$BENCH_DIR/harness/pace.mjs" "$program" "$bin" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result-summary.txt"; rc=${PIPESTATUS[0]}
python3 -I - "$BENCH_WORK/result" <<'PY'
import glob, struct, sys
for f in glob.glob(sys.argv[1] + "/cnt-*.c"):
    v = struct.unpack("<64Q", open(f, "rb").read()[:512])
    for L, name in ((0, "types"), (1, "values")):
        s = v[L * 32:L * 32 + 32]
        pct = lambda x: "%.1f%%" % (100.0 * x / s[1]) if s[1] else "-"
        print("COUNT %s statements=%d turns=%d turns/statement=%.1f notarray=%d" % (name, s[0], s[1], s[1] / max(s[0], 1), s[29]))
        print("COUNT %s equal-any-P=%d (%s) by P1..8: %s" % (name, s[2], pct(s[2]), " ".join(pct(x) for x in s[3:11])))
        print("COUNT %s runs=%d mean=%.1f by length 1,2,3-4,5-8,9-16,17-64,65-256,257+: runs %s | turns %s" % (name, s[11], s[12] / max(s[11], 1), list(s[13:21]), list(s[21:29])))
PY
  exit $rc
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
