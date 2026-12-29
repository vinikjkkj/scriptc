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
if [ "${driver%-llvm}" = agents ]; then
  bins=$(mktemp -d); tar -xf "$bin" -C "$bins"; rc=0
  for f in proxy-agents/m*/*.ts; do
    dir=${f%/*}; name=$(basename "$f" .ts); kind=https
    case $name in http[0-9]) kind=http ;; socks*) kind=socks ;; esac
    ( cd "$dir" && timeout 120 node ../peer.mjs $kind node --no-warnings --experimental-strip-types "$name.ts" ) > "$out/$name.node.out" 2>&1
    if [ ! -f "$bins/$name" ]; then echo "$name: REFUSED (see the build job); node: $(tail -1 "$out/$name.node.out")"; rc=1; continue; fi
    ( cd "$dir" && timeout 120 node ../peer.mjs $kind "$bins/$name" ) > "$out/$name.bin.out" 2>&1
    if cmp -s "$out/$name.node.out" "$out/$name.bin.out"; then echo "$name: SAME; $(tail -1 "$out/$name.node.out")"
    else echo "$name: DIFFERS; node: $(tail -1 "$out/$name.node.out")"; diff "$out/$name.node.out" "$out/$name.bin.out" | head -20 | cut -c1-300; rc=1; fi
  done
  exit $rc
fi
# zapo-wire: peer-wire.mts (on Node) is the fake server, the contact and the phone; each arm starts from an empty database,
# once with the stores' history handling alone and once with a custom history sink.
if [ "${driver#zapo-wire}" != "$driver" ]; then
  rig=$here/zapo-wire
  mkdir -p "$rig/tree"
  curl -fsSL "https://codeload.github.com/vinikjkkj/zapo/tar.gz/cdd1464f09f5ccd9944e501be2902a059efc8c76" | tar -xz -C "$rig/tree" --strip-components=1 || exit 1
  export ZW_PG=postgres://postgres:p@127.0.0.1:5432/postgres
  rc=0
  for sink in 0 1; do
    for arm in node bin; do
      stem=$out/$arm-sink$sink
      PGPASSWORD=p psql -q -h 127.0.0.1 -U postgres -c 'drop schema public cascade; create schema public' || exit 1
      if [ $arm = node ]; then cmd=(node --no-warnings --import tsx "$here/$entry"); else cmd=("$bin"); fi
      ( cd "$rig/tree" && ZW_SINK=$sink ZW_OUT="$stem.jsonl" ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server timeout 600 node --no-warnings --import tsx "$rig/peer-wire.mts" "${cmd[@]}" ) \
        > "$stem.out" 2> "$stem.err" || { echo "$driver: $arm sink=$sink did not finish"; tail -5 "$stem.out"; tail -40 "$stem.err"; rc=1; }
    done
    echo "=== sink=$sink"
    python3 -I "$rig/wirediff.py" "$out/node-sink$sink.jsonl" "$out/bin-sink$sink.jsonl" || rc=1
  done
  exit $rc
fi
# zapo-proxy is the client of a scenario: peer.mts (on Node) is the fake server, the CONNECT proxy and the phone. The Node
# client runs first and has to finish the whole scenario, or there is no reference to compare with.
if [ "${driver#zapo-proxy}" != "$driver" ]; then
  rig=$here/${entry%/*}
  scenario=$here/zapo-proxy/peer.mts
  case "$entry" in */zapo-userform.ts) scenario=$here/zapo-proxy/peer-userform.mts ;; */zapo-shared.ts) scenario=$here/zapo-proxy/peer-shared.mts ;; */zapo-longmy.ts) scenario=$here/zapo-proxy/peer-longmy.mts ;; esac
  case "$rig" in *114) sha=cdd1464f09f5ccd9944e501be2902a059efc8c76 ;; *) sha=1147011e218eff028b4b7ebcbf7aa7a3f8dc7284 ;; esac
  mkdir -p "$rig/tree"
  curl -fsSL "https://codeload.github.com/vinikjkkj/zapo/tar.gz/$sha" | tar -xz -C "$rig/tree" --strip-components=1 || exit 1
  # Does the RSS of five sessions plateau: twenty rounds of reconnects, SOCKS beside HTTPS, both arms.
  [ "$driver" = zapo-proxy114long ] && export ZAPO_KINDS="https socks bare" ZAPO_ROUNDS=20 ZAPO_CASES="1:1024 5:1024" ZAPO_HEAP_PROBE=1
  # Who holds the resident memory of five sessions: the same binary under one allocator knob at a time (RSS per round, no
  # preload), then the heap map with the cycle arena on and off (live bytes by owner per round, arena and free bytes).
  if [ "${driver#zapo-proxy114held}" != "$driver" ]; then
    gcc -O2 -fPIC -shared -o "$out/heapsite.so" "$here/zapo-proxy/heapsite.c" -lpthread || exit 1
    export ZAPO_KINDS="https socks socksws" ZAPO_CASES="5:1024" HS_TRIM=9
    held() { ( cd "$rig/tree" && env ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server "$@" timeout 2400 node --no-warnings --import tsx "$scenario" "$bin" ); }
    for arm in ${ZAPO_HELD_ARMS-}; do
      held ZAPO_ROUNDS=12 "${arm#*:}" > "$out/$driver.${arm%%:*}.out" 2> "$out/$driver.${arm%%:*}.err"
      echo "ARM ${arm%%:*} exit=$?"
      grep '^MEM ' "$out/$driver.${arm%%:*}.err"
    done
    for arena in 1 0; do
      mkdir -p "$out/hs$arena"
      cp "$out/heapsite.so" "$out/hs$arena/" # the client preloads it from the census directory
      held ZAPO_ROUNDS=20 ZAPO_HS_DIR="$out/hs$arena" ZAPO_HS_ARENA=$arena > "$out/$driver.hs$arena.out" 2> "$out/$driver.hs$arena.err"
      echo "CENSUS arena=$arena exit=$?"
      grep '^MEM ' "$out/$driver.hs$arena.err"
      python3 -I "$here/zapo-proxy/roundsdiff.py" "$bin" "$out/hs$arena" 5 9
      rm -f "$out/hs$arena"/*.hs.[0-9]*
    done
    exit 0
  fi
  # The leak hunt: ours alone under the heap map (or, built -asan, under the RC audit), rounds of reconnects.
  if [ "${driver#zapo-proxy114leak}" != "$driver" ]; then
    export ZAPO_KINDS=socks
    if [ "${driver%-asan}" = "$driver" ]; then
      gcc -O2 -fPIC -shared -o "$out/heapsite.so" "$here/zapo-proxy/heapsite.c" -lpthread || exit 1
      export ZAPO_HS_DIR=$out ZAPO_ROUNDS=20 ZAPO_CASES="1:1024 5:1024 1:8192"
    else
      export SCRIPTC_RC_AUDIT=1 ZAPO_ROUNDS=6 ZAPO_CASES="1:1024 5:1024"
    fi
    ( cd "$rig/tree" && ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server timeout 2400 node --no-warnings --import tsx "$scenario" "$bin" ) > "$out/$driver.bin.out" 2> "$out/$driver.bin.err"
    echo "peer exit=$?"
    grep -E '^==|after every' "$out/$driver.bin.out"
    grep '^MEM ' "$out/$driver.bin.err"
    grep -iE -A12 'leak|RC audit|AddressSanitizer' "$out/$driver.bin.err" | head -120
    [ "${driver%-asan}" = "$driver" ] && python3 -I "$here/zapo-proxy/roundsdiff.py" "$bin" "$out"
    rm -f "$out"/*.hs.[0-9]*
    exit 0
  fi
  # The measured twin: Node and the binary in turn, three times each, then one profiled run of the binary.
  if [ "$driver" = zapo-proxy114cuts ]; then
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
  if [ "$driver" = zapo-proxy114longmy ]; then
    # where the CPU of an exchange goes, direct arm: phase by phase, quiet actions on and off, MySQL and memory store
    export ZAPO_KINDS=bare ZAPO_ROUNDS=16 ZAPO_CASES="5:1024" ZAPO_CUT_EVERY=0
    off="SCR_IDLE_ROM=0 SCR_IDLE_COLLECT=0 SCR_HEAP_TRIM_MS=0 SCR_TEXT_DROP=0"
    run() { # <arm> <env assignments and command>
      local name=$1; shift
      ( cd "$rig/tree" && env ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server "$@" ) > "$out/$driver.$name.out" 2> "$out/$driver.$name.err" \
        || { echo "ARM $name did not finish"; tail -20 "$out/$driver.$name.err"; }
      echo "ARM $name"
      grep -E '^(PHASE|ROW) ' "$out/$driver.$name.err" | sed "s/^/$name /"
    }
    peer_js=(timeout 900 node --no-warnings --import tsx "$scenario")
    node_cmd=(node --no-warnings "$here/$entry")
    if [ "${ZAPO_REP:-r1}" = perf ]; then
      for store in mysql memory; do
        run "perf-$store" ZAPO_STORE=$store ZAPO_PERF_OUT="$out/$store.perf" "${peer_js[@]}" "$bin"
        data="$out/$store.perf"
        echo "=== PERF $store: self by shared object"
        perf report -i "$data" --no-children --sort dso -g none 2>/dev/null | grep -v '^#' | grep . | head -12
        echo "=== PERF $store: self by symbol"
        perf report -i "$data" --no-children --percent-limit 0.4 --sort dso,sym -g none 2>/dev/null | grep -v '^#' | grep . | head -90
        echo "=== PERF $store: callers of the copy, hash and cipher symbols"
        perf report -i "$data" --no-children --percent-limit 1.5 -g caller,flat --max-stack 24 -S "$(perf report -i "$data" --no-children --percent-limit 1 --sort sym -g none -F sym 2>/dev/null | grep -iE 'memcpy|memmove|memset|sha|aes|base64|b64|adler|crc|utf8' | sed 's/^ *\[.\] //' | paste -sd, -)" 2>/dev/null | grep -v '^#' | grep . | head -150
        rm -f "$data"
      done
      exit 0
    fi
    arms=(my my-node my-off mem mem-node mem-off my-aa)
    shift_by=$(( (${ZAPO_REP#r} - 1) * 2 ))
    for i in $(seq 0 6); do
      arm=${arms[$(( (i + shift_by) % 7 ))]}
      store=mysql; [ "${arm%%-*}" = mem ] && store=memory
      case "$arm" in
        *-node) run "$arm" ZAPO_STORE=$store "${peer_js[@]}" "${node_cmd[@]}" ;;
        *-off) run "$arm" ZAPO_STORE=$store $off "${peer_js[@]}" "$bin" ;;
        *) run "$arm" ZAPO_STORE=$store "${peer_js[@]}" "$bin" ;;
      esac
    done
    for arm in my my-off mem mem-node mem-off my-aa; do
      if cmp -s "$out/$driver.my-node.out" "$out/$driver.$arm.out"; then echo "$arm stdout SAME as Node"; else echo "$arm stdout DIFFERS"; diff "$out/$driver.my-node.out" "$out/$driver.$arm.out" | head -10; fi
    done
    exit 0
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
  peer() { ( cd "$rig/tree" && ZAPO_FAKE_SERVER=$rig/tree/packages/fake-server timeout "${PEER_TIMEOUT:-1500}" node --no-warnings --import tsx "$scenario" "$@" ); }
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
  grep -h -E '^(MEM|ENDS|NODEHEAP|ROW|CUT|ERRORS) ' "$out/$driver.node.err" | sed 's/^/node /'
  grep -h -E '^(MEM|ENDS|ROW|CUT|ERRORS) ' "$out/$driver.bin.err" | sed 's/^/bin  /'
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
echo "--- node stdout"; cat "$out/$driver.node.out"
exit $rc
