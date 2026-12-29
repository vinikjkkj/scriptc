#!/bin/bash
# LAB ONLY (lab/fastpass-rig, never lands). job.sh <program> <kind>
#   prof:   one CPU profile of the frontend of WT (stops after validate), planted 5 s busy loop as control.
#   census: counters of the client child lookups and of canDynCheckTo (patched dist), frontend only.
#   time:   full builds of base, cand and base again on this one machine, order rotated by REP; prints wall, CPU, peak RSS and the hash of the emitted text.
set -u
H=$(cd "$(dirname "$0")" && pwd); . "$H/../env.sh"
program=${1:?program}; kind=${2:?kind}
BE=${BACKEND:-c}; O=$BENCH_WORK/fp; mkdir -p "$O"
if [ "$program" = rest ]; then
  R=$BENCH_WORK/rest; mkdir -p "$R"
  cp $BENCH_ROOT/tests/driver-rigs/{package.json,pnpm-lock.yaml,tsconfig.json} "$R/"
  ( cd "$R" && pnpm install --frozen-lockfile --ignore-workspace --ignore-scripts --config.strict-dep-builds=false > /dev/null ) || exit 1
  cp "$BENCH_DIR/rest/zapo-rest-mysql.ts" "$R/"
  DIR=$R; ENTRY=zapo-rest-mysql.ts; EXTRA=(--npm-static mysql2)
elif [ "$program" = zapo-core ]; then
  Z=$BENCH_WORK/zcore; mkdir -p "$Z"; cp "$H"/../restprof/rigs/{package.json,pnpm-lock.yaml,tsconfig.json,zapo-core.ts} "$Z/"
  ( cd "$Z" && pnpm install --frozen-lockfile --ignore-workspace --ignore-scripts --config.strict-dep-builds=false > /dev/null ) || exit 1
  DIR=$Z; ENTRY=zapo-core.ts; EXTRA=(--npm-static mysql2)
else
  S=${program#messaging-}
  bash "$BENCH_DIR/harness/mkbench.sh" "$S" messaging || exit 1
  DIR=$ZB_APP; ENTRY=tree/packages/fake-server/bench-messaging-$S/messaging.bench.ts; EXTRA=(); [ "$S" = mysql ] && EXTRA=(--npm-static mysql2)
fi
cd "$DIR" || exit 1
cli() { echo "$1/packages/cli/dist/main.js"; }
NODEF=(--max-old-space-size=12288)
lscpu | sed -n 's/^Model name: */CPU /p'
case "$kind" in
  prof)
    export SCRIPTC_NO_CACHE=1
    FEONLY=1 RP_BUSY_MS=5000 node "${NODEF[@]}" --cpu-prof --cpu-prof-interval=5000 --cpu-prof-dir="$O/prof" --import "$H/preload.mjs" "$(cli "$WT")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/x.bin" > "$O/prof.log" 2>&1
    echo "prof rc=$?"; grep '^RPPHASE' "$O/prof.log"; tail -3 "$O/prof.log"
    python3 "$H/report.py" "$O/prof" "$O/nocov" "$program" ;;
  census)
    export SCRIPTC_NO_CACHE=1
    python3 "$H/patch-dist.py" "$WT" || exit 1
    FEONLY=1 node "${NODEF[@]}" --import "$H/preload.mjs" --import "$H/census.mjs" "$(cli "$WT")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/x.bin" > "$O/census.log" 2>&1
    echo "census rc=$?"; grep -E '^(RPPHASE|CENSUS)' "$O/census.log"; tail -3 "$O/census.log" ;;
  time)
    export SCRIPTC_NO_CACHE=1
    arms=(base cand base2); r=$(( ${REP:-1} % 3 )); arms=("${arms[@]:$r}" "${arms[@]:0:$r}")
    one() { # <label> <tree>
      local out=$O/out; rm -rf "$out" "$O/cache"; mkdir -p "$out"
      SCRIPTC_CACHE_DIR=$O/cache /usr/bin/time -f "TIMEFMT %e %U %S %M" -o "$O/t.txt" node "${NODEF[@]}" --import "$H/preload.mjs" "$(cli "$2")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --keep-c --backend "$BE" -o "$out/x.bin" > "$O/$1.log" 2>&1
      local rc=$?
      read -r _ e u s m < <(grep TIMEFMT "$O/t.txt")
      local h n
      n=$(cd "$out" && find . -type f ! -name x.bin | wc -l)
      h=$(cd "$out" && find . -type f ! -name x.bin -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)
      echo "FPTIME program=$program be=$BE rep=${REP:-1} arm=$1 rc=$rc wall_s=$e user_s=$u sys_s=$s peak_kb=$m text_files=$n text_hash=$h bin_bytes=$(stat -c %s "$out/x.bin" 2>/dev/null)"
      (cd "$out" && find . -type f ! -name x.bin -printf '%p %s\n' | LC_ALL=C sort | head -8 | sed "s/^/FPFILE $1 /")
      grep '^RPPHASE' "$O/$1.log" | sed "s/^/FPPHASE arm=$1 /"
    }
    # one untimed frontend pass first: it fetches the provenance sources, which would otherwise be paid by the first arm
    FEONLY=1 SCRIPTC_CACHE_DIR=$O/cache0 node "${NODEF[@]}" --import "$H/preload.mjs" "$(cli "$WT_BASE")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/warm.bin" > "$O/warm.log" 2>&1
    echo "warm rc=$?"
    for a in "${arms[@]}"; do case $a in cand) one $a "$WT" ;; *) one $a "$WT_BASE" ;; esac; done ;;
  *) echo "unknown kind $kind"; exit 2 ;;
esac
