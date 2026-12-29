# paired ratios of the three arms (LAB, ram10): A/A (base2/base) first, then cand/base
import glob, json, sys, statistics as st
rows = {}
tm = set()
for f in glob.glob(sys.argv[1] + '/**/*', recursive=True):
    if not f.endswith(('result.txt', 'tm.txt')):
        continue
    for l in open(f, errors='replace'):
        if l.startswith('F {'):
            r = json.loads(l[2:])
            rows.setdefault(r['program'], {}).setdefault(int(r['rep']), {})[r['arm']] = r
        elif l.startswith('TM '):
            p = l.split()
            tm.add((f.split('flood-res-')[-1].split('/')[0], p[1], ' '.join(p[2:])))
def cell(prog, num, key):
    d = []
    for rep, a in sorted(rows[prog].items()):
        x, y = a.get(num), a.get('base')
        if x and y and x.get('ok') and y.get('ok') and x.get(key) and y.get(key):
            d.append(100 * (x[key] / y[key] - 1))
    d.sort()
    if len(d) < 3:
        return 'n=%d unmeasurable' % len(d)
    k = 1 if len(d) >= 8 else 0
    return 'median %+.2f%% [%+.2f, %+.2f] n=%d' % (st.median(d), d[k], d[-1 - k], len(d))
for label, arm in (('A/A base2 vs base', 'base2'), ('cand vs base', 'cand')):
    print('=====', label)
    for prog in sorted(rows):
        for key in ('cpuMsFrame', 'instrFrame', 'perS', 'peakKb'):
            print(prog, key, cell(prog, arm, key))
print('===== medians')
for prog in sorted(rows):
    for arm in ('base', 'cand', 'base2'):
        for key in ('cpuMsFrame', 'instrFrame', 'peakKb'):
            v = [a[arm][key] for a in rows[prog].values() if arm in a and a[arm].get(key)]
            print(prog, arm, key, st.median(v) if v else None)
print('===== template lines (last per job)')
last = {}
for job, fn, rest in sorted(tm, key=lambda t: (t[0], t[1], int(t[2].split()[1]))):
    last[(job, fn)] = rest
for k, v in sorted(last.items()):
    print(*k, v)
