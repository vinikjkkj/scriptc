# ftime.py <dir of clang -ftime-trace json> (LAB): compile time by the family of the function each per-function event names.
import collections, glob, json, os, re, sys
fam_us = collections.Counter(); fam_n = collections.defaultdict(set); names = collections.Counter(); total = collections.Counter()
files = glob.glob(os.path.join(sys.argv[1], '**', '*.json'), recursive=True)
for f in files:
    ev = json.load(open(f)).get('traceEvents', [])
    for e in ev:
        n = e.get('name', '')
        if e.get('ph') != 'X': continue
        if n in ('ExecuteCompiler', 'Frontend', 'Backend', 'Optimizer', 'CodeGenPasses'): total[n] += e['dur']
        d = e.get('args', {}).get('detail', '')
        if n in ('OptFunction', 'RunPass', 'RunLoopPass') or (n.endswith('Pass') and d):
            names[n] += 1
        if n == 'OptFunction' and d:
            m = re.match(r'(sc_(?:da|td|dc|dclm|dclv|rrelease|rtrace|rgcfree|rretain|rnew|f|cr)_|scr_)', d)
            k = m[1] if m else 'other'
            fam_us[k] += e['dur']; fam_n[k].add(d)
print('FTIME files', len(files), 'totals_s', {k: round(v / 1e6, 1) for k, v in total.items()}, 'event names', dict(names.most_common(6)))
s = sum(fam_us.values())
print('FTIME OptFunction by family (events over the granularity only): total_s', round(s / 1e6, 1))
for k, v in fam_us.most_common(): print(f'FTIME|{k}|{v / 1e6:.1f}s|{100 * v / max(s, 1):.1f}%|functions={len(fam_n[k])}')
