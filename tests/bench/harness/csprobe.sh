#!/bin/bash
# csprobe.sh <mysql|redis>: createstore-<store>.ts on Node, then built by each side (base, cand) on C and LLVM.
. "$BENCH_DIR/harness/env.sh"
S=$1; rel=tree/packages/fake-server/bench-messaging-$S
cp "$BENCH_DIR/census-entries/createstore-$S.ts" "$ZB_APP/$rel/createstore.ts"
cd "$ZB_APP" || exit 1
timeout 120 $BENCH_NODE --import tsx "$rel/createstore.ts" > "$BENCH_WORK/cs.node" 2> "$BENCH_WORK/cs.node.err"
echo "PROBE node rc=$?"; sed 's/^/PROBE node| /' "$BENCH_WORK/cs.node"; tail -10 "$BENCH_WORK/cs.node.err" | sed 's/^/PROBE nodeerr| /'
extra=(); [ "$S" = mysql ] && extra=(--npm-static mysql2)
for side in ${SIDES:-base cand}; do
  cli=$WT_DIR/packages/cli/dist/main.js; [ $side = base ] && { [ -n "${WT_BASE_DIR:-}" ] || continue; cli=$WT_BASE_DIR/packages/cli/dist/main.js; }
  for be in ${BES:-c llvm}; do
    o=$BENCH_WORK/cs-$side-$be
    SCRIPTC_NO_BIN_CACHE=1 timeout -k 20 2400 $BENCH_NODE --max-old-space-size=12288 "$cli" build "$rel/createstore.ts" --backend $be --provenance-sources "${extra[@]}" -o "$o.bin" > "$o.log" 2>&1
    echo "PROBE build $side $be rc=$?"; grep VIEWFN "$o.log" | sort | uniq -c | head -150 | sed "s/^/PROBE why| /"; grep -E 'error SC[0-9]+|internal' "$o.log" | head -8 | sed "s/^/PROBE $side $be| /"
    [ -x "$o.bin" ] || { tail -15 "$o.log" | sed "s/^/PROBE $side $be| /"; continue; }
    echo "PROBE size $side $be $(stat -c %s "$o.bin")"
    timeout 120 "$o.bin" > "$o.out" 2> "$o.err"
    echo "PROBE run $side $be rc=$?"; sed "s/^/PROBE $side $be| /" "$o.out"; tail -5 "$o.err" | sed "s/^/PROBE ${side}err| /"
  done
done
