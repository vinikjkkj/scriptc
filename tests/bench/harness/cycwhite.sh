#!/usr/bin/env bash
# lab/cpucore: cycwhite.sh <store> <side> <outdir> : build with the collector statistics, run recv_1to1 once, name what the collector frees
set -u
store=$1 side=$2 o=$3
H=$(cd "$(dirname "$0")/cyc" && pwd)
export SCRIPTC_PROF_CFLAGS="-include $H/scr_cyc_white.h -I$H"
bash "$BENCH_DIR/harness/build.sh" "$store" "$BACKEND" "$o" plain -cyc || exit 3
bin=$o/messaging-$store-$BACKEND-cyc.bin
chmod +x "$bin"
"$BENCH_NODE" "$BENCH_DIR/harness/resetdb.mjs" "$store" || exit 3
(cd "$TREE" && ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_SCENARIOS=${CYCSCEN:-recv_1to1} timeout 900 "$bin" >"$o/cyc.out" 2>"$o/cyc.err")
echo "exit=$? side=$side"
grep -E '"(messages|count|total|msgs)' "$o/cyc.out" | head -5
grep -E '^\[cycstat\] (ARMED|passes|Mcycles)|NO PASSES|^\[white\] 0 totals' "$o/cyc.err"
nm "$bin" >"$o/nm.txt"
python3 - "$o/nm.txt" "$o/cyc.err" <<'PY'
import sys, re, bisect
syms = {}
for line in open(sys.argv[1]):
    p = line.split()
    if len(p) == 3 and p[1] in 'tTwW': syms[int(p[0], 16)] = p[2]
addrs = sorted(syms)
anchor = next(a for a, s in syms.items() if s == 'scr_collect_cycles')
def name(off):
    a = anchor + off
    i = bisect.bisect_right(addrs, a) - 1
    return syms[addrs[i]] if i >= 0 else hex(a)
rows = []
for line in open(sys.argv[2], errors='replace'):
    m = re.match(r'\[white\] (\d+) (.*)', line)
    if m: rows.append((int(m[1]), re.sub(r'(fn|closure)=(-?\d+)', lambda x: x[1] + '=' + name(int(x[2])), m[2])))
print('WHITE kinds', len(rows), 'objects', sum(r[0] for r in rows))
for n, k in sorted(rows, reverse=True)[:60]: print('WHITE', n, k)
PY
