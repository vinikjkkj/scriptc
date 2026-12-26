#!/usr/bin/env python3
"""heapsite.py <binary> <dump>: the owners of the live heap at its peak. A stack's TYPE is the outermost runtime allocator frame below the first program
frame; its OWNER is the first frame of the program itself (sc_* / not scr_*)."""
import sys, re, subprocess, bisect, os
binp, dumpf = sys.argv[1], sys.argv[2]
syms = []
for l in subprocess.run(['nm', '-n', '--defined-only', binp], capture_output=True, text=True).stdout.split('\n'):
    f = l.split()
    if len(f) == 3 and f[1] in 'tTwW': syms.append((int(f[0], 16), f[2]))
addrs = [a for a, _ in syms]
maps, stacks, head = [], [], []
for l in open(dumpf):
    if l.startswith('S '):
        f = l.split(); stacks.append((int(f[1]), int(f[2]), [int(x, 16) for x in f[3:]]))
    elif l.startswith('M '):
        f = l[2:].split()
        lo, hi = (int(x, 16) for x in f[0].split('-'))
        maps.append((lo, hi, int(f[2], 16), f[5] if len(f) > 5 else ''))
    else: head.append(l.rstrip())
exe = os.path.basename(binp)
exe_maps = [m for m in maps if os.path.basename(m[3]) == exe]
base = 0
if exe_maps and syms:
    lowest = min(m[0] for m in exe_maps)
    base = 0 if syms[0][0] >= lowest else lowest
def name(a):
    for lo, hi, off, path in maps:
        if lo <= a < hi:
            if os.path.basename(path) != exe: return 'lib:' + os.path.basename(path)
            break
    else: return '?'
    i = bisect.bisect_right(addrs, a - 1 - base) - 1
    return syms[i][1].split('.llvm.')[0] if i >= 0 else '?'
def is_runtime(n): return n.startswith(('scr_', 'scrs_', 'lib:', 'hs_', 'js_', 'JS_', 'mbedtls', 'sqlite3', 'psa_', '?', '__'))
rows = {}; types = {}; total = 0; planted = 0; owners = {}
for b, c, fr in stacks:
    ns = [name(a) for a in fr]
    if ns and ns[0] == 'lib:heapsite.so': planted += b
    k = next((i for i, n in enumerate(ns) if not is_runtime(n)), None)
    rt = [n for n in (ns if k is None else ns[:k]) if not n.startswith(('lib:', '?'))]
    owner = ns[k] if k is not None else '(runtime only: ' + ' < '.join(rt[-3:] or ns[:3]) + ')'
    typ = (rt[0] if rt else 'direct') + (' via ' + rt[-1] if len(rt) > 1 else '')
    via = ns[k + 1] if k is not None and k + 1 < len(ns) else ''
    total += b
    r = rows.setdefault((owner, typ), [0, 0, via]); r[0] += b; r[1] += c
    t = types.setdefault(typ, [0, 0]); t[0] += b; t[1] += c
    o = owners.setdefault(owner, [0, 0]); o[0] += b; o[1] += c
print('\n'.join(head))
print(f'live heap at its peak (physical bytes incl. malloc header): {total}; planted control seen: {planted} B (expected about 3145728)')
def table(title, d, n, fmt):
    print(f'\n## {title}\n| bytes | blocks | B/block | what |\n|---|---|---|---|')
    for k, v in sorted(d.items(), key=lambda kv: -kv[1][0])[:n]:
        print(f'| {v[0]} | {v[1]} | {v[0] // max(v[1], 1)} | {fmt(k, v)} |')
table('by allocator (runtime type)', types, 30, lambda k, v: k)
table('by program owner (first program frame)', owners, 30, lambda k, v: k)
table('by owner and allocator', rows, 45, lambda k, v: f'{k[0]} :: {k[1]}' + (f' (called by {v[2]})' if v[2] else ''))
