#!/bin/bash
# split.sh <build <side>|marg|extra <side> <kind>> <program>: the steps of a split marginal run (bench.yml input split=JxP).
#   build: the plain binary of one side, plus its emitted C (what --from-kept needs) as an archive.
#   marg:  P pairs on this one machine (job MARG_JOB), both binaries from the build jobs.
#   extra: dbg (callgrind at 100 and 200 group messages), prof (3 perf records) and audit (live counts) start from the emitted C, so only the
#          C compiler runs; asan is a full build (--from-kept refuses to add --sanitize to a kept build).
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
step=${1:?step}; shift
if [ "$step" != marg ]; then side=${1:?side}; shift; fi
if [ "$step" = extra ]; then kind=${1:?kind}; shift; fi
program=${1:?program}; store=${program#messaging-}
[ "$program" != rest ] || { echo "split runs are for the messaging programs"; exit 2; }
ART=$BENCH_WORK/artifacts; mkdir -p "$ART" "$BENCH_WORK/out"
IFS=';' read -ra _kv <<< "${EXTRA_ENV:-}"
for _p in "${_kv[@]}"; do
  [ -z "$_p" ] && continue
  _k=${_p%%=*}; _v=${_p#*=}
  [[ "$_k" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || { echo "extra_env: bad key '$_k'"; exit 2; }
  _v=${_v//@LAB@/${WT_DIR:-}}; _v=${_v//@OUT@/$ART}; _v=${_v//@BENCHSRC@/$BENCH_ROOT}
  export "$_k=$_v"; echo "extra_env: $_k=$_v"
done
bash "$BENCH_DIR/harness/mkbench.sh" "$store" messaging
bin=messaging-$store-$BACKEND.bin
case "$step" in
  build)
    o=$BENCH_WORK/out/$side
    SCC_CLI=$WT_DIR/packages/cli/dist/main.js bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain
    # lab/dynmysql: LABPATCH=exact: cand's kept C gets the hand patch (patch-exact.py); BOTH sides are then rebuilt from their kept C
    if [ "${LABPATCH:-}" = exact ] || [ "${LABPATCH:-}" = flat ] || [ "${LABPATCH:-}" = count ]; then
      if [ "$side" = cand ] && [ "$LABPATCH" = exact ]; then python3 -I "$BENCH_DIR/harness/patch-exact.py" x "$o/build"; fi
      if [ "$side" = cand ] && [ "$LABPATCH" = flat ]; then python3 -I "$BENCH_DIR/harness/patch-flat.py" "$o/build"; fi
      if [ "$side" = cand ] && [ "$LABPATCH" = count ]; then python3 -I "$BENCH_DIR/harness/patch-count.py" "$o/build"; fi
      (cd "$ZB_APP" && $BENCH_NODE --max-old-space-size=${NODE_HEAP_MB:-7000} "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$o"/build/*.keep.json | head -1)" --from-kept -o "$o/$bin")
      sha256sum "$o/$bin"
    fi
    # lab/dynmysql: LABGREP=<regex>: which functions of the emitted C have a line that matches
    if [ -n "${LABGREP:-}" ]; then
      awk -v re="$LABGREP" '/^[A-Za-z].*[{]/ { fn = $0 } $0 ~ re && !seen[fn]++ { print "LABGREP " substr(fn, 1, 200) } END { print "LABGREP done" }' "$o"/build/*.c
    fi
    [ -z "${NUMLOOP_LOG:-}" ] || { cut -c1-900 "$NUMLOOP_LOG" 2>/dev/null | head -20; echo "NUMLOOP done"; }
    mkdir -p "$BENCH_WORK/c"; tar -C "$o/build" --exclude='*.bin' -czf "$BENCH_WORK/c/c-$side.tar.gz" . ;;
  marg)
    echo "MARGCPU job=$MARG_JOB model=$(lscpu | sed -n 's/^Model name: *//p')" | tee "$BENCH_WORK/marg-$MARG_JOB.txt"
    sizes=${MARG:-2000+4000}; arms=()
    [ "${NODE_REF:-true}" = true ] && arms+=(node)
    export LABOUT=$BENCH_WORK/lab-exits.txt; : > "$LABOUT"
    for s in base cand; do chmod +x "$BENCH_WORK/out/$s/$bin"; arms+=("$s:$BENCH_WORK/out/$s/$bin"); done
    $BENCH_NODE "$BENCH_DIR/harness/marg.mjs" "${sizes//+/,}" "$MARG_PAIRS" "$store" "${arms[@]}" | tee -a "$BENCH_WORK/marg-$MARG_JOB.txt"
    if [ -n "${LABPATCH:-}" ]; then
      # every process of the patched binary appended one line at exit: the sum over the whole run
      awk '{ n++; for (i = 2; i <= NF; i++) { split($i, a, "="); if (!(a[1] in t)) k[++m] = a[1]; t[a[1]] += a[2] } } END { printf "LABEXITS procs=%d", n; for (i = 1; i <= m; i++) printf " %s=%.0f", k[i], t[k[i]]; print "" }' "$LABOUT" | tee -a "$BENCH_WORK/marg-$MARG_JOB.txt"
      if [ "$MARG_JOB" = 1 ]; then
        LABOUT=$BENCH_WORK/lab-contents.txt $BENCH_NODE "$BENCH_DIR/harness/contents.mjs" 3 "$store" node "base:$BENCH_WORK/out/base/$bin" "cand:$BENCH_WORK/out/cand/$bin" | tee -a "$BENCH_WORK/marg-$MARG_JOB.txt"
      fi
    fi ;;
  extra)
    o=$BENCH_WORK/out/$side; x=$o/x-$kind.bin; mkdir -p "$o"
    if [ "$kind" = asan ]; then
      EXTRA_ARGS="--sanitize" SCC_CLI=$WT_DIR/packages/cli/dist/main.js bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -asan
      x=$o/messaging-$store-$BACKEND-asan.bin
    else
      mkdir -p "$o/build"; tar -C "$o/build" -xzf "$BENCH_WORK/c/c-$side.tar.gz"
      case "$kind" in dbg) f="-g -fno-inline" ;; prof) f="-g" ;; audit) f="-DSCR_RC_AUDIT" ;; *) echo "unknown extra: $kind"; exit 2 ;; esac
      (cd "$ZB_APP" && SCRIPTC_PROF_CFLAGS="${SCRIPTC_PROF_CFLAGS:-} $f" $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$o"/build/*.keep.json | head -1)" --from-kept -o "$x")
    fi
    run() { local n=$1; shift; (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$n ZAPO_BENCH_SCENARIOS=send_group "$@"); }
    case "$kind" in
      dbg)
        for n in 100 200; do run "$n" valgrind --tool=callgrind --compress-strings=no --compress-pos=no --callgrind-out-file="$ART/cg-$side-$n" "$x" > /dev/null; echo "SPLIT $side dbg msgs=$n $(grep -m1 '^summary' "$ART/cg-$side-$n")"; done ;;
      prof)
        for r in 1 2 3; do
          run 4000 sudo -E perf record -F 1999 -o "$o/perf-$r.data" "$x" > /dev/null
          sudo perf report -i "$o/perf-$r.data" --no-children --sort sym -F overhead,period,sym --percent-limit 0.01 2>/dev/null > "$ART/perf-$side-$r.txt"
          echo "SPLIT $side prof rep=$r $(grep -m1 'Event count' "$ART/perf-$side-$r.txt")"
        done ;;
      audit | asan)
        for n in 100 200; do
          rc=0; run "$n" env ASAN_OPTIONS=detect_leaks=0 "$x" > /dev/null 2> "$ART/$kind-$side-$n.err" || rc=$?
          echo "SPLIT $side $kind msgs=$n exit=$rc $(grep -iE 'leak|audit|live|ERROR' "$ART/$kind-$side-$n.err" | tail -6 | tr '\n' ' ')"
        done ;;
    esac ;;
  *) echo "unknown step: $step"; exit 2 ;;
esac
