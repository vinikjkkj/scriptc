# control.sh <wt>: old and new solver on the same rows; same verdicts, same sets
set -u
wt=$1; lab=$(cd "$(dirname "$0")" && pwd); f=$wt/packages/compiler/src/frontend/call-tree.ts
for v in new old; do
  [ $v = old ] && cp "$lab/call-tree.old.ts" $f
  python3 "$lab/dump.py" $f || exit 1
  (cd $wt && pnpm build) > /tmp/build-$v.log 2>&1 || { tail -30 /tmp/build-$v.log; exit 1; }
  DUMP=/tmp/dump-$v bash "$lab/rows.sh" $wt > /tmp/rows-$v.log 2>&1
done
grep -a '^CALLTREE root\|^CALLTREE files\|^ROW\|^WITHOUT' /tmp/rows-new.log | cut -c1-500
for v in new old; do grep -a '^CALLTREE root\|^WITHOUT\|^ROWBUILD' /tmp/rows-$v.log | sed 's/ REFUSED: .*/ REFUSED/' > /tmp/verdict-$v; echo "$v accepted=$(grep -c ACCEPTED /tmp/verdict-$v) refused=$(grep -c REFUSED /tmp/verdict-$v)"; done
diff /tmp/verdict-old /tmp/verdict-new && echo "VERDICTS SAME"
echo "--- reasons that differ (old <, new >)"
diff <(grep -a '^CALLTREE root\|^WITHOUT' /tmp/rows-old.log) <(grep -a '^CALLTREE root\|^WITHOUT' /tmp/rows-new.log) | cut -c1-500 | head -60
n=0; same=0
for d in /tmp/dump-old/*; do v=$(basename $d); n=$((n+1)); if cmp -s $d /tmp/dump-new/$v; then same=$((same+1)); else echo "SETS DIFFER $v $(diff $d /tmp/dump-new/$v | grep -c '^[<>]') lines"; diff $d /tmp/dump-new/$v | head -6 | cut -c1-600; fi; done
echo "SETS same=$same of $n; closes lines $(wc -l < /tmp/dump-old/closes)"
