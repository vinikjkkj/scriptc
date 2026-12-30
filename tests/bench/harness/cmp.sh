#!/bin/bash
# LAB: cmp.sh <rest|messaging-memory>: (1) the plain binaries of an earlier ordered run, base against candidate; (2) the control:
# both compilers built from BOTH checkout directories (the directories are renamed), so arm and path are told apart.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
program=${1:?}; W=$BENCH_WORK/cmp; R=$BENCH_WORK/result; mkdir -p "$W" "$R"
H=$BENCH_DIR/harness; needles="/wt-base/ /wt/"
old=$(find "$GITHUB_WORKSPACE/oldbins" -type f -name '*.bin' ! -name '*-ordered.bin' | sort)
echo "OLD: $old"
python3 -I "$H/cmpplain.py" $(echo "$old" | grep '/base/' | head -1) $(echo "$old" | grep '/cand/' | head -1) $needles | tee "$R/cmp-old.txt"
if [ "$program" = rest ]; then
  D=$BENCH_WORK/rest; mkdir -p "$D"
  cp "$BENCH_ROOT"/tests/driver-rigs/{package.json,pnpm-lock.yaml,tsconfig.json} "$D/"
  ( cd "$D" && pnpm install --frozen-lockfile --ignore-workspace --ignore-scripts --config.strict-dep-builds=false ) || exit 1
  cp "$BENCH_DIR/rest/zapo-rest-mysql.ts" "$D/"; cd "$D"; entry=zapo-rest-mysql.ts; extra=(--npm-static mysql2)
else
  bash "$H/mkbench.sh" memory messaging || exit 1
  cd "$ZB_APP"; entry=tree/packages/fake-server/bench-messaging-memory/messaging.bench.ts; extra=()
fi
A=$WT_BASE_DIR; B=$WT_DIR   # the two directories; "base" and "cand" below name the compiler sources
build() { # <label> <checkout that holds the compiler>
  rm -rf "$W/cache" "$W/out.bin" "$W/$1.argv" "$2/packages/runtime/.cache" "$2/packages/runtime/vendor/.cache"   # the vendored archives live in the checkout and carry its path
  SCRIPTC_CACHE_DIR=$W/cache SCRIPTC_CC_ARGV=$W/$1.argv $BENCH_NODE --max-old-space-size=12288 "$2/packages/cli/dist/main.js" build "$entry" \
    --backend "$BACKEND" --provenance-sources "${extra[@]}" --no-layout-order -o "$W/out.bin" > "$R/$1.log" 2>&1 || { tail -30 "$R/$1.log"; exit 1; }
  cp "$W/out.bin" "$W/$1.bin"
  grep -a -- 'out.bin' "$W/$1.argv" | tail -1 > "$R/$1.link"; [ -s "$R/$1.link" ] || tail -c 4000 "$W/$1.argv" > "$R/$1.link"
  echo "CMPBUILD $1 sha=$(sha256sum "$W/$1.bin" | cut -c1-12) cc-calls=$(wc -l < "$W/$1.argv") link-argv-sha=$(sha256sum < "$R/$1.link" | cut -c1-12)" | tee -a "$R/summary.md"
}
build base-at-base "$A"
build cand-at-cand "$B"
mv "$A" "$A.tmp" && mv "$B" "$A" && mv "$A.tmp" "$B" || exit 1   # now the candidate's files sit at wt-base and main's at wt
build cand-at-base "$A"
build base-at-cand "$B"
mv "$A" "$A.tmp" && mv "$B" "$A" && mv "$A.tmp" "$B" || exit 1
for pair in "base-at-base cand-at-base" "base-at-cand cand-at-cand" "base-at-base base-at-cand"; do
  set -- $pair
  cmp -s "$W/$1.bin" "$W/$2.bin" && echo "CMPVERDICT $1 == $2" || echo "CMPVERDICT $1 != $2"
done | tee -a "$R/summary.md"
python3 -I "$H/cmpplain.py" "$W/base-at-base.bin" "$W/base-at-cand.bin" $needles | tee "$R/cmp-dirs.txt"
echo "LINK base-at-base: $(cut -c1-3000 "$R/base-at-base.link")"
echo "LINK cand-at-base: $(cut -c1-3000 "$R/cand-at-base.link")"
cmp -s "$R/base-at-base.link" "$R/cand-at-base.link" && echo "CMPLINK same" || echo "CMPLINK differs"
