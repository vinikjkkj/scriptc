#!/bin/bash
# lab/dynmysql: run.sh <cli-base> <cli-cand> <out> ; each family row under Node and both compilers, both backends.
here=$(cd "$(dirname "$0")" && pwd); base=$1; cand=$2; out=$3
node_bin=${BENCH_NODE:-node}
mkdir -p "$out"
for row in "$here"/*.cjs "$here"/*.ts; do
  n=$(basename "$row"); node_bin_flags=(); [[ $n == *.ts ]] && node_bin_flags=(--experimental-strip-types)
  want=$("$node_bin" "${node_bin_flags[@]}" "$row" 2>&1)
  for side in base cand; do
    cli=$base; [ $side = cand ] && cli=$cand
    for be in c llvm; do
      bin=$out/${n%.*}-$side-$be
      if ! "$node_bin" "$cli" build "$row" --backend $be -o "$bin" > "$bin.log" 2>&1; then echo "$n $side $be BUILD-FAIL $(grep -m2 'error SC' "$bin.log" | tr '\n' ' ' | cut -c1-200)"; continue; fi
      got=$(timeout 30 "$bin" 2>&1)
      if [ "$got" = "$want" ]; then echo "$n $side $be SAME"; else echo "$n $side $be DIFF want[$(echo "$want" | tr '\n' ';')] got[$(echo "$got" | tr '\n' ';' | cut -c1-200)]"; fi
    done
  done
done
