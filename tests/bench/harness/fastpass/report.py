import json, sys, glob, collections
prof, cov, label = sys.argv[1], sys.argv[2], sys.argv[3]
p = json.load(open(glob.glob(prof + '/*.cpuprofile')[0]))
nodes = {n['id']: n for n in p['nodes']}
parent = {c: n['id'] for n in p['nodes'] for c in n.get('children', [])}
self_ = collections.Counter()
for s, d in zip(p['samples'], p['timeDeltas']): self_[s] += max(d, 0)
def key(i):
    f = nodes[i]['callFrame']; u = f['url']
    u = u.split('/compiler/dist/')[-1] if '/compiler/dist/' in u else u.split('/')[-1]
    return (f['functionName'] or '(anon)', u, f['lineNumber'] + 1)
tot = sum(self_.values()); sf = collections.Counter(); inc = collections.Counter(); blocked = collections.Counter(); bt = 0; busy = 0; gc = 0; idle = 0
for i, t in self_.items():
    k = key(i); sf[k] += t
    chain = []; j = i
    while j: chain.append(key(j)); j = parent.get(j)
    for c in set(chain): inc[c] += t
    if k[0] == 'read' and any('syncChannel' in c[1] for c in chain):
        bt += t
        caller = next((c for c in chain if c[1].endswith('.js') and 'syncChannel' not in c[1] and c[1] not in ('client.js',) and '/' in c[1]), None)
        blocked[' < '.join(f'{c[0]} {c[1]}:{c[2]}' for c in [x for x in chain if '/' in x[1]][:3])] += t
    if any(c[0] == 'labPlantedBusyLoop' for c in chain): busy += t
    if k[0] == '(garbage collector)': gc += t
    if k[0] == '(idle)': idle += t
calls = collections.Counter()
for f in glob.glob(cov + '/*.json'):
    for s in json.load(open(f))['result']:
        u = s['url']; u = u.split('/compiler/dist/')[-1] if '/compiler/dist/' in u else u.split('/')[-1]
        for fn in s['functions']: calls[(fn['functionName'] or '(anon)', u)] += fn['ranges'][0]['count']
def c(k): return calls.get((k[0], k[1]), 0)
s = lambda t: f'{t / 1e6:.1f}'
print(f'===== RP {label}: sampled wall {s(tot)} s; blocked on the TypeScript server {s(bt)} s; GC {s(gc)} s; idle {s(idle)} s; planted busy loop {s(busy)} s =====')
print('-- self: s | calls | function file:line')
for k, t in sf.most_common(35): print(f'{s(t)} | {c(k)} | {k[0]} {k[1]}:{k[2]}')
print('-- inclusive: s | self s | calls | function file:line')
for k, t in inc.most_common(70): print(f'{s(t)} | {s(sf[k])} | {c(k)} | {k[0]} {k[1]}:{k[2]}')
print('-- blocked on the server, by caller chain: s | chain')
for k, t in blocked.most_common(12): print(f'{s(t)} | {k}')
print('-- size: calls of lowering entry points')
for (n, u), v in sorted(calls.items(), key=lambda x: -x[1]):
    if n in ('lowerStmt', 'lowerExpr', 'lowerFunction', 'collectClassShape', 'mapType', 'lowerStmts'): print(f'{n} {u} {v}')
print('-- most called compiler functions: calls | function')
for (n, u), v in [x for x in calls.most_common(400) if x[0][1].startswith(('frontend/', 'ir/'))][:25]: print(f'{v} | {n} {u}')

print('-- callers: inclusive s of each function by its nearest compiler callers')
def lbl(c): return f'{c[0]} {c[1]}:{c[2]}'
for want in ('getNamedChild', 'getChildAtOrder', 'forEachChild', 'nestedOk', 'canDynCheckTo', 'jsonRequireTypeOverride', 'get', 'referencesTo', 'walkPreorder'):
    agg = collections.Counter()
    for i, t in self_.items():
        chain = []; j = i
        while j: chain.append(key(j)); j = parent.get(j)
        for n, c in enumerate(chain):
            if c[0] == want and (want != 'get' or 'lower-modules' in c[1]):
                up = [x for x in chain[n+1:] if x[0] != want and x[1].startswith(('frontend/', 'ir/', 'index'))][:3]
                agg[' < '.join(map(lbl, up))] += t
                break
    for k, t in agg.most_common(14): print(f'CALLERS {want} {s(t)} | {k}')
