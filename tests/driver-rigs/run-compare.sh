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
if [ "$driver" = earlyconn ]; then
  sudo ip link add hole0 type dummy && sudo ip addr add 10.99.0.1/24 dev hole0 && sudo ip link set hole0 up || exit 1
  node -e 'const s=require("net").connect({host:"10.99.0.2",port:9});let v="silent for 3 s";s.on("error",(e)=>{v=e.code});s.on("connect",()=>{v="connected"});setTimeout(()=>{console.log("black hole:",v);s.destroy()},3000)'
  echo "--- node"; timeout 120 node --no-warnings "$entry" 2>&1 | tee "$out/$driver.node.out"
  echo "--- binary"; timeout 120 "$bin" 2>&1 | tee "$out/$driver.bin.out"
  cmp -s "$out/$driver.node.out" "$out/$driver.bin.out"
  exit $?
fi
# A localhost connect beside Node: the addresses, their order, the time, and the system calls per connection.
if [ "${driver%-llvm}" = localdial ]; then
  grep -qE '^::1[[:space:]].*\blocalhost\b' /etc/hosts || echo '::1 localhost' | sudo tee -a /etc/hosts >/dev/null
  command -v strace >/dev/null || sudo apt-get install -y strace >/dev/null
  node -e 'require("dns").lookup("localhost",{all:true},(e,a)=>console.log("resolver:",a.map((x)=>x.address).join(" ")))'
  run_node=(node --no-warnings "$entry"); run_bin=("$bin")
  # where a round's time goes: every system call of three rounds, with its time and duration
  for arm in node bin; do
    if [ $arm = node ]; then cmd=("${run_node[@]}"); else cmd=("${run_bin[@]}"); fi
    strace -f -qq -tt -T -o "$out/$arm-full.strace" "${cmd[@]}" typed 3 > /dev/null 2>&1
    echo "=== $arm: calls of 1 ms or more"; awk '{d=$NF; gsub(/[<>]/,"",d); if (d+0>=0.001) print}' "$out/$arm-full.strace" | grep -v execve | tail -40 | cut -c1-200
  done
  echo "=== bin: the second round"; grep -n 'connect(' "$out/bin-full.strace" | sed -n '11p' | cut -d: -f1 | { read -r n; sed -n "${n},$((n+170))p" "$out/bin-full.strace" | cut -c1-170; }
  # wall and CPU of 2000 connections per lane, without a tracer
  command -v /usr/bin/time >/dev/null || sudo apt-get install -y time >/dev/null
  for lane in ip typed bag; do
    for arm in node bin; do
      if [ $arm = node ]; then cmd=("${run_node[@]}"); else cmd=("${run_bin[@]}"); fi
      for r in 1 2 3; do /usr/bin/time -f "cpu $arm $lane user=%U sys=%S wall=%e" "${cmd[@]}" $lane 200 2>&1 >/dev/null | tr '\n' ' '; echo; done
    done
  done
  for lane in ip typed bag; do
    for arm in node bin; do
      if [ $arm = node ]; then cmd=("${run_node[@]}"); else cmd=("${run_bin[@]}"); fi
      for r in 1 2 3; do echo "$arm $("${cmd[@]}" $lane 200 2>&1 | tr '\n' ' ')"; done
      for n in 1 101; do
        strace -f -qq -e trace=network,close,openat,read,fcntl,ioctl,epoll_ctl,epoll_wait,epoll_pwait,poll,ppoll -o "$out/$arm-$lane-$n.strace" "${cmd[@]}" $lane $n > /dev/null 2>&1
      done
      python3 -I - "$out/$arm-$lane-1.strace" "$out/$arm-$lane-101.strace" "$arm $lane" <<'PY'
import re, sys, collections
def count(p):
    c = collections.Counter()
    for line in open(p, errors="replace"):
        m = re.match(r"(?:\d+\s+)?([a-z_0-9]+)\(", line)
        if m: c[m.group(1)] += 1
    return c
a, b = count(sys.argv[1]), count(sys.argv[2])
per = {k: (b[k] - a[k]) / 1000 for k in b if abs(b[k] - a[k]) >= 50}
print(sys.argv[3], "syscalls per connection:", " ".join(f"{k}={v:.2f}" for k, v in sorted(per.items())), "total", round(sum(per.values()), 2))
PY
      echo "$arm $lane first connects:"; grep -m6 -E 'connect\(' "$out/$arm-$lane-1.strace" | grep -oE 'connect\(.*' | sed -E 's/sin6?_port=htons\([0-9]+\)/port/' | cut -c1-140
    done
  done
  exit 0
