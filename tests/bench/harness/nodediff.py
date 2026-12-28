#!/usr/bin/env python3
"""nodediff.py <a.heapsnapshot> <b.heapsnapshot>: what Node's heap grew between two quiet points. Totals by node type and constructor in both, then the
nodes of b that did not exist in a (snapshot ids are stable), by constructor and the path that holds them."""
import json, os, sys, collections
def load(f):
    d = json.load(open(f))
    m = d['snapshot']['meta']; nf = m['node_fields']; ef = m['edge_fields']
    W = len(nf); N, E, S = d['nodes'], d['edges'], d['strings']
    ti, ni, ii, si = nf.index('type'), nf.index('name'), nf.index('id'), nf.index('self_size')
    def key(o):
        t = m['node_types'][0][N[o + ti]]; name = S[N[o + ni]]
        return (t, name[:60] if t in ('object', 'native', 'closure', 'hidden') else '*')
    by = collections.defaultdict(lambda: [0, 0])
    for o in range(0, len(N), W):
        r = by[key(o)]; r[0] += N[o + si]; r[1] += 1
    return d, m, W, N, E, S, ti, ni, ii, si, ef, key, by
a = load(sys.argv[1]); b = load(sys.argv[2])
ab, bb = a[12], b[12]
print(f'NODEDIFF total {sum(v[0] for v in ab.values())} -> {sum(v[0] for v in bb.values())} B, nodes {sum(v[1] for v in ab.values())} -> {sum(v[1] for v in bb.values())}')
types = collections.defaultdict(lambda: [0, 0])
for by, sign in ((ab, -1), (bb, 1)):
    for k, v in by.items():
        types[k[0]][0] += sign * v[0]; types[k[0]][1] += sign * v[1]
for t, v in sorted(types.items(), key=lambda kv: -abs(kv[1][0])):
    print(f'NDTYPE|{v[0]}|{v[1]}|{t}')
d = [(bb.get(k, [0, 0])[0] - ab.get(k, [0, 0])[0], bb.get(k, [0, 0])[1] - ab.get(k, [0, 0])[1], k) for k in set(ab) | set(bb)]
for x in sorted(d, key=lambda x: -abs(x[0]))[:35]:
    print(f'NDCTOR|{x[0]}|{x[1]}|{x[2][0]}|{x[2][1]}')
_, m, W, N, E, S, ti, ni, ii, si, ef, key, _ = b
old = set(a[3][a[8]::a[2]])
V = len(ef); et = m['edge_types'][0]; ci = m['node_fields'].index('edge_count'); to_i = ef.index('to_node')
n = len(N) // W
first = [0] * n; acc = 0
for i in range(n):
    first[i] = acc; acc += N[i * W + ci] * V
parent = [None] * n; parent[0] = (-1, '')
q = collections.deque([0])
while q:
    i = q.popleft()
    for e in range(first[i], first[i] + N[i * W + ci] * V, V):
        kind = et[E[e]]; to = E[e + to_i] // W
        if kind == 'weak' or parent[to] is not None: continue
        parent[to] = (i, '[]' if kind in ('element', 'hidden') else S[E[e + 1]])
        q.append(to)
def path(i, depth=4):
    out = []
    while depth and parent[i] is not None and parent[i][0] >= 0:
        p, edge = parent[i]
        t = m['node_types'][0][N[p * W + ti]]
        out.append(f'{edge[:30]} of {S[N[p * W + ni]][:30] if t not in ("string", "concatenated string") else t}'); i = p; depth -= 1
    return ' <= '.join(out)
agg = collections.defaultdict(lambda: [0, 0])
for i in range(n):
    if N[i * W + ii] not in old:
        r = agg[(key(i * W), path(i))]; r[0] += N[i * W + si]; r[1] += 1
print(f'NODENEW nodes of b absent from a: {sum(v[1] for v in agg.values())}, {sum(v[0] for v in agg.values())} B')
for k, v in sorted(agg.items(), key=lambda kv: -kv[1][0])[:45]:
    print(f'NDNEW|{v[0]}|{v[1]}|{k[0][0]}|{k[0][1]}|{k[1]}')
dc = int(os.environ.get('LIFE_DCYCLES', '0')); rc = int(os.environ.get('ZAPO_BENCH_LIFE_RECONNECTS', '1'))
if dc:
    wanted = sorted({dc * k for k in (1, rc)})
    near = [(k, v) for k, v in agg.items() if any(0.85 * w <= v[1] <= 1.15 * w for w in wanted)]
    print(f'NODEPER new-node groups with a count within 15% of {wanted}: {len(near)}')
    for k, v in sorted(near, key=lambda kv: -kv[1][0])[:50]:
        print(f'NDPER|{v[0]}|{v[1]}|{k[0][0]}|{k[0][1]}|{k[1]}')
