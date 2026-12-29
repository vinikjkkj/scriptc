#!/bin/bash
# flood-job.sh <program> <binary> (LAB, agentreq): env LAB_SIZE, LAB_BACKLOG, REP, LAB_ARMS; after fetch-tree.sh
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=$1; bin=$2; chmod +x "$bin"; mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out"
if [ "$program" = rest ]; then
  INSTALL_ONLY=1 SCC_CLI=unused bash "$BENCH_DIR/harness/rest-build.sh" c "$BENCH_WORK/out/rest"
  "$BENCH_NODE" "$BENCH_DIR/harness/flood-enc.mjs" "$TREE/packages/fake-server"
  ( cd "$TREE" && REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server "$BENCH_NODE" --import tsx "$BENCH_DIR/harness/flood-rest.mts" "$bin" "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result/result.txt"
  exit ${PIPESTATUS[0]}
fi
store=${program#messaging-}
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
"$BENCH_NODE" "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store"
if [ -n "${LAB_PLANT_N:-}" ]; then "$BENCH_NODE" "$BENCH_DIR/harness/ladder-plant.mjs" "$TREE/packages/fake-server/bench-messaging-$store"; fi
"$BENCH_NODE" "$BENCH_DIR/harness/flood-server.mjs" "$TREE/packages/fake-server/bench-messaging-$store"
export PLAIN_BIN=$bin
if [ -n "${LAB_DRIVER:-}" ]; then
  if [ "$store" = redis ]; then "$BENCH_NODE" "$BENCH_DIR/harness/ladder-drop.mjs" "$TREE"; fi
  "$BENCH_NODE" "$BENCH_DIR/harness/$LAB_DRIVER" "$program" 2>&1 | tee "$BENCH_WORK/result/result.txt"
  exit ${PIPESTATUS[0]}
fi
"$BENCH_NODE" "$BENCH_DIR/harness/flood-msg.mjs" "$program" 2>&1 | tee "$BENCH_WORK/result/result.txt"
exit ${PIPESTATUS[0]}
