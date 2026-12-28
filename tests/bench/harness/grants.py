# grants.py <log> <c dir>: the struct-view grants of one build (GRANT lines of the probe) against the layout-prefix rule.
import json, re, sys, glob, collections
g = {}
for l in open(sys.argv[1], errors='replace'):
    if l.startswith('GRANT '):
        r = json.loads(l[6:]); g[(r['src'], r['to'])] = r
c = ''.join(open(p, errors='replace').read() for p in sorted(glob.glob(sys.argv[2] + '/**/*.c', recursive=True)))
born = collections.Counter(); own = None
for line in c.split('\n'):
    m = re.match(r'^[A-Za-z_][^;=]*?\b(sc_\w+)\([^;]*\)\s*\{', line)
    if m: own = m[1]
    for n in re.findall(r'= (sc_\w+)\(\);', line):
        if not (own or '').startswith('sc_rsm_'): born[(n, 'dyn' if (own or '').startswith('sc_d') else 'code')] += 1
wides = collections.defaultdict(list); tos = collections.defaultdict(list)
for (s, t), r in g.items(): wides[s].append(t); tos[t].append(s)
def names(r, k): return {f[0]: f[1] for f in r[k]}
print('GSUM pairs=%d wide=%d narrow=%d' % (len(g), len(wides), len(tos)))
chains = sorted({(s, t, u) for (s, t) in g for u in wides.get(t, [])})
print('GSUM chains=%d %s' % (len(chains), chains[:10]))
for (s, t), r in sorted(g.items()):
    a, b = names(r, 'from'), names(r, 'toFields')
    mism = [(k, a.get(k), v) for k, v in b.items() if a.get(k) != v]
    print('GPAIR %s->%s view=%s wide_fields=%d narrow_fields=%d mismatched=%d born_code=%d born_dyn=%d narrow=%s extra=%s %s' % (
        s, t, r['view'], len(a), len(b), len(mism), born[(r['toNew'], 'code')], born[(r['toNew'], 'dyn')],
        ','.join(b)[:160], ','.join(k for k in a if k not in b)[:100], ('MISM ' + json.dumps(mism)[:240]) if mism else ''))
for s, ts in sorted(wides.items()):
    sets = {t: set(names(g[(s, t)], 'toFields')) for t in ts}
    bad = [(x, y) for i, x in enumerate(ts) for y in ts[i + 1:] if not (sets[x] <= sets[y] or sets[y] <= sets[x])]
    if len(ts) > 1: print('GWIDE %s targets=%d conflicting_pairs=%d %s' % (s, len(ts), len(bad), bad[:5]))
for t, ss in sorted(tos.items()):
    if len(ss) > 1: print('GNARROW %s sources=%d %s' % (t, len(ss), ss[:6]))
