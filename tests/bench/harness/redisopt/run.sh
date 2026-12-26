#!/bin/bash
# lab/dynmysql: run.sh <cli-base> <cli-cand> <out> ; compiled ioredis against a redis with requirepass, both backends. The probe is built
# inside the bench app tree, with the ioredis and the flags the redis messaging bench compiles with.
here=$(cd "$(dirname "$0")" && pwd); base=$1; cand=$2; out=$3
. "$here/../env.sh"
node_bin=${BENCH_NODE:-node}
mkdir -p "$out"
sudo apt-get update -q >/dev/null && sudo apt-get install -y -q strace >/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -keyout "$out/key.pem" -out "$out/cert.pem" 2>/dev/null
"$node_bin" "$here/proxy.mjs" "$out/key.pem" "$out/cert.pem" "$out/proxy.log" & proxy=$!
rel=tree/packages/fake-server/bench-messaging-redis
cp "$here/probe.ts" "$ZB_APP/$rel/probe-io.ts"; cp "$here/setup.mjs" "$ZB_APP/$rel/probe-setup.mjs"
cd "$ZB_APP"
"$node_bin" "$rel/probe-setup.mjs" && echo "requirepass set"
"$node_bin" -e 'const r=require("module").createRequire(process.cwd()+"/'"$rel"'/probe-io.ts");console.log("ioredis",r("ioredis/package.json").version)'
for side in base cand; do
  cli=$base; [ $side = cand ] && cli=$cand
  for be in c llvm; do
    "$node_bin" --max-old-space-size=7000 "$cli" build "$rel/probe-io.ts" --backend $be --provenance-sources -o "$out/probe-$side-$be" > "$out/build-$side-$be.log" 2>&1 || { echo "$side $be BUILD FAILED"; grep -m5 -E "error SC" "$out/build-$side-$be.log" | cut -c1-240; }
  done
done
for c in plain password acl url keepalive nodelayoff tls port; do
  for a in node base-c base-llvm cand-c cand-llvm; do
    if [ $a = node ]; then cmd=("$node_bin" --import tsx "$rel/probe-io.ts"); else cmd=("$out/probe-$a"); [ -x "$out/probe-$a" ] || continue; fi
    : > "$out/proxy.log"
    got=$(strace -f -e trace=setsockopt -o "$out/trace.txt" timeout 30 "${cmd[@]}" $c 2>&1 | head -4 | tr '\n' ';')
    echo "MEASURED $c $a: [$got] rc_opts: $(grep -oE '(TCP_NODELAY|TCP_KEEPIDLE|SO_KEEPALIVE), \[[0-9]+\]' "$out/trace.txt" | tr '\n' ' ') proxy: $(sort "$out/proxy.log" | uniq -c | tr '\n' ' ')"
  done
done
kill $proxy
