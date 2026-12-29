#!/bin/bash
# LAB (ram10): bigdb.ts built by both trees (`build`), run paired on one machine (`run`, base first in odd rounds). Env: BIGDB_OUT; build: WT_DIR, WT_BASE_DIR, BENCH_NODE.
set -eu
o=${BIGDB_OUT:?}; mkdir -p "$o"
if [ "$1" = build ]; then
  src=tests/fixtures/sqlite-idle/bigdb.ts
  for side in cand base; do
    t=$WT_DIR; [ $side = base ] && t=${WT_BASE_DIR:?}
    cp "$BENCH_DIR/harness/bigdb.ts" "$WT_DIR/$src"
    ( cd "$WT_DIR" && $BENCH_NODE "$t/packages/cli/dist/main.js" build "$src" -o "$o/bigdb-$side.bin" ) > "$o/bigdb-$side.build.log" 2>&1 || { tail -20 "$o/bigdb-$side.build.log"; exit 1; }
  done
  exit 0
fi
chmod +x "$o/bigdb-base.bin" "$o/bigdb-cand.bin"
"$o/bigdb-base.bin" "$o/seed.db" make
echo "BIGDB bytes=$(stat -c %s "$o/seed.db")"
for round in 1 2 3 4; do
  if [ $((round % 2)) = 1 ]; then order="base cand"; else order="cand base"; fi
  for side in $order; do
    rm -f "$o/run.db"*; cp "$o/seed.db" "$o/run.db"
    "$o/bigdb-$side.bin" "$o/run.db" run 10 10000 | sed "s/^/$side round=$round /"
  done
done
