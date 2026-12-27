#!/usr/bin/env bash
# lab/cpucore: ceil.sh <cli> : codec ceiling. The zapo session codec as compiled today (dyn), the same codec hand-written with declared fields (typed),
# both under Node; per-operation prices (mm); peak RSS of K kept records; perf of the dyn binary.
set -u
cli=$1
W=$BENCH_WORK/ceil; mkdir -p "$W"
cp -r "$(dirname "$0")"/ceil/. "$W/"
mkdir -p "$W/spec/proto"
python3 "$W/cut.py" "$TREE/spec/proto/index.js" "$W/spec/proto/index.js" || exit 3
mv "$W/proto.d.ts" "$W/spec/proto/index.d.ts"
printf '{"name":"zapo-protogen","private":true}\n' >"$W/spec/proto/package.json"
cp "$W/spec/proto/package.json" "$W/micro/"
mkdir -p "$W/es" && python3 "$W/gen.py" "$W/es" && cp "$W/spec/proto/package.json" "$W/es/" || exit 3
printf '{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }\n' >"$W/tsconfig.json"
cd "$W" || exit 3
if [ "${CEIL:-}" = protorows ]; then
  cp -r protorows protorun; printf '{"type":"commonjs"}\n' >protorun/package.json
  for f in protorun/*.js; do
    n=$(basename "$f" .js)
    "$BENCH_NODE" "$f" >"$n.node" 2>&1
    for sw in 0 1; do
      for be in c llvm; do
        if ! SCRIPTC_PROTOCLASS=$sw SCRIPTC_PROTOCLASS_WHY=1 "$BENCH_NODE" "$cli" build "$f" --backend $be -o row.bin >"$n-$sw-$be.log" 2>&1; then
          echo "ROW $n sw=$sw $be BUILDFAIL $(grep -m2 'error' "$n-$sw-$be.log" | sed -E 's/^[^ ]+ - //' | cut -c1-160 | tr '\n' ' ')"; continue
        fi
        timeout 20 ./row.bin >"$n-$sw-$be.out" 2>&1; rc=$?
        if cmp -s "$n.node" "$n-$sw-$be.out"; then echo "ROW $n sw=$sw $be SAME"
        else echo "ROW $n sw=$sw $be DIFF rc=$rc"; diff "$n.node" "$n-$sw-$be.out" | head -12 | cut -c1-160 | sed "s/^/  $n sw=$sw $be /"; fi
        rm -f row.bin
      done
    done
    grep -E '\[protoclass\]' "$n-1-c.log" | sed -E 's# at [^ ]+:([0-9]+)# @\1#' | sort -u | cut -c1-200 | sed "s/^/PC $n /"
  done
  exit 0
fi
T=$(dirname "$cli")/../../../node_modules/typescript/bin/tsc
"$BENCH_NODE" "$T" common.ts dyn.ts typed.ts mm.ts ram.ts ramt.ts es5main.ts es6main.ts --outDir nodeout --module commonjs --target es2022 --noCheck >/dev/null 2>&1
mkdir -p nodeout/spec/proto nodeout/micro nodeout/es
cp es/es5.js es/es6.js es/package.json nodeout/es/
cp spec/proto/index.js spec/proto/package.json nodeout/spec/proto/
cp micro/index.js micro/package.json nodeout/micro/
if [ "${CEIL:-}" = pin ]; then
  printf '{"type":"commonjs"}\n' >pin/package.json
  bad=0
  for p in alone write del; do
    for be in c llvm; do
      SCRIPTC_DYNPIN_WHY=1 "$BENCH_NODE" "$cli" build pin/$p.js --backend $be --emit-ir -o pin-$p-$be.bin >build-pin-$p-$be.log 2>&1; rc=$?; echo "ARM $p $be rc=$rc"
      [ $rc = 0 ] || { bad=1; grep 'error SC' build-pin-$p-$be.log | head -5; continue; }
      echo "OUT $p $be $(./pin-$p-$be.bin | tr '\n' ' ')"
    done
    ir=$(ls -t *.ir.json 2>/dev/null | head -1); python3 irfields.py $p $ir | grep -E ' [^ ]*Box:'
    grep -a 'PINWHY' build-pin-$p-c.log | sed -E 's#[^ ]*/pin/#pin/#' | sort | uniq -c | head -20
  done
  exit $bad
