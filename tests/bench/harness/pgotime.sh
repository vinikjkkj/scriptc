#!/bin/bash
# LAB: pgotime.sh <rest|messaging-memory>: whole build time plain | --pgo of base | --pgo of cand, each from an empty cache; with IDENT=1 also
# the identity of --pgo's binary against a full ordered build without any cache, and of the two compilers' instrumented binaries.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=${1:?}; W=$BENCH_WORK/pgotime; R=$BENCH_WORK/result; mkdir -p "$W" "$R"
cli_of() { if [ "$1" = cand ]; then echo "$WT_DIR/packages/cli/dist/main.js"; else echo "$WT_BASE_DIR/packages/cli/dist/main.js"; fi; }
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
pgo=(--pgo-run "bash $W/train.sh {bin}" "${sig[@]}" --pgo-timeout 900)
b() { # <label> <side> [flags]
  local label=$1 side=$2; shift 2
  rm -rf "$W/cache" "$W/out.bin"
  local s=$(date +%s.%N)
  SCRIPTC_CACHE_DIR=$W/cache $BENCH_NODE --max-old-space-size=12288 "$(cli_of $side)" build "$entry" --backend "$BACKEND" --provenance-sources "${extra[@]}" "$@" -o "$W/out.bin" > "$R/$label.log" 2>&1
  local rc=$? e=$(date +%s.%N)
  cp "$W/out.bin" "$W/$label.bin" 2>/dev/null
  echo "PGOTIME $program $BACKEND $label rc=$rc secs=$(echo "$e - $s" | bc) hits=$(grep -c 'early cache hit' "$R/$label.log") sha=$(sha256sum "$W/$label.bin" 2>/dev/null | cut -c1-12)" | tee -a "$R/summary.md"
  [ $rc -eq 0 ] || tail -30 "$R/$label.log"
}
b plain-base base --no-layout-order
b pgo-base base "${pgo[@]}" --layout-order-out "$W/order-base.txt"
b pgo-cand cand "${pgo[@]}" --layout-order-out "$W/order-cand.txt"
b plain-cand cand --no-layout-order
b plain-base2 base --no-layout-order
if [ "${IDENT:-0}" = 1 ]; then
  SCRIPTC_NO_CACHE=1 b full-cand cand --layout-order "$W/order-cand.txt"
  SCRIPTC_NO_CACHE=1 b full-cand2 cand --layout-order "$W/order-cand.txt"
  tac "$W/order-cand.txt" > "$W/order-rev.txt"
  SCRIPTC_NO_CACHE=1 b planted-cand cand --layout-order "$W/order-rev.txt"
  SCRIPTC_NO_CACHE=1 b prof-base base --layout-profile
  SCRIPTC_NO_CACHE=1 b prof-cand cand --layout-profile
  cp "$W"/order-*.txt "$R/"
fi
