#!/usr/bin/env python3
"""litorder.py <order.txt> <binary> (LAB, ram10): does the binary hold the literals the ranked functions and the data tables use first, in address order?"""
import sys, re, subprocess, bisect
order, binary = sys.argv[1], sys.argv[2]
ranked = {l.strip().split()[0] for l in open(order) if l.strip() and not l.startswith('#')}
lits = []
for l in subprocess.run(['nm', '-n', '-S', '--defined-only', binary], capture_output=True, text=True).stdout.split('\n'):
    p = l.split()
    if len(p) == 4 and re.match(r'sc_lit_\d+$', p[3]): lits.append((int(p[0], 16), int(p[1], 16), p[2], p[3]))
starts = [a for a, _, _, _ in lits]
def at(addr):
    i = bisect.bisect_right(starts, addr) - 1
    return i if i >= 0 and addr < lits[i][0] + lits[i][1] else None
code, tables = set(), set()
cur = None; seen = set()
p = subprocess.Popen(['objdump', '-d', '--no-show-raw-insn', binary], stdout=subprocess.PIPE, text=True)
for l in p.stdout:
    if l.endswith('>:\n'):
        name = l[l.index('<') + 1:-3]
        cur = name if name in ranked else None
        if cur: seen.add(cur)
        continue
    if cur is None or '#' not in l and '$0x' not in l: continue
    m = re.search(r'#\s+([0-9a-f]+) <', l)
    if m:
        i = at(int(m[1], 16))
        if i is not None: code.add(i)
for l in subprocess.run(['readelf', '-rW', binary], capture_output=True, text=True).stdout.split('\n'):
    q = l.split()
    if len(q) >= 4 and q[2].endswith('_RELATIVE'):
        i = at(int(q[-1], 16))
        if i is not None: tables.add(i)
hot = code | tables
kinds = sorted({t for _, _, t, _ in lits})
print(f'LIT {binary.split("/")[-1]} literals={len(lits)} bytes={sum(n for _, n, _, _ in lits)} nm_type={"".join(kinds)} ranked_functions={len(ranked)} found={len(seen)} hot_by_code={len(code)} hot_by_tables={len(tables)} hot={len(hot)} hot_bytes={sum(lits[i][1] for i in hot)}')
if hot:
    k = len(hot)
    inside = sum(1 for i in hot if i < k)
    pages = {a // 4096 for i in hot for a in range(lits[i][0], lits[i][0] + max(1, lits[i][1]), 4096)} | {(lits[i][0] + lits[i][1] - 1) // 4096 for i in hot}
    need = (sum(lits[i][1] for i in hot) + 4095) // 4096
    print(f'LITORDER {binary.split("/")[-1]} hot_among_first_{k}={inside} ({100 * inside / k:.1f}%) pages_of_hot={len(pages)} pages_needed={need} windows64k_of_hot={len({p // 16 for p in pages})} windows64k_all={len({a // 65536 for a, n, _, _ in lits})}')
