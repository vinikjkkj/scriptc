#!/usr/bin/env python3
"""holes.py <binary> <dump>: the free space of [heap] at one instant, page by page. LAB."""
import sys, os, re, bisect, subprocess
binp, dumpf = sys.argv[1], sys.argv[2]
exe = os.path.basename(binp)
syms, dsyms = [], []
for l in subprocess.run(['nm', '-n', '--defined-only', binp], capture_output=True, text=True).stdout.split('\n'):
    f = l.split()
    if len(f) == 3 and f[1] in 'tTwW': syms.append((int(f[0], 16), f[2]))
addrs = [a for a, _ in syms]
maps, stacks, kinds, C, A, ctrlC = [], {}, {}, [], [], []
ctrl = None; bad = []; T = None; R = ''; lo = span = 0; mi = []; head = ''; ended = False
for l in open(dumpf):
    f = l.split()
    if not f: continue
    k = f[0]
    if k == 'C': (ctrlC if ctrl else C).append((int(f[1]), int(f[2]), int(f[3]), int(f[4])))
    elif k == 'A': A.append([int(x) for x in f[1:]] + [None])
    elif k == 'B': A[-1][-1] = f[1].rstrip(',').split(',') if len(f) > 1 else []
    elif k == 'S': stacks[int(f[1])] = [int(x, 16) for x in f[2:]]
    elif k == 'K': kinds[int(f[1])] = int(f[2], 16)
    elif k == 'M': maps.append(f[1:])
    elif k == 'H': lo, span, head = int(f[1]), int(f[2]), ' '.join(f[3:])
    elif k == 'MI': mi = [int(x) for x in f[1:]]
    elif k == 'R': R = f[1]
    elif k == 'T': T = (int(f[1]), int(f[2]))
    elif k == 'CTRL': ctrl = (int(f[1]), int(f[2]))
    elif k in ('BAD', 'BADFREE'): bad.append(l.strip())
    elif k == 'END': ended = True
mp = []
for f in maps:
    a, b = (int(x, 16) for x in f[0].split('-'))
    mp.append((a, b, f[5] if len(f) > 5 else ''))
exem = [m for m in mp if os.path.basename(m[2]) == exe]
base = 0
if exem and syms:
    low = min(m[0] for m in exem); base = 0 if syms[0][0] >= low else low
def sym(a, back=1):
    for x, y, path in mp:
        if x <= a < y:
            if os.path.basename(path) != exe: return 'lib:' + os.path.basename(path)
            break
    else: return '?'
    i = bisect.bisect_right(addrs, a - back - base) - 1
    return syms[i][1].split('.llvm.')[0] if i >= 0 else '?'
def runtime(n): return n.startswith(('scr_', 'scrs_', 'lib:', 'js_', 'JS_', 'mbedtls', 'sqlite3', 'psa_', '?', '__'))
sc = {}
def site(s):
    if s not in sc:
        ns = [sym(a) for a in stacks.get(s, [])]
        ns = [n for n in ns if n != 'lib:holes.so']
        prog = [n for n in ns if not runtime(n)][:3]
        rt = []
        for n in ns:
            if not runtime(n): break
            if not n.startswith(('lib:', '?')): rt.append(n)
        typ = (rt[0] if rt else 'direct') + (' via ' + rt[-1] if len(rt) > 1 else '')
        sc[s] = typ + ' @ ' + (' < '.join(prog) or ' < '.join(ns[:4]) or 'unrecorded')
    return sc[s]
live, free = [], []   # live: (a, e, site, bytes); free: (a, e, source)
glive = gfree = afree = alive = ovh = 0; mism = 0
for off, sz, inuse, st in C:
    if inuse: live.append((off, off + sz, site(st), sz)); glive += sz
    else: free.append((off + 48, off + sz, 'glibc')); gfree += sz
