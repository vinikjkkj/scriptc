#!/bin/bash
# split.sh <build <side>|marg|extra <side> <kind>> <program>: the steps of a split marginal run (bench.yml input split=JxP).
#   build: the plain binary of one side, plus its emitted C (what --from-kept needs) as an archive.
#   marg:  P pairs on this one machine (job MARG_JOB), both binaries from the build jobs.
#   extra: dbg (callgrind at 100 and 200 group messages), prof (3 perf records) and audit (live counts) start from the emitted C, so only the
#          C compiler runs; asan is a full build (--from-kept refuses to add --sanitize to a kept build).
set -eu
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
step=${1:?step}; shift
if [ "$step" != marg ] && [ "$step" != ledger ] && [ "$step" != pace ]; then side=${1:?side}; shift; fi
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
    [ "$side" = off ] && export SCRIPTC_TURNCOPY=0
    export LAB_MODMAP=1
    SCC_CLI=$WT_DIR/packages/cli/dist/main.js bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain
    want=0; [ "$store" = redis ] && want=1
    python3 "$BENCH_DIR/harness/labpatch.py" "$o/build" "$want"
    (cd "$ZB_APP" && $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$o"/build/*.keep.json | head -1)" --from-kept -o "$o/$bin")
    mkdir -p "$BENCH_WORK/c"; tar -C "$o/build" --exclude='*.bin' -czf "$BENCH_WORK/c/c-$side.tar.gz" .
    if [ "$store" = redis ]; then
      c=$ZB_APP/tree/packages/fake-server/bench-messaging-$store; cp "$BENCH_DIR"/harness/labctl/*.ts "$c/"
      (cd "$ZB_APP" && $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "tree/packages/fake-server/bench-messaging-$store/labctl.ts" --backend llvm --provenance-sources -o "$o/ctl/build/labctl" \
        && python3 "$BENCH_DIR/harness/labpatch.py" "$o/ctl/build" 1 \
        && $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$o"/ctl/build/*.keep.json | head -1)" --from-kept -o "$o/messaging-labctl.bin") || echo "CTL labctl build FAILED"
      (cd "$ZB_APP" && $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "tree/packages/fake-server/bench-messaging-$store/labplant.ts" --backend llvm -o "$o/messaging-labplant.bin") || echo "CTL labplant build FAILED"
    fi ;;
  marg)
    echo "MARGCPU job=$MARG_JOB model=$(lscpu | sed -n 's/^Model name: *//p')" | tee "$BENCH_WORK/marg-$MARG_JOB.txt"
    sizes=${MARG:-2000+4000}; arms=()
    [ "${NODE_REF:-true}" = true ] && arms+=(node)
    # base and base2 (the cand label) are two copies of the one binary of main: their difference is the A/A
    mkdir -p "$BENCH_WORK/out/base2"; cp "$BENCH_WORK/out/cand/$bin" "$BENCH_WORK/out/base2/$bin"; chmod +x "$BENCH_WORK/out/cand/$bin" "$BENCH_WORK/out/base2/$bin"
    # one binary, four arms by environment: base and base2 are the A/A
    bx=$BENCH_WORK/out/cand/$bin; w=$BENCH_WORK/out/arms; mkdir -p "$w"
    for a in base: base2: loop:loop all:all; do printf '#!/bin/sh\nLAB_PIECES=%s exec "%s" "$@"\n' "${a#*:}" "$bx" > "$w/${a%%:*}"; chmod +x "$w/${a%%:*}"; arms+=("${a%%:*}:$w/${a%%:*}"); done
    if [ "$MARG_JOB" = 1 ]; then
      $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store"
      for ph in send_group send_1to1 recv_1to1; do for n in 2000 5000; do
        $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store"
        (cd "$TREE" && LAB_PIECES=all LAB_STATS=1 ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$n ZAPO_BENCH_SCENARIOS=$ph "$bx" > /dev/null 2> "$ART/stat.err") || echo "COUNT failed"
        echo "COUNT $store $ph msgs=$n $(grep LABSTAT "$ART/stat.err")" | tee -a "$BENCH_WORK/marg-$MARG_JOB.txt"
      done; done
      if [ "$store" = redis ]; then
        c=$BENCH_WORK/out/cand
        if [ -f "$c/messaging-labctl.bin" ]; then chmod +x "$c/messaging-labctl.bin"
          (cd "$TREE" && $BENCH_NODE --import tsx packages/fake-server/bench-messaging-redis/labctl.ts > "$ART/ctl-node.txt" 2>&1) || true
          for a in base loop all; do p=$a; [ $a = base ] && p=; LAB_PIECES=$p LAB_STATS=1 "$c/messaging-labctl.bin" > "$ART/ctl-$a.txt" 2> "$ART/ctl-$a.err" || true
            echo "CTL $a same_as_node=$(cmp -s "$ART/ctl-node.txt" "$ART/ctl-$a.txt" && echo yes || echo no) lines=$(wc -l < "$ART/ctl-$a.txt") $(grep LABSTAT "$ART/ctl-$a.err")"; done
          sed 's/^/CTL node-out /' "$ART/ctl-node.txt" | head -30
        fi
        if [ -f "$c/messaging-labplant.bin" ]; then chmod +x "$c/messaging-labplant.bin"
          cp "$BENCH_DIR/harness/labctl/labplant.ts" "$TREE/labplant.ts"; (cd "$TREE" && $BENCH_NODE --import tsx labplant.ts 2>&1 | sed 's/^/PLANT node /') || true
          for a in base all; do p=$a; [ $a = base ] && p=; LAB_PIECES=$p LAB_STATS=1 "$c/messaging-labplant.bin" 2>&1 | sed "s/^/PLANT $a /" || true; done
        fi
      fi
    fi
    $BENCH_NODE "$BENCH_DIR/harness/marg.mjs" "${sizes//+/,}" "$MARG_PAIRS" "$store" "${arms[@]}" | tee -a "$BENCH_WORK/marg-$MARG_JOB.txt" ;;
  pace)
    k=$BENCH_WORK/kept; mkdir -p "$k"; tar -C "$k" -xzf "$BENCH_WORK/c/c-cand.tar.gz"; x=$BENCH_WORK/pace.bin
    (cd "$ZB_APP" && SCRIPTC_PROF_CFLAGS="-DSCR_CYCSTAT_ON -DSCR_CYC_PASS_STAT -include $WT_DIR/tests/perf/cycstat/scr_cyc_stat.h" $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$k"/*.keep.json | head -1)" --from-kept -o "$x")
    one() { # <pace> <scenario or all> <msgs> <rep>
      $BENCH_NODE "$BENCH_DIR/harness/resetdb.mjs" "$store"
      rc=0; (cd "$TREE" && env SCR_CYCLE_IDLE_PACE=$1 ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$3 $([ "$2" = all ] || echo ZAPO_BENCH_SCENARIOS=$2) /usr/bin/time -f "MAXRSSKB %M" "$x" > /dev/null 2> "$BENCH_WORK/pace.err") || rc=$?
      awk -v t="PACE pace=$1 ph=$2 msgs=$3 rep=$4 rc=$rc" '/^\[cycpass\]/{split($0,a,/[= ]/); v+=a[3]; p++} /^\[cycstat\] passes=/{split($0,b,/[= ]/); ps=b[3]; ro=b[5]; fr=b[7]} /^MAXRSSKB/{m=$2} END{print t, "passes=" ps, "roots=" ro, "freed=" fr, "visits=" v+0, "passlines=" p+0, "peak_kb=" m}' "$BENCH_WORK/pace.err"
    }
    for r in 1 2; do for ph in send_1to1 send_group recv_1to1 recv_group; do for n in 2000 5000; do for p in 64 32 16; do one $p $ph $n $r; done; done; done
      for p in 64 32 16; do one $p all 5000 $r; done; done | tee "$ART/pace.txt"
    python3 - "$ART/pace.txt" <<'PY'
