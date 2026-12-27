#!/bin/bash
# lab only: rows under san and plain, then peak RSS against the number of aborts (flat means freed; ROW_KEEP=1 is the planted leak)
set -u
cd "$GITHUB_WORKSPACE/wt"
O=$RUNNER_TEMP/o; mkdir -p $O
n=0; bad=0
for f in tests/corpus/{3463-,24664-,27655-,27656-,27780-}*.ts; do
  node $f > $O/node.txt 2>/dev/null; nrc=$?; n=$((n+1))
  for v in c llvm "c --sanitize" "llvm --sanitize"; do
    if node packages/cli/dist/main.js build $f --backend $v -o $O/bin >$O/build.log 2>&1; then
      $O/bin >$O/run.txt 2>$O/run.err; rc=$?
      if [ $rc = $nrc ] && cmp -s $O/node.txt $O/run.txt; then echo "ROW ok $v $f"; else bad=$((bad+1)); echo "ROW FAIL $v $f rc=$rc"; grep -m4 -E "AUDIT|ERROR|leak" $O/run.err; fi
    else bad=$((bad+1)); echo "ROW BUILD-FAIL $v $f"; grep -m5 error $O/build.log; fi
  done
done
echo "$n programs, $bad failed"
for v in c llvm; do
  node packages/cli/dist/main.js build tests/corpus/27780-*.ts --backend $v -o $O/r-$v >$O/build.log 2>&1 || { grep -m5 error $O/build.log; continue; }
  for keep in 0 1; do for rounds in 4000 40000 200000; do
    out=$(ROW_KEEP=$keep ROW_ROUNDS=$rounds /usr/bin/time -f "%M %e" -o $O/t $O/r-$v); echo "MEM $v keep=$keep rounds=$rounds peak_kb_s=$(cat $O/t) out=$out"
  done; done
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
node $O/rec.mjs tests/corpus/27780-*.ts
