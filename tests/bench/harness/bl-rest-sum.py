# bl-rest-sum.py <dir> (LAB, backlogcore): paired gain of arm a over base and of base2 over base (A/A), one pair a repetition; mean with its 95% t interval, median, range
import json, pathlib, statistics as S, sys
T = {2: 12.706, 3: 4.303, 4: 3.182, 5: 2.776, 6: 2.571, 7: 2.447, 8: 2.365, 9: 2.306}
runs = {}
for f in pathlib.Path(sys.argv[1]).rglob('result.txt'):
    for l in f.read_text(errors='replace').splitlines():
        if l.startswith('F '):
            r = json.loads(l[2:]); kind = 'cg' if r['arm'].endswith('-cg') else 'time'
            if not r['ok']: print('INVALID', kind, r['rep'], r['arm'], r.get('closed')); continue
            runs.setdefault((kind, r['rep']), {}).setdefault(r['arm'].replace('-cg', ''), []).append(r)
def report(name, xs):
    n = len(xs)
    if n < 2: print(f'  {name}: ' + ' '.join(f'{x:+.2f}%' for x in xs)); return
    m = S.mean(xs); h = T.get(n, 2.0) * S.stdev(xs) / n ** 0.5
    print(f'  {name}: mean {m:+.2f}% [95% {m-h:+.2f}, {m+h:+.2f}] median {S.median(xs):+.2f}% range [{min(xs):+.2f}, {max(xs):+.2f}] n={n}')
for kind, key in (('time', 'cpuMsFrame'), ('cg', 'irFrame')):
    rows = []
    for (k, rep), arms in sorted(runs.items()):
        if k != kind or not all(a in arms for a in ('base', 'a', 'base2')): continue
        v = {a: S.mean(r[key] for r in arms[a]) for a in ('base', 'a', 'base2')}
        rows.append(v); print(f"{kind} rep {rep} {key}: base {v['base']:.4f} a {v['a']:.4f} base2 {v['base2']:.4f}  peakKb " + ' '.join(f"{a}={max(r['peakKb'] for r in arms[a])}" for a in ('base', 'a')))
        if kind == 'cg' and rep == 1:
            for a in ('base', 'a'): print(f'  own Ir a frame {a}: {arms[a][0].get("ownIrFrame")}')
    if not rows: continue
    print(f'{kind}: saving, positive = cheaper than base')
    report('a', [100 * (1 - r['a'] / r['base']) for r in rows])
    report('A/A', [100 * (1 - r['base2'] / r['base']) for r in rows])