import sys,re,collections as C
g=C.defaultdict(list)
for l in open(sys.argv[1]):
    d=dict(x.split('=') for x in l.split()[1:])
    g[(d['ph'],int(d['pace']),int(d['msgs']))].append(d)
mean=lambda v,k: sum(float(x[k]) for x in v)/len(v)
for ph in ['send_1to1','send_group','recv_1to1','recv_group']:
    for p in (64,32,16):
        a,b=g[(ph,p,2000)],g[(ph,p,5000)]
        s=' '.join(f"{k}/msg={(mean(b,k)-mean(a,k))/3000:.3f}" for k in ('passes','visits','roots','freed'))
        print(f"PACETAB {ph} pace={p} {s} peak_kb@5000={mean(b,'peak_kb'):.0f} [{min(int(x['peak_kb']) for x in b)},{max(int(x['peak_kb']) for x in b)}]")
for p in (64,32,16):
    v=g[('all',p,5000)]
    print(f"PACETAB all pace={p} passes={mean(v,'passes'):.0f} visits={mean(v,'visits'):.0f} peak_kb={mean(v,'peak_kb'):.0f} [{min(int(x['peak_kb']) for x in v)},{max(int(x['peak_kb']) for x in v)}]")
PY
    ;;
  ledger)
    store=${program#messaging-}; x=$BENCH_WORK/out/cand/$bin; chmod +x "$x"
    mkdir -p "$BENCH_WORK/kept"; tar -C "$BENCH_WORK/kept" -xzf "$BENCH_WORK/c/c-cand.tar.gz"
    cat "$BENCH_WORK"/log/*/*.log "$BENCH_WORK"/log/*.log 2>/dev/null | grep -a '^LABMOD' | sort -u > "$BENCH_WORK/modmap.txt" || true
    echo "modmap lines: $(wc -l < "$BENCH_WORK/modmap.txt")"
    $BENCH_NODE "$BENCH_DIR/harness/burstperf.mjs" "$x" "$BENCH_WORK/perf" "$store" 2000,5000 3 | tee "$BENCH_WORK/ledger.txt"
    for ph in send_1to1 send_group recv_1to1 recv_group; do
      echo "PHASE $ph"; python3 "$BENCH_DIR/harness/ledger.py" "$BENCH_WORK/perf/$ph" "$BENCH_WORK/modmap.txt" "$BENCH_WORK/kept" 200 burst 2000 5000 | sed "s/^/$ph /"
    done | tee -a "$BENCH_WORK/ledger.txt" ;;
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
    run() { local n=$1; shift; (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$n ZAPO_BENCH_SCENARIOS=${SPLIT_SCEN:-send_group} "$@"); }
    case "$kind" in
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