fi
if [ "${CEIL:-}" = bounded ]; then
  "$BENCH_NODE" "$T" bounded.ts --outDir nodeout --module commonjs --target es2022 --noCheck >/dev/null 2>&1
  bad=0
  for be in c llvm; do
    "$BENCH_NODE" "$cli" build bounded.ts --backend $be -o bounded-$be.bin >build-bounded-$be.log 2>&1; rc=$?; echo "ARM bounded $be rc=$rc"
    [ $rc = 0 ] || { bad=1; grep 'error SC' build-bounded-$be.log | head -8; continue; }
    "$BENCH_NODE" nodeout/bounded.js >bounded.node; ./bounded-$be.bin >bounded.$be
    if cmp -s bounded.node bounded.$be; then echo "SEMANTICS $be SAME"; else echo "SEMANTICS $be DIFF"; diff bounded.node bounded.$be | head -8; bad=1; fi
  done
  peak='import resource,subprocess,sys; subprocess.run(sys.argv[1:]); print("peak_kb", resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)'
  for f in helper keys forof set; do
    echo "CHURN node $f $(CHURN=$f python3 -c "$peak" "$BENCH_NODE" nodeout/bounded.js | tr '\n' ' ')"
    for be in c llvm; do [ -x bounded-$be.bin ] && echo "CHURN $be $f $(CHURN=$f python3 -c "$peak" ./bounded-$be.bin | tr '\n' ' ')"; done
  done
  for r in 1 2 3; do
    TIMED=1 "$BENCH_NODE" nodeout/bounded.js | sed "s/^/CEIL node $r /"
    for be in c llvm; do [ -x bounded-$be.bin ] && TIMED=1 ./bounded-$be.bin | sed "s/^/CEIL $be $r /"; done
  done
  exit $bad
