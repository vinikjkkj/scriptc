#!/bin/bash
# narrowprobe.sh: run the probe on Node over a copy of the zapo sources, then build it natively against the provenance source tree
# of the installed zapo-js (where the compiler resolves the tree's own path aliases) on both backends, and compare stdout.
. "$BENCH_DIR/harness/env.sh"
d=$ZB_APP/probe-tree; mkdir -p "$d"; $BENCH_NODE "$BENCH_DIR/harness/narrowprobe-paths.mjs" "$TREE" "$d"; cp "$BENCH_DIR/census-entries/narrowprobe.ts" "$d/probe.ts"; cp "$TREE/package.json" "$d/"
cd "$ZB_APP" || exit 1
timeout 300 $BENCH_NODE --import tsx probe-tree/probe.ts > "$BENCH_WORK/probe.node" 2> "$BENCH_WORK/probe.node.err"
echo "PROBE node rc=$?"; sed 's/^/PROBE node| /' "$BENCH_WORK/probe.node"; tail -20 "$BENCH_WORK/probe.node.err" | sed 's/^/PROBE nodeerr| /'
cli=$WT_DIR/packages/cli/dist/main.js
n=$ZB_APP/probe-native; mkdir -p "$n"
printf "import { WaClient } from 'zapo-js'\nconsole.log(typeof WaClient)\n" > "$n/warm.ts"
timeout -k 20 2400 $BENCH_NODE --max-old-space-size=12288 "$cli" build probe-native/warm.ts --backend c --provenance-sources -o "$BENCH_WORK/warm.bin" > "$BENCH_WORK/warm.log" 2>&1
echo "PROBE warm rc=$?"
src=$(find / -type f -path '*cdd1464f09f5*/src/client/coordinators/WaGroupCoordinator.ts' -not -path "$TREE/*" -not -path "$ZB_APP/probe*" 2>/dev/null | head -1)
[ -n "$src" ] || { echo "PROBE no provenance tree"; tail -15 "$BENCH_WORK/warm.log" | sed 's/^/PROBE warm| /'; exit 1; }
root=${src%/src/client/coordinators/WaGroupCoordinator.ts}; echo "PROBE provenance tree $root"
rel=$(realpath --relative-to="$n" "$root")
{ printf "import { WaClient } from 'zapo-js'\n"; sed "s#from './src/#from '$rel/src/#" "$BENCH_DIR/census-entries/narrowprobe.ts"; printf "if (typeof WaClient !== 'function') console.log('no client')\n"; } > "$n/probe.ts"
for be in c llvm; do
  SCRIPTC_NO_BIN_CACHE=1 timeout -k 20 2400 $BENCH_NODE --max-old-space-size=12288 "$cli" build probe-native/probe.ts --backend $be --provenance-sources -o "$BENCH_WORK/probe-$be.bin" > "$BENCH_WORK/probe-$be.log" 2>&1
  echo "PROBE build $be rc=$?"; grep -E 'error SC[0-9]+' "$BENCH_WORK/probe-$be.log" | head -8 | sed "s/^/PROBE $be| /"
  [ -x "$BENCH_WORK/probe-$be.bin" ] || { tail -15 "$BENCH_WORK/probe-$be.log" | sed "s/^/PROBE $be| /"; continue; }
  timeout 300 "$BENCH_WORK/probe-$be.bin" > "$BENCH_WORK/probe.$be" 2> "$BENCH_WORK/probe.$be.err"
  echo "PROBE run $be rc=$?"; sed "s/^/PROBE $be| /" "$BENCH_WORK/probe.$be"; tail -5 "$BENCH_WORK/probe.$be.err" | sed "s/^/PROBE ${be}err| /"
  diff "$BENCH_WORK/probe.node" "$BENCH_WORK/probe.$be" | sed "s/^/PROBE diff-$be| /"
done
