#!/bin/bash
# LAB: extract.sh <program>: build it once with the units kept, print toPacket, and keep the units (compressed) as an artifact.
set -u
program=${1:?}; o=$BENCH_WORK/out/cand; ART=$BENCH_WORK/artifacts; mkdir -p "$o" "$ART"
if [ "$program" = rest ]; then
  SCC_CLI=$WT_DIR/packages/cli/dist/main.js bash "$BENCH_DIR/harness/rest-build.sh" "$BACKEND" "$o" || exit 1
  d=$o
else
  store=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging || exit 1
  $BENCH_NODE "$BENCH_DIR/harness/ladder-pace.mjs" "$TREE/packages/fake-server/bench-messaging-$store" || exit 1
  SCC_CLI=$WT_DIR/packages/cli/dist/main.js bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain || exit 1
  d=$o/build
fi
ls -l "$d" "$o"
if [ -n "${SCRIPTC_CALLREUSE:-}" ]; then grep -h "^CALLREUSE" "$o"/*.log "$d"/*.log 2>/dev/null | sort -u | tee "$ART/callreuse-$program.txt"; exit 0; fi
k=$(ls "$d"/*.keep.json | head -1); echo "keep: $k"
python3 -I "$BENCH_DIR/harness/extract.py" "$d" > "$ART/extract-$program-$BACKEND.txt"
grep -c . "$ART/extract-$program-$BACKEND.txt"
( cd "$d" && tar -czf "$ART/kept-$program-$BACKEND.tgz" $(ls *.ll *.c *.scrh *.keep.json 2>/dev/null) ) || exit 1
ls -l "$ART"
