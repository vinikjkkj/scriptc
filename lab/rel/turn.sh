#!/bin/bash
# lab only: turn-copy rows built by the installed tarballs, then again with every window open and the copy counters written.
set -uo pipefail
R=$RUNNER_TEMP
new=$(find "$R/rc/consumer/node_modules/@scriptc-fork/scriptc" -path '*/dist/main.js' | head -1)
echo "== TURN ROWS (shipped minimum)"
node lab/rel/check.mjs "$PWD/lab/rel/turn.lst" installed="$new"
for d in $(grep turncopy lab/rel/turn.lst); do
  for b in c llvm; do
    export SCRIPTC_BYTECOPY_MIN=0 SCRIPTC_BYTECOPY_STATS="$R/stats-$(basename "$d")-$b.txt"
    node "$new" build "$d/main.cjs" --backend $b -o "$R/turn-$b.exe" > "$R/build.txt" 2>&1 && "$R/turn-$b.exe" > "$R/turn.out"
    echo "TURNJUDGE $(basename "$d") $b: $(grep -iE 'turncopy|turn copy|bytecopy|byte copy' "$R/build.txt" | head -4 | tr '\n' ' ' | head -c 500)"
    node "$d/main.cjs" > "$R/node.out"
    cmp -s "$R/turn.out" "$R/node.out" && v=SAME || v=DIFF
    echo "TURN $(basename "$d") $b min=0 $v counters: $(tr '\n' ' ' < "$SCRIPTC_BYTECOPY_STATS" 2>/dev/null | head -c 600)"
  done
done
