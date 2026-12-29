#!/bin/bash
# multi-job.sh <rest-binary> (LAB, agentreq): env LAB_N, LAB_DIR, REP, LAB_WIN_S, LAB_ARMS
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
export LAB_N=${LAB_CELL%x*} LAB_PEERS=${LAB_CELL#*x}; bin=$1; chmod +x "$bin"; mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out"
INSTALL_ONLY=1 SCC_CLI=unused bash "$BENCH_DIR/harness/rest-build.sh" c "$BENCH_WORK/out/rest"
( cd "$TREE" && REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server "$BENCH_NODE" --import tsx "$BENCH_DIR/harness/multi-rest.mts" "$bin" ) 2>&1 | tee "$BENCH_WORK/result/result.txt"
exit ${PIPESTATUS[0]}
