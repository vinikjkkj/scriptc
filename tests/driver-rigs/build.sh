#!/bin/bash
# build.sh <driver> <cli-dist-main.js> <out-prefix>
# Real driver build, the same recipe as the box's canonical rigs (~/sc/rigs/<driver>/build.sh):
# compile the driver's zapo store entry with --provenance-sources on the C backend (a "-llvm" driver name: the LLVM backend).
# mysql2 is measured WITH --npm-static mysql2 (the defined mysql2 count).
# Writes <out-prefix>.txt (the compiler's full output, ending with rc=N) and, on rc=0, <out-prefix>.bin.
# Always exits 0: a refused build (rc=1) is the expected measurement, not a job failure.
set -u
driver=$1; cli=$(readlink -f "$2"); out=$(readlink -m "$3")
here=$(cd "$(dirname "$0")" && pwd)
. "$here/entries.sh"
mkdir -p "$(dirname "$out")"
cd "$here"
if [ "${driver%-llvm}" = agents ]; then
  bins=$(mktemp -d); rc=0; : > "$out.txt"
  for f in proxy-agents/m*/*.ts; do
    dir=${f%/*}; name=$(basename "$f" .ts)
    ( cd "$dir" && timeout 1800 node --max-old-space-size=12288 "$cli" build "$name.ts" --provenance-sources --backend "$backend" -o "$bins/$name" ) > "$bins/$name.log" 2>&1 || rc=1
    echo "$driver: $name $([ -f "$bins/$name" ] && echo built || echo REFUSED)" | tee -a "$out.txt"
    [ -f "$bins/$name" ] || grep -E -A6 'error SC' "$bins/$name.log" | head -40 | tee -a "$out.txt"
  done
  tar -cf "$out.bin" -C "$bins" --exclude='*.log' .
  # a refused probe is a row of the table, not a failed build: the built ones still have to run
  echo "rc=0" >> "$out.txt"
  exit 0
fi
# The hang hunt: one corpus row, built with --sanitize, eight runs at a time, 20 s each. "shared" runs side by side in the
# runner's network, as a corpus shard does; "alone" gives every run a network namespace of its own, where no other run can
# be handed a port it has freed. Any hang or wrong output fails the driver.
if [ "$driver" = hang ]; then
  wt=$(cd "$(dirname "$cli")/../../.." && pwd); : > "$out.txt"; src=$(ls "$wt"/tests/corpus/26725-*) || exit 1; rc=0
  # Node with the port the row frees taken on purpose by a listener that answers nothing
  if grep -q 'createServer()' "$src"; then
    ( cd "$wt" && timeout 20 node --import "$here/hang-squat.mjs" "$src" ) > /tmp/squat.out 2>&1
    echo "node with the freed port taken: exit $? (124 = hung), last line: $(tail -1 /tmp/squat.out)" >> "$out.txt"
  fi
  for b in c llvm; do
    d=$(mktemp -d)
    ( cd "$wt" && timeout 60 node "$src" ) > "$d/node.out" 2>/dev/null
    if ! ( cd "$wt" && node "$cli" build "$src" --backend $b --sanitize -o "$d/bin" ) > "$d/log" 2>&1; then
      echo "hang $b: REFUSED" >> "$out.txt"; tail -20 "$d/log" >> "$out.txt"; rc=1; continue
    fi
    for arm in shared:200 alone:400; do
      r="$d/${arm%:*}"; mkdir "$r"; cp "$d/node.out" "$r/"
      if [ "${arm%:*}" = shared ]; then
        ( cd "$wt" && seq "${arm#*:}" | timeout 3000 xargs -P 8 -I {} bash "$here/hang-one.sh" "$d/bin" "$r" {} ) > "$r/results"
      else
        ( cd "$wt" && seq "${arm#*:}" | timeout 3000 xargs -P 8 -I {} sudo unshare -n sh -c 'ip link set lo up && exec setpriv --reuid="$0" --regid="$1" --clear-groups bash "$2" "$3" "$4" {}' "$(id -u)" "$(id -g)" "$here/hang-one.sh" "$d/bin" "$r" ) > "$r/results"
      fi
      hung=$(grep -c '^HANG' "$r/results"); bad=$(grep -c '^BAD' "$r/results"); ok=$(grep -c '^OK' "$r/results")
      echo "hang $b ${arm%:*}: $(wc -l < "$r/results") runs, $hung hung, $bad wrong output or exit, $ok ok" >> "$out.txt"
      [ "$ok" = "${arm#*:}" ] || rc=1
      cat "$r/dump.txt" "$r/bad.txt" >> "$out.txt" 2>/dev/null
    done
  done
  cat "$out.txt"
  echo "rc=$rc" >> "$out.txt"
  exit 0
fi
if [ "$driver" = rows ]; then
  wt=$(cd "$(dirname "$cli")/../../.." && pwd); tmp=$(mktemp -d); rc=0; : > "$out.txt"
  while read -r row reps; do
    [ -n "$row" ] || continue
    src=$(ls "$wt"/tests/corpus/$row-*) || { rc=1; continue; }
    ( cd "$wt" && timeout 60 node "$src" ) > "$tmp/$row.node" 2>/dev/null
    for b in c llvm; do
      if ! node "$cli" build "$src" --backend $b -o "$tmp/$row-$b" > "$tmp/$row-$b.log" 2>&1; then
        echo "$row $b REFUSED"; grep -A6 'error SC' "$tmp/$row-$b.log" | head -20; rc=1; continue
      fi
      for i in $(seq "${reps:-1}"); do
        SCRIPTC_RC_AUDIT=1 timeout 60 "$tmp/$row-$b" > "$tmp/$row-$b.out" 2>&1
        code=$?
        if cmp -s "$tmp/$row.node" "$tmp/$row-$b.out"; then echo "$row $b run $i SAME ($(wc -l < "$tmp/$row.node") lines, exit $code)"
        else echo "$row $b run $i DIFFERS (exit $code)"; diff "$tmp/$row.node" "$tmp/$row-$b.out" | head -20; rc=1; fi
      done
    done
  done < rows.txt >> "$out.txt"
  json=packages/compiler/test/ts7/baselines/order-parity.json
  ( cd "$wt" && SCRIPTC_UPDATE_BASELINES=1 timeout 1800 node node_modules/vitest/vitest.mjs run packages/compiler/test/ts7/order-parity.test.ts -t "record MISSING" ) > "$tmp/rec.log" 2>&1 || { tail -30 "$tmp/rec.log" >> "$out.txt"; rc=1; }
  cp "$wt/$json" "$out.bin"
  cat "$out.txt"
  echo "rc=$rc" >> "$out.txt"
  exit 0
fi
# the complete user-form programs need more than Node's default heap on a 16 GB runner; the compiler's own peak RSS and
# wall time go to the job log.
[ "${driver%-llvm}" = zapo-proxy114leak ] && export SCRIPTC_PROF_CFLAGS="-fno-omit-frame-pointer -DSCR_POOL_BUDGET=0"
[ "$driver" = zapo-proxy114longmy ] && export SCRIPTC_PROF_CFLAGS="-fno-omit-frame-pointer -DSCR_POOL_BUDGET=0"
[ "$driver" = zapo-proxy114held ] && export SCRIPTC_PROF_CFLAGS="-fno-omit-frame-pointer"
[ "$driver" = zapo-proxy114heldnp ] && export SCRIPTC_PROF_CFLAGS="-fno-omit-frame-pointer -DSCR_POOL_BUDGET=0"
[ "$driver" = zapo-proxy114cuts ] && export SCRIPTC_PROF_CFLAGS="-fno-omit-frame-pointer -DSCR_POOL_BUDGET=0"
clock=()
[ -x /usr/bin/time ] && clock=(/usr/bin/time -f "compile: peak %M kB, wall %es, cpu %Us+%Ss" -o "$out.time")
timeout 19800 "${clock[@]}" node --max-old-space-size=12288 "$cli" build "$entry" --provenance-sources "${extra[@]}" --backend "$backend" -o "$out.bin" > "$out.txt" 2>&1
rc=$?
echo "rc=$rc" >> "$out.txt"
# keep the binary of a successful build (uploaded as its own artifact); drop a partial one
[ "$rc" = 0 ] || rm -f "$out.bin"
echo "$driver: $(tail -1 "$out.txt") errors=$(grep -c ' - error SC' "$out.txt")"
[ -f "$out.time" ] && tail -1 "$out.time"
exit 0
