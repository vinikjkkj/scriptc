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
pins, runs, pinsum = [], [], ''
for l in open(dumpf):
    if l.startswith('S '):
        f = l.split(); stacks.append((int(f[1]), int(f[2]), [int(x, 16) for x in f[3:]]))
    elif l.startswith('P '):
        f = l.split(); pins.append((int(f[1]), int(f[2]), [int(x, 16) for x in f[3:]]))
    elif l.startswith('PINSUM'): pinsum = l.rstrip()
    elif l.startswith('TRIM'): head.append(l.rstrip())
    elif l.startswith('RUN '): runs.append([int(x) for x in l.split()[1:]])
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

# every owner down to 16 KiB, with three program frames: the chain that says which object the block belongs to
def chain(fr):
    ns = [name(a) for a in fr]
    prog = [n for n in ns if not is_runtime(n)][:int(os.environ.get('HS_FRAMES', '3'))]
    k = next((i for i, n in enumerate(ns) if not is_runtime(n)), None)
    rt = [n for n in (ns if k is None else ns[:k]) if not n.startswith(('lib:', '?'))]
    return (' < '.join(prog) or '(runtime only: ' + ' < '.join(rt[-3:] or ns[:3]) + ')'), (rt[0] if rt else 'direct') + (' via ' + rt[-1] if len(rt) > 1 else '')
def full(title, items, floor):
    agg = {}
    for b, c, fr in items:
        r = agg.setdefault(chain(fr), [0, 0]); r[0] += b; r[1] += c
    shown = [(k, v) for k, v in sorted(agg.items(), key=lambda kv: -kv[1][0]) if v[0] >= floor]
    print(f'\n## {title}: rows of {floor} B and more cover {sum(v[0] for _, v in shown)} of {sum(v[0] for v in agg.values())} B')
    for (owner, typ), v in shown:
        print(f'ROW|{v[0]}|{v[1]}|{typ}|{owner}')
full('FULL owners at the live peak', stacks, 16384)
if pinsum:
    print('\n## ' + pinsum)
    for k, n, b in runs:
        print(f'FREERUN|{1 << k}..{(2 << k) - 1}|runs={n}|bytes={b}')
    full('FULL blocks standing in mostly free pages', pins, 4096)

