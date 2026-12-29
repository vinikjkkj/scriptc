#!/bin/bash
# codec-msg-job.sh <artifact dir> (LAB, agentreq): the sqlite twin of codec-job.sh; the server side is viewlayout's ladder plus the flood
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
art=$1; mkdir -p "$BENCH_WORK/result" "$BENCH_WORK/out"
base=$(find "$art" -name base.bin | head -1); [ -n "$base" ] || base=$(find "$art" -name messaging-sqlite-c.bin | head -1)
h=$(find "$art" -name h.bin | head -1); e=$(find "$art" -name e.bin | head -1)
for f in "$base" "$h" "$e"; do [ -s "$f" ] || { echo "MISSING binary"; find "$art" -type f; exit 1; }; chmod +x "$f"; echo "ARMBIN $f $(sha256sum < "$f" | cut -c1-16) $(stat -c %s "$f")"; done
! cmp -s "$base" "$h" && ! cmp -s "$base" "$e" && ! cmp -s "$h" "$e" || { echo "two arms are one binary"; exit 1; }
export BASE_BIN=$(realpath "$base") H_BIN=$(realpath "$h") E_BIN=$(realpath "$e")
d=$TREE/packages/fake-server/bench-messaging-sqlite
bash "$BENCH_DIR/harness/mkbench.sh" sqlite messaging
"$BENCH_NODE" "$BENCH_DIR/harness/ladder-pace-vl.mjs" "$d"
"$BENCH_NODE" "$BENCH_DIR/harness/flood-server.mjs" "$d"
"$BENCH_NODE" "$BENCH_DIR/harness/codec-msg.mjs" 2>&1 | tee "$BENCH_WORK/result/result.txt"
exit ${PIPESTATUS[0]}
