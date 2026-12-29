#!/bin/bash
# LAB ONLY (lab/fastpass-rig, never lands). job.sh <program> <kind>
#   prof:   one CPU profile of the frontend of WT (stops after validate), planted 5 s busy loop as control.
#   census: counters of the client child lookups and of canDynCheckTo (patched dist), frontend only.
#   time:   full builds of base, cand and base again on this one machine, order rotated by REP; prints wall, CPU, peak RSS and the hash of the emitted text.
set -u
H=$(cd "$(dirname "$0")" && pwd); . "$H/../env.sh"
program=${1:?program}; kind=${2:?kind}
BE=${BACKEND:-c}; O=$BENCH_WORK/fp; mkdir -p "$O"
if [ "$kind" = split ]; then OUT=$O PAIRS=42 SMALL_PROGRAMS=hello SMALL_BACKENDS=$REP PROF=1 python3 "$H/small.py" 2>&1 | tee "$O/split.log"; exit "${PIPESTATUS[0]}"; fi
if [ "$kind" = dist ]; then # the built JavaScript of the two trees, file by file; types (.d.ts) and maps are reported, not compared
  ls_dist() { ( cd "$1" && find packages/*/dist -type f ! -name '*.tsbuildinfo' | LC_ALL=C sort ); }
  cmp_dist() { # <a> <b>: prints every JavaScript (and other non-type) file that differs or exists on one side only
    diff <(ls_dist "$1") <(ls_dist "$2") | grep '^[<>]'
    ls_dist "$1" | while read -r f; do case $f in *.d.ts|*.map) continue ;; esac; [ -f "$2/$f" ] && ! cmp -s "$1/$f" "$2/$f" && echo "DIFF $f"; done; }
  n=$(ls_dist "$WT" | grep -c '\.js$'); d=$(cmp_dist "$WT_BASE" "$WT"); echo "FPDIST js_files=$n differing=$(printf '%s' "$d" | grep -c .)"; printf '%s\n' "$d" | head -20
  ls_dist "$WT" | while read -r f; do case $f in *.d.ts|*.map) cmp -s "$WT_BASE/$f" "$WT/$f" || echo "types-or-map differ $f" ;; esac; done | head -30
  # positive control: one appended line in a copy must be reported
  cp -r "$WT" "$O/planted"; echo '//planted' >> "$O/planted/packages/compiler/dist/ir/nodes.js"; echo "FPDIST planted differing=$(cmp_dist "$WT_BASE" "$O/planted" | grep -c .)"; exit 0; fi
if [ "$kind" = small ]; then OUT=$O PAIRS=42 python3 "$H/small.py" 2>&1 | tee "$O/small.log"; exit "${PIPESTATUS[0]}"; fi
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
ledger() { # <arm>: the hashes and the long spans of the compile-time ledger, when the compiler carries it
  [ -s "$O/$1.phases.jsonl" ] || return 0
  python3 - "$O/$1.phases.jsonl" "$program" "$1" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    d = json.loads(line)
    print(f"FPHASH program={sys.argv[2]} arm={sys.argv[3]} {json.dumps(d.get('hashes'), sort_keys=True)}")
    for x in sorted(d["spans"], key=lambda x: x["t0"]):
        if x["dt"] >= 3000: print(f"FPSPAN arm={sys.argv[3]} {x['name']} s={x['dt']/1000:.1f} excl={x['excl']/1000:.1f} rssMb={x['rssMb']} rt_s={x['rtMs']/1000:.1f}")
PY
}
cli() { echo "$1/packages/cli/dist/main.js"; }
NODEF=(--max-old-space-size=12288)
lscpu | sed -n 's/^Model name: */CPU /p'
case "$kind" in
  prof)
    export SCRIPTC_NO_CACHE=1
    FEONLY=1 RP_BUSY_MS=5000 node "${NODEF[@]}" --cpu-prof --cpu-prof-interval=5000 --cpu-prof-dir="$O/prof" --import "$H/preload.mjs" "$(cli "$WT")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/x.bin" > "$O/prof.log" 2>&1
    echo "prof rc=$?"; grep '^RPPHASE' "$O/prof.log"; tail -3 "$O/prof.log"
    python3 "$H/report.py" "$O/prof" "$O/nocov" "$program" ;;
  reads)
    export SCRIPTC_NO_CACHE=1
    python3 "$H/patch-reads.py" "$WT" > "$O/patch.log" 2>&1 || { cat "$O/patch.log"; exit 1; }
    cat "$O/patch.log"
    FEONLY=1 node "${NODEF[@]}" --import "$H/preload.mjs" --import "$H/reads.mjs" "$(cli "$WT")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/x.bin" > "$O/reads.log" 2>&1
    echo "reads rc=$?"; grep -E '^(RPPHASE|READS)' "$O/reads.log"; tail -3 "$O/reads.log" ;;
  walks)
    export SCRIPTC_NO_CACHE=1
    python3 "$H/patch-walks.py" "$WT" || exit 1
    FEONLY=1 node "${NODEF[@]}" --import "$H/preload.mjs" --import "$H/walks.mjs" "$(cli "$WT")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/x.bin" > "$O/walks.log" 2>&1
    echo "walks rc=$?"; grep -E '^(RPPHASE|WALK)' "$O/walks.log"; tail -3 "$O/walks.log" ;;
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
      SCRIPTC_PHASE_TIMES=$O/$1.phases.jsonl SCRIPTC_CACHE_DIR=$O/cache /usr/bin/time -f "TIMEFMT %e %U %S %M" -o "$O/t.txt" node "${NODEF[@]}" --import "$H/preload.mjs" "$(cli "$2")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --keep-c --backend "$BE" -o "$out/x.bin" > "$O/$1.log" 2>&1
      local rc=$?
      read -r _ e u s m < <(grep TIMEFMT "$O/t.txt")
      local h n
      n=$(cd "$out" && find . -type f ! -name x.bin | wc -l)
      h=$(cd "$out" && find . -type f ! -name x.bin -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)
      echo "FPTIME program=$program be=$BE rep=${REP:-1} arm=$1 rc=$rc wall_s=$e user_s=$u sys_s=$s peak_kb=$m text_files=$n text_hash=$h bin_bytes=$(stat -c %s "$out/x.bin" 2>/dev/null)"
      (cd "$out" && find . -type f ! -name x.bin -printf '%p %s\n' | LC_ALL=C sort | head -8 | sed "s/^/FPFILE $1 /")
      grep '^RPPHASE' "$O/$1.log" | sed "s/^/FPPHASE arm=$1 /"
      ledger "$1"
    }
    # one untimed frontend pass first: it fetches the provenance sources, which would otherwise be paid by the first arm
    FEONLY=1 SCRIPTC_CACHE_DIR=$O/cache0 node "${NODEF[@]}" --import "$H/preload.mjs" "$(cli "$WT_BASE")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/warm.bin" > "$O/warm.log" 2>&1
    echo "warm rc=$?"
    # the vendored libraries are built once per tree, inside a first build: both trees get them before anything is timed
    W=$O/vendorwarm; mkdir -p "$W"; cp "$H/vendorwarm.ts" "$W/"
    for t in "$WT_BASE" "$WT"; do
      ( cd "$W" && SCRIPTC_NO_CACHE=1 node "${NODEF[@]}" "$(cli "$t")" build vendorwarm.ts --backend "$BE" -o "$W/w.bin" > "$W/w.log" 2>&1 ); echo "vendorwarm rc=$? $(ls "$t/packages/runtime/vendor/.cache" 2>/dev/null | tr '\n' ' ')"
    done
    vendor() { ls "$WT_BASE/packages/runtime/vendor/.cache" "$WT/packages/runtime/vendor/.cache" 2>/dev/null | md5sum | cut -c1-8; }
    for a in "${arms[@]}"; do v0=$(vendor); case $a in cand) one $a "$WT" ;; *) one $a "$WT_BASE" ;; esac; echo "FPVENDOR arm=$a before=$v0 after=$(vendor)"; done
    cp -r "$O/out" "$O/planted"; rm -f "$O/planted/x.bin"; h1=$(cd "$O/planted" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)
    echo x >> "$(ls "$O"/planted/*.keep.json | head -1)"; h2=$(cd "$O/planted" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)
    echo "FPPLANT untouched=$h1 planted=$h2" ;;
  check) # the memo check mode forced on (REP 1), then each planted stale answer (REP 2..6), each of which must fail
    export SCRIPTC_NO_CACHE=1
    modes=(1 plant:stdlib-global plant:json-override plant:accessor-slots plant:cjs-ts-file plant:require-spec)
    m=${modes[$(( ${REP:-1} - 1 ))]}
    FEONLY=1 SCRIPTC_CHECK_LOWER_MEMOS=$m node "${NODEF[@]}" --import "$H/preload.mjs" "$(cli "$WT")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/x.bin" > "$O/check.log" 2>&1
    echo "FPCHECK program=$program mode=$m rc=$? stale_lines=$(grep -c 'stale .* memo' "$O/check.log")"; grep '^RPPHASE' "$O/check.log"; grep -m2 'stale .* memo' "$O/check.log" | cut -c1-200; tail -3 "$O/check.log" | cut -c1-200 ;;
  hash) # emitted text only (needs the ledger in both trees): base, cand, and cand with the planted difference, which must change the hash
    export SCRIPTC_NO_CACHE=1 SCRIPTC_LAB_STOP=emit
    for a in base cand plant; do
      t=$WT; [ $a = base ] && t=$WT_BASE; pl=(); [ $a = plant ] && pl=(env SCRIPTC_PHASE_HASH_PLANT=1)
      SCRIPTC_PHASE_TIMES=$O/$a.phases.jsonl SCRIPTC_CACHE_DIR=$O/cache-$a "${pl[@]}" node "${NODEF[@]}" "$(cli "$t")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/x.bin" > "$O/$a.log" 2>&1
      echo "arm $a rc=$?"; grep -E '^LABSTOP' "$O/$a.log" | head -1; ledger $a
    done ;;
  preds) # buildgap: time of every whole-IR predicate and of the steps of the stretch, per phase, no profiler. REP as in gap.
    lane=nocache; [ "${REP:-1}" = 2 ] && lane=cache
    python3 "$H/patch-preds.py" "$WT" || exit 1
    if [ $lane = cache ]; then export SCRIPTC_CACHE_DIR=$O/cache; else export SCRIPTC_NO_CACHE=1; fi
    node "${NODEF[@]}" --import "$H/preds.mjs" "$(cli "$WT")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$O/x.bin" > "$O/preds.log" 2>&1
    echo "preds rc=$?"; grep -E '^PRED' "$O/preds.log" | sed "s|^|$program $BE $lane |"; tail -3 "$O/preds.log" ;;
  gap) # buildgap: the stretch between emission and clang. REP 1 = no cache (what a user runs by default), REP 2 = with SCRIPTC_CACHE_DIR
    lane=nocache; [ "${REP:-1}" = 2 ] && lane=cache
    for prof in 1 0; do
      out=$O/out; rm -rf "$out" "$O/cache"; mkdir -p "$out"
      if [ $lane = cache ]; then export SCRIPTC_CACHE_DIR=$O/cache; unset SCRIPTC_NO_CACHE; else export SCRIPTC_NO_CACHE=1; fi
      GAP_PROFILE=$prof GAP_PLANT_MS=$((prof * 5000)) GAP_OUT=$O/gap.cpuprofile node "${NODEF[@]}" --trace-gc --import "$H/gap.mjs" "$(cli "$WT")" build "$ENTRY" --provenance-sources "${EXTRA[@]}" --backend "$BE" -o "$out/x.bin" > "$O/gap$prof.log" 2>&1
      echo "gap prof=$prof rc=$?"
      grep -E '^(GAPMARK|GAPSTRETCH)' "$O/gap$prof.log" | sed "s/^/$program $BE $lane prof=$prof /"
      sed -n '/^GAPGC-WINDOW-OPEN/,/^GAPGC-WINDOW-CLOSE/p' "$O/gap$prof.log" | sed "s/^/$program $BE $lane prof=$prof /"
      (cd "$out" && find . -type f -printf '%p %s\n' | LC_ALL=C sort | sed "s/^/GAPFILE /")
    done
    python3 "$H/gapreport.py" "$O/gap.cpuprofile" "$program/$BE/$lane" ;;
  *) echo "unknown kind $kind"; exit 2 ;;
esac