# HS_HOLD: who keeps the converted trees. A COPY block is one a static-to-dyn converter (sc_td_*) allocated. From each, climb the holders while they
# are copies too: the last copy is the ROOT of a tree; what holds the root and is no copy is the holder.
if os.path.exists(dumpf + '.hold'):
    st, bl, gl, words, offs = {}, [], {}, {}, {}
    for l in open(dumpf + '.hold'):
        f = l.split()
        if f[0] == 'T': st[int(f[1])] = [int(x, 16) for x in f[2:]]
        elif f[0] == 'G': gl.setdefault(int(f[1]), []).append(int(f[2], 16))
        elif f[0] == 'W': words[int(f[1])] = [int(x, 16) for x in f[2:]]
        elif f[0] == 'O': offs[int(f[1])] = [int(x) for x in f[2:]]
        else: bl.append((int(f[1]), int(f[2]), [int(x) for x in f[3:]]))
    cache = {}
    def info(s):
        if s not in cache:
            ns = [name(a) for a in st[s]]
            prog = [n for n in ns if not is_runtime(n)]
            rt = []
            for n in ns:
                if not is_runtime(n): break
                if not n.startswith(('lib:', '?')): rt.append(n)
            conv = [n for n in prog if not n.startswith('sc_td_')]
            cache[s] = (bool(prog) and prog[0].startswith('sc_td_'), ' < '.join(conv[:5]) or '-', (rt[-1] if rt else 'direct') + ' @ ' + (' < '.join(prog[:4]) or '-'))
        return cache[s]
    agg, trees, total = {}, {}, 0
    for i, (s, phys, hs) in enumerate(bl):
        if not info(s)[0]: continue
        total += phys
        cur, seen = i, {i}
        while True:
            up = next((h for h in bl[cur][2] if info(bl[h][0])[0] and h not in seen), None)
            if up is None: break
            cur = up; seen.add(up)
        outer = [h for h in bl[cur][2] if not info(bl[h][0])[0]]
        holder = ' ; '.join(sorted({info(bl[h][0])[2] for h in outer})) or 'no holder in the malloc heap (global, stack, register or a cycle of copies)'
        key = (info(bl[cur][0])[1], holder)
        r = agg.setdefault(key, [0, 0]); r[0] += phys; r[1] += 1
        trees.setdefault(key, set()).add(cur)
    print(f'\n## HOLD converted trees: {total} B in {sum(v[1] for v in agg.values())} blocks')
    for k, v in sorted(agg.items(), key=lambda kv: -kv[1][0])[:40]:
        print(f'HOLD|{v[0]}|blocks={v[1]}|roots={len(trees[k])}|converted at {k[0]}|held by {k[1]}')
    # HOLD2: reachability, not a climb. Every copy reachable through copies from one held outside them, by the holder that reaches it first
    # (a heap block that is no copy before a global); the rest is held by a stack or a register, or is a garbage cycle.
    dsyms = []
    for l in subprocess.run(['nm', '-n', '--defined-only', binp], capture_output=True, text=True).stdout.split('\n'):
        f = l.split()
        if len(f) == 3 and f[1] in 'dDbBvV': dsyms.append((int(f[0], 16), f[2]))
    daddr = [a for a, _ in dsyms]
    def gname(a):
        i = bisect.bisect_right(daddr, a - base) - 1
        return dsyms[i][1] if i >= 0 else '?'
    copy = [info(s)[0] for s, _, _ in bl]
    kids = {}
    for i, (_, _, hs) in enumerate(bl):
        if copy[i]:
            for h in hs:
                if copy[h]: kids.setdefault(h, []).append(i)
    label = {}
    def flood(seeds):
        todo = [i for i, _ in seeds]
        for i, why in seeds: label.setdefault(i, why)
        while todo:
            i = todo.pop()
            for j in kids.get(i, []):
                if j not in label: label[j] = label[i]; todo.append(j)
    # the collector's buffers and the JSON writer's buffer keep stale pointers in their slack: they hold nothing
    stale = ('scr_cyc_release_slow @', 'scr_cyc_mg_visit_fn @', 'scr_jb_putc @', 'scr_jb_', 'scr_cyc_collect', 'scr_collect_cycles')
    real = lambda h: not info(bl[h][0])[2].startswith(stale)
    flood([(i, 'heap ' + info(bl[h][0])[2]) for i, (_, _, hs) in enumerate(bl) if copy[i] for h in hs if not copy[h] and real(h)])
    flood([(i, 'global ' + gname(a[0])) for i, a in gl.items() if copy[i]])
    agg2 = {}
    for i, (s, phys, _) in enumerate(bl):
        if not copy[i]: continue
        r = agg2.setdefault((info(s)[1], label.get(i, 'nothing in the heap or the globals (stack, register or a garbage cycle)')), [0, 0]); r[0] += phys; r[1] += 1
    by = {}
    for k, v in agg2.items():
        by[k[1].split(' ')[0]] = by.get(k[1].split(' ')[0], 0) + v[0]
    print(f'\n## HOLD2 by kind of holder: {by}; G words pointing at a block: {sum(len(a) for a in gl.values())}')
    for k, v in sorted(agg2.items(), key=lambda kv: -kv[1][0])[:40]:
        print(f'HOLD2|{v[0]}|blocks={v[1]}|converted at {k[0]}|held by {k[1]}')
    # CHAIN: for the largest groups held from the heap, one root and its referrers upward, each with its size, its first words and where in the
    # referrer the pointer sits. A conservative scan: a pointer in slack or in a dead field is possible, so read the offset.
    def show(i):
        s_, phys, hs = bl[i]
        w = words.get(i)
        return f'#{i} {phys}B {info(s_)[2][:260]} refs_found={len(hs)} globals={[gname(a) for a in gl.get(i, [])][:3]} words={[hex(x) for x in w[1:]] if w else None}'
    seeds = {}
    for i, (s_, phys, hs) in enumerate(bl):
        if not copy[i]: continue
        for h in hs:
            if not copy[h] and real(h):
                seeds.setdefault((info(s_)[1], 'heap ' + info(bl[h][0])[2]), []).append((i, h))
    # PATH: the shortest chain of referrers from a global to a converted tree, not through the runtime's own registries (they point at every block).
    weak = ('scr_cyc_', 'scr_white', 'recsrc_tab', 'scr_gray', 'scr_roots', 'scr_dead', 'scr_wl', 'scr_cx_tab', 'scr_bxc', 'scr_ctor_tab')
    fwd = {}
    for i, (_, _, hs) in enumerate(bl):
        if not real(i): continue
        for h in hs: fwd.setdefault(h, []).append(i)
    parent, q = {}, []
    for i, a in gl.items():
        nm = [gname(x) for x in a]
        strong = [n for n in nm if not n.startswith(weak)]
        if strong and real(i): parent[i] = (None, strong[0]); q.append(i)
    for x in q:
        for y in fwd.get(x, []):
            if y not in parent: parent[y] = (x, None); q.append(y)
    def path(i):
        out = []
        while i is not None:
            up, g = parent[i]
            off = ''
            if up is not None and i in offs and up in bl[i][2] and len(offs[i]) == len(bl[i][2]): off = f'+{offs[i][bl[i][2].index(up)]}'
            out.append(f'{off} #{i} {bl[i][1]}B {info(bl[i][0])[2][:170]}')
            if up is None: out.append(f'global {g}')
            i = up
        out.reverse()
        return out if len(out) <= 14 else out[:7] + [f'... {len(out) - 14} more ...'] + out[-7:]
    if os.environ.get('HS_AT'):
        want = os.environ['HS_AT']
        hit = [i for i, (s_, _, _) in enumerate(bl) if want in info(s_)[2].split(' @ ', 1)[1].split(' < ')[0]]
        reach = [i for i in hit if i in parent]
        print(f'\nAT {want}: {len(hit)} blocks, {len(reach)} reachable from a global')
        seen_sig = {}
        for i in reach[:200]:
            sig, x = [], i
            while x is not None and len(sig) < 400:
                sig.append(info(bl[x][0])[2][:60]); up, g = parent[x]
                if up is None: sig.append('global ' + g)
                x = up
            # runs of the same allocator collapse: a queue of N commands is one shape
            rev = sig[::-1]
            short = [a for n, a in enumerate(rev) if n == 0 or a != rev[n - 1]]
            seen_sig.setdefault(tuple(short), []).append((i, len(sig)))
        for sig, l in sorted(seen_sig.items(), key=lambda kv: -len(kv[1]))[:3]:
            print(f'AT-SHAPE x{len(l)} depth {l[0][1]}')
            x = l[0][0]; out = []
            while x is not None:
                up, g = parent[x]
                off = ''
                if up is not None and x in offs and up in bl[x][2] and len(offs[x]) == len(bl[x][2]): off = f'+{offs[x][bl[x][2].index(up)]}'
                out.append(f'{off} #{x} {bl[x][1]}B {info(bl[x][0])[2][:230]}')
                if up is None: out.append(f'global {g}')
                x = up
            for line in out[::-1][:60]: print('ATP|  ' + line)
        first = {}
        for i in hit:
            key = ' ; '.join(sorted({info(bl[h][0])[2][:200] for h in bl[i][2] if real(h)})) or 'no referrer in the heap: ' + str([gname(a) for a in gl.get(i, [])][:3])
            first[key] = first.get(key, 0) + 1
        for key, n in sorted(first.items(), key=lambda kv: -kv[1])[:10]: print(f'AT-REF|{n}|{key[:600]}')
        # upward from blocks no global reaches: every referrer, to the blocks nothing refers to. rc (first word) against referrers found.
        def rc(x): w = words.get(x); return ','.join(hex(v) for v in w[1:4]) if w else None
        def ups(x): return [u for u in bl[x][2] if real(u) and u != x]
        lost = [i for i in hit if i not in parent]
        for start in (lost[0], lost[len(lost) // 2], lost[-1]) if lost else ():
            back, q2 = {start: None}, [start]
            for x in q2:
                for u in ups(x):
                    if u not in back and len(back) < 200000: back[u] = x; q2.append(u)
            sinks = [x for x in q2 if not ups(x)]
            print(f'\nUP from #{start} rc={rc(start)} refs={len(ups(start))}: {len(q2)} ancestors, {len(sinks)} with no referrer')
            def chain_to(x):
                out = []
                while x is not None:
                    out.append(x); x = back[x]
                return out
            def line(x):
                c = back[x]
                off = f'+{offs[c][bl[c][2].index(x)]}' if c is not None and c in offs and len(offs[c]) == len(bl[c][2]) else ''
                return f'#{x} {bl[x][1]}B rc={rc(x)} refs={len(ups(x))} child_at={off} globals={[gname(a) for a in gl.get(x, [])][:3]} {info(bl[x][0])[2][:200]}'
            print('UPNEAR| the first levels:')
            for x in q2[:14]: print('UPN|  ' + line(x))
            for k in sorted(sinks, key=lambda x: -bl[x][1])[:5]:
                ch = chain_to(k)
                print(f'UPSINK chain of {len(ch)}:')
                for x in (ch if len(ch) <= 16 else ch[:8] + ch[-8:]): print('UPS|  ' + line(x))
    for k, v in sorted(agg2.items(), key=lambda kv: -kv[1][0])[:8]:
        if k not in seeds: continue
        got = [c for c, _ in seeds[k] if c in parent]
        print(f'\nPATHS for {v[0]} B: converted at {k[0][:200]}; {len(got)} of {len(seeds[k])} direct references reachable from a global')
        shown = {}
        for c in got:
            p_ = path(c)
            shown.setdefault(' -> '.join(x.split(' ', 2)[-1] if x.startswith('+') else x.split(' ', 1)[-1] for x in p_[:-1]), []).append(p_)
        for _, ps in sorted(shown.items(), key=lambda kv: -len(kv[1]))[:3]:
            print(f'PATH x{len(ps)}')
            for x in ps[0]: print('PATH|  ' + x)
    for k, v in sorted(agg2.items(), key=lambda kv: -kv[1][0])[:6]:
        if k not in seeds: continue
        print(f'\nCHAIN for {v[0]} B: converted at {k[0][:200]}; {len(seeds[k])} direct references from such holders')
        # every ancestor of the seeds, through any block: the SINKS (no referrer found: a stack, a register, a global or a lost count) and the
        # ancestors a global points at. Recycling must be off (pool and node parking), or a block's allocation stack is not its content.
        seen, todo = set(), [h for _, h in seeds[k]]
        while todo:
            x = todo.pop()
            if x in seen or not real(x): continue
            seen.add(x); todo.extend(bl[x][2])
        sinks = [x for x in seen if not [u for u in bl[x][2] if real(u)]]
        glob = [x for x in seen if gl.get(x)]
        kinds = {}
        for x in seen:
            kk = info(bl[x][0])[2].split(' < ')[0]; kinds[kk] = kinds.get(kk, 0) + 1
        print(f'ANCESTORS {len(seen)} blocks, {len(sinks)} sinks, {len(glob)} pointed at by a global')
        for kk, n in sorted(kinds.items(), key=lambda kv: -kv[1])[:16]: print(f'ANC|{n}|{kk[:200]}')
        for x in sorted(sinks, key=lambda x: -bl[x][1])[:8]: print('SINK|' + show(x))
        for x in sorted(glob, key=lambda x: -bl[x][1])[:8]: print('GLOB|' + show(x))

# HS_WHO=<substring>: who keeps the promises allocated under a program frame of that name. From each, the first holder, then its holder, five levels.
if os.environ.get('HS_WHO') and os.path.exists(dumpf + '.hold'):
    st, bl, gl, words, offs = {}, [], {}, {}, {}
    for l in open(dumpf + '.hold'):
        f = l.split()
        if f[0] == 'T': st[int(f[1])] = [int(x, 16) for x in f[2:]]
        elif f[0] == 'G': gl.setdefault(int(f[1]), []).append(int(f[2], 16))
        elif f[0] == 'W': words[int(f[1])] = [int(x, 16) for x in f[2:]]
        elif f[0] == 'O': offs[int(f[1])] = [int(x) for x in f[2:]]
        else: bl.append((int(f[1]), int(f[2]), [int(x) for x in f[3:]]))
    memo = {}
    def who(s):
        if s not in memo:
            ns = [name(a) for a in st[s]]
            prog = [n for n in ns if not is_runtime(n)]
            rt = []
            for n in ns:
                if not is_runtime(n): break
                if not n.startswith(('lib:', '?')): rt.append(n)
            memo[s] = ((rt[0] if rt else 'direct'), (rt[-1] if rt else 'direct'), ' < '.join(prog[:3]) or '-')
        return memo[s]
    for kind in ('scr_promise_new', 'scr_closure_new', 'scr_coro_alloc'):
        agg = {}
        for i, (s, phys, hs) in enumerate(bl):
            r = [name(a) for a in st[s]]
            if kind not in r or not any(os.environ['HS_WHO'] in n for n in r): continue
            path, cur, seen = [], i, {i}
            for _ in range(5):
                up = next((h for h in bl[cur][2] if h not in seen), None)
                if up is None:
                    path.append('(nothing in the heap)' if not bl[cur][2] else '(cycle back)'); break
                path.append(who(bl[up][0])[1] + ' @ ' + who(bl[up][0])[2]); cur = up; seen.add(up)
            key = (who(s)[2], ' <= '.join(path))
            v = agg.setdefault(key, [0, 0]); v[0] += phys; v[1] += 1
        print(f'\n## WHO {kind} under {os.environ["HS_WHO"]}: {sum(v[0] for v in agg.values())} B in {sum(v[1] for v in agg.values())} blocks')
        for k, v in sorted(agg.items(), key=lambda kv: -kv[1][0])[:8]:
            print(f'WHO|{v[0]}|blocks={v[1]}|made at {k[0]}|held by {k[1]}')
