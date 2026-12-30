# holder-sum.py <arms dir> <run.txt> (LAB): resolves the records of the instrumented binaries and prints who holds, what is buffered and what closes the cycle
import collections, glob, re, statistics as st, subprocess, sys
dirp, run = sys.argv[1], open(sys.argv[2], errors='replace').read()
pids = {m[2]: m[1] for m in re.finditer(r'^PID (\S+) (\d+)$', run, re.M)}
win = {}
for m in re.finditer(r'^WINAT (\S+) (begin|end) (\d+)$', run, re.M): win.setdefault(m[1], {})[m[2]] = int(m[3]) * 1000
msgs = {m[1]: int(m[2]) for m in re.finditer(r'^RUN (\w+): exit=\d+ msgs=(\d+)', run, re.M)}
def resolver(exe, base):
    pie = 'DYN' in subprocess.run(['readelf', '-h', exe], capture_output=True, text=True).stdout
    cache = {}
    def many(addrs):
        need = sorted(a for a in addrs if a not in cache)
        if not need: return
        q = ''.join('%x\n' % (a - (base if pie else 0)) for a in need)
        out = subprocess.run(['addr2line', '-f', '-a', '-e', exe], input=q, capture_output=True, text=True).stdout.split('\n')
        for i, a in enumerate(need): cache[a] = out[3 * i + 1] if 3 * i + 1 < len(out) else '??'
    return many, lambda a: cache.get(a, '??')
def short(n): return re.sub(r'__x25_(m\d+_)?', '.', n)[:70]
for f in sorted(glob.glob(dirp + '/*.lab.*')):
    pid = f.rsplit('.', 1)[1]; arm = pids.get(pid)
    if arm not in ('base', 'all'): continue
    exe = f[:f.index('.lab.')]
    L = open(f, errors='replace').read().split('\n')
    base = int(L[0].split()[1], 16)
    many, name = resolver(exe, base)
    snaps = [l.split() for l in L if l.startswith('SNAP ')]
    b, e = win.get(arm, {}).get('begin', 0), win.get(arm, {}).get('end', 0)
    def at(t):
        best = None
        for s in snaps:
            if int(s[1]) <= t: best = s
        return best
    A, Z, n = at(b), at(e), msgs.get(arm, 0)
    print(f'===== arm {arm} ({"main" if arm == "base" else "cand"}) pid {pid} msgs in window {n} snapshots {len(snaps)}')
    if A and Z and n:
        kinds = lambda s: {int(x.split(':')[0], 16): list(map(int, x.split(':')[1].split(','))) for x in s[6:]}
        ka, kz = kinds(A), kinds(Z)
        many(set(kz))
        d = {k: [z - y for z, y in zip(v, ka.get(k, [0] * 4))] for k, v in kz.items()}
        tot = [sum(v[i] for v in d.values()) for i in range(4)]
        print('passes in window: release-trigger %d idle %d quiet %d; turns %d' % tuple(int(Z[i]) - int(A[i]) for i in (3, 4, 5, 2)))
        print('per message: buffered %.1f, removed by death by count %.1f, live at a pass %.1f, freed by the collector %.1f' % tuple(t / n for t in tot))
        for k, v in sorted(d.items(), key=lambda kv: -kv[1][0])[:22]:
            print('  K %-60s buffered %7.2f removed %7.2f atpass %7.2f freed %7.2f' % ((short(name(k)),) + tuple(x / n for x in v)))
    # holders
    H = collections.defaultdict(list)
    for l in L:
        if l.startswith('H '):
            x = l.split()
            H[int(x[1])].append((x[2], int(x[3]), int(x[4]), int(x[6]), int(x[7]), [int(a, 16) - 1 for a in x[8:]]))
    if H:
        many({a for ev in H.values() for r in ev for a in r[5]})
        skip = re.compile(r'^(lab_|scr_closure_release|scr_closure_retain|scr_dyn_release|scr_closure_free_dead|\?\?)')
        sig = lambda bt: ' < '.join([short(name(a)) for a in bt if not skip.match(name(a))][:4])
        groups = collections.Counter(); times = collections.defaultdict(list); deaths = collections.Counter()
        for seq, ev in H.items():
            w = ev[0]
            if w[0] != 'watch': continue
            which = 'resolve' if w[1] == 0 else 'reject'
            deaths[(which, w[2], sig(w[5]))] += 1
            chain = tuple(f'{r[0]} rc={r[2]} [{sig(r[5])}]' for r in ev[1:])
            groups[(which, chain)] += 1
            end = ev[-1]
            times[which].append((end[3] - w[3], end[4] - w[4], end[0] == 'collected' or (end[0] == 'release' and end[2] == 1)))
        for which, t in times.items():
            done = [x for x in t if x[2]]
            print(f'HOLD {which}: watched {len(t)} ended {len(done)}; after the command death: same turn {sum(x[1] == 0 for x in done)}, later turn under 100 ms {sum(x[1] > 0 and x[0] < 100000 for x in done)}, 100 ms or more {sum(x[1] > 0 and x[0] >= 100000 for x in done)}; median us {st.median([x[0] for x in done]) if done else -1}')
        for (which, rc, s), c in deaths.most_common(4): print(f'DEATH {c} {which} closure_rc={rc} at [{s}]')
        for (which, chain), c in groups.most_common(8):
            print(f'CHAIN {c} {which}: ' + ' | '.join(chain))
    # the cycle that holds a collected command
    E = collections.defaultdict(list)
    for l in L:
        if l.startswith('E '):
            x = l.split(); E[x[1]].append((int(x[2]), int(x[3], 16), int(x[4], 16), int(x[5]), int(x[6]), int(x[7], 16), int(x[8], 16)))
    total = sum(l.startswith('ECMD ') for l in L)
    many({a for es in E.values() for r in es for a in (r[1], r[2], r[5], r[6]) if a})
    def node(t, fn): return ('closure ' + short(name(fn))) if fn else short(name(t))
    sigs = collections.Counter(); sizes = []
    for es in E.values():
        sigs[tuple(sorted(f'{node(t, fn)} #{o} -> {node(t2, fn2)}' for _, t, fn, o, _, t2, fn2 in es))] += 1
    print(f'CYCLE commands sampled {total}, on a cycle {len(E)}, distinct edge sets {len(sigs)}')
    for s, c in sigs.most_common(3):
        print(f' SET {c} commands, {len(s)} edges')
        for e2 in s[:40]: print('   ' + e2)
