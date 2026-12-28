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
(cd "$TREE" && SCR_CYC_ROOTS=1 ZAPO_BENCH_STORE=$store ZAPO_BENCH_JSON=1 ZAPO_BENCH_SCENARIOS=${CYCSCEN:-recv_1to1} timeout 900 "$bin" >"$o/cyc.out" 2>"$o/cyc.err")
echo "exit=$? side=$side"
grep -E '"(messages|count|total|msgs)' "$o/cyc.out" | head -5
grep -E '^\[cycstat\] (ARMED|passes|Mcycles)|NO PASSES|^\[white\] 0 totals' "$o/cyc.err"
grep -c LRT "$o/cyc.err" | tail -1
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
KINDS = {}; EDGES = {}
for line in open(sys.argv[2], errors='replace'):
    p = line.split()
    if p[:1] == ['CYCKIND']: KINDS[int(p[2])] = [int(x) for x in p[3:]]
    if p[:1] == ['CYCEDGE']: EDGES[(int(p[2]), int(p[3]))] = [int(x) for x in p[4:]]
def kind(k):
    if k >= 0x18000000000: return 'closure ' + name(k - 0x20000000000)
    if k >= 0x08000000000: return 'dyn %d' % (k - 0x10000000000)
    return name(k)
print('KIND dead candidates (cumulative)')
for k, v in sorted(KINDS.items(), key=lambda kv: -kv[1][3])[:45]: print('KIND', v[3], v[0], kind(k))
print('EDGE count back-edges parent -> child')
for (a, b), v in sorted(EDGES.items(), key=lambda kv: -kv[1][0])[:110]: print('EDGE', v[0], v[1], kind(a), '->', kind(b))
T = None; K = {}; H = {}; W = {}
for line in open(sys.argv[2], errors='replace'):
    p = line.split()
    if p[:1] == ['LRT']: T = [int(x) for x in p[1:]]
    if p[:1] == ['LRK']: K[int(p[1])] = [int(x) for x in p[2:]]
    if p[:1] == ['LRH']: H[(int(p[1]), int(p[2]))] = int(p[3])
    if p[:1] == ['LRW']: W[(int(p[1]), int(p[2]))] = int(p[3])
print('LRT passes roots attempts hits members visits-all visits-left fails', T)
for k, v in sorted(K.items(), key=lambda kv: -kv[1][0])[:30]: print('LRK', *v, kind(k))
for (a, b), n in sorted(H.items(), key=lambda kv: -kv[1])[:30]: print('LRH', n, 'root', kind(a), 'held-member', kind(b))
for (a, b), n in sorted(W.items(), key=lambda kv: -kv[1])[:30]: print('LRW', n, kind(a), '->', kind(b))
V = {}; E = {}
for line in open(sys.argv[2], errors='replace'):
    p = line.split()
    if p[:1] == ['LRV']: V[int(p[1])] = int(p[2])
    if p[:1] == ['LRE']: E[(int(p[1]), int(p[2]))] = int(p[3])
print('LRVSUM', sum(V.values()))
for k, v in sorted(V.items(), key=lambda kv: -kv[1])[:60]: print('LRV', v, kind(k))
for (a, b), n in sorted(E.items(), key=lambda kv: -kv[1])[:60]: print('LRE', n, kind(a), '->', kind(b))
import glob, os
o = os.path.dirname(sys.argv[2])
src = []
for f in glob.glob(o + '/**/*.c', recursive=True) + glob.glob(o + '/**/*.scrh', recursive=True): src.append(open(f, errors='replace').read())
print('SRCFILES', len(src))
want = [kind(k) for k, v in sorted(V.items(), key=lambda kv: -kv[1])[:22]]
for w in want:
    n = w.replace('closure ', '')
    if n.startswith('sc_rtrace_') or n.startswith('sc_trace_'):
        for text in src:
            m = re.search(r'^[^\n;]*\b' + re.escape(n) + r'\([^;{]*\)\s*\{.*?^\}', text, re.M | re.S)
            if m:
                body = m.group(0)
                print('SRCT', n, ' '.join(body.split())[:700])
                t = re.search(r'struct (\w+) \*\w+ = ', body) or re.search(r'\b(sc_[rR]\w+) \*', body)
                if t:
                    name_ = t.group(1)
                    for text2 in src:
                        d = re.search(r'struct ' + name_ + r' \{[^}]*\}', text2)
                        if d: print('SRCS', n, ' '.join(d.group(0).split())[:700]); break
                break
    elif w.startswith('closure '):
        for text in src:
            m = re.search(r'^[^\n;]*\b' + re.escape(n) + r'\([^;{]*\)\s*\{.*?^\}', text, re.M | re.S)
            if m:
                at = text.rfind('#line', 0, m.start())
                print('SRCF', n, ' '.join(text[max(0, m.start() - 300):m.start() + 500].split())[:800]); break
PY