fi
if [ "${CEIL:-}" = classes ]; then
  "$BENCH_NODE" "$T" common.ts dyn.ts typed.ts es5mix.ts es5mix2.ts es5main.ts es5nmain.ts es6nmain.ts es6amain.ts es6cmain.ts es6tmain.ts --outDir nodeout --module commonjs --target es2022 --noCheck >/dev/null 2>&1
  mkdir -p nodeout/es && cp es/*.js es/package.json nodeout/es/
  L="dyn typed es5mix es5mix2 es5main"
  bad=0
  for p in $L; do
    for be in c llvm; do
      "$BENCH_NODE" "$cli" build $p.ts --backend $be --provenance-sources -o $p-$be.bin >build-$p-$be.log 2>&1; rc=$?; echo "ARM $p $be rc=$rc"; [ $rc = 0 ] || { bad=1; grep 'error SC' build-$p-$be.log | sed -E 's/^[^ ]+ - //' | sort | uniq -c | cut -c1-200 | head -8; }
    done
    SCRIPTC_PROTOCLASS=1 SCRIPTC_PROTOCLASS_WHY=1 "$BENCH_NODE" "$cli" build $p.ts --backend c --provenance-sources -o $p-pc.bin >build-$p-pc.log 2>&1 || { echo "BUILD FAILED $p switch"; grep 'error SC' build-$p-pc.log | sed -E 's/^[^ ]+ - //' | sort | uniq -c | cut -c1-200 | head -8; }
    "$BENCH_NODE" "$cli" build $p.ts --backend c --provenance-sources --emit-ir -o $p-ir.bin >/dev/null 2>&1; python3 irfields.py $p $(ls -t *.ir.json 2>/dev/null | head -1) | head -24
    grep -E '\[protoclass\] (USABLE|refused)' build-$p-pc.log | sed -E 's# at [^ ]+:([0-9]+)# @\1#' | sort -u | sed "s/^/PC $p /" | head -30
  done
  for r in 1 2 3 4 5; do
    for p in $L; do
      N=50000 "$BENCH_NODE" nodeout/$p.js | sed "s/^/CEIL node $r /"
      for be in c llvm; do [ -x $p-$be.bin ] && N=50000 ./$p-$be.bin | sed "s/^/CEIL $be $r /"; done
      [ -x $p-pc.bin ] && N=50000 ./$p-pc.bin | sed "s/^/CEIL protoclass $r $p /"
    done
  done
  exit $bad
fi
# identity and expando probes, constructor function and declared class, switch off and on, both backends
for f in ctor cls; do
  "$BENCH_NODE" probe/$f.js 2>&1 | sed "s/^/PROBE $f node /"
  for sw in 0 1; do
    for be in c llvm; do
      SCRIPTC_PROTOCLASS=$sw "$BENCH_NODE" "$cli" build probe/$f.js --backend $be -o probe-$f.bin >probe-$f.log 2>&1 || { echo "PROBE $f switch=$sw $be BUILD FAILED"; grep -m4 'error' probe-$f.log | cut -c1-200; continue; }
      ./probe-$f.bin 2>&1 | head -12 | sed "s/^/PROBE $f switch=$sw $be /"
    done
  done
done
[ "${CEIL:-}" = probe ] && exit 0
if [ "${CEIL:-}" = callgrind ]; then
  command -v valgrind >/dev/null || { sudo apt-get update -qq && sudo apt-get install -y -qq valgrind >/dev/null; } || exit 3
  for p in dynenc dyndec typedenc typeddec es5enc es6enc; do
    "$BENCH_NODE" "$cli" build $p.ts --backend c --provenance-sources -o $p.bin >build-$p.log 2>&1 || { echo "BUILD FAILED $p"; grep -m5 error build-$p.log | cut -c1-200; continue; }
    N=3000 valgrind --tool=callgrind --callgrind-out-file=$p.cg -q ./$p.bin || { echo "callgrind failed $p"; continue; }
    "$BENCH_NODE" "$cli" build $p.ts --backend c --provenance-sources --emit-ir -o $p-ir.bin >/dev/null 2>&1
    ir=$(ls -t *.ir.json 2>/dev/null | head -1)
    case $p in dyn*) src=spec/proto/index.js ;; es5*) src=es/es5.js ;; *) src=es/es6a.js ;; esac
    if [ -n "$ir" ]; then python3 split.py $p $p.cg 3000 "$ir" $src | head -75; else echo "no IR file for $p: $(ls $p-ir* 2>/dev/null)"; python3 split.py $p $p.cg 3000 | head -60; fi
  done
  exit 0
fi
for p in dyn typed mm ram ramt es5main es6main; do
  for be in c llvm; do
    "$BENCH_NODE" "$cli" build $p.ts --backend $be --provenance-sources -o $p-$be.bin >build-$p-$be.log 2>&1 || { echo "BUILD FAILED $p $be"; grep -m5 error build-$p-$be.log; }
  done
done
# the same three sources with the prototype-class arm (off by default): what a constructor function lowered as a class gives today
for p in dyn es5main mm; do
  SCRIPTC_PROTOCLASS=1 SCRIPTC_PROTOCLASS_WHY=1 "$BENCH_NODE" "$cli" build $p.ts --backend c --provenance-sources -o $p-pc.bin >build-$p-pc.log 2>&1 || { echo "BUILD FAILED $p protoclass"; grep -c 'error SC' build-$p-pc.log; grep 'error SC' build-$p-pc.log | sed -E 's/^[^ ]+ - //' | cut -c1-200 | sort | uniq -c | sort -rn | head -12; }
  grep -E '\[protoclass\]' build-$p-pc.log | sed -E 's# at [^ ]+:([0-9]+)# @\1#' | sort -u | sed "s/^/PC $p /" | head -60
done
for r in 1 2 3 4 5; do
  for p in dyn typed es5main es6main; do
    N=50000 "$BENCH_NODE" nodeout/$p.js | sed "s/^/CEIL node $r /"
    for be in c llvm; do [ -x $p-$be.bin ] && N=50000 ./$p-$be.bin | sed "s/^/CEIL $be $r /"; done
  done
  for p in dyn es5main; do [ -x $p-pc.bin ] && N=50000 ./$p-pc.bin | sed "s/^/CEIL protoclass $r $p /"; done
  [ -x mm-pc.bin ] && ./mm-pc.bin | sed "s/^/MICRO protoclass $r /"
  "$BENCH_NODE" nodeout/mm.js 2>/dev/null | sed "s/^/MICRO node $r /"
  for be in c llvm; do [ -x mm-$be.bin ] && ./mm-$be.bin | sed "s/^/MICRO $be $r /"; done
done
for p in ram ramt; do
  for K in 0 5000 20000; do
    K=$K /usr/bin/time -f "%M" -o rss.txt "$BENCH_NODE" nodeout/$p.js >/dev/null; echo "RSS node $p K=$K kB=$(cat rss.txt)"
    [ -x $p-c.bin ] && { K=$K /usr/bin/time -f "%M" -o rss.txt ./$p-c.bin >/dev/null; echo "RSS c $p K=$K kB=$(cat rss.txt)"; }
  done
done
if command -v perf >/dev/null; then
  for p in dyn typed mm es5main es6main; do
    [ -x $p-c.bin ] || continue
    N=200000 perf record -q -o perf-$p.data ./$p-c.bin >/dev/null 2>&1
    echo "PERF $p"; perf report -i perf-$p.data --no-children 2>/dev/null | grep -v '^#' | head -35
  done
fi
