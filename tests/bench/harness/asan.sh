#!/bin/bash
# asan.sh <program> (LAB): ASan without the RC audit (the audit compiles the free lists out), the cycle arena off and a freed node really freed.
# Controls: off and on must run clean, a planted stale list head must go red, a planted second thread must trip the owner check.
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=${1:?}; store=${program#messaging-}; o=$BENCH_WORK/out/cand; R=$BENCH_WORK/result; mkdir -p "$o" "$R"
CLI=$WT_DIR/packages/cli/dist/main.js
export SCRIPTC_LAB_ASAN=1 ASAN_OPTIONS=detect_leaks=0
bad=0
for be in c llvm; do
  $BENCH_NODE "$CLI" build "$BENCH_DIR/lab-drain/row.ts" --sanitize --backend $be -o "$o/row-$be" > "$R/row-$be.build.log" 2>&1 || { tail -20 "$R/row-$be.build.log"; bad=1; }
done
$BENCH_NODE "$BENCH_DIR/lab-drain/row.ts" > "$R/row.node.txt"
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
$BENCH_NODE "$BENCH_DIR/harness/ladder-afteridle.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
EXTRA_ARGS="--sanitize" SCC_CLI=$CLI bash "$BENCH_DIR/harness/build.sh" "$store" c "$o" plain -asan || exit 1
bin=$o/messaging-$store-c-asan.bin
export SCR_CYCLE_ARENA=0
run() { # <label> <expect: clean|uaf|owner> <cwd> <cmd...>; arm env comes from the caller
  local label=$1 want=$2 dir=$3; shift 3
  ( cd "$dir" && timeout 900 "$@" ) > "$R/$label.out" 2> "$R/$label.err"; local rc=$?
  local drains=$(grep -c '^\[drain\]' "$R/$label.err") asan=$(grep -c 'ERROR: AddressSanitizer' "$R/$label.err") own=$(grep -c 'off the owner thread' "$R/$label.err")
  local ok=no
  case $want in
    clean) [ $rc = 0 ] && [ $asan = 0 ] && [ $own = 0 ] && ok=yes ;;
    uaf) [ $rc != 0 ] && grep -q 'heap-use-after-free' "$R/$label.err" && ok=yes ;;
    owner) [ $rc != 0 ] && [ $own != 0 ] && ok=yes ;;
  esac
  echo "ASAN $label want=$want rc=$rc drains=$drains asan=$asan owner_abort=$own $(grep '^\[owner\] checks' "$R/$label.err" | tail -1) ok=$ok"
  [ $ok = yes ] || { bad=1; grep -A25 'ERROR: AddressSanitizer' "$R/$label.err" | head -60; tail -5 "$R/$label.err"; }
}
for be in c llvm; do
  for arm in off on; do
    if [ $arm = on ]; then export SCR_IDLE_DRAIN=1 SCR_IDLE_DRAIN_STAT=1 SCR_IDLE_DRAIN_MIN=0; else unset SCR_IDLE_DRAIN SCR_IDLE_DRAIN_STAT SCR_IDLE_DRAIN_MIN; fi
    run row-$be-$arm clean "$o" "$o/row-$be"
    cmp -s "$R/row-$be-$arm.out" "$R/row.node.txt" && echo "ROW $be $arm equals node" || { echo "ROW $be $arm DIFFERS from node"; diff "$R/row.node.txt" "$R/row-$be-$arm.out" | cut -c1-300 | head; bad=1; }
  done
done
export SCR_IDLE_DRAIN=1 SCR_IDLE_DRAIN_STAT=1 SCR_IDLE_DRAIN_MIN=0
SCR_IDLE_DRAIN_PLANT=stale run row-plant-stale uaf "$o" "$o/row-c"
SCR_IDLE_DRAIN_PLANT=thread run row-plant-thread owner "$o" "$o/row-c"
for arm in off on stale; do
  $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store"
  export SCR_IDLE_DRAIN=1 SCR_IDLE_DRAIN_STAT=1 SCR_IDLE_DRAIN_MIN=0 ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1; unset SCR_IDLE_DRAIN_PLANT
  [ $arm = off ] && unset SCR_IDLE_DRAIN
  [ $arm = stale ] && export SCR_IDLE_DRAIN_PLANT=stale
  run bench-$arm $([ $arm = stale ] && echo uaf || echo clean) "$TREE" "$bin"
done
grep -h "^\[drain\]" "$R"/bench-on.err "$R"/row-c-on.err | head -12
echo "asan.sh bad=$bad"; exit $bad
