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
    mkdir -p "$BENCH_WORK/c"; tar -C "$o/build" --exclude='*.bin' -czf "$BENCH_WORK/c/c-$side.tar.gz" . ;;
  marg)
    echo "MARGCPU job=$MARG_JOB model=$(lscpu | sed -n 's/^Model name: *//p')" | tee "$BENCH_WORK/marg-$MARG_JOB.txt"
    sizes=${MARG:-2000+4000}; arms=()
    [ "${NODE_REF:-true}" = true ] && arms+=(node)
    for s in base cand; do chmod +x "$BENCH_WORK/out/$s/$bin"; arms+=("$s:$BENCH_WORK/out/$s/$bin"); done
    # LAB (byte copy): the copy arm must copy, or the pairs time nothing
    if [ "${SCRIPTC_BYTECOPY:-}" = 1 ]; then
      . "$BENCH_DIR/harness/bcgate.sh"
      [ "$store" = memory ] || $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store"
      (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=200 SCRIPTC_BYTECOPY_STATS=$ART/bc.txt "$BENCH_WORK/out/cand/$bin" > /dev/null)
      bc_gate 1 "$ART/bc.txt" "$ART" | tee -a "$BENCH_WORK/marg-$MARG_JOB.txt"; [ "${PIPESTATUS[0]}" = 0 ] || exit 1
    fi
    $BENCH_NODE "$BENCH_DIR/harness/marg.mjs" "${sizes//+/,}" "$MARG_PAIRS" "$store" "${arms[@]}" | tee -a "$BENCH_WORK/marg-$MARG_JOB.txt" ;;
  extra)
    o=$BENCH_WORK/out/$side; x=$o/x-$kind.bin; mkdir -p "$o"
    if [ "$kind" = asan ]; then
      EXTRA_ARGS="--sanitize" SCC_CLI=$WT_DIR/packages/cli/dist/main.js bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -asan
      x=$o/messaging-$store-$BACKEND-asan.bin
    else
      mkdir -p "$o/build"; tar -C "$o/build" -xzf "$BENCH_WORK/c/c-$side.tar.gz"
      case "$kind" in dbg) f="-g -fno-inline" ;; prof) f="-g" ;; audit) f="-DSCR_RC_AUDIT" ;; arrcen) f="-g"; [ "$side" = cand ] || exit 0; python3 "$BENCH_DIR/harness/arrcen/frames.py" "$o/build" ;; *) echo "unknown extra: $kind"; exit 2 ;; esac
      (cd "$ZB_APP" && SCRIPTC_PROF_CFLAGS="${SCRIPTC_PROF_CFLAGS:-} $f" $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$o"/build/*.keep.json | head -1)" --from-kept -o "$x")
    fi
    run() { local n=$1; shift; (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$n ZAPO_BENCH_SCENARIOS=${SPLIT_SCEN:-send_group} "$@"); }
    case "$kind" in
      arrcen)
        A=$BENCH_DIR/harness/arrcen
        # control: two equal arrays, one reordered; arrays held by a frame across an await, one read afterwards
        mkdir -p "$o/ctl"; cp "$A/control.ts" "$ZB_APP/arrcen-control.ts"
        (cd "$ZB_APP" && SCRIPTC_PROF_CFLAGS=-g $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build arrcen-control.ts --backend c -o "$o/ctl/ctl.bin" > "$o/ctl/build.log" 2>&1) || { tail -20 "$o/ctl/build.log"; exit 1; }
        python3 "$A/frames.py" "$o/ctl"
        (cd "$ZB_APP" && SCRIPTC_PROF_CFLAGS=-g $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$o"/ctl/*.keep.json | head -1)" --from-kept -o "$o/ctl/ctl2.bin")
        SCR_ARRCEN=$ART/ac-control.txt "$o/ctl/ctl2.bin"; python3 "$A/symb.py" "$o/ctl/ctl2.bin" "$ART/ac-control.txt" | sed 's/^/CTL /'
        for scen in send_1to1 send_group; do for fl in ${INFLIGHT:-none}; do
          [ "$store" = memory ] || $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store"
          (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=3000 ZAPO_BENCH_SCENARIOS=$scen SCR_ARRCEN=$ART/ac-$scen-$fl.txt "$x" > /dev/null 2> "$ART/ac-$scen-$fl.err") || { echo "ARRCEN $scen $fl FAILED"; tail -5 "$ART/ac-$scen-$fl.err"; continue; }
          python3 "$A/symb.py" "$x" "$ART/ac-$scen-$fl.txt" | sed "s/^/AC $scen $fl /"
        done; done ;;
      dbg)
        for n in 100 200; do SCRIPTC_BYTECOPY_STATS=$ART/bc-$side-$n run "$n" valgrind --tool=callgrind --compress-strings=no --compress-pos=no --callgrind-out-file="$ART/cg-$side-$n" "$x" > /dev/null; echo "SPLIT $side dbg msgs=$n $(grep -m1 '^summary' "$ART/cg-$side-$n")"; [ -f "$ART/bc-$side-$n" ] && echo "BCRECV $side msgs=$n $(tail -n 1 "$ART/bc-$side-$n")"; callgrind_annotate --threshold=100 "$ART/cg-$side-$n" > "$ART/ann-$side-$n"; done; python3 "$BENCH_DIR/harness/irmarg.py" "$side" "$ART/ann-$side-100" "$ART/ann-$side-200" ;;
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
