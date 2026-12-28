#!/bin/bash
# asan.sh <program> (LAB): messaging-<store> built with ASan without the RC audit, cycle arena off, run once; then a mysql2 probe with NULL and
# non-NULL columns side by side, built the same way and compared with Node.
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=${1:?}; store=${program#messaging-}; o=$BENCH_WORK/out/cand; R=$BENCH_WORK/result; mkdir -p "$o" "$R"
CLI=$WT_DIR/packages/cli/dist/main.js
export SCRIPTC_LAB_ASAN=1 ASAN_OPTIONS=detect_leaks=0
bad=0
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
EXTRA_ARGS="--sanitize" SCC_CLI=$CLI bash "$BENCH_DIR/harness/build.sh" "$store" c "$o" plain -asan || exit 1
bin=$o/messaging-$store-c-asan.bin
app=tree/packages/fake-server/bench-messaging-$store
cp "$BENCH_DIR/lab-drain/nulls.ts" "$ZB_APP/$app/nulls.ts"
( cd "$ZB_APP" && $BENCH_NODE --max-old-space-size=7000 "$CLI" build "$app/nulls.ts" --backend c --provenance-sources --sanitize --npm-static mysql2 -o "$o/nulls.bin" > "$R/nulls.build.log" 2>&1 ) || { tail -30 "$R/nulls.build.log"; bad=1; }
export SCR_CYCLE_ARENA=0
run() { # <label> <cwd> <cmd...>
  local label=$1 dir=$2; shift 2
  ( cd "$dir" && timeout 900 "$@" ) > "$R/$label.out" 2> "$R/$label.err"; local rc=$?
  local asan=$(grep -c 'ERROR: AddressSanitizer' "$R/$label.err")
  echo "ASAN $label rc=$rc asan=$asan lines=$(wc -l < "$R/$label.out")"
  [ $rc = 0 ] && [ $asan = 0 ] || { bad=1; grep -A30 'ERROR: AddressSanitizer' "$R/$label.err" | head -60; tail -5 "$R/$label.err"; }
}
$BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store"
( cd "$ZB_APP/$app" && $BENCH_NODE --experimental-strip-types nulls.ts > "$R/nulls.node.txt" 2> "$R/nulls.node.err" ) || { tail "$R/nulls.node.err"; bad=1; }
run nulls "$ZB_APP/$app" "$o/nulls.bin"
cmp -s "$R/nulls.out" "$R/nulls.node.txt" && echo "NULLS equals node ($(wc -l < "$R/nulls.node.txt") lines)" || { echo "NULLS DIFFERS"; diff "$R/nulls.node.txt" "$R/nulls.out" | cut -c1-300 | head; bad=1; }
$BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store"
export ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1
run bench "$TREE" "$bin"
tail -3 "$R/bench.out" | cut -c1-300
cp "$R"/nulls.node.txt "$R"/*.out "$R"/*.log "$BENCH_WORK/" 2>/dev/null
echo "asan.sh bad=$bad"; exit $bad
