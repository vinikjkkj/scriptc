#!/bin/bash
# lab only: the release rehearsal of 0.3.0. $RUNNER_TEMP/rc holds the dry run's tarballs and consumer tree.
set -uo pipefail
R=$RUNNER_TEMP; OUT=$R/out; mkdir -p "$OUT"
new=$(find "$R/rc/consumer/node_modules/@scriptc-fork/scriptc" -path '*/dist/main.js' | head -1)
echo "new cli: $new"; node "$new" --version
mkdir -p "$R/old" && (cd "$R/old" && npm init -y >/dev/null && npm i --no-audit --no-fund @scriptc-fork/scriptc@0.2.0 >/dev/null)
old=$R/old/node_modules/@scriptc-fork/scriptc/dist/main.js
echo "old cli: $old"; node "$old" --version
echo "== PROBES"
node lab/rel/check.mjs "$PWD/lab/rel/$1" old="$old" new="$new" 2>&1 | tee "$OUT/rows.txt"
echo "== REPRODUCIBLE: the same source built twice by the same CLI, apart"
for b in c llvm; do for i in 1 2; do rm -rf "$R/repro$i"; mkdir -p "$R/repro$i"; cp tests/corpus/26750-* "$R/repro$i/p.ts"; node "$new" build "$R/repro$i/p.ts" --backend $b -o "$R/repro$i/p.bin" >/dev/null 2>&1; done
  cmp -s "$R/repro1/p.bin" "$R/repro2/p.bin" && echo "REPRO $b identical $(sha256sum < "$R/repro1/p.bin" | cut -c1-16)" || echo "REPRO $b differs"; done
echo "== BASELINE: x86-64-v2 instructions in a program built by each"
printf 'let s = 0; for (let i = 0; i < 100; i++) s += Math.floor(i / 7 + process.argv.length); console.log(s);\n' > "$R/fl.ts"
for n in old new; do c=$old; [ $n = new ] && c=$new; node "$c" build "$R/fl.ts" -o "$R/fl-$n" >/dev/null 2>&1; echo "BASELINE $n roundsd=$(objdump -d "$R/fl-$n" | grep -c roundsd) popcnt=$(objdump -d "$R/fl-$n" | grep -c popcnt)"; done
echo "== DIAGNOSTICS of the probes, candidate CLI, C, no flag"
for f in lab/rel/probes/e0* lab/rel/probes/p0* tests/corpus/26732-* tests/corpus/27997-*; do rm -rf "$R/diag"; mkdir -p "$R/diag"; cp "$f" "$R/diag/"; mkdir -p "$R/diag/tests"; cp -r tests/fixtures "$R/diag/tests/"; node "$new" build "$R/diag/$(basename "$f")" -o "$R/diag/bin" > "$R/diag/log" 2>&1; echo "DIAG $(basename "$f") rc=$? $(grep -E 'SC[0-9]{4}' "$R/diag/log" | head -3 | tr '\n' ' ' | head -c 400)"; done
