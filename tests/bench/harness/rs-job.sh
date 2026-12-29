#!/bin/bash
# rs-job.sh <program> <llvm-art-dir> (LAB, agentreq): the plain LLVM binary of b1d875652d and Node, a restart and a reconnect; after fetch-tree.sh
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
H=$BENCH_DIR/harness
program=$1; store=${program#messaging-}
mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out" "$BENCH_WORK/cl"
if [ "$program" = rest ]; then n=zapo-rest-mysql; else n=$program; fi
l=$(find "$2" -name "$n-llvm.bin" | head -1)
[ -s "$l" ] || { echo "MISSING llvm binary"; find "$2" -type f; exit 1; }
cp "$l" "$BENCH_WORK/cl/l.bin"; export L_BIN=$BENCH_WORK/cl/l.bin; chmod +x "$L_BIN"
bash "$H/cl-prove.sh" llvm "$L_BIN"
gcc -O2 -shared -fPIC -pthread -o "$BENCH_WORK/cl/plant.so" "$H/cl-plant.c"
export LAB_PLANT=$BENCH_WORK/cl/plant.so
if [ "$program" = rest ]; then
  INSTALL_ONLY=1 SCC_CLI=unused bash "$H/rest-build.sh" llvm "$BENCH_WORK/out/rest"
  export REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server
  "$BENCH_NODE" "$H/flood-enc.mjs" "$TREE/packages/fake-server"
  ( cd "$TREE" && LAB_SIZE=1 "$BENCH_NODE" --import tsx "$H/rs-rest.mts" unused "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result/result.txt"
else
  bash "$H/mkbench.sh" "$store" messaging
  d=$TREE/packages/fake-server/bench-messaging-$store
  "$BENCH_NODE" "$H/ladder-pace.mjs" "$d"
  "$BENCH_NODE" "$H/rs-server.mjs" "$d"
  "$BENCH_NODE" "$H/rs-msg.mjs" "$program" 2>&1 | tee "$BENCH_WORK/result/result.txt"
fi
exit ${PIPESTATUS[0]}
