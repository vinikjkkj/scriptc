# LAB (cpucore): inside toPacket, our side, marginal us a message from the burst perf scripts.
#   toparts.py <perf-dir> <period-us> <n1> <n2>
import gzip, re, sys, os, collections as C
pdir, PER, n1, n2 = sys.argv[1], float(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
def samples(f):
    cur = None
    for l in gzip.open(f, 'rt', errors='replace'):
        if not l.strip():
            if cur: yield cur
            cur = None
        elif l[0] not in ' \t':
            if cur: yield cur
            cur = []
        else:
            m = re.match(r'\s*[0-9a-f]+ (.*) \((.*)\)\s*$', l)
            if m and cur is not None: cur.append((m[1], 'kernel' in m[2]))
    if cur: yield cur
bare = lambda s: re.sub(r'\+0x[0-9a-f]+$', '', s)
GC = r'scr_collect_cycles|scr_cycle_collect|scr_cyc_pr_|scr_scan_black|_visit_fn|_trace$|^sc_rtrace_|^sc_trace_|scr_mark_gray|scr_cyc_mg_'
def kind(names, i):
    below = names[:i]; leaf = names[0]
    callee = names[i - 1] if i else '(self)'
    if any(n == 'scr_cr_run' for n in below): return 'conversion run', callee
    if re.search(r'retain|release|_free\b|^free$|malloc|_int_free|_int_malloc|scr_arena|_alloc$|cfree', leaf): return 'retain, release, alloc', callee
    if any(n.startswith('scr_cr_') for n in below): return 'call reuse, written turns', callee
    if re.search(r'toParameter', callee): return 'toParameter run as written', callee
    if re.search(r'write|Packet|packet|allocUnsafe|Buffer|_bytes_|scr_bytes|_m376_|_m\d+_(Packet|write)', callee): return 'writes of the packet', callee
    if i == 0: return 'toPacket self (inline code)', callee
    return 'reads and other calls from toPacket', callee
def tally(f):
    o = C.Counter(); callee = C.Counter(); leaf = C.Counter(); site = C.Counter()
    for s in samples(f):
        if not s or s[0][1]: continue
        names = [bare(x[0]) for x in s]
        if any(re.search(GC, n) for n in names): continue
        i = next((k for k, n in enumerate(names) if 'Execute_toPacket' in n), None)
        if i is None: continue
        k, c = kind(names, i)
        o[k] += PER; callee[k, c] += PER; leaf[k, names[0]] += PER
        site[s[i][0], c] += PER
    return o, callee, leaf, site
runs = []
for r in range(1, 9):
    f1, f2 = (f'{pdir}/perf-cand-{n}-{r}.script.gz' for n in (n1, n2))
    if not (os.path.exists(f1) and os.path.exists(f2)): continue
    a, b = tally(f1), tally(f2)
    runs.append([{k: (b[j][k] - a[j][k]) / (n2 - n1) for k in set(a[j]) | set(b[j])} for j in range(4)])
def mean(j, k): return sum(r[j].get(k, 0) for r in runs) / len(runs)
keys = lambda j: sorted(set(k for r in runs for k in r[j]), key=lambda k: -mean(j, k))
print('reps', len(runs), 'toPacket us/msg (no kernel, no collector) %.0f' % sum(mean(0, k) for k in keys(0)))
for k in keys(0):
    v = [r[0].get(k, 0) for r in runs]
    print('PART %s | %.0f [%.0f,%.0f]' % (k, mean(0, k), min(v), max(v)))
for j, tag, top in ((1, 'CALLEE', 40), (2, 'LEAF', 40), (3, 'SITE', 70)):
    for k in keys(j)[:top]:
        print('%s %s | %s | %.1f' % (tag, k[0], k[1][:110], mean(j, k)))
