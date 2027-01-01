# LAB (cpucore): the module map belongs to an older build, so rewrite the module numbers of the perf scripts into that build's numbers, matched by
# the function names the two binaries share.   remap.py <old-bin> <new-bin> <modmap> <perf-dir>
import collections as C, glob, gzip, re, subprocess, sys
old, new, modmap, pdir = sys.argv[1:]
SYM = re.compile(r'^sc_(?:f|cr|mc|cm|g)_(?:_x25_)*_?(m\d+)_(.*)$')
def syms(b):
    out = C.defaultdict(set)
    for l in subprocess.run(['nm', '--defined-only', b], capture_output=True, text=True, check=True).stdout.splitlines():
        m = SYM.match(l.split()[-1])
        if m: out[m[1]].add(re.sub(r'(_x25_\w+|\$\w+|fn_[a-z0-9]{6}_)', '', m[2]))
    return out
a, b = syms(old), syms(new)
where = C.defaultdict(set)
for m, names in a.items():
    for n in names: where[n].add(m)
to = {}; weak = []
for m, names in b.items():
    c = C.Counter()
    for n in names:
        for o in where.get(n, ()): c[o] += 1.0 / len(where[n])
    if not c: weak.append((m, 'none', len(names))); continue
    o, s = c.most_common(1)[0]
    to[m] = o
    if s < 0.5 * len(names): weak.append((m, o, len(names)))
files = {}
for l in open(modmap, errors='replace'):
    x = re.search(r'LABMOD (m\d+) (\S+)', l)
    if x: files[x[1]] = x[2]
moved = sum(1 for m in to if to[m] != m)
print('REMAP modules old=%d new=%d mapped=%d moved=%d weak=%d %s' % (len(a), len(b), len(to), moved, len(weak), weak[:8]))
for m in sorted(to, key=lambda k: -len(b[k]))[:6]: print('REMAP eg', m, '->', to[m], files.get(to[m], '?')[-60:])
for m, names in b.items():
    if any('Execute_toPacket' in n or 'getSessionsBatch' in n or 'decodeSignalSessionRecord' in n or 'ColumnDefinition_constructor' in n for n in names):
        print('REMAP check', m, '->', to.get(m), files.get(to.get(m), '?')[-70:], sorted(n for n in names if 'toPacket' in n or 'getSessionsBatch' in n or 'decodeSignalSessionRecord' in n or 'ColumnDefinition_constructor' in n)[:2])
def sub(g):
    m = g[2]
    return g[1] + (to.get(m) or 'm999999') + '_'
PAT = re.compile(r'(\bsc_(?:f|cr|mc|cm|g)_(?:_x25_)*_?)(m\d+)_')
for f in glob.glob(pdir + '/perf-*.script.gz'):
    with gzip.open(f, 'rt', errors='replace') as i: t = i.read()
    with gzip.open(f, 'wt') as o: o.write(PAT.sub(sub, t))
