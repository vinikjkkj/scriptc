#!/bin/bash
# LAB: ident.sh <rest|messaging-memory> <pgo|full|full2|planted>: one build of the identity check, one job each, all in the same directory.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=${1:?}; v=${2:?}; W=$BENCH_WORK/pgotime; R=$BENCH_WORK/result; O=$BENCH_WORK/ident; mkdir -p "$W" "$R" "$O"
cli=$WT_DIR/packages/cli/dist/main.js
extra=()
if [ "$program" = rest ]; then
  D=$BENCH_WORK/rest; mkdir -p "$D"
  cp "$BENCH_ROOT"/tests/driver-rigs/{package.json,pnpm-lock.yaml,tsconfig.json} "$D/"
  ( cd "$D" && pnpm install --frozen-lockfile --ignore-workspace --ignore-scripts --config.strict-dep-builds=false ) || exit 1
  cp "$BENCH_DIR/rest/zapo-rest-mysql.ts" "$D/"; cd "$D"; entry=zapo-rest-mysql.ts; extra=(--npm-static mysql2)
  printf '#!/bin/bash\nexec %s %s/harness/rest-run.mjs --out %s/train --profile "$1" "$SCR_LAYOUT_PROFILE_OUT"\n' "$BENCH_NODE" "$BENCH_DIR" "$W" > "$W/train.sh"
  sig=(--pgo-no-signal)
else
  bash "$BENCH_DIR/harness/mkbench.sh" memory messaging || exit 1
  cd "$ZB_APP"; entry=tree/packages/fake-server/bench-messaging-memory/messaging.bench.ts
  printf '#!/bin/bash\n%s %s/harness/resetdb.mjs memory || exit 3\ncd %s && ZAPO_BENCH_STORE=memory ZAPO_BENCH_JSON=1 exec "$1"\n' "$BENCH_NODE" "$BENCH_DIR" "$TREE" > "$W/train.sh"
  sig=(--pgo-signal '\[phase-begin\]')
fi
rm -rf "$W/cache" "$W/out.bin" "$WT_DIR/packages/runtime/.cache" "$WT_DIR/packages/runtime/vendor/.cache"
case "$v" in
  pgo) flags=(--pgo-run "bash $W/train.sh {bin}" "${sig[@]}" --pgo-timeout 900 --layout-order-out "$O/order.txt"); export SCRIPTC_CACHE_DIR=$W/cache ;;
  full|full2) flags=(--layout-order "$O/order.txt"); export SCRIPTC_NO_CACHE=1 ;;
  planted) tac "$O/order.txt" > "$O/order-rev.txt"; flags=(--layout-order "$O/order-rev.txt"); export SCRIPTC_NO_CACHE=1 ;;
  *) echo "unknown variant $v"; exit 2 ;;
esac
[ "$v" = pgo ] || [ -s "$O/order.txt" ] || { echo "no order file"; exit 1; }
s=$(date +%s)
$BENCH_NODE --max-old-space-size=12288 "$cli" build "$entry" --backend "$BACKEND" --provenance-sources "${extra[@]}" "${flags[@]}" -o "$W/out.bin" > "$R/$v.log" 2>&1 || { tail -30 "$R/$v.log"; exit 1; }
mkdir -p "$O/sha"; sha256sum "$W/out.bin" | cut -c1-16 > "$O/sha/$program-$v"
echo "IDENT $program $BACKEND $v sha=$(cat "$O/sha/$program-$v") secs=$(( $(date +%s) - s )) order=$(sha256sum "$O/order.txt" | cut -c1-12) hits=$(grep -c 'early cache hit' "$R/$v.log")" | tee -a "$R/summary.md"
