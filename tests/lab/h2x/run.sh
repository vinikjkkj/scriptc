# run.sh: every pair of a Node side and a compiled side, one request per case
set -u
cases="ok r-vcr r-vlf r-vnul r-ncr r-nlf r-nnul w-vlf w-nlf q-vcr q-vlf q-vnul q-ncr q-nlf q-nnul"
port=18400
pair() { # label server-cmd client-cmd
  for k in $cases; do
    port=$((port + 1))
    $2 $port 2>/dev/null > srv.log & s=$!
    sleep 0.4
    out=$($3 $port $k 2>&1 | tr '\n' '|')
    sleep 0.2
    kill $s 2>/dev/null; wait $s 2>/dev/null
    echo "H2 $1 $k client=[$out] server=[$(tr '\n' '|' < srv.log)]"
  done
}
pair node-node "node server.js" "node client.js"
for be in c llvm; do
  pair "srv=$be cli=node" "./server-$be" "node client.js"
  pair "srv=node cli=$be" "node server.js" "./client-$be"
  pair "srv=$be cli=$be" "./server-$be" "./client-$be"
done
