#!/usr/bin/env python3
"""laysim.py <plain binary> <order.txt> <rtorder dir> <program>: resident code of the binary's .text under layouts computed WITHOUT running the program,
beside today's layout and the recorded order. Truth = the functions order.txt names (executed in the profile run of this same build). A page model: a function's
bytes are placed in the candidate order (16 B aligned) and the windows holding an executed function are counted, at 4 KiB and at 64 KiB (kernel fault-around)."""
import sys, subprocess, re, os, glob, collections
binp, ordf, rtdir, program = sys.argv[1:5]
def run(*c): return subprocess.Popen(c, stdout=subprocess.PIPE, text=True, errors='replace').stdout
syms = []
for l in run('nm', '-S', '-n', binp):
    p = l.split()
    if len(p) == 4 and p[2] in 'tTwW': syms.append((int(p[0], 16), int(p[1], 16), p[3]))
addr2i = {}
for i, (a, s, n) in enumerate(syms): addr2i.setdefault(a, i)
ex_names = {l.strip() for l in open(ordf) if l.strip() and not l.startswith('#')}
ex = [n in ex_names for _, _, n in syms]
# call graph: direct calls and jumps, code references (lea of a function: a callback or closure), and function pointers held in data (relative relocations)
calls = collections.defaultdict(set); refs = collections.defaultdict(set); datarefs = set()
cur = None
for l in run('objdump', '-d', '--no-show-raw-insn', '-j', '.text', binp):
    if l.endswith('>:\n'):
        cur = addr2i.get(int(l.split()[0], 16)); continue
    if cur is None or '<' not in l: continue
    m = re.search(r'\t(call|jmp|j\w+)\s+([0-9a-f]+) <', l)
    if m:
        t = addr2i.get(int(m.group(2), 16))
        if t is not None and t != cur: calls[cur].add(t)
        continue
    m = re.search(r'# ([0-9a-f]+) <', l) or re.search(r'\$0x([0-9a-f]+)', l)
    if m:
        t = addr2i.get(int(m.group(1), 16))
        if t is not None and t != cur: refs[cur].add(t)
for l in run('readelf', '-rW', binp):
    p = l.split()
    if len(p) >= 4 and p[2].endswith('RELATIVE'):
        t = addr2i.get(int(p[3], 16))
        if t is not None: datarefs.add(t)
def reach(roots, edges):
    seen = set(roots); st = list(seen)
    while st:
        x = st.pop()
        for e in edges:
            for y in e.get(x, ()):
                if y not in seen: seen.add(y); st.append(y)
    return seen
N = len(syms); name = [n for _, _, n in syms]; size = [s for _, s, _ in syms]
main = [i for i in range(N) if name[i] == 'main']
inits = [i for i in range(N) if re.match(r'sc_f__x25_init_\d', name[i])]
from_init = reach(inits, (calls,))
handlers = datarefs | {t for f in refs for t in refs[f]}
from_handlers = reach(handlers, (calls,))
init_only = from_init - from_handlers
alive = reach(main + list(datarefs), (calls, refs))
glue = ('sc_rrelease', 'sc_rretain', 'sc_release', 'sc_retain', 'sc_rtrace', 'sc_rgcfree', 'sc_gcfree', 'sc_trace', 'sc_rnew', 'sc_new', 'sc_rkg')
helpers = ('sc_da_', 'sc_td_', 'sc_dc_', 'sc_dfk', 'sc_dclm', 'sc_dm', 'sc_dfa', 'sc_dclv', 'sc_dlit', 'sc_pda', 'sc_w_', 'sc_mx', 'sc_dfb', 'sc_eetw', 'sc_ut')
cold_re = re.compile(r'throw|oom|trap|panic|abort|_bad_|_fail|assert|unlikely|inspect|json_stringify|\.cold', re.I)
def rt(i): return not name[i].startswith('sc_')
def kind(i):
    n = name[i]
    if n.startswith(glue): return 1
    if n.startswith(('sc_cr_', 'sc_as')): return 2
    if n.startswith(helpers): return 3
    if rt(i): return 0
    return 4
