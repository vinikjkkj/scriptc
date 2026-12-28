#!/bin/bash
# pairs.sh <program> <backend list>: build one bench program by each side and print binary size and the VIEWFN pairs.
. "$BENCH_DIR/harness/env.sh"
export SCRIPTC_NO_BIN_CACHE=1 SCRIPTC_VIEWFN_WHY=1
program=$1
[ "$program" = rest ] || { S=${program#messaging-}; bash "$BENCH_DIR/harness/mkbench.sh" "$S" messaging > "$BENCH_WORK/mk.log" 2>&1 || { tail -20 "$BENCH_WORK/mk.log"; exit 1; }; }
for side in base cand; do
  cli=$WT_DIR/packages/cli/dist/main.js; [ $side = base ] && cli=$WT_BASE_DIR/packages/cli/dist/main.js
  for be in c llvm; do
    o=$BENCH_WORK/out/$side
    if [ "$program" = rest ]; then SCC_CLI=$cli bash "$BENCH_DIR/harness/rest-build.sh" $be "$o"; bin=$o/zapo-rest-mysql-$be.bin; log=$o/zapo-rest-mysql-$be.build.log
    else SCC_CLI=$cli bash "$BENCH_DIR/harness/build.sh" "$S" $be "$o"; bin=$o/messaging-$S-$be.bin; log=$o/messaging-$S-$be.build.log; fi
    [ -f "$bin" ] && { cp "$bin" "$bin.s"; strip "$bin.s"; echo "PROBE size $program $side $be bytes=$(stat -c %s "$bin") stripped=$(stat -c %s "$bin.s") $(size "$bin" | tail -1 | awk '{print "text="$1" data="$2}')"; } || { echo "PROBE build failed $program $side $be"; tail -15 "$log"; }
    [ -f "$bin" ] && echo "PROBE maps $program $side $be $(nm "$bin" | grep -c "sc_rsm[A-Za-z0-9_]*$") $(nm "$bin" | grep -o "sc_rsm[A-Za-z0-9_]*" | sort -u | head -40 | tr "\n" " ")"
    echo "PROBE pairs $program $side $be: $(grep -c '^VIEWFN' "$log")"; grep '^VIEWFN' "$log" | sort | uniq -c | sed "s/^/PROBE pair $program $be| /"
  done
done
