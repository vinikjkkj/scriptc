#!/bin/bash
# cnt-job.sh <art dir> (LAB, agentreq): the counting binary on REST receive 1:1, 2,000 waiting, at two lengths; a frame = the difference / 16,000
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
H=$BENCH_DIR/harness; mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out" "$BENCH_WORK/run"
cp "$1/cnt.bin" "$BENCH_WORK/run/cnt.bin"; chmod +x "$BENCH_WORK/run/cnt.bin"
gcc -shared -fPIC -O2 -o "$BENCH_WORK/run/shim.so" "$H/shim.c" -ldl
ADDR=$(nm "$BENCH_WORK/run/cnt.bin" | awk '$3=="lab_at_exit"{print $1}'); echo "lab_at_exit at $ADDR"; [ -n "$ADDR" ]
printf '#!/bin/bash\nexec env LD_PRELOAD=%s LAB_ADDR=%s %s 2> >(tee -a %s >&2)\n' "$BENCH_WORK/run/shim.so" "$ADDR" "$BENCH_WORK/run/cnt.bin" "$BENCH_WORK/result/probes.raw" > "$BENCH_WORK/run/wrap.sh"
chmod +x "$BENCH_WORK/run/wrap.sh"
export BASE_BIN=$BENCH_WORK/run/wrap.sh
INSTALL_ONLY=1 SCC_CLI=unused bash "$H/rest-build.sh" llvm "$BENCH_WORK/out/rest"
export REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server LAB_SIZE=1 LAB_BACKLOG=2000 LAB_WARM_FRAMES=4000 LAB_ARMS=base
"$BENCH_NODE" "$H/flood-enc.mjs" "$TREE/packages/fake-server"
for n in 1000 17000; do
  ( cd "$TREE" && REP=1 LAB_N=$n timeout 400 "$BENCH_NODE" --import tsx "$H/flood-codec.mts" unused "$BENCH_WORK/result" ) 2>&1 | grep -E '^(F |INVALID|UNCAUGHT)' | cut -c1-900 | tee -a "$BENCH_WORK/result/result.txt" || true
done
# send at 1 s: the paced harness, this binary only, two window lengths; a message = the difference
sed -e "s/^const arms = KIND === .*/const arms = ['base']/" -e "s/const winS = KIND === 'ctl' ? 40 : /const winS = process.env.LAB_WIN ? Number(process.env.LAB_WIN) : KIND === 'ctl' ? 40 : /" "$H/rest-pace.mts" > "$H/rest-pace-send.mts"
grep -q "const arms = \['base'\]" "$H/rest-pace-send.mts" && grep -q LAB_WIN "$H/rest-pace-send.mts"
for w in 20 140; do
  ( cd "$TREE" && REP=1 LAB_DIR=send LAB_GAP=1000 LAB_WIN=$w timeout 500 "$BENCH_NODE" --import tsx "$H/rest-pace-send.mts" unused "$BENCH_WORK/result" ) 2>&1 | grep -E '^(RUN |UNCAUGHT|.*Error)' | cut -c1-600 | tee -a "$BENCH_WORK/result/result.txt" || true
done
sleep 2; grep '^LABPROBE' "$BENCH_WORK/result/probes.raw" | tee -a "$BENCH_WORK/result/result.txt" || true
[ "$(grep -c '^LABPROBE CNT' "$BENCH_WORK/result/result.txt")" = 4 ] && [ "$(grep -c '^LABPROBE PLANT' "$BENCH_WORK/result/result.txt")" = 4 ] || { echo "NO COUNTERS"; exit 1; }