def cold(i): return 1 if cold_re.search(name[i]) else 0
def mod(i):
    m = re.search(r'_m(\d+)_', name[i]); return int(m.group(1)) if m and not rt(i) else 10**6
def dfs(roots, edges):
    order = []; seen = [False] * N
    for r in roots:
        st = [r]
        while st:
            x = st.pop()
            if seen[x]: continue
            seen[x] = True; order.append(x)
            nxt = sorted({y for e in edges for y in e.get(x, ()) if not seen[y]}, reverse=True)
            st.extend(nxt)
    order += [i for i in range(N) if not seen[i]]
    return order
pos_dfs = {x: k for k, x in enumerate(dfs(main + inits + sorted(handlers), (calls,)))}
pos_dfsr = {x: k for k, x in enumerate(dfs(main + sorted(datarefs), (calls, refs)))}
# (d): our runtime's own names, recorded once on the OTHER programs (leave this program out)
rtset = set()
for f in glob.glob(os.path.join(rtdir, '*.txt')):
    if os.path.basename(f) != program + '.txt': rtset |= {l.strip() for l in open(f) if l.strip()}
def hotrt(i): return 0 if (rt(i) and name[i] in rtset) else 1
def key(*fs): return sorted(range(N), key=lambda i: tuple(f(i) for f in fs))
def a_init(i): return 0 if i in init_only else 1
def b_dead(i): return 0 if i in alive else 1
orders = [
    ('today', list(range(N))),
    ('a init-only apart', key(a_init)),
    ('b unreachable last', key(b_dead)),
    ('c kinds grouped, cold last', key(cold, kind)),
    ('c2 module then kind, cold last', key(cold, mod, kind)),
    ('e call-graph DFS', key(lambda i: pos_dfs[i])),
    ('e2 DFS with code refs', key(lambda i: pos_dfsr[i])),
    ('d runtime order only', key(hotrt)),
    ('d+a+b+c', key(hotrt, b_dead, cold, a_init, kind)),
    ('d+e', key(hotrt, lambda i: pos_dfs[i])),
    ('d+e2+cold', key(hotrt, cold, lambda i: pos_dfsr[i])),
    ('d+c2', key(hotrt, b_dead, cold, mod, kind)),
    ('recorded (executed first)', key(lambda i: 0 if ex[i] else 1)),
]
def res(order, win):
    a = 0; w = set()
    for i in order:
        a = (a + 15) & ~15
        if ex[i]: w.update(range(a // win, (a + max(size[i], 1) - 1) // win + 1))
        a += size[i]
    return len(w) * win / 1048576
tot = sum(size); exsz = sum(size[i] for i in range(N) if ex[i])
print('LAYSIM|%s|text=%.1fMB|executed=%.1fMB|functions=%d/%d|names matched %d of %d|handlers=%d init_only=%d unreachable=%d rtlist=%d' % (
    program, tot / 1048576, exsz / 1048576, sum(ex), N, sum(ex), len(ex_names), len(handlers), len(init_only), N - len(alive), len(rtset)))
rtx = sum(size[i] for i in range(N) if ex[i] and rt(i))
print('LAYSIM|%s|executed runtime+vendor %.2f MB (of it named by the other programs %.2f), executed emitted %.2f MB, executed init-only %.2f MB' % (
    program, rtx / 1048576, sum(size[i] for i in range(N) if ex[i] and rt(i) and name[i] in rtset) / 1048576, (exsz - rtx) / 1048576, sum(size[i] for i in init_only if ex[i]) / 1048576))
base4, base64k = res(orders[0][1], 4096), res(orders[0][1], 65536)
rec4, rec64 = res(orders[-1][1], 4096), res(orders[-1][1], 65536)
for k, o in orders:
    r4, r64 = res(o, 4096), res(o, 65536)
    print('LAYSIM|%s|%-32s|4K %5.1f|64K %5.1f MB|share of recorded gain 64K %4.0f%%' % (program, k, r4, r64, 100 * (base64k - r64) / (base64k - rec64) if base64k > rec64 else 0))
