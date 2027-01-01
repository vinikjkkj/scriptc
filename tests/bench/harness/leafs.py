# LAB (viewlayout): three decoder functions of a burst profile by leaf, and their text in the kept emitted program.
#   leafs.py <perf-dir> <c-build-dir> <period-us> <n1> <n2>
import gzip, re, sys, os, glob, collections as C
pdir, cdir, PER, n1, n2 = sys.argv[1], sys.argv[2], float(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
NAMES = ['decodeUnsingedNumber', 'decodeStringWithLength', 'convertBufferToString']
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
            p = l.split(None, 1)
            if len(p) < 2 or cur is None: continue
            m = re.match(r'(.*) \((.*)\)\s*$', p[1])
            if m: cur.append((re.sub(r'\+0x[0-9a-f]+$', '', m.group(1)), 'kernel' in m.group(2), os.path.basename(m.group(2))))
    if cur: yield cur
GC = re.compile(r'scr_collect_cycles|scr_cycle_collect|scr_cyc_pr_|scr_scan_black|_visit_fn|_trace$|^sc_rtrace_|^sc_trace_|scr_mark_gray|scr_cyc_mg_')
if pdir != '-':
    tot = {k: [C.Counter() for _ in range(3)] for k in NAMES}
    under = C.defaultdict(C.Counter)
    anyt = C.Counter()
    who = C.defaultdict(C.Counter)
    ANY = ['scr_dyn_instance_of', 'scr_bytes_subarray', 'dyn_bufnum_find', 'scr_dyn_invoke', 'scr_dyn_fn_prototype']
    for sign, n in ((-1, n1), (1, n2)):
        files = sorted(glob.glob(f'{pdir}/perf-cand-{n}-*.script.gz'))
        for f in files:
            w = sign * PER / (n2 - n1) / len(files)
            for s in samples(f):
                if not s or s[0][1]: continue
                names = [x[0] for x in s]
                for a in ANY:
                    if a in names:
                        j = names.index(a)
                        if a == 'scr_bytes_subarray' and '__libc_calloc' in names[:j]: anyt[n > n1 and 'x', a + ' calloc'] += w
                        anyt[n > n1 and 'x', a] += w
                        who[a][next((x for x in names[j:] if x.startswith('sc_')), '?')] += w
                if any(GC.search(x) for x in names): continue
                i = next((i for i, x in enumerate(names) if x.startswith('sc_')), None)
                if i is None: continue
                k = next((k for k in NAMES if k in names[i]), None)
                if not k: continue
                tot[k][0][names[0]] += w
                tot[k][1][names[i - 1] if i else '(own code)'] += w
                tot[k][2][names[i]] += w
                below = names[i - 1] if i else ''
                if below in ('scr_dyn_invoke', 'scr_dyn_instance_of'):
                    chain = '<'.join(names[j] + ('(' + s[j][2] + ')' if names[j] == '[unknown]' else '') for j in range(min(i, 6)))
                    under[below][chain] += w
    for a in sorted({k[1] for k in anyt}):
        print(f'ANY {a} = {sum(v for k, v in anyt.items() if k[1] == a):.1f}')
    for a, c in who.items():
        print(f'WHO {a}: ' + ', '.join(f'{x[-70:]}={v:.1f}' for x, v in c.most_common(10)))
    for b, c in under.items():
        print(f'UNDER {b} total={sum(c.values()):.1f}')
        for chain, v in c.most_common(18):
            print(f'CHAIN {b} {v:.1f} {chain}')
    for k in NAMES:
        leaf, callee, fn = tot[k]
        print(f'FN {k} total={sum(leaf.values()):.1f} symbols: ' + ', '.join(f'{a}={v:.1f}' for a, v in fn.most_common(6)))
        print(f'CALLEE {k}: ' + ', '.join(f'{a}={v:.1f}' for a, v in callee.most_common(22)))
        print(f'LEAF {k}: ' + ', '.join(f'{a}={v:.1f}' for a, v in leaf.most_common(28)))
    sys.exit(0)
files = [f for e in ('c', 'll', 'h') for f in glob.glob(f'{cdir}/**/*.{e}', recursive=True)]
bodies, hits = {}, C.Counter()
for f in files:
    cur = None
    for l in open(f, errors='replace'):
        if cur is None:
            if l.startswith('define ') or (l[:1].isalpha() and l.rstrip().endswith('{')):
                m = re.search(r'\b(sc_[A-Za-z0-9_$]+)"?\(', l)
                if m and any(k in m[1] for k in NAMES):
                    cur = m[1]; bodies[cur] = [l]; continue
        else:
            bodies[cur].append(l)
            if l.startswith('}'): cur = None
for name, b in bodies.items():
    n = sum(1 for l in b if re.search(r'classPrivateField|weakmap|weak_map|WeakMap', l, re.I))
    print(f'WEAK {name}: {n} weak-map lines of {len(b)}')
for name, b in sorted(bodies.items(), key=lambda x: len(x[1])):
    print(f'BODY {name} lines={len(b)}')
    for l in b[:420]:
        print('| ' + l.rstrip()[:230])
