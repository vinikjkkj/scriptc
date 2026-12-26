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
# lab/dynmysql: MICRO=1 (extra_env) times the dyn number box micro and stops
if [ "${MICRO:-0}" = 1 ]; then
  . "$BENCH_DIR/harness/micro/run.sh" | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
summary() { # <result-dir>
  { echo "### $program ($BACKEND, layout=$LAYOUT)"; echo "candidate \`$(cat "$GITHUB_WORKSPACE/wt.sha" 2>/dev/null)\`$( [ -f "$GITHUB_WORKSPACE/wt-base.sha" ] && echo " base \`$(cat "$GITHUB_WORKSPACE/wt-base.sha")\`")"; echo; cat "$1/summary.md"; echo; echo '```'; cat "$BENCH_WORK"/out/*/build-summary.txt 2>/dev/null; echo '```'; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}
report() { # <result-dir>: top-N callgrind functions, non-collector Ir, cpu/wall medians vs Node, perf leaves; never fails the job
  [ "${REPORT_TOP:-40}" = 0 ] && return 0
  $BENCH_NODE "$BENCH_DIR/harness/report.mjs" "$1" --top "${REPORT_TOP:-40}" || echo "report.mjs failed (rc $?)"
}
labecho() { for _f in "$ART"/*.txt; do [ -f "$_f" ] || continue; echo "=== LABECHO $(basename "$_f") ($(wc -c < "$_f") bytes, first 30000 shown)"; head -c 30000 "$_f"; echo; echo "=== END LABECHO"; done; }
arms=()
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
# lab/dynmysql: LOSS=1 (extra_env) hunts the lost mailbox rows: node, slowed node and every requested compiled arm, many reps
if [ "${LOSS:-0}" = 1 ]; then
  for side in "${sides[@]}"; do
    for be in ${LOSS_BACKENDS:-$BACKEND}; do
      o=$BENCH_WORK/out/$side-$be
      if SCC_CLI=$(cli_of $side) bash "$BENCH_DIR/harness/build.sh" "$store" "$be" "$o" plain; then arms+=("$side-$be:$o/messaging-$store-$be.bin"); else tail -30 "$o"/*.build.log; fi
    done
  done
  $BENCH_NODE "$BENCH_DIR/harness/loss.mjs" --store "$store" --out "$BENCH_WORK/result" --reps "$REPS" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}" # a crashed hunt must not report success
fi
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
# lab/dynmysql: PREPCOUNT=1 (extra_env) counts prepare/execute/close per arm and scenario, then the normal measurement runs
if [ "${PREPCOUNT:-0}" = 1 ]; then
  $BENCH_NODE "$BENCH_DIR/harness/prepcount.mjs" node "${arms[@]}" | tee "$BENCH_WORK/prepcount.txt"
  cp "$BENCH_WORK/prepcount.txt" "$ART/prepcount.txt"
fi
# lab/dynmysql: PREPCOUNT=1 (extra_env) counts prepare/execute/close per arm and scenario, then the normal measurement runs
if [ "${PREPCOUNT:-0}" = 1 ]; then
  $BENCH_NODE "$BENCH_DIR/harness/prepcount.mjs" node "${arms[@]}" | tee "$BENCH_WORK/prepcount.txt"
  cp "$BENCH_WORK/prepcount.txt" "$ART/prepcount.txt"
fi
# lab/dynmysql: PERFPHASE=<scenario> (extra_env, with perf=1) profiles that scenario only, per compiled arm, and stops
if [ -n "${PERFPHASE:-}" ]; then
  $BENCH_NODE "$BENCH_DIR/harness/perfphase.mjs" "$PERFPHASE" "$store" node "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit "${PIPESTATUS[0]}"
fi
# lab/dynmysql: DECODE=1 (with a trace target) builds every messaging bench and the REST app on the C backend and lists the record decode sites
if [ "${DECODE:-0}" = 1 ]; then
  export SCRIPTC_DECODE_TRACE=1
  for s in redis mysql postgres sqlite memory; do SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/build.sh" $s c "$BENCH_WORK/out/decode" plain || echo "$s build failed"; done
  SCC_CLI=$(cli_of cand) bash "$BENCH_DIR/harness/rest-build.sh" c "$BENCH_WORK/out/decode" || echo "rest build failed"
  python3 "$BENCH_DIR/harness/decode.py" "$BENCH_WORK"/out/decode/*.build.log > "$BENCH_WORK/result/decode.txt"
  head -40 "$BENCH_WORK/result/decode.txt" | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# lab/dynmysql: REDISOPT=1 runs compiled ioredis against a password-protected redis; FAMILY=1 runs the decode-to-record rows
if [ "${REDISOPT:-0}" = 1 ] || [ "${FAMILY:-0}" = 1 ]; then
  : > "$BENCH_WORK/result-summary.txt"
  if [ "${FAMILY:-0}" = 1 ]; then bash "$BENCH_DIR/harness/family/run.sh" "$(cli_of base)" "$(cli_of cand)" "$BENCH_WORK/out/family" 2>&1 | tee -a "$BENCH_WORK/result-summary.txt"; fi
  if [ "${REDISOPT:-0}" = 1 ]; then bash "$BENCH_DIR/harness/redisopt/run.sh" "$(cli_of base)" "$(cli_of cand)" "$BENCH_WORK/out/redisopt" 2>&1 | tee -a "$BENCH_WORK/result-summary.txt"; fi
  exit 0
fi
# lab/dynmysql: PGDIAG=1 (extra_env) traces the socket calls of every built arm and of Node, and times corpus 27250 with every compiler
if [ "${PGDIAG:-0}" = 1 ]; then
  sudo apt-get update -q >/dev/null && sudo apt-get install -y -q strace >/dev/null
  for row in "$WT_DIR"/tests/corpus/2725[01]-*.ts; do
    for side in "${sides[@]}"; do for be in c llvm; do
      o=$BENCH_WORK/out/row-$side-$be
      $BENCH_NODE "$(cli_of $side)" build "$row" --backend $be -o "$o" || continue
      echo "row $(basename "$row" .ts) $side $be:"; ( TIMEFORMAT='wall %R s'; time timeout 120 "$o" )
      strace -f -e trace=setsockopt -o "$o.strace" timeout 120 "$o" > /dev/null; echo "TCP_NODELAY calls: $(grep -o 'TCP_NODELAY, \[[0-9]*\]' "$o.strace" | sort | uniq -c | tr '\n' ' ')"
    done; done
  done
  for side in "${sides[@]}" node; do for be in c llvm; do
    if [ "$side" = node ]; then [ $be = c ] || continue; cmd=("$BENCH_NODE" "$BENCH_DIR/harness/sockopt-matrix.cjs"); else
      o=$BENCH_WORK/out/matrix-$side-$be
      $BENCH_NODE "$(cli_of $side)" build "$BENCH_DIR/harness/sockopt-matrix.cjs" --backend $be -o "$o" || continue; cmd=("$o"); fi
    for t in net tls; do for form in nodelay keepalive latenodelay latekeepalive optnodelay optkeepalive idle; do
      tf=$BENCH_WORK/out/matrix.strace
      out=$(strace -f -e trace=setsockopt -o "$tf" timeout 60 "${cmd[@]}" $t-$form 2>&1 | tr '\n' ';')
      echo "matrix $side $be $t-$form: [$out] $(grep -oE '(TCP_NODELAY|TCP_KEEP[A-Z]+|SO_KEEPALIVE), \[[0-9]+\]' "$tf" | tr '\n' ' ')"
    done; done
  done; done 2>&1 | tee "$BENCH_WORK/result/matrix.txt"
  port=$ZAPO_TEST_PG_PORT; [ "$store" = redis ] && port=$ZAPO_TEST_REDIS_PORT; [ "$store" = mysql ] && port=$ZAPO_TEST_MYSQL_PORT
  traces=()
  for a in node "${arms[@]}"; do
    label=${a%%:*}; f=$BENCH_WORK/result/$label.strace
    if [ "$a" = node ]; then cmd=("$BENCH_NODE" --import tsx "packages/fake-server/bench-messaging-$store/messaging.bench.ts"); else cmd=("${a#*:}"); fi
    $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" || exit 3
    ( cd "$TREE" && ZAPO_BENCH_STORE="$store" ZAPO_BENCH_JSON=1 timeout 1800 strace -f -tt -T -yy -s 0 -e trace=connect,setsockopt,sendto,sendmsg,recvfrom,recvmsg,read,write,writev -o "$f" "${cmd[@]}" > "$BENCH_WORK/result/$label.stdout.txt" 2> "$BENCH_WORK/result/$label.stderr.txt" ); echo "$label rc=$?"
    grep -E "elapsed|perSec" "$BENCH_WORK/result/$label.stdout.txt" | head -12
    traces+=("$f")
  done
  python3 "$BENCH_DIR/harness/pgdiag.py" "$port" "${traces[@]}" | tee "$BENCH_WORK/result-summary.txt"
  cat "$BENCH_WORK/result/matrix.txt" >> "$BENCH_WORK/result-summary.txt"
  rm -f "${traces[@]}"
  exit 0
fi
# lab/dynmysql: NUMSTAT=1 (with a counting target) runs the built binary once on the timed workload and prints the runtime's counters
if [ "${NUMSTAT:-0}" = 1 ]; then
  bin=${arms[0]#*:}
  $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" || exit 3
  ( cd "$TREE" && SCR_NUMSTAT=1 ZAPO_BENCH_STORE="$store" ZAPO_BENCH_JSON=1 timeout 3000 "$bin" > "$BENCH_WORK/result/numstat.stdout.txt" 2> "$BENCH_WORK/result/numstat.stderr.txt" ); echo "numstat run rc=$?"
  grep -E "elapsed|perSec|messages" "$BENCH_WORK/result/numstat.stdout.txt" | head -12
  grep NUMSTAT "$BENCH_WORK/result/numstat.stderr.txt" | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# lab/dynmysql: LABCEN=1 (extra_env, with a target that carries scr_labcen.h) runs the built binary once and prints the dyn census
if [ "${LABCEN:-0}" = 1 ]; then
  bin=${arms[0]#*:}
  $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store" || exit 3
  ( cd "$TREE" && SCR_LABCEN_OUT="$BENCH_WORK/result/labcen-raw.txt" SCR_LABCEN_PLANT=1 ZAPO_BENCH_STORE="$store" ZAPO_BENCH_JSON=1 timeout 3000 "$bin" > "$BENCH_WORK/result/labcen.stdout.txt" 2> "$BENCH_WORK/result/labcen.stderr.txt" ); echo "labcen run rc=$?"
  tail -5 "$BENCH_WORK/result/labcen.stderr.txt"; grep -E "elapsed|perSec|messages" "$BENCH_WORK/result/labcen.stdout.txt" | head -12
  python3 "$BENCH_DIR/harness/labcen.py" "$bin" "$BENCH_WORK/result/labcen-raw.txt" | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# lab/dynmysql-rows: ROWS=1 (extra_env) compares the final table contents of the compiled binaries with Node's
if [ "${ROWS:-0}" = 1 ]; then
  if SCC_CLI=$(cli_of cand) SCRIPTC_PROF_CFLAGS= bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$BENCH_WORK/out/plain" plain; then arms+=("plain:$BENCH_WORK/out/plain/messaging-$store-$BACKEND.bin"); fi
  $BENCH_NODE "$BENCH_DIR/harness/rows.mjs" --store "$store" --out "$BENCH_WORK/result" --reps "$REPS" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit 0
fi
# lab/mysqlgap: GAP=1 (extra_env) replaces run.mjs by the time-attribution run
if [ "${GAP:-0}" = 1 ]; then
  # lab/cpurank: a second build of the candidate without -g and frame pointers, to show what the profiling flags cost
  if SCC_CLI=$(cli_of cand) SCRIPTC_PROF_CFLAGS= bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$BENCH_WORK/out/plain" plain; then arms+=("plain:$BENCH_WORK/out/plain/messaging-$store-$BACKEND.bin"); fi
  $BENCH_NODE "$BENCH_DIR/harness/gap.mjs" --store "$store" --out "$BENCH_WORK/result" --reps "$REPS" "${arms[@]}" | tee "$BENCH_WORK/result-summary.txt"
  exit 0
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
