#!/usr/bin/env python3
"""nodesnap.py <file.heapsnapshot>: live objects of a Node heap snapshot (taken after its own GC): by type and constructor, and typed arrays / key objects
by the property path that holds them."""
import json, sys, collections
d = json.load(open(sys.argv[1]))
m = d['snapshot']['meta']; nf = m['node_fields']; ef = m['edge_fields']; nt = m['node_types'][0]; et = m['edge_types'][0]
N, E, S = d['nodes'], d['edges'], d['strings']
W, V = len(nf), len(ef)
ti, ni, si, ci = nf.index('type'), nf.index('name'), nf.index('self_size'), nf.index('edge_count')
cnt = collections.Counter(); size = collections.Counter(); total = 0
for o in range(0, len(N), W):
    t = nt[N[o + ti]]; name = S[N[o + ni]]
    k = (t, name if t in ('object', 'native', 'closure') else (name if t == 'hidden' else '*'))
    cnt[k] += 1; size[k] += N[o + si]; total += N[o + si]
print(f'NODESNAP total self size {total} B in {sum(cnt.values())} nodes')
for k, v in size.most_common(45): print(f'NS|{v}|{cnt[k]}|{v // cnt[k]}|{k[0]}|{k[1][:80]}')
# first-found (breadth first from the root) parent of each node, to name who holds the typed arrays
first = [0] * (len(N) // W); acc = 0
for i in range(len(first)):
    first[i] = acc; acc += N[i * W + ci] * V
parent = [None] * len(first); parent[0] = (-1, '')
q = collections.deque([0])
while q:
    i = q.popleft()
    for e in range(first[i], first[i] + N[i * W + ci] * V, V):
        kind = et[E[e]]; to = E[e + ef.index('to_node')] // W
        if kind == 'weak' or parent[to] is not None: continue
        nm = E[e + 1]
        parent[to] = (i, '[]' if kind == 'element' or (kind != 'hidden' and isinstance(nm, int) and kind in ('element',)) else (S[nm] if kind not in ('element', 'hidden') else kind))
        q.append(to)
def path(i, n=4):
    out = []
    while n and parent[i] is not None and parent[i][0] >= 0:
        p, edge = parent[i]
        out.append(f'{edge[:30]} of {S[N[p * W + ni]][:30]}'); i = p; n -= 1
    return ' <= '.join(out)
for want in ('Uint8Array', 'Buffer', 'PrivateKeyObject', 'PublicKeyObject', 'SecretKeyObject', 'Promise'):
    agg = collections.Counter()
    for i in range(len(first)):
        if nt[N[i * W + ti]] == 'object' and S[N[i * W + ni]] == want: agg[path(i)] += 1
    print(f'## {want}: {sum(agg.values())}')
    for k, v in agg.most_common(14): print(f'NSP|{want}|{v}|{k}')
# NSM: bytes first reached (breadth first) through each Map / Set, summed by the property that holds it; a shared object counts once, on the first path
order = [0]; seen = {0}; k = 0
while k < len(order):
    i = order[k]; k += 1
    for e in range(first[i], first[i] + N[i * W + ci] * V, V):
        to = E[e + ef.index('to_node')] // W
        if to not in seen and parent[to] is not None and parent[to][0] == i: seen.add(to); order.append(to)
sub = [N[i * W + si] for i in range(len(first))]
for i in reversed(order[1:]): sub[parent[i][0]] += sub[i]
held = collections.Counter(); howmany = collections.Counter()
for i in order[1:]:
    if nt[N[i * W + ti]] == 'object' and S[N[i * W + ni]] in ('Map', 'Set'):
        p, edge = parent[i]
        key = f'{edge[:40]} of {S[N[p * W + ni]][:40]}'; held[key] += sub[i]; howmany[key] += 1
for key, v in held.most_common(30): print(f'NSM|{v}|{howmany[key]}|{key}')
