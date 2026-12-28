#!/bin/bash
# run.sh: build the micro once with the compiler in $WT, patch its C per arm, replay the C compiler, compare and time.
set -euo pipefail
H=$(cd "$(dirname "$0")" && pwd); W=${WORK:?}; CLI=$WT/packages/cli/dist/main.js
echo "CPU $(lscpu | sed -n 's/^Model name: *//p') avx2=$(grep -c -m1 avx2 /proc/cpuinfo) fma=$(grep -c -m1 ' fma ' /proc/cpuinfo)"
mkdir -p "$W/src" "$W/build"; cp "$H/micro.ts" "$FE" "$W/src/"; cd "$W/src"
SCRIPTC_CACHE_DIR=$W/cache SCRIPTC_CC_ARGV=$W/argv.jsonl node "$CLI" build micro.ts --backend c -o "$W/build/m.bin"
ls "$W/build" | head; cfile=$(grep -l "sc_f__x25_.*feMul(.*{" "$W"/build/*.c | head -1); echo "program C: $cfile"
cp "$cfile" "$W/orig.c"; grep -c . "$cfile"
for m in hash ir; do node micro.ts $m > "$W/node-$m.out" 2>/dev/null || true; done; echo "NODE $(tr '\n' ' ' < "$W/node-hash.out")"
node micro.ts time 2>&1 >/dev/null | sed 's/^/TIME node /'
for arm in base B C C4 FMA; do
  python3 "$H/patch.py" base "$W/orig.c" "$W/noinline.c"
  cp "$W/noinline.c" "$cfile"
  if [ $arm != base ]; then python3 "$H/patch.py" $arm "$W/noinline.c" "$cfile"; fi
  start=$(date +%s.%N)
  node "$H/replay.mjs" "$W/argv.jsonl" "$W/build/m.bin" "$W/$arm.bin"
  echo "BUILD $arm cc_s=$(echo "$(date +%s.%N) - $start" | bc) size=$(stat -c %s "$W/$arm.bin")"
  echo "FMA $arm instructions_in_field_functions=$(objdump -d --no-show-raw-insn "$W/$arm.bin" | awk '/^[0-9a-f]+ <sc_f__x25_[a-z0-9_]*fe(Mul|Sqr|Add|Sub|Neg)/{f=1;next} /^$/{f=0} f' | grep -cE 'vf(n)?m(add|sub)' || true)"
  echo "HASH $arm $("$W/$arm.bin" hash | tr '\n' ' ')"
done
cp "$W/orig.c" "$cfile"
for r in 1 2 3; do for arm in base B C C4; do "$W/$arm.bin" time 2>&1 >/dev/null | sed "s/^/TIME $arm /"; done; done
for arm in base B C C4; do
  valgrind --tool=callgrind --compress-strings=no --compress-pos=no --callgrind-out-file="$W/cg.$arm" "$W/$arm.bin" ir > /dev/null 2>&1
  python3 "$H/irsum.py" "$W/cg.$arm" $arm
done
