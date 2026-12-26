#!/bin/bash
# build.sh <store> <backend c|llvm> <outdir> [variant plain|census] [tag]    env: SCC_CLI, EXTRA_ARGS (extra scriptc flags, e.g. --layout-profile), SCRIPTC_PROF_CFLAGS (kept)
# Builds the messaging bench of <store> with the scriptc CLI at $SCC_CLI. SCRIPTC_CACHE_DIR (set by the caller) makes the second variant of the same
# (sha, program, codegen flags) re-run only the C compiler: SCRIPTC_PROF_CFLAGS is not part of the lowering key. The binary is written to
# <outdir>/messaging-<store>-<backend>[-census].bin through ONE fixed build path (the cache key includes -o), then copied.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
S=${1:?store}; BE=${2:?backend}; O=${3:?outdir}; VAR=${4:-plain}; TAG=${5:-}
: "${SCC_CLI:?path of packages/cli/dist/main.js}"
mkdir -p "$O"
extra=(); [ "$S" = mysql ] && extra=(--npm-static mysql2)
if [ "$VAR" = census ]; then
  D=$BENCH_ROOT/tests/perf/dyncensus
  export SCRIPTC_PROF_CFLAGS="${SCRIPTC_PROF_CFLAGS:-} -include $D/scr_dyn_census.h -include $D/scr_str_census.h -I$D -DSCR_DYNCEN_ARM=64 -DSCR_STRCEN_ARM=64 -DSCR_DYNCEN_PSLOTS=4194304"
fi
suffix="$TAG"; [ "$VAR" = census ] && suffix="-census$TAG"
BUILD=$O/build/messaging-$S-$BE$suffix.bin; mkdir -p "$O/build"
cd "$ZB_APP"
export SCRIPTC_FRAME_STAT=$O/frames-$S-$BE.jsonl SCRIPTC_NO_BUILD_CACHE=1; rm -f "$SCRIPTC_FRAME_STAT"
s=$(date +%s)
set +e
$BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$SCC_CLI" build "tree/packages/fake-server/bench-messaging-$S/messaging.bench.ts" --backend "$BE" --provenance-sources ${EXTRA_ARGS:-} "${extra[@]}" -o "$BUILD" > "$O/messaging-$S-$BE$suffix.build.log" 2>&1
rc=$?
set -e
secs=$(( $(date +%s) - s ))
[ -f "$SCRIPTC_FRAME_STAT" ] && gzip -9c "$SCRIPTC_FRAME_STAT" | base64 -w 400 | sed "s/^/FRAMEGZ $S /"
# the emitted units, hashed with the two checkouts' and the two arms' paths made the same
for f in "$O"/build/*.c "$O"/build/*.h "$O"/build/*.ll; do [ -f "$f" ] && echo "EMITTED $S-$BE$suffix ${f##*/} $(sed -e "s#/wt-base/#/wt/#g" -e "s#/out/\(base\|cand\)/#/out/X/#g" "$f" | sha256sum | cut -c1-64) $(wc -c < "$f")"; done
echo "rc=$rc secs=$secs variant=$VAR" | tee -a "$O/messaging-$S-$BE$suffix.build.log"
[ $rc -eq 0 ] && cp "$BUILD" "$O/messaging-$S-$BE$suffix.bin"
echo "$S $BE $VAR$TAG rc=$rc build_secs=$secs" >> "$O/build-summary.txt"
exit $rc
