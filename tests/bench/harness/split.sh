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
    mkdir -p "$BENCH_WORK/c"; tar -C "$o/build" --exclude='*.bin' -czf "$BENCH_WORK/c/c-$side.tar.gz" .
    # is the link mode real: size, the linker named in .comment, and whether two runtime functions are still called
    x=$o/$bin; t=$(mktemp); cp "$x" "$t"; strip "$t"
    echo "LTOCHECK $side size=$(stat -c %s "$x") stripped=$(stat -c %s "$t") linker=$(readelf -p .comment "$x" | grep -oE 'LLD [0-9.]+' | head -1)"; rm -f "$t"
    objdump -d --no-show-raw-insn "$x" > "$x.dis"
    for f in scr_arr_get_ref scr_str_utf16_len scr_str_index_of scr_str_release scr_cyc_alloc_k scr_map_find; do
      echo "LTOCHECK $side $f defined=$(nm --defined-only "$x" | grep -cE " $f(\.[A-Za-z0-9_.]+)?$") callsites=$(grep -cE "(call|jmp)[a-z]* +[0-9a-f]+ <$f(\.[^>]*)?>" "$x.dis")"
    done; rm -f "$x.dis" ;;
  marg)
    echo "MARGCPU job=$MARG_JOB model=$(lscpu | sed -n 's/^Model name: *//p')" | tee "$BENCH_WORK/marg-$MARG_JOB.txt"
    sizes=${MARG:-2000+4000}; arms=()
    [ "${NODE_REF:-true}" = true ] && arms+=(node)
    for s in base cand; do chmod +x "$BENCH_WORK/out/$s/$bin"; arms+=("$s:$BENCH_WORK/out/$s/$bin"); done
    $BENCH_NODE "$BENCH_DIR/harness/marg.mjs" "${sizes//+/,}" "$MARG_PAIRS" "$store" "${arms[@]}" | tee -a "$BENCH_WORK/marg-$MARG_JOB.txt" ;;
  extra)
    o=$BENCH_WORK/out/$side; x=$o/x-$kind.bin; mkdir -p "$o"
    if [ "$kind" = cost ]; then
      # the C compiler step alone, on one machine: this compiler with the lab link mode off, then with its default; fresh caches
      [ "$side" = cand ] || { echo "cost runs on the candidate only"; exit 0; }
      real=$(command -v clang); mkdir -p "$o/shim"
      printf '%s\n' '#!/bin/bash' 'k=link; for a in "$@"; do [ "$a" = -c ] && k=compile; done' "exec /usr/bin/time -a -o \"\$CC_TIMES\" -f \"CCT kind=\$k kb=%M s=%e\" $real \"\$@\"" > "$o/shim/clang"; chmod +x "$o/shim/clang"
      for r in 1 2; do for mode in off default; do
        rm -rf "$o/build" "$o/cache-cost"; mkdir -p "$o/build"; tar -C "$o/build" -xzf "$BENCH_WORK/c/c-$side.tar.gz"
        export CC_TIMES=$ART/cct-$mode-$r.txt; m=$mode; [ "$m" = default ] && m=
        (cd "$ZB_APP" && PATH="$o/shim:$PATH" CCACHE_DISABLE=1 SCRIPTC_CACHE_DIR=$o/cache-cost SCRIPTC_LAB_LTO=$m /usr/bin/time -o "$ART/cost-$mode-$r.time" -f "wall_s=%e max_kb=%M" $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$o"/build/*.keep.json | head -1)" --from-kept -o "$o/x-cost.bin")
        echo "COST mode=$mode rep=$r $(cat "$ART/cost-$mode-$r.time") size=$(stat -c %s "$o/x-cost.bin") $(awk '/^CCT/{split($3,k,"=");split($4,s,"=");if($2=="kind=link"){ln++;ls+=s[2];if(k[2]>lk)lk=k[2]}else{cn++;cs+=s[2];if(k[2]>ck)ck=k[2]}}END{printf "links=%d link_s=%.1f link_max_kb=%d compiles=%d compile_cpu_wall_s=%.1f compile_max_kb=%d",ln,ls,lk,cn,cs,ck}' "$CC_TIMES")"
      done; done
      exit 0
    elif [ "$kind" = asan ]; then
      EXTRA_ARGS="--sanitize" SCC_CLI=$WT_DIR/packages/cli/dist/main.js bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -asan
      x=$o/messaging-$store-$BACKEND-asan.bin
    else
      mkdir -p "$o/build"; tar -C "$o/build" -xzf "$BENCH_WORK/c/c-$side.tar.gz"
      case "$kind" in dbg) f="-g -fno-inline" ;; ir) f="-g" ;; prof) f="-g" ;; audit) f="-DSCR_RC_AUDIT" ;; *) echo "unknown extra: $kind"; exit 2 ;; esac
      (cd "$ZB_APP" && SCRIPTC_PROF_CFLAGS="${SCRIPTC_PROF_CFLAGS:-} $f" $BENCH_NODE "$WT_DIR/packages/cli/dist/main.js" build "$(ls "$o"/build/*.keep.json | head -1)" --from-kept -o "$x")
    fi
    run() { local n=$1; shift; (cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_MESSAGES=$n ZAPO_BENCH_SCENARIOS=send_group "$@"); }
    case "$kind" in
      ir)
        for n in 100 200; do run "$n" valgrind --tool=callgrind --compress-strings=no --compress-pos=no --callgrind-out-file="$ART/cg-$side-$n" "$x" > /dev/null; echo "SPLIT $side ir msgs=$n $(grep -m1 '^summary' "$ART/cg-$side-$n")"; done
        python3 "$BENCH_DIR/harness/cgsum.py" "$ART/cg-$side-100" "$ART/cg-$side-200" "$ART/irfn-$side.txt" ;;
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
