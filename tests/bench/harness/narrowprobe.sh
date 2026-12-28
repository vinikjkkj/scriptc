#!/bin/bash
# narrowprobe.sh: build the probe from the zapo tree's own sources on both backends and compare its stdout with Node's.
. "$BENCH_DIR/harness/env.sh"
d=$TREE/packages/fake-server/bench-messaging-memory; cp "$BENCH_DIR/census-entries/narrowprobe.ts" "$d/probe.ts"
cd "$ZB_APP" || exit 1
e=tree/packages/fake-server/bench-messaging-memory/probe.ts
TSX_TSCONFIG_PATH=$TREE/tsconfig.json timeout 300 $BENCH_NODE --import tsx "$e" > "$BENCH_WORK/probe.node" 2> "$BENCH_WORK/probe.node.err"
echo "PROBE node rc=$?"; sed 's/^/PROBE node| /' "$BENCH_WORK/probe.node"; tail -20 "$BENCH_WORK/probe.node.err" | sed 's/^/PROBE nodeerr| /'
for be in c llvm; do
  SCRIPTC_NO_BIN_CACHE=1 timeout -k 20 2400 $BENCH_NODE --max-old-space-size=12288 "$WT_DIR/packages/cli/dist/main.js" build "$e" --backend $be --provenance-sources -o "$BENCH_WORK/probe-$be.bin" > "$BENCH_WORK/probe-$be.log" 2>&1
  echo "PROBE build $be rc=$?"; grep -E 'error SC[0-9]+' "$BENCH_WORK/probe-$be.log" | head -5 | sed "s/^/PROBE $be| /"
  [ -x "$BENCH_WORK/probe-$be.bin" ] || { tail -15 "$BENCH_WORK/probe-$be.log" | sed "s/^/PROBE $be| /"; continue; }
  timeout 300 "$BENCH_WORK/probe-$be.bin" > "$BENCH_WORK/probe.$be" 2> "$BENCH_WORK/probe.$be.err"
  echo "PROBE run $be rc=$?"; sed "s/^/PROBE $be| /" "$BENCH_WORK/probe.$be"; tail -5 "$BENCH_WORK/probe.$be.err" | sed "s/^/PROBE ${be}err| /"
  diff "$BENCH_WORK/probe.node" "$BENCH_WORK/probe.$be" | sed "s/^/PROBE diff-$be| /"
done
