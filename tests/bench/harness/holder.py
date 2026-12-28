#!/usr/bin/env python3
"""holder.py <binary> <dump> <owner> [<owner>...]: who holds the live blocks of a site. <owner> is the program-frame chain of a heapsite ROW (HS_FRAMES).
Reads <dump> (maps) and <dump>.hold (every live block, the blocks holding a pointer into it, the data/bss words doing so; conservative). Prints, per site,
the shortest holder path from each block up to a word of the program's own data."""
import sys, subprocess, bisect, os, collections
binp, dumpf, wanted = sys.argv[1], sys.argv[2], sys.argv[3:]
def symbols(kinds):
    out = []
    for l in subprocess.run(['nm', '-n', '--defined-only', binp], capture_output=True, text=True).stdout.split('\n'):
        f = l.split()
        if len(f) == 3 and f[1] in kinds: out.append((int(f[0], 16), f[2]))
    return out
syms, dsyms = symbols('tTwW'), symbols('dDbBvV')
addrs, daddr = [a for a, _ in syms], [a for a, _ in dsyms]
maps = []
for l in open(dumpf):
    if l.startswith('M '):
        f = l[2:].split(); lo, hi = (int(x, 16) for x in f[0].split('-'))
        maps.append((lo, hi, f[5] if len(f) > 5 else ''))
exe = os.path.basename(binp)
exe_maps = [m for m in maps if os.path.basename(m[2]) == exe]
base = 0
if exe_maps and syms:
    lowest = min(m[0] for m in exe_maps)
    base = 0 if syms[0][0] >= lowest else lowest
def name(a):
    for lo, hi, path in maps:
        if lo <= a < hi:
            if os.path.basename(path) != exe: return 'lib:' + os.path.basename(path)
            break
    else: return '?'
    i = bisect.bisect_right(addrs, a - 1 - base) - 1
    return syms[i][1].split('.llvm.')[0] if i >= 0 else '?'
def gname(a):
    i = bisect.bisect_right(daddr, a - base) - 1
    return f'{dsyms[i][1]}+{a - base - daddr[i]}' if i >= 0 else '?'
def is_runtime(n): return n.startswith(('scr_', 'scrs_', 'lib:', 'hs_', 'js_', 'JS_', 'mbedtls', 'sqlite3', 'psa_', '?', '__'))
stacks, blocks, offs, glob = {}, [], {}, {}
for l in open(dumpf + '.hold'):
    f = l.split()
    if f[0] == 'T': stacks[int(f[1])] = [int(x, 16) for x in f[2:]]
    elif f[0] == 'B': blocks.append((int(f[1]), int(f[2]), [int(x) for x in f[3:]]))
    elif f[0] == 'O': offs[int(f[1])] = [int(x) for x in f[2:]]
    elif f[0] == 'G': glob.setdefault(int(f[1]), int(f[2], 16))
cache = {}
def info(s):
    if s not in cache:
        ns = [name(a) for a in stacks[s]]
        prog = [n for n in ns if not is_runtime(n)]
        k = next((i for i, n in enumerate(ns) if not is_runtime(n)), None)
        rt = [n for n in (ns if k is None else ns[:k]) if not n.startswith(('lib:', '?'))]
        cache[s] = (' < '.join(prog[:int(os.environ.get('HS_FRAMES', '4'))]), (rt[0] if rt else 'direct'), ' < '.join(prog[:2]) or '-')
    return cache[s]
for owner in wanted:
    mine = [i for i, b in enumerate(blocks) if info(b[0])[0] == owner]
    paths = collections.Counter()
    for t in mine:
        parent, queue, found = {t: None}, collections.deque([t]), None
        while queue:
            i = queue.popleft()
            if i in glob: found = i; break
            for pos, h in enumerate(blocks[i][2]):
                if h not in parent:
                    parent[h] = (i, offs.get(i, [0] * 8)[pos]); queue.append(h)
        if found is None:
            holders = sorted({info(blocks[h][0])[1] + ' @ ' + info(blocks[h][0])[2] for h in blocks[t][2]})
            # the top of what holds it: ancestors nobody holds (a count never dropped, or a reference outside the heap), else a cycle
            tops = sorted({info(blocks[a][0])[1] + '[' + str(blocks[a][1]) + 'B] @ ' + info(blocks[a][0])[2] for a in parent if not blocks[a][2]})
            kinds = sorted({info(blocks[a][0])[1] + ' @ ' + info(blocks[a][0])[2] for a in parent})
            paths['NO PATH; direct: ' + (' ; '.join(holders) or 'none') + ' || ancestors=' + str(len(parent) - 1) + (' || TOP (held by nothing in the heap): ' + ' ; '.join(tops[:5]) if tops else ' || CYCLE of: ' + ' ; '.join(kinds[:8]))] += 1
            continue
        hops, cur = [f'global {gname(glob[found])}'], found
        while parent[cur] is not None:
            below, off = parent[cur]
            hops.append(f'{info(blocks[cur][0])[1]}[{blocks[cur][1]}B +{off}] @ {info(blocks[cur][0])[2]}'); cur = below
        paths[' -> '.join(hops[:14])] += 1
    print(f'HOLDSITE|{len(mine)} blocks|{owner[:200]}')
    for p, c in paths.most_common(5): print(f'HOLDPATH|{c}|{p[:1600]}')
