#!/bin/bash
# cnt-build.sh (LAB, agentreq): the C REST binary of main with the counters of cnt.py in the runtime
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
o=$BENCH_WORK/out/cnt; mkdir -p "$o" "$BENCH_WORK/art"
SCC_CLI=$WT_DIR/packages/cli/dist/main.js timeout 2700 bash "$BENCH_DIR/harness/rest-build.sh" c "$o" || { grep -a 'error' "$o"/*.log | head -30; exit 1; }
cp "$o/zapo-rest-mysql-c.bin" "$BENCH_WORK/art/cnt.bin"
grep -a -c 'LABPROBE' "$BENCH_WORK/art/cnt.bin"
