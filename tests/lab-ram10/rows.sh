#!/bin/bash
# lab only: rows on Node/C/LLVM/san, order-parity entries, Linux peak and idle RSS before/after
set -u
cd "$GITHUB_WORKSPACE/wt"
O=$RUNNER_TEMP/o; mkdir -p $O
for f in tests/corpus/27775-*.ts tests/corpus/27776-*.ts tests/corpus/27540-*/main.cjs tests/corpus/2765[567]-*.ts tests/corpus/2770[1-4]-*.[tj]s; do
  node $f > $O/node.txt 2>$O/node.err; nrc=$?
  for v in c llvm "c --sanitize" "llvm --sanitize"; do
    if node packages/cli/dist/main.js build $f --backend $v -o $O/bin >$O/build.log 2>&1; then
      $O/bin >$O/run.txt 2>$O/run.err; rc=$?
      if [ $rc = $nrc ] && cmp -s $O/node.txt $O/run.txt; then echo "ROW ok   $v $f"; else echo "ROW FAIL $v $f rc=$rc"; diff $O/node.txt $O/run.txt | head -10; head -20 $O/run.err; fi
    else echo "ROW BUILD-FAIL $v $f"; grep -m5 error $O/build.log; fi
  done
done
cat > $O/rec.mjs <<'JS'
const root = process.cwd();
const d = "file://" + root + "/packages/compiler/dist/frontend/";
const { checkPreflightTs7 } = await import(d + "program.js");
const { Ts7Host } = await import(d + "ts7/program.js");
const rel = (s) => s.split(root + "/").join("<repo>/");
const host = new Ts7Host();
for (const n of process.argv.slice(2)) {
  const t = checkPreflightTs7(root + "/" + n, host);
  console.log("BASELINE " + JSON.stringify(["<repo>/" + n, { order: t.moduleOrder.map(rel), diags: t.diags }]));
}
process.exit(0);
JS
node $O/rec.mjs tests/corpus/27775-*.ts tests/corpus/27776-*.ts
for side in base cand; do
  cli=$GITHUB_WORKSPACE/$([ $side = base ] && echo base || echo wt)/packages/cli/dist/main.js
  for v in c llvm; do
    node $cli build tests/lab-ram10/probe-lru.ts --backend $v -o $O/lru-$side-$v >$O/build.log 2>&1 || { grep -m5 error $O/build.log; continue; }
    for r in 1 2 3; do
      $O/lru-$side-$v >$O/run.txt & p=$!; sleep 2.5
      idle=$(awk '/^VmRSS/{print $2}' /proc/$p/status); peak=$(awk '/^VmHWM/{print $2}' /proc/$p/status); wait $p
      echo "RSS $side $v rep=$r idle_kb=$idle peak_kb=$peak out=$(tr '\n' ' ' <$O/run.txt)"
    done
  done
done
