#!/bin/bash
# ab-perf.sh <driver> <base-binary> <cand-binary> <out-dir> <reps>: Node, base and cand in turn on this one machine.
set -u
driver=$1; base_bin=$(readlink -f "$2"); cand_bin=$(readlink -f "$3"); out=$(readlink -m "$4"); reps=$5
here=$(cd "$(dirname "$0")" && pwd)
. "$here/entries.sh"
mkdir -p "$out"
cd "$here"
rig=$here/${entry%/*}
case "$rig" in *114) sha=cdd1464f09f5ccd9944e501be2902a059efc8c76 ;; *) sha=1147011e218eff028b4b7ebcbf7aa7a3f8dc7284 ;; esac
mkdir -p "$rig/tree"
curl -fsSL "https://codeload.github.com/vinikjkkj/zapo/tar.gz/$sha" | tar -xz -C "$rig/tree" --strip-components=1 || exit 1
measure() { ( cd "$rig/tree" && ZAPO_PERF_STAT=1 ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server timeout 600 node --no-warnings --import tsx "$here/zapo-proxy/peer-userperf.mts" "$@" ); }
one() { # <arm> <turn> <command...>
  local arm=$1 i=$2; shift 2
  measure "$@" > "$out/$driver.$arm.$i.out" 2> "$out/$driver.$arm.$i.err" \
    || { echo "$driver: $arm turn $i did not finish"; tail -5 "$out/$driver.$arm.$i.out"; tail -30 "$out/$driver.$arm.$i.err"; [ "$arm" = node ] || rc=1; } # a failed Node turn is reported by n, not by the job
}
rc=0
for i in $(seq 1 "$reps"); do
  if [ $((i % 2)) = 1 ]; then order="node base cand"; else order="node cand base"; fi
  for arm in $order; do
    case $arm in
      node) one node "$i" node --no-warnings "$here/$entry" ;;
      base) one base "$i" "$base_bin" ;;
      cand) one cand "$i" "$cand_bin" ;;
    esac
  done
done
node "$here/zapo-proxy/ab-table.mjs" "$out" "$driver"
exit $rc
