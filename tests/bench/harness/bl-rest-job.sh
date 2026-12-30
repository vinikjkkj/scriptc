#!/bin/bash
# bl-job.sh <rest|memory> <dir with <variant>/prog.bin> (LAB, backlogcore): one repetition, every arm on this machine; env REP, KIND (time|count|cg); after fetch-tree.sh
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
prog=$1 art=$2; mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out" "$BENCH_WORK/bins"
# every arm is its own file written by cp, main2 too
for a in main:main main2:main all:all noe:noe count:count; do
  [ -f "$art/${a#*:}/prog.bin" ] || continue
  cp "$art/${a#*:}/prog.bin" "$BENCH_WORK/bins/${a%:*}"; chmod +x "$BENCH_WORK/bins/${a%:*}"; export "BIN_${a%:*}=$BENCH_WORK/bins/${a%:*}"
done
(cd "$BENCH_WORK/bins" && sha256sum * | cut -c1-16,65-; stat -c '%n %s' *)
lscpu | grep 'Model name'
case $KIND in
  time) set -- main all main2 node;;
  audit) set -- all;;
  count) set -- count main;;
  cg) set -- main-cg all-cg;;
esac
# rotated by repetition; a timed job runs the arms forwards then backwards
r=$(( (REP - 1) % $# )); o=("$@"); o=("${o[@]:$r}" "${o[@]:0:$r}")
if [ "$KIND" = time ]; then o+=($(printf '%s\n' "${o[@]}" | tac)); fi
arms=$(IFS=,; echo "${o[*]}"); echo "ORDER $arms"
if [ "$prog" = messaging-mysql ]; then
  bash "$BENCH_DIR/harness/mkbench.sh" mysql messaging
  node "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-mysql"
  node "$BENCH_DIR/harness/flood-server.mjs" "$TREE/packages/fake-server/bench-messaging-mysql"
  LAB_STORE=mysql LAB_N=20000 LAB_BACKLOG=2000 LAB_ARMS=$arms node "$BENCH_DIR/harness/bl-run.mjs" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result/result.txt"
elif [ "$prog" = rest ]; then
  INSTALL_ONLY=1 SCC_CLI=unused bash "$BENCH_DIR/harness/rest-build.sh" c "$BENCH_WORK/out/rest"
  "$BENCH_NODE" "$BENCH_DIR/harness/flood-enc.mjs" "$TREE/packages/fake-server"
  case $KIND in cg) export LAB_BACKLOG=500 LAB_WARM_FRAMES=1000 LAB_N=3000;; *) export LAB_BACKLOG=2000 LAB_WARM_FRAMES=4000 LAB_N=16000;; esac
  ( cd "$TREE" && LAB_SIZE=1 LAB_ARMS=$arms REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server "$BENCH_NODE" --import tsx "$BENCH_DIR/harness/bl-rest.mts" unused "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result/result.txt"
else
  bash "$BENCH_DIR/harness/mkbench.sh" memory messaging
  node "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-memory"
  node "$BENCH_DIR/harness/flood-server.mjs" "$TREE/packages/fake-server/bench-messaging-memory"
  case $KIND in cg) export LAB_N=4000;; *) export LAB_N=150000;; esac
  LAB_BACKLOG=2000 LAB_ARMS=$arms node "$BENCH_DIR/harness/bl-run.mjs" "$BENCH_WORK/result" 2>&1 | tee "$BENCH_WORK/result/result.txt"
fi
exit ${PIPESTATUS[0]}
