#!/bin/bash
# lab/dynmysql: run.sh <cli-base> <cli-cand> <out> ; compiled ioredis against a redis with requirepass, both ioredis versions, both backends.
here=$(cd "$(dirname "$0")" && pwd); base=$1; cand=$2; out=$3
node_bin=${BENCH_NODE:-node}
mkdir -p "$out"; cd "$out"
sudo apt-get update -q >/dev/null && sudo apt-get install -y -q strace >/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -keyout key.pem -out cert.pem 2>/dev/null
"$node_bin" "$here/proxy.mjs" key.pem cert.pem proxy.log & proxy=$!
for v in 6.0.0 5.11.0; do
  d=$out/io$v; mkdir -p "$d"; cp "$here/probe.ts" "$here/setup.mjs" "$d/"
  ( cd "$d" && echo '{"name":"p","private":true,"type":"module","dependencies":{"ioredis":"'$v'"},"devDependencies":{"@types/node":"22.20.5"}}' > package.json && npm install --no-audit --no-fund >/dev/null 2>&1 )
  [ "$v" = 6.0.0 ] && ( cd "$d" && "$node_bin" setup.mjs ) && echo "requirepass set"
  for side in base cand; do
    cli=$base; [ $side = cand ] && cli=$cand
    for be in c llvm; do
      ( cd "$d" && "$node_bin" "$cli" build probe.ts --provenance-sources --backend $be -o probe-$side-$be > build-$side-$be.log 2>&1 ) || { echo "ioredis $v $side $be BUILD FAILED"; grep -m5 -E "error|SC[0-9]" "$d/build-$side-$be.log"; }
      grep -m1 "ioredis@" "$d/build-$side-$be.log"
    done
  done
  for c in plain password acl url keepalive nodelayoff tls port; do
    for a in node base-c base-llvm cand-c cand-llvm; do
      if [ $a = node ]; then cmd=("$node_bin" --experimental-strip-types probe.ts); else cmd=(./probe-$a); [ -x "$d/probe-$a" ] || continue; fi
      : > "$out/proxy.log"
      got=$(cd "$d" && strace -f -e trace=setsockopt -o trace.txt timeout 30 "${cmd[@]}" $c 2>&1 | head -4 | tr '\n' ';')
      echo "MEASURED ioredis $v $c $a: [$got] rc_opts: $(grep -oE '(TCP_NODELAY|TCP_KEEPIDLE|SO_KEEPALIVE), \[[0-9]+\]' "$d/trace.txt" | tr '\n' ' ') proxy: $(sort "$out/proxy.log" | uniq -c | tr '\n' ' ')"
    done
  done
done
kill $proxy