fi
# A black hole: an IPv6 address on a dummy link, which drops every packet, listed before 127.0.0.1 for hole.test.
if [ "${driver%-llvm}" = zapo-proxy114hole ]; then
  sudo ip link add hole0 type dummy && sudo ip addr add 2001:db8::1/64 dev hole0 nodad && sudo ip link set hole0 up || exit 1
  printf '2001:db8::2 hole.test\n127.0.0.1 hole.test\n' | sudo tee -a /etc/hosts >/dev/null
  # positive control: the address takes a connect and never answers it
  node -e 'const s=require("net").connect({host:"2001:db8::2",port:9});let v="silent for 3 s";s.on("error",(e)=>{v=e.code});s.on("connect",()=>{v="connected"});setTimeout(()=>{console.log("black hole:",v);s.destroy()},3000)'
  ( cd "$here/zapo-proxy114" && timeout 120 node --no-warnings --import tsx zapo-hole.ts ) > "$out/$driver.node.out" 2> "$out/$driver.node.err"; echo "exit=$?" >> "$out/$driver.node.out"
  timeout 120 "$bin" > "$out/$driver.bin.out" 2> "$out/$driver.bin.err"; echo "exit=$?" >> "$out/$driver.bin.out"
  echo "--- node"; grep -E "^app|^exit" "$out/$driver.node.out"; grep elapsed "$out/$driver.node.err"
  echo "--- binary"; grep -E "^app|^exit" "$out/$driver.bin.out"; grep elapsed "$out/$driver.bin.err"; tail -5 "$out/$driver.bin.err"
  cmp -s <(grep -E "^app|^exit" "$out/$driver.node.out") <(grep -E "^app|^exit" "$out/$driver.bin.out")
  exit $?
