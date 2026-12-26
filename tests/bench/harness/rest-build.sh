#!/bin/bash
# rest-build.sh <backend> <outdir>   (SCC_CLI = the compiler's packages/cli/dist/main.js)
# Builds the REST app (tests/bench/rest/zapo-rest-mysql.ts, the user's app, never edited here) with the rig's dependencies installed beside it
# (tests/driver-rigs/package.json + lockfile, the same pins the box's rmy dir uses). Output: <outdir>/zapo-rest-mysql-<backend>.bin and .build.log
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
BE=${1:?backend}; O=${2:?outdir}; TAG=${3:-}; : "${SCC_CLI:?}"
APP=$BENCH_DIR/rest/zapo-rest-mysql.ts
[ -f "$APP" ] || { echo "tests/bench/rest/zapo-rest-mysql.ts is not in the repo: add the REST app copy first (see tests/bench/README.md)"; exit 2; }
R=$BENCH_WORK/rest; mkdir -p "$R" "$O"
if [ ! -d "$R/node_modules" ]; then
  cp $BENCH_ROOT/tests/driver-rigs/package.json $BENCH_ROOT/tests/driver-rigs/pnpm-lock.yaml $BENCH_ROOT/tests/driver-rigs/tsconfig.json "$R/"
  ( cd "$R" && pnpm install --frozen-lockfile --ignore-workspace --ignore-scripts --config.strict-dep-builds=false )
fi
cp "$APP" "$R/zapo-rest-mysql.ts"
cd "$R"
s=$(date +%s); set +e
$BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-12288} "$SCC_CLI" build zapo-rest-mysql.ts --provenance-sources --npm-static mysql2 ${EXTRA_ARGS:-} --backend "$BE" -o "$O/build-$BE$TAG.bin" > "$O/zapo-rest-mysql-$BE$TAG.build.log" 2>&1
rc=$?; set -e
secs=$(( $(date +%s) - s ))
echo "rc=$rc secs=$secs" | tee -a "$O/zapo-rest-mysql-$BE$TAG.build.log"
[ $rc -eq 0 ] && cp "$O/build-$BE$TAG.bin" "$O/zapo-rest-mysql-$BE$TAG.bin"
echo "rest $BE$TAG rc=$rc build_secs=$secs" >> "$O/build-summary.txt"
# LAB: section sizes and the number of inline member-compare sites of the emitted program
if [ $rc -eq 0 ]; then
  { echo "LABSIZE rest $(basename "$(dirname "$(dirname "$SCC_CLI")")") $(size "$O/build-$BE$TAG.bin" | tail -1)"
    echo "LABSITES rest $(cat "$O"/*.c 2>/dev/null | grep -o 'scr_dyn_member_num_eq(' | wc -l) $SCC_CLI"; } | tee -a "$O/build-summary.txt"
  echo "LABBUF rest $(cat "$O"/*.c 2>/dev/null | grep -oE 'scr_dyn_invoke[a-z_]*\([A-Za-z0-9_]+, "(asciiSlice|base64Slice|base64urlSlice|latin1Slice|hexSlice|ucs2Slice|utf8Slice|toString|read[A-Za-z0-9]*(LE|BE)|readUInt8|readInt8|subarray|slice)"' | sed 's/.*, //' | sort | uniq -c | tr -d '\n')"  | tee -a "$O/build-summary.txt"
fi
exit $rc
