#!/bin/bash
# run-compare.sh <driver> <built-binary> <out-dir>
# Runs the driver's entry on Node and the compiled binary of the same entry, then compares stdout, stderr and the exit code.
# Writes <out-dir>/<driver>.node.{out,err} and <driver>.bin.{out,err} (the exit code is the last line of .out); exits 1 on any difference.
set -u
driver=$1; bin=$(readlink -f "$2"); out=$(readlink -m "$3")
here=$(cd "$(dirname "$0")" && pwd)
. "$here/entries.sh"
mkdir -p "$out"
cd "$here"
timeout 300 node --no-warnings "$entry" > "$out/$driver.node.out" 2> "$out/$driver.node.err"
echo "exit=$?" >> "$out/$driver.node.out"
timeout 300 "$bin" > "$out/$driver.bin.out" 2> "$out/$driver.bin.err"
echo "exit=$?" >> "$out/$driver.bin.out"
rc=0
for s in out err; do
  if cmp -s "$out/$driver.node.$s" "$out/$driver.bin.$s"; then
    echo "$driver: std$s SAME ($(wc -c < "$out/$driver.node.$s") bytes)"
  else
    echo "$driver: std$s DIFFERS (node vs binary):"
    diff "$out/$driver.node.$s" "$out/$driver.bin.$s" | head -40
    rc=1
  fi
done
# zapo-pq also crosses the two implementations: the state each step leaves (sessions, keys, messages in flight) is continued
# by the other one, and every step must print what Node alone prints. The control flips one byte of a message in flight
# and must change the output, or the comparison proves nothing.
case "$driver" in zapo-pq|zapo-pq-llvm)
  run_node() { timeout 300 node --no-warnings "$entry" "$@" 2>&1; echo "exit=$?"; }
  run_bin() { timeout 300 "$bin" "$@" 2>&1; echo "exit=$?"; }
  d="$out/state"; mkdir -p "$d"
  run_node init "$d/r0.json" > "$d/r0.out"; run_node step "$d/r0.json" "$d/r1.json" > "$d/r1.out"; run_node step "$d/r1.json" "$d/r2.json" > "$d/r2.out"
  # chain a: binary, Node, binary. chain b: Node, binary, Node.
  run_bin init "$d/a0.json" > "$d/a0.out"; run_node step "$d/a0.json" "$d/a1.json" > "$d/a1.out"; run_bin step "$d/a1.json" "$d/a2.json" > "$d/a2.out"
  run_node init "$d/b0.json" > "$d/b0.out"; run_bin step "$d/b0.json" "$d/b1.json" > "$d/b1.out"; run_node step "$d/b1.json" "$d/b2.json" > "$d/b2.out"
  for i in 0 1 2; do
    grep -qx "exit=0" "$d/r$i.out" || { echo "$driver: the Node reference step $i failed:"; cat "$d/r$i.out"; rc=1; }
    for c in a b; do
      if cmp -s "$d/r$i.out" "$d/$c$i.out"; then
        echo "$driver: chain $c step $i SAME ($(wc -l < "$d/r$i.out") lines)"
      else
        echo "$driver: chain $c step $i DIFFERS (node alone vs crossed):"; diff "$d/r$i.out" "$d/$c$i.out" | head -20; rc=1
      fi
    done
  done
  node -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1]));const c=Buffer.from(s.flights[0].ciphertext,"base64");c[c.length-1]^=1;s.flights[0].ciphertext=c.toString("base64");fs.writeFileSync(process.argv[2],JSON.stringify(s))' "$d/b0.json" "$d/plant.json"
  run_bin step "$d/plant.json" "$d/plant1.json" > "$d/plant.out"
  if cmp -s "$d/r1.out" "$d/plant.out"; then
    echo "$driver: CONTROL DID NOT FIRE: a corrupted message in flight left the output unchanged"; rc=1
  else
    echo "$driver: control fired on a flipped byte:"; diff "$d/r1.out" "$d/plant.out" | head -6
  fi
  ;;
esac
echo "--- node stdout"; cat "$out/$driver.node.out"
exit $rc
