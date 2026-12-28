#!/bin/bash
# slow.sh <cli> <test file> <out>: one build with phases printed as they end, memory each minute and the compiler's JS stack at 10, 20, 30 min
cli=$1 file=$2 out=$3; mkdir -p "$out"; cd "$(dirname "$out")"
export SCRIPTC_LOWER_PROFILE=$out/lower.jsonl
start=$(date +%s)
node --max-old-space-size=12288 --trace-gc --cpu-prof --cpu-prof-interval=20000 --cpu-prof-dir="$out/prof" --import "$GITHUB_WORKSPACE/lab/tap.mjs" --report-on-signal --report-signal=SIGUSR2 --report-directory="$out" "$cli" build "$file" --provenance-sources --backend c -o "$out/t.bin" > "$out/build.log" 2>&1 &
pid=$!
m=0
while kill -0 $pid 2>/dev/null; do
  sleep 60; m=$((m+1))
  echo "MIN $m $(ps -o rss=,time= -p $pid | tr -s ' ') children: $(ps --ppid $pid -o rss=,time=,comm= | tr -s ' ' | tr '\n' ';')"
  grep PHASE "$out/build.log" | tail -n +$(( ${seen:-0} + 1 )); seen=$(grep -c PHASE "$out/build.log")
  if [ $m = 10 ] || [ $m = 20 ] || [ $m = 30 ]; then
    kill -USR2 $pid; sleep 15
    r=$(ls -t "$out"/report*.json 2>/dev/null | head -1)
    [ -n "$r" ] && python3 -I -c "
import json,sys
d=json.load(open(sys.argv[1]));s=d.get('javascriptStack',{})
print('STACK', s.get('message'))
for l in s.get('stack',[])[:25]: print('STACK ', l.strip()[:200])
h=d.get('javascriptHeap',{});print('HEAP used',h.get('usedMemory'),'limit',h.get('heapSizeLimit', h.get('memoryLimit')))
" "$r"
  fi
  [ $m = 45 ] && { echo "STOP at 45 min"; kill $pid; break; }
done
wait $pid; echo "BUILD exit $? after $(( $(date +%s) - start )) s"
python3 -I "$GITHUB_WORKSPACE/lab/prof.py" "$out/prof" "$out/build.log"
grep -v -E "PHASE|^\[[0-9]+:" "$out/build.log" | tail -30
grep PHASE "$out/build.log" | tail -40
tail -c 4000 "$out/lower.jsonl" 2>/dev/null