fi
# zapo-proxy is the client of a scenario: peer.mts (on Node) is the fake server, the CONNECT proxy and the phone. The Node
# client runs first and has to finish the whole scenario, or there is no reference to compare with.
if [ "${driver#zapo-proxy}" != "$driver" ]; then
  rig=$here/${entry%/*}
  scenario=$here/zapo-proxy/peer.mts
  case "$entry" in */zapo-userform.ts) scenario=$here/zapo-proxy/peer-userform.mts ;; esac
  case "$rig" in *114) sha=cdd1464f09f5ccd9944e501be2902a059efc8c76 ;; *) sha=1147011e218eff028b4b7ebcbf7aa7a3f8dc7284 ;; esac
  mkdir -p "$rig/tree"
  curl -fsSL "https://codeload.github.com/vinikjkkj/zapo/tar.gz/$sha" | tar -xz -C "$rig/tree" --strip-components=1 || exit 1
  # The measured twin: Node and the binary in turn, three times each, then one profiled run of the binary.
  if [ "${driver%-llvm}" = zapo-proxy114cuts ]; then
    gcc -O2 -fPIC -shared -o "$out/heapsite.so" "$here/zapo-proxy/heapsite.c" -lpthread || exit 1
    rc=0
    for mode in peer reconnect; do
      for arm in node bin; do
        stem=$out/$arm-$mode
        if [ $arm = node ]; then
          cmd=(env ZAPO_MEM_OUT="$stem.mem" node --no-warnings --expose-gc --import "$here/zapo-proxy/nodemem.mjs" "$here/$entry")
        else
          cmd=(env LD_PRELOAD="$out/heapsite.so" HS_ONLY="$(basename "$bin")" HS_OUT="$stem.hs" SCR_CYCLE_ARENA=0 "$bin")
        fi
        ( cd "$rig/tree" && CUTMODE=$mode ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server timeout 2400 node --no-warnings --import tsx "$here/zapo-proxy/peer-userperf.mts" "${cmd[@]}" ) \
          > "$stem.out" 2> "$stem.err" || { echo "$driver: $arm $mode did not finish"; tail -5 "$stem.out"; tail -20 "$stem.err"; rc=1; }
      done
    done
    python3 -I "$here/zapo-proxy/cutdiff.py" "$bin" "$out"
    rm -f "$out"/*.hs.[0-9]*
    exit $rc
  fi
  case "$entry" in
    */zapo-userperf.ts)
      measure() { ( cd "$rig/tree" && ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server timeout 2400 node --no-warnings --import tsx "$here/zapo-proxy/peer-userperf.mts" "$@" ); }
      rc=0
      for i in 1; do
        measure node --no-warnings "$here/$entry" > "$out/$driver.node.$i.out" 2> "$out/$driver.node.$i.err" \
          || { echo "$driver: Node run $i did not finish"; cat "$out/$driver.node.$i.out"; tail -30 "$out/$driver.node.$i.err"; rc=1; }
        measure "$bin" > "$out/$driver.bin.$i.out" 2> "$out/$driver.bin.$i.err" \
          || { echo "$driver: binary run $i did not finish"; cat "$out/$driver.bin.$i.out"; tail -30 "$out/$driver.bin.$i.err"; rc=1; }
      done
      node "$here/zapo-proxy/perf-table.mjs" "$out" "$driver"
      # the probe lines of the binary run, with every timer's code address named from the symbol table
      nm -n --defined-only "$bin" > "$out/syms.txt"
      python3 -I "$here/zapo-proxy/timers.py" "$out/syms.txt" "$out/$driver.bin.1.err"
      if false; then
        mkdir -p "$out/profile"
        ZAPO_PERF_DIR="$out/profile" measure "$bin" > "$out/$driver.profile.out" 2> "$out/$driver.profile.err" || tail -20 "$out/$driver.profile.out"
        for data in "$out"/profile/*.data; do
          echo "--- self samples of the binary, step $(basename "$data" .data)"
          perf report -i "$data" --no-children --percent-limit 2 --sort dso,sym 2> /dev/null | grep -v '^$' | head -30
          rm -f "$data"
        done
      fi
      exit $rc ;;
  esac
  peer() { ( cd "$rig/tree" && ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server timeout 400 node --no-warnings --import tsx "$scenario" "$@" ); }
  peer node --no-warnings "$here/$entry" > "$out/$driver.node.out" 2> "$out/$driver.node.err" \
    || { echo "$driver: the Node reference did not finish"; cat "$out/$driver.node.out"; tail -40 "$out/$driver.node.err"; exit 1; }
  echo "--- node stdout"; cat "$out/$driver.node.out"
  peer "$bin" > "$out/$driver.bin.out" 2> "$out/$driver.bin.err"
  rc=$?
  if cmp -s "$out/$driver.node.out" "$out/$driver.bin.out"; then
    echo "$driver: stdout SAME ($(wc -c < "$out/$driver.node.out") bytes)"
  else
    echo "$driver: stdout DIFFERS (node vs binary):"
    diff "$out/$driver.node.out" "$out/$driver.bin.out" | head -40
    tail -40 "$out/$driver.bin.err"
    rc=1
  fi
  exit $rc
fi
# A resolver that never answers: an address on a dummy link, asked for with a 3 s timeout and no retry.
if [ "${driver%-llvm}" = slowdns ]; then
  sudo ip link add hole0 type dummy && sudo ip addr add 10.99.0.1/24 dev hole0 && sudo ip link set hole0 up || exit 1
  # the runner reports through the same resolver: put it back however this script ends
  sudo cp --remove-destination "$(readlink -f /etc/resolv.conf)" /etc/resolv.conf.kept && sudo cp /etc/nsswitch.conf /etc/nsswitch.kept || exit 1
  grep -qw "$(hostname)" /etc/hosts || echo "127.0.0.1 $(hostname)" | sudo tee -a /etc/hosts >/dev/null
  trap 'sudo cp --remove-destination /etc/resolv.conf.kept /etc/resolv.conf; sudo cp /etc/nsswitch.kept /etc/nsswitch.conf' EXIT
  sudo rm -f /etc/resolv.conf && printf 'nameserver 10.99.0.2\noptions timeout:3 attempts:1\n' | sudo tee /etc/resolv.conf >/dev/null
  sudo sed -i 's/^hosts:.*/hosts: files dns/' /etc/nsswitch.conf
  # positive control: a lookup takes the whole timeout and ends unanswered
  timeout 60 node -e 'const t=Date.now();require("dns").lookup("control.slow.example",(e)=>console.log("resolver:",e?.code,"after",Date.now()-t,"ms"))'
fi
if [ "${driver#pg-idle}" != "$driver" ]; then node "$here/pg-idle-proxy.mjs" & sleep 1; fi
timeout 300 node --no-warnings "$entry" > "$out/$driver.node.out" 2> "$out/$driver.node.err"
echo "exit=$?" >> "$out/$driver.node.out"
timeout 300 "$bin" > "$out/$driver.bin.out" 2> "$out/$driver.bin.err"
echo "exit=$?" >> "$out/$driver.bin.out"
if [ "${driver#pg-idle}" != "$driver" ]; then echo "--- node"; cat "$out/$driver.node.out" "$out/$driver.node.err"; echo "--- binary"; cat "$out/$driver.bin.out"; tail -20 "$out/$driver.bin.err"; fi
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
echo "--- node stdout"; cat "$out/$driver.node.out"
exit $rc
