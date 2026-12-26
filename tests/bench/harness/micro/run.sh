#!/bin/bash
# micro/run.sh: price of one dyn number box (make, read, release); typed.ts is the same loop with no box
set -u
here=$(dirname "${BASH_SOURCE[0]}")
out=$BENCH_WORK/result/micro; mkdir -p "$out"
for be in c llvm; do
  for side in "${sides[@]}"; do
    for p in big.cjs small.cjs typed.ts; do
      rm -rf "$out/src"; mkdir -p "$out/src"; cp "$here/$p" "$out/src/"
      SCRIPTC_PROF_CFLAGS= $BENCH_NODE "$(cli_of $side)" build "$out/src/$p" --backend $be -o "$out/$side-$be-${p%.*}" || echo "BUILD FAILED $side $be $p"
    done
  done
  for rep in 1 2 3 4 5 6 7; do
    for p in big small typed; do
      for side in "${sides[@]}"; do
        TIMEFORMAT="MICRO $be $side $p rep=$rep user=%U sys=%S wall=%R"; { time "$out/$side-$be-$p" 100000000 > "$out/stdout.txt"; } 2>&1; cat "$out/stdout.txt"
      done
    done
  done
done | tee "$out/micro.txt"
python3 - "$out/micro.txt" <<'PY'
import re,sys,statistics
r={}
for l in open(sys.argv[1]):
    m=re.match(r"MICRO (\S+) (\S+) (\S+) rep=\d+ user=(\S+) sys=(\S+)",l)
    if m: r.setdefault((m[1],m[2],m[3]),[]).append(float(m[4])+float(m[5]))
for (be,side,p),v in sorted(r.items()):
    t=statistics.median(r.get((be,side,'typed'),[0]))
    print(f"MEDIAN {be} {side} {p} cpu_s={statistics.median(v):.3f} min={min(v):.3f} max={max(v):.3f} ns_per_iter_over_typed={(statistics.median(v)-t)*10:.2f}")
PY
