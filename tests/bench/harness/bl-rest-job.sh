#!/bin/bash
# bl-rest-job.sh <dir with base/prog.bin and cand/prog.bin> <time|cg> (LAB, backlogcore): one repetition, every arm on this machine; env REP; after fetch-tree.sh
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
art=$1 kind=$2; mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out"
export BASE_BIN=$(realpath "$art/base/prog.bin") A_BIN=$(realpath "$art/cand/prog.bin")
chmod +x "$BASE_BIN" "$A_BIN"
! cmp -s "$BASE_BIN" "$A_BIN" || { echo "two arms are one binary"; exit 1; }
for f in "$BASE_BIN" "$A_BIN"; do echo "ARMBIN $f $(sha256sum < "$f" | cut -c1-16) $(stat -c %s "$f")"; done
lscpu | grep 'Model name'
INSTALL_ONLY=1 SCC_CLI=unused bash "$BENCH_DIR/harness/rest-build.sh" c "$BENCH_WORK/out/rest"
"$BENCH_NODE" "$BENCH_DIR/harness/flood-enc.mjs" "$TREE/packages/fake-server"
# the three arms rotated by repetition; a timed job runs them forwards then backwards, so a drift of the machine cancels
case $(( REP % 3 )) in 0) o="base a base2";; 1) o="a base2 base";; *) o="base2 base a";; esac
if [ "$kind" = time ]; then
  arms=$(echo $o $(echo $o | tr ' ' '\n' | tac) | tr ' ' ',')
  export LAB_BACKLOG=2000 LAB_WARM_FRAMES=4000 LAB_N=16000
else
  arms=$(for a in $o; do printf '%s-cg,' $a; done); arms=${arms%,}
  export LAB_BACKLOG=500 LAB_WARM_FRAMES=1000 LAB_N=3000
fi
echo "ORDER $arms"
( cd "$TREE" && LAB_SIZE=1 LAB_ARMS=$arms REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server "$BENCH_NODE" --import tsx "$BENCH_DIR/harness/bl-rest.mts" unused "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result/result.txt"
exit ${PIPESTATUS[0]}
