#!/bin/bash
# cl-job.sh <paced|backlog> <program> <c-art-dir> <llvm-art-dir> (LAB, agentreq): the plain C and LLVM binaries of one main, and Node; after fetch-tree.sh
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
H=$BENCH_DIR/harness
kind=$1; program=$2; store=${program#messaging-}
mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out" "$BENCH_WORK/cl"
if [ "$program" = rest ]; then n=zapo-rest-mysql; else n=$program; fi
pick() { local f; f=$(find "$1" -name "$n-$2.bin" | head -1); [ -n "$f" ] || f=$(find "$1" -name prog.bin | head -1); [ -s "$f" ] || { echo "MISSING $2 binary" >&2; find "$1" -type f >&2; exit 1; }; echo "$f"; }
c=$(pick "$3" c); l=$(pick "$4" llvm)
cp "$c" "$BENCH_WORK/cl/c.bin"; cp "$l" "$BENCH_WORK/cl/l.bin"; c=$BENCH_WORK/cl/c.bin; l=$BENCH_WORK/cl/l.bin; chmod +x "$c" "$l"
bash "$H/cl-prove.sh" c "$c"; bash "$H/cl-prove.sh" llvm "$l"
gcc -O2 -shared -fPIC -pthread -o "$BENCH_WORK/cl/plant.so" "$H/cl-plant.c"
export LAB_PLANT=$BENCH_WORK/cl/plant.so
ldd "$c" | head -3
if [ "$program" = rest ]; then
  INSTALL_ONLY=1 SCC_CLI=unused bash "$H/rest-build.sh" c "$BENCH_WORK/out/rest"
  export REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server
  if [ "$kind" = paced ]; then
    ( cd "$TREE" && ORD_BIN=$l LAB_KIND=order "$BENCH_NODE" --import tsx "$H/rest-pace-cl.mts" "$c" "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result/result.txt"
  else
    "$BENCH_NODE" "$H/flood-enc.mjs" "$TREE/packages/fake-server"
    arms=c,llvm,node,c2; [ "$REP" = 1 ] && arms=$arms,plant
    ( cd "$TREE" && C_BIN=$c L_BIN=$l LAB_ARMS=$arms LAB_SIZE=1 "$BENCH_NODE" --import tsx "$H/flood-cl.mts" unused "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result/result.txt"
  fi
  exit ${PIPESTATUS[0]}
fi
bash "$H/mkbench.sh" "$store" messaging
d=$TREE/packages/fake-server/bench-messaging-$store
"$BENCH_NODE" "$H/ladder-pace.mjs" "$d"
if [ "$kind" = paced ]; then
  PLAIN_BIN=$c ORD_BIN=$l "$BENCH_NODE" "$H/order-cl.mjs" "$program" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result/result.txt"
else
  "$BENCH_NODE" "$H/flood-server.mjs" "$d"
  arms=c,llvm,node,c2; [ "$REP" = 1 ] && arms=$arms,plant
  C_BIN=$c L_BIN=$l LAB_ARMS=$arms "$BENCH_NODE" "$H/backlog-cl.mjs" "$program" 2>&1 | tee "$BENCH_WORK/result/result.txt"
fi
exit ${PIPESTATUS[0]}
