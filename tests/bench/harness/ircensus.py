# ircensus.py <program.ir.json> <out.json>: which union types a program has, by representation class, and where they sit (lab).
import json, sys, collections
d = json.load(open(sys.argv[1], encoding='utf-8'))
def tk(t):
    k = t.get('kind')
    for f in ('className', 'recordId', 'unionId'):
        if f in t: return k + ':' + str(t[f])
    if 'elem' in t and isinstance(t['elem'], dict): return k + '<' + tk(t['elem']) + '>'
    return str(k)
def cls(u):
    v = [a['kind'] for a in u['arms'] if a['kind'] not in ('undefinedT', 'nullT')]
    units = len(u['arms']) - len(v)
    if not v: return 'UNIT'
    if len(v) == 1: return ('S1' if v[0] in ('f64', 'bool') else 'P1') + ('+2units' if units == 2 else '')
    return 'MIX' if any(k in ('f64', 'bool') for k in v) else 'PN'
U = {u['id']: (cls(u), '|'.join(tk(a) for a in u['arms'])) for u in d['unions']}
def walk(x):
    st = [x]
    while st:
        n = st.pop()
        if isinstance(n, dict):
            yield n
            st.extend(n.values())
        elif isinstance(n, list): st.extend(n)
wraps = collections.Counter(); funcs = collections.defaultdict(collections.Counter)
for f in d['functions']:
    for n in walk(f['body']):
        if n.get('kind') == 'unionWrap':
            wraps[n['unionId']] += 1; funcs[f['name']][n['unionId']] += 1
slots = collections.Counter(); slotu = collections.Counter()
def slot(where, t):
    if isinstance(t, dict) and t.get('kind') == 'union':
        slots[(where, U[t['unionId']][0])] += 1; slotu[t['unionId']] += 1
for c in d.get('classes', []):
    for f in c['fields']: slot('class field', f['type'])
for r in d.get('records', []):
    for f in r['fields']: slot('record field', f['type'])
for n in walk(d):
    if n.get('kind') == 'array' and isinstance(n.get('elem'), dict): slot('array type', n['elem'])
    if n.get('kind') == 'map' and isinstance(n.get('value'), dict): slot('map value', n['value'])
by = collections.Counter(c for c, _ in U.values()); w = collections.Counter()
for u, k in wraps.items(): w[U[u][0]] += k
print('unions by class:', dict(by)); print('unionWrap sites by class:', dict(w)); print('slots:', {'%s %s' % k: v for k, v in sorted(slots.items())})
for u, k in wraps.most_common(15): print('  wraps=%d %s %s %s' % (k, u, U[u][0], U[u][1][:200]))
json.dump({'unions': {u: list(v) for u, v in U.items()}, 'funcs': funcs, 'wraps': wraps, 'slotu': slotu}, open(sys.argv[2], 'w'))

# excluded defs of the one-pointer representation: exactly one non-unit pointer arm, minus the defs that reach a runtime ScrUnion* reader
BOXED = ('f64', 'bool', 'dyn', 'jsval', 'i32')
elig = {u['id'] for u in d['unions'] if len([a for a in u['arms'] if a['kind'] not in ('undefinedT', 'nullT')]) == 1 and [a for a in u['arms'] if a['kind'] not in ('undefinedT', 'nullT')][0]['kind'] not in BOXED}
why = collections.defaultdict(set)
def uid(t): return t['unionId'] if isinstance(t, dict) and t.get('kind') == 'union' else None
for n in walk(d):
    k = str(n.get('kind', ''))
    if k == 'map' and uid(n.get('key')) is not None: why[uid(n['key'])].add('map key')
    if k == 'set' and uid(n.get('elem')) is not None: why[uid(n['elem'])].add('set elem')
    if any(s in k.lower() for s in ('fetch', 'querystring', 'qs')):
        for m in walk(n):
            if uid(m.get('type')) is not None: why[uid(m['type'])].add('runtime call ' + k)
views = {k for k in (str(n.get('kind', '')) for n in walk(d)) if 'recordsrc' in k.lower() or 'view' in k.lower()}
ex = {u for u in why if u in elig}
print('ONEPTR unions=%d eligible=%d excluded=%d (%s) view-node-kinds=%s' % (len(d['unions']), len(elig), len(ex), collections.Counter(r for u in ex for r in why[u]).most_common(), sorted(views)))
print('ONEPTR excluded ids', sorted(ex))
print('ONEPTR eligible ids', sorted(elig))