if T: free.append((T[0] + 48, T[0] + T[1], 'glibc'))
for off, sz, cbase, stride, n, used, bump, lim, gone, b in A:
    cs = cbase + 256
    first = ((cs + lo + 4095) & ~4095) - lo
    live.append((off, cs, 'arena-chunk-header', cs - off)); ovh += cs - off
    nl = 0
    for i, v in enumerate(b or []):
        a = cs + i * stride; z = a + stride
        isfree = v == '-'
        if not isfree and gone:
            k0 = max(0, (a - first) // 4096); k1 = (z - 1 - first) // 4096
            isfree = any((gone >> k) & 1 for k in range(k0, k1 + 1) if 0 <= k < 16)
        if isfree: free.append((a, z, 'arena')); afree += stride
        else:
            t = kinds.get(int(v))
            live.append((a, z, f'arena slot {stride} B trace={sym(t, 0) if t else "kind" + v}', stride)); alive += stride; nl += 1
    if nl != used: mism += 1
    if lim > bump: free.append((bump, lim, 'arena')); afree += lim - bump
    if off + sz > lim: live.append((lim, off + sz, 'arena-chunk-tail', off + sz - lim)); ovh += off + sz - lim
npg = len(R)
nlive = [0] * (npg + 1); fb = [0] * (npg + 1); psites = [[] for _ in range(npg + 1)]; src = [set() for _ in range(npg + 1)]
def pages(a, e):
    p = a // 4096
    while p * 4096 < e and p < npg:
        yield p, min(e, (p + 1) * 4096) - max(a, p * 4096)
        p += 1
for a, e, s, b in live:
    for p, n in pages(a, e):
        nlive[p] += 1
        if len(psites[p]) < 64: psites[p].append((s, b))
for a, e, s in free:
    if e <= a: continue
    for p, n in pages(a, e): fb[p] += n; src[p].add(s)
res = [c == '1' for c in R]
kb = lambda n: round(n / 1024)
print(f'## {os.path.basename(dumpf)} {head} ended={ended} bad={len(bad)} {bad[:2]} arena_used_mismatch={mism}')
walked = sum(c[1] for c in C) + sum(x[1] for x in A) + (T[1] if T else 0)
print(f'CHECK|brk_bytes={span}|walked_chunks_plus_top={walked}|mallinfo_arena={mi[0]}|uordblks={mi[1]}|fordblks={mi[2]}|mmapped={mi[3]}|walked_inuse={glive + sum(x[1] for x in A)}|walked_free_plus_top={gfree + (T[1] if T else 0)}')
print(f'HEAP|brk_kB={kb(span)}|brk_resident_kB={4 * sum(res)}|live_kB={kb(glive + alive)}|glibc_free_kB={kb(gfree)}|top_kB={kb(T[1] if T else 0)}|arena_free_kB={kb(afree)}|arena_overhead_kB={kb(ovh)}|arenas={len(A)}|arena_live_kB={kb(alive)}')
# free runs: contiguous free bytes from any source
runs = []
for a, e, s in sorted(free):
    if e <= a: continue
    if runs and a <= runs[-1][1]: runs[-1][1] = max(runs[-1][1], e)
    else: runs.append([a, e])
big = [(a, e) for a, e in runs if e - a >= 4096]
inside = [p for a, e in big for p in range((a + 4095) // 4096, e // 4096) if p < npg]
print(f'RUNS4K|n={len(big)}|kB={kb(sum(e - a for a, e in big))}|whole_pages_inside_kB={4 * len(inside)}|resident_kB={4 * sum(res[p] for p in inside)}')
whole = [p for p in range(npg) if res[p] and nlive[p] == 0 and fb[p] >= 4096]
by = {}
for p in whole: by['+'.join(sorted(src[p]))] = by.get('+'.join(sorted(src[p])), 0) + 4
print(f'WHOLE|resident_whole_free_kB={4 * len(whole)}|by_source={by}')
nolive = [p for p in range(npg) if res[p] and nlive[p] == 0 and fb[p] < 4096]
partial = [p for p in range(npg) if res[p] and nlive[p] > 0 and fb[p] > 0]
full = [p for p in range(npg) if res[p] and nlive[p] > 0 and fb[p] == 0]
print(f'PAGES|resident={sum(res)}|whole_free={len(whole)}|header_only={len(nolive)}|partial={len(partial)}|no_free={len(full)}|partial_free_kB={kb(sum(fb[p] for p in partial))}')
for name, a, b in (('1', 1, 1), ('2', 2, 2), ('3-4', 3, 4), ('5-8', 5, 8), ('9-16', 9, 16), ('>16', 17, 1 << 30)):
    ps = [p for p in partial if a <= nlive[p] <= b]
    print(f'PIN|live_blocks={name}|pages={len(ps)}|free_kB={kb(sum(fb[p] for p in ps))}')
few = [p for p in partial if nlive[p] <= 4]
agg = {}
for p in few:
    ss = {s for s, _ in psites[p]}
    for s in ss:
        r = agg.setdefault(s, [0, 0, 0, 0]); r[0] += 1; r[1] += len(ss) == 1
    for s, b in psites[p]:
        agg[s][2] += 1; agg[s][3] += b
print(f'FEWSITES|pages_with_le4_blocks={len(few)}|distinct_sites={len(agg)}')
for s, v in sorted(agg.items(), key=lambda kv: -kv[1][0])[:25]:
    print(f'SITE|pages={v[0]}|sole={v[1]}|blocks={v[2]}|B/block={v[3] // max(v[2], 1)}|{s[:300]}')
sizes = {}
for p in few:
    for s, b in psites[p]:
        k = 1 << max(4, (b - 1).bit_length()); sizes[k] = sizes.get(k, 0) + 1
print('SIZES|' + '|'.join(f'<={k}:{v}' for k, v in sorted(sizes.items())))
# greedy: which sites, if their blocks were elsewhere, would leave the most partial pages with nothing live
psets = [{s for s, _ in psites[p]} if nlive[p] <= 64 else None for p in partial]
want = {}
for i, ss in enumerate(psets):
    if ss is None or 'arena-chunk-header' in ss: continue
    for s in ss: want.setdefault(s, set()).add(i)
left = {i: set(ss) for i, ss in enumerate(psets) if ss is not None and 'arena-chunk-header' not in ss}
gained, moved = [], []
for n in range(1, 101):
    score = {}
    for i, ss in left.items():
        if ss:
            w = 1.0 / len(ss) ** 2
            for s in ss: score[s] = score.get(s, 0) + w
    if not score: break
    s = max(score, key=lambda x: (score[x], x))
    moved.append(s)
    for i in want[s]:
        if i in left and s in left[i]:
            left[i].discard(s)
            if not left[i]: gained.append(i); del left[i]
    if n in (1, 3, 10, 30, 100):
        mset = set(moved)
        print(f'MOVE|sites={n}|pages_emptied={len(gained)}|kB={4 * len(gained)}|free_in_them_kB={kb(sum(fb[partial[i]] for i in gained))}|live_bytes_of_those_sites_kB={kb(sum(b for a, e, x, b in live if x in mset))}')
for s in moved[:10]: print(f'MOVED|{s[:300]}')
# control: the planted pages through the same page accounting as the figures above
if ctrl:
    a0, n = ctrl
    cl, cf = {}, {}
    for off, sz, inuse, st in ctrlC:
        a, e = (off, off + sz) if inuse else (off + 48, off + sz)
        p = a // 4096
        while p * 4096 < e:
            d = cl if inuse else cf
            d[p] = d.get(p, 0) + (1 if inuse else min(e, (p + 1) * 4096) - max(a, p * 4096))
            p += 1
    pg = range(a0 // 4096, a0 // 4096 + n)
    pinned = sum(1 for p in pg if cl.get(p) == 1)
    fr = sum(cf.get(p, 0) for p in pg)
    print(f'CONTROL|planted_pages={n}|pages_with_one_live_block={pinned}|free_bytes={fr}|expected_free={n * (4096 - 64 - 48)}|{"OK" if pinned == n and fr == n * (4096 - 64 - 48) else "FAIL"}')
else: print('CONTROL|missing|FAIL')
