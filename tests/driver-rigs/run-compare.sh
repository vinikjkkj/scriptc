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
# ws-peer is two processes: a server printing "ports ..." and a client that ends it. The reference is Node on both ends;
# the binary is then each end against Node, and both ends.
pair() { # <server-command> <client-command> <stem>
  : > "$out/$3.server.out"
  timeout 300 $1 server > "$out/$3.server.out" 2> "$out/$3.server.err" &
  local sp=$!
  for _ in $(seq 300); do grep -q '^ports' "$out/$3.server.out" && break; sleep 0.1; done
  timeout 300 $2 client $(sed -n 's/^ports //p' "$out/$3.server.out") > "$out/$3.out" 2> "$out/$3.err"
  echo "exit=$?" >> "$out/$3.out"
  wait $sp
  echo "server exit=$?" >> "$out/$3.out"
  grep -v '^ports' "$out/$3.server.out" >> "$out/$3.out"
  cat "$out/$3.server.err" >> "$out/$3.err"
}
if [ "${driver#ws-peer}" != "$driver" ]; then
  node="node --no-warnings $entry"
  pair "$node" "$node" "$driver.node"
  rc=0
  for combo in server client both; do
    case $combo in
      server) pair "$bin" "$node" "$driver.$combo" ;;
      client) pair "$node" "$bin" "$driver.$combo" ;;
      both)   pair "$bin" "$bin" "$driver.$combo" ;;
    esac
    for s in out err; do
      if cmp -s "$out/$driver.node.$s" "$out/$driver.$combo.$s"; then
        echo "$driver: binary $combo std$s SAME ($(wc -c < "$out/$driver.node.$s") bytes)"
      else
        echo "$driver: binary $combo std$s DIFFERS (node vs binary):"
        diff "$out/$driver.node.$s" "$out/$driver.$combo.$s" | head -40
        rc=1
      fi
    done
  done
  echo "--- node stdout"; cat "$out/$driver.node.out"
  exit $rc
fi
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
if [ $rc != 0 ]; then
  echo "--- binary stdout"; head -60 "$out/$driver.bin.out"
  echo "--- binary stderr"; head -60 "$out/$driver.bin.err"
fi
echo "--- node stdout"; cat "$out/$driver.node.out"
exit $rc
