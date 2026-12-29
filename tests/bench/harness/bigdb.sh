#!/bin/bash
# LAB (ram10): bigdb.ts built by both trees, run paired on one machine (base first in odd rounds). Env: WT_DIR, WT_BASE_DIR, BENCH_NODE, BENCH_WORK, BENCH_DIR.
set -eu
o=$BENCH_WORK/bigdb; mkdir -p "$o"
src=tests/fixtures/sqlite-idle/bigdb.ts
for side in cand base; do
  t=$WT_DIR; [ $side = base ] && t=$WT_BASE_DIR
  cp "$BENCH_DIR/harness/bigdb.ts" "$WT_DIR/$src"
  ( cd "$WT_DIR" && $BENCH_NODE "$t/packages/cli/dist/main.js" build "$src" -o "$o/$side" ) > "$o/$side.build.log" 2>&1 || { tail -20 "$o/$side.build.log"; exit 1; }
done
"$o/base" "$o/seed.db" make
echo "BIGDB bytes=$(stat -c %s "$o/seed.db")"
for round in 1 2 3 4; do
  if [ $((round % 2)) = 1 ]; then order="base cand"; else order="cand base"; fi
  for side in $order; do
    rm -f "$o/run.db"*; cp "$o/seed.db" "$o/run.db"
    "$o/$side" "$o/run.db" run 10 10000 | sed "s/^/$side round=$round /"
  done
done
