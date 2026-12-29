#!/bin/bash
# codec-job.sh <artifact dir> (LAB, agentreq): viewlayout's REST binaries (base | h | e) under a backlog; env LAB_BACKLOG, REP, LAB_ARMS; after fetch-tree.sh
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
art=$1; mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out"
base=$(find "$art" -name base.bin | head -1); [ -n "$base" ] || base=$(find "$art" -name zapo-rest-mysql-c.bin | head -1)
h=$(find "$art" -name h.bin | head -1); e=$(find "$art" -name e.bin | head -1)
for f in "$base" "$h" "$e"; do [ -s "$f" ] || { echo "MISSING binary"; find "$art" -type f; exit 1; }; chmod +x "$f"; echo "ARMBIN $f $(sha256sum < "$f" | cut -c1-16) $(stat -c %s "$f")"; done
! cmp -s "$base" "$h" && ! cmp -s "$base" "$e" && ! cmp -s "$h" "$e" || { echo "two arms are one binary"; exit 1; }
export BASE_BIN=$(realpath "$base") H_BIN=$(realpath "$h") E_BIN=$(realpath "$e")
INSTALL_ONLY=1 SCC_CLI=unused bash "$BENCH_DIR/harness/rest-build.sh" c "$BENCH_WORK/out/rest"
"$BENCH_NODE" "$BENCH_DIR/harness/flood-enc.mjs" "$TREE/packages/fake-server"
( cd "$TREE" && LAB_SIZE=1 REST_APPDIR=$BENCH_WORK/rest ZAPO_FAKE_SERVER=$TREE/packages/fake-server "$BENCH_NODE" --import tsx "$BENCH_DIR/harness/flood-codec.mts" unused "$BENCH_WORK/result" ) 2>&1 | tee "$BENCH_WORK/result/result.txt"
exit ${PIPESTATUS[0]}
