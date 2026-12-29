#!/bin/bash
# stretch-job.sh build|run <program> (LAB, agentreq): env WT_DIR (built counting compiler). run also takes LAB_DIR, LAB_GAP, LAB_SIZE, LAB_LATE, REP.
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
mode=$1; program=$2; store=${program#messaging-}
export SCC_CLI=$WT_DIR/packages/cli/dist/main.js
O=$BENCH_WORK/out; R=$BENCH_WORK/result; mkdir -p "$O" "$R"
if [ "$mode" = build ]; then
  if [ "$program" = rest ]; then
    bash "$BENCH_DIR/harness/rest-build.sh" c "$O/rest" || { tail -40 "$O"/rest/*.build.log; exit 1; }
    cp -r "$O/rest" "$O/patched"
    tar czf "$O/kept-c.tar.gz" -C "$O/rest" --exclude='*.bin' .
    python3 "$BENCH_DIR/harness/queuehw_rest.py" "$O/patched" c
    k=$(ls "$O"/patched/*.keep.json | head -1)
    ( cd "$BENCH_WORK/rest" && "$BENCH_NODE" --max-old-space-size=12288 "$SCC_CLI" build "$k" --from-kept -o "$O/rest.bin" )
    test "$(strings "$O/rest.bin" | grep -c QUEUEHW)" -ge 3
  else
    bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
    bash "$BENCH_DIR/harness/build.sh" "$store" c "$O/flat" plain || { tail -40 "$O"/flat/*.build.log; exit 1; }
    "$BENCH_NODE" "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store"
    bash "$BENCH_DIR/harness/build.sh" "$store" c "$O/pace" plain || { tail -40 "$O"/pace/*.build.log; exit 1; }
    cp "$O/flat/messaging-$store-c.bin" "$O/flat.bin"; cp "$O/pace/messaging-$store-c.bin" "$O/pace.bin"
  fi
  exit 0
fi
chmod +x "$O"/*.bin
if [ "$program" = rest ]; then
  INSTALL_ONLY=1 bash "$BENCH_DIR/harness/rest-build.sh" c "$O/rest"
  if [ "${LAB_NODE:-0}" = 1 ]; then python3 "$BENCH_DIR/harness/queuehw_rest.py" "$(cd "$BENCH_WORK/rest/node_modules/zapo-js/dist" && pwd -P)" js; fi
  ( cd "$TREE" && REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server "$BENCH_NODE" --import tsx "$BENCH_DIR/harness/stretch-rest-diag.mts" "$O/rest.bin" "$R" ) 2>&1 | tee "$R/result.txt"
  exit ${PIPESTATUS[0]}
fi
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
"$BENCH_NODE" "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store"
FLAT_BIN=$O/flat.bin PACE_BIN=$O/pace.bin "$BENCH_NODE" "$BENCH_DIR/harness/stretch-msg.mjs" "$program" 2>&1 | tee "$R/result.txt"
exit ${PIPESTATUS[0]}
