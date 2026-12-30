#!/bin/bash
# t2-job.sh <check|measure> <art dir> (LAB, agentreq): REST receive 1:1, 2,000 waiting; env REP
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
H=$BENCH_DIR/harness; kind=$1; art=$2; mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out" "$BENCH_WORK/run"
for a in main t h; do [ -s "$art/$a.bin" ] || { echo "MISSING $a.bin"; find "$art"; exit 1; }; cp "$art/$a.bin" "$BENCH_WORK/run/$a.bin"; done
cp "$art/main.bin" "$BENCH_WORK/run/main2.bin"; chmod +x "$BENCH_WORK/run/"*.bin
for a in main t h main2; do echo "ARMBIN $a $(sha256sum < "$BENCH_WORK/run/$a.bin" | cut -c1-16) $(stat -c %s "$BENCH_WORK/run/$a.bin")"; done
! cmp -s "$BENCH_WORK/run/main.bin" "$BENCH_WORK/run/t.bin" && ! cmp -s "$BENCH_WORK/run/main.bin" "$BENCH_WORK/run/h.bin" || { echo "an arm is the main binary"; exit 1; }
export BASE_BIN=$BENCH_WORK/run/main.bin T_BIN=$BENCH_WORK/run/t.bin H_BIN=$BENCH_WORK/run/h.bin
INSTALL_ONLY=1 SCC_CLI=unused bash "$H/rest-build.sh" llvm "$BENCH_WORK/out/rest"
export REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server LAB_SIZE=1 LAB_BACKLOG=2000
"$BENCH_NODE" "$H/flood-enc.mjs" "$TREE/packages/fake-server"
run() { ( cd "$TREE" && timeout ${RUNT:-900} "$BENCH_NODE" --import tsx "$H/flood-codec.mts" unused "$BENCH_WORK/result" ); }
if [ "$kind" = measure ]; then
  LAB_ARMS=base,t,h,base2 run 2>&1 | tee "$BENCH_WORK/result/result.txt"; exit ${PIPESTATUS[0]}
fi
# the planted checks, T and H, few frames: equal bytes, a planted wrong field reported, a wrong type taking the fallback with Node's bytes
export LAB_N=300 LAB_WARM_FRAMES=100 REP=1
export RUNT=200
LAB_ARMS=t LABCODEC_CHECK=1 run | cut -c1-600 || true
LAB_ARMS=t LABCODEC_BADTYPE=1 run | cut -c1-900 || true
