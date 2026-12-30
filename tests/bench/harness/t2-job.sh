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
if [ "$kind" = perf ]; then
  export PERF_DIR=$BENCH_WORK/perf; mkdir -p "$PERF_DIR"
  for r in 1 2 3; do
    REP=$r LAB_ARMS=base-perf,t-perf,h-perf run 2>&1 | grep -E '^(F |INVALID|UNCAUGHT)|perf' | cut -c1-700 | tee -a "$BENCH_WORK/result/result.txt"
  done
  for d in "$PERF_DIR"/*.data; do
    n=$(basename "$d" .data); ls -l "$d"
    timeout 600 perf script -i "$d" --no-inline -F tid,ip,sym | python3 -I "$H/fold.py" | gzip > "$BENCH_WORK/result/$n.folded.gz"
    rm "$d"
    echo "== control $n: top self symbols with a codec frame on the stack"
    zcat "$BENCH_WORK/result/$n.folded.gz" | python3 -I "$H/fold.py" top
  done
  exit 0
fi
# the planted checks, T and H, few frames: equal bytes, a planted wrong field reported, a wrong type taking the fallback with Node's bytes
export LAB_N=300 LAB_WARM_FRAMES=100 REP=1 RUNT=90
for x in t h; do
  LAB_ARMS=$x LABCODEC_CHECK=1 run | tee "$BENCH_WORK/result/check-$x.txt" | cut -c1-600
  LAB_ARMS=$x LABCODEC_CHECK=1 LABCODEC_PLANT=1 run | cut -c1-600 | tee "$BENCH_WORK/result/plant-$x.txt" || true
done
LAB_ARMS=t LABCODEC_BADTYPE=1 run | tee "$BENCH_WORK/result/badtype.txt" | cut -c1-900
P=$(find "$BENCH_WORK/rest/node_modules/" -path '*zapo-js*/spec/proto/index.js' | head -1); [ -n "$P" ] || P=$(find "$BENCH_WORK/rest/node_modules/.pnpm" -path '*zapo-js/*proto/index.js' | head -1)
node_hex=$("$BENCH_NODE" -e 'const m=require(process.argv[1]);const p=m.waproto||m.default.waproto;const bad={currentSession:{sessionVersion:3,previousCounter:"5",rootKey:Buffer.from([1,2,3]),receiverChains:[{chainKey:{index:"7",key:Buffer.from([4])}}]}};console.log(Buffer.from(p.RecordStructure.encode(bad).finish()).toString("hex"))' "$(realpath "$P")")
ours=$(grep -o 'LABPROBE [0-9a-f]* fall=[0-9]*' "$BENCH_WORK/result/badtype.txt" | head -1)
echo "BADTYPE node=$node_hex ours=$ours"
grep -q '"ok":true' "$BENCH_WORK/result/check-t.txt" && grep -q 'chk=[1-9][0-9]* bad=0 fall=0' "$BENCH_WORK/result/check-t.txt" || { echo "CHECK-T FAILED"; exit 1; }
grep -q 'chk=[1-9][0-9]* bad=0' "$BENCH_WORK/result/check-h.txt" || { echo "CHECK-H FAILED"; exit 1; }
grep -q 'MISMATCH' "$BENCH_WORK/result/plant-t.txt" && grep -q 'MISMATCH' "$BENCH_WORK/result/plant-h.txt" || { echo "PLANT NOT SEEN"; exit 1; }
[ "$ours" = "LABPROBE $node_hex fall=1" ] || { echo "BADTYPE FAILED"; exit 1; }
echo "CHECKS PASS"
