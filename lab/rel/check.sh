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
