export SCRIPTC_UNION_CHECK=1 SCRIPTC_CC=no-such-cc OUT="$RUNNER_TEMP/out"
unset SCRIPTC_CACHE_DIR
n=$(nproc)
for be in llvm c; do
  rm -f p*.txt
  for i in $(seq 0 $((n - 1))); do node --max-old-space-size=3000 lab/ck.mjs $be "$i" "$n" > "p$i.txt" 2>&1 & done
  wait
  cat p*.txt > all.txt
  echo "=== $be ok=$(grep -c '^ok ' all.txt) red=$(grep -c '^RED ' all.txt) noll=$(grep -c '^NOLL ' all.txt) finished=$(grep -c '^STATS ' all.txt)/$n"
  grep '^RED ' all.txt
  echo "--- NOLL by reason"
  grep '^NOLL ' all.txt | sed 's/^NOLL [^:]*: //' | sed -E 's/[0-9]+/N/g' | cut -c1-90 | sort | uniq -c | sort -rn | head -25
  node lab/sum.mjs all.txt
done
# positive control: one of the three repaired sites put back to the result type must turn the check red
sed -i 's/this\.unionPeek(def\.id, u\.name)/this.unionPeek(e.type, u.name)/g' packages/compiler/dist/backend/llvm/emitter.js
printf '%s\n' 1541-union-keyed-reads.ts 4341-optional-chain-over-a-sub-union-receiver.ts 519-promise-union-await-values.ts 4531-some-over-a-union-of-array-arms.ts > ctl.txt
echo "--- control (old sites restored in dist, expect RED)"
node lab/ck.mjs llvm 0 1 ctl.txt
