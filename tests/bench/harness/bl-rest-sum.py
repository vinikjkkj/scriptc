# bl-sum.py <dir> (LAB, backlogcore): per program, paired saving of each arm over main (main2 is the A/A), one pair a repetition; mean with its 95% t interval
import json, pathlib, re, statistics as S, sys
T = {2: 12.706, 3: 4.303, 4: 3.182, 5: 2.776, 6: 2.571, 7: 2.447, 8: 2.365, 9: 2.306}
runs = {}
for f in pathlib.Path(sys.argv[1]).rglob('result.txt'):
    prog = 'rest' if '-rest-' in str(f) else 'memory'
    for l in f.read_text(errors='replace').splitlines():
        if l.startswith('F '):
            r = json.loads(l[2:]); a = r['arm']
            kind = 'cg' if a.endswith('-cg') else 'count' if a == 'count' else 'time'
            if not r['ok']: print('INVALID', prog, kind, r['rep'], a, r.get('closed') or r.get('err')); continue
            runs.setdefault((prog, kind, r['rep']), {}).setdefault(a.replace('-cg', ''), []).append(r)
def report(name, xs):
    n = len(xs)
    if n < 2: print(f'  {name}: ' + ' '.join(f'{x:+.2f}%' for x in xs)); return
    m = S.mean(xs); h = T.get(n, 2.0) * S.stdev(xs) / n ** 0.5
    print(f'  {name}: mean {m:+.2f}% [95% {m-h:+.2f}, {m+h:+.2f}] median {S.median(xs):+.2f}% range [{min(xs):+.2f}, {max(xs):+.2f}] n={n}')
def passes(r):
    m = re.search(r'passes (\d+) freed (\d+) pairs (\d+)', r.get('stat') or '')
    return tuple(map(int, m.groups())) if m else None
for prog in ('rest', 'memory'):
    key = 'cpuMsFrame' if prog == 'rest' else 'usMid'
    peak = 'peakKb' if prog == 'rest' else 'hwm'
    reps = [v for (p, k, _), v in sorted(runs.items()) if p == prog and k == 'time']
    if reps:
        arms = sorted(set(a for v in reps for a in v))
        print(f'== {prog} time, {len(reps)} pairs, {key}')
        for a in arms:
            rs = [r for v in reps for r in v.get(a, [])]
            ps = [passes(r) for r in rs if passes(r)]
            print(f'  {a}: {key} mean {S.mean(r[key] for r in rs):.4f}; peak kB mean {S.mean(r[peak] for r in rs):.0f} max {max(r[peak] for r in rs)}; passes {S.mean(p[0] for p in ps) if ps else "-"} freed {S.mean(p[1] for p in ps) if ps else "-"}; runs {len(rs)}')
        print(' saving over main, positive = cheaper')
        for a in ('all', 'noe', 'main2', 'node'):
            xs = [100 * (1 - S.mean(r[key] for r in v[a]) / S.mean(r[key] for r in v['main'])) for v in reps if a in v and 'main' in v]
            if xs: report(a, xs)
        if prog == 'rest':
            shapes = {}
            for v in reps:
                for a, rs in v.items():
                    for r in rs: shapes.setdefault(json.dumps([r['rx'], r['receipts'], r['rows']], sort_keys=True), set()).add(a)
            print(f'  parity: {len(shapes)} distinct outcomes: ' + ' | '.join(f'{k} by {sorted(v)}' for k, v in shapes.items()))
        else:
            print('  frames handled, distinct:', sorted(set((r['rx'], r['pushed']) for v in reps for rs in v.values() for r in rs)))
    for (p, k, rep), v in sorted(runs.items()):
        if p != prog: continue
        if k == 'count':
            for r in v['count']:
                ps = passes(r); total = 20000 if prog == 'rest' else 150000
                print(f'== {prog} count: {r.get("stat")} -> pairs removed a frame {ps[2] / total if ps else None}, {re.search(r'boxes (\d+)', r.get('stat') or 'boxes 0')[0]}')
        if k == 'cg':
            ir = {a: rs[0]['irFrame'] for a, rs in v.items() if 'irFrame' in rs[0]}
            own = {a: rs[0].get('ownIrFrame') or {} for a, rs in v.items()}
            if 'main' in own and 'all' in own:
                d = sorted(((own['main'].get(n, 0) - own['all'].get(n, 0), own['main'].get(n, 0), own['all'].get(n, 0), n) for n in set(own['main']) | set(own['all'])), key=lambda x: -abs(x[0]))
                for x in d[:45]: print(f'   diff {x[0]:+d} main {x[1]} all {x[2]} {x[3]}')
            if ir: print(f'== {prog} callgrind rep {rep}: Ir a frame {({a: round(x) for a, x in ir.items()})}')
