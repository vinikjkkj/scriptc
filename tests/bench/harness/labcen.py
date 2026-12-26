#!/usr/bin/env python3
# lab/dynmysql: labcen.py <binary> <raw report of scr_labcen.h>. Symbolizes the stacks and prints dyn allocations, lifetimes and
# retain/release calls by source site and by the runtime/helper function that made the call.
import collections, glob, re, shutil, subprocess, sys

binary, raw = sys.argv[1], sys.argv[2]
KINDS = 'null bool num str arr obj func handle jsval bytes promise big objinst map set date regexp symbol arrbuf proxy'.split()
base, alloc, rc, meta = 0, [], [], []
for line in open(raw):
    p = line.split()
    if p[0] == 'B':
        base = int(p[1], 16)
    elif p[0] in 'LTK':
        meta.append(line.strip())
    elif p[0] == 'A':
        same = [int(x) for x in p[4:16]]
        alloc.append((int(p[1]), int(p[2]), int(p[3]), same, [int(x[1:], 16) for x in p[16:]]))
    elif p[0] == 'R':
        rc.append((int(p[1]), int(p[2]), [int(x[1:], 16) for x in p[3:]]))
addrs = sorted({a for r in alloc for a in r[4]} | {a for r in rc for a in r[2]})
tool = shutil.which('llvm-symbolizer') or (sorted(glob.glob('/usr/lib/llvm-*/bin/llvm-symbolizer')) or [None])[-1]
assert tool, 'no llvm-symbolizer'
feed = ''.join('0x%x\n' % (a - base - 1) for a in addrs)
out = subprocess.run([tool, '--obj=' + binary, '--functions=linkage', '--inlines', '--output-style=LLVM'], input=feed, capture_output=True, text=True, check=True).stdout
sym = {}
for a, block in zip(addrs, [b for b in out.split('\n\n') if b.strip()]):
    ls = block.strip().split('\n')
    chain = []
    for fn, loc in zip(ls[::2], ls[1::2]):
        m = re.match(r'^(.*):(\d+):(\d+)$', loc)
        chain.append((fn, m.group(1), int(m.group(2))) if m else (fn, '??', 0))
    sym[a] = chain
src = {}

def where(path, line):
    off = line // 1000
    if path not in src:
        try:
            src[path] = open(path, encoding='utf-8', errors='replace').read()
        except OSError:
            src[path] = None
    t = src[path]
    short = re.sub(r'^.*?/(node_modules|packages|tree/src|tree)/', r'\1/', path)
    if t is None or off > len(t):
        return '%s@%d' % (short, off)
    n = t.count('\n', 0, off) + 1
    col = off - (t.rfind('\n', 0, off) + 1)
    lo = max(0, off - 0)
    return '%s:%d:%d  `%s`' % (short, n, col + 1, t[lo:lo + 48].split('\n')[0])

JS = re.compile(r'\.(m|c)?(t|j)sx?$')
SKIP = re.compile(r'^(scr_labcen|scr_dyn_alloc|scr_dyn_retain$|scr_dyn_retain_v|scr_dyn_release$|scr_dyn_release_v)')

def classify(ras):
    """(site string, maker chain, physical frame of the site)"""
    maker = []
    for p, a in enumerate(ras):
        for fn, path, line in sym.get(a, []):
            if fn == 'scr_labcen_planted_site':
                return 'PLANTED', ' < '.join(maker[:3]) or '(direct)', p
            if JS.search(path):
                return '%s  [%s]' % (where(path, line), fn[:60]), ' < '.join(maker[:3]) or '(direct)', p
            if not SKIP.match(fn):
                maker.append(re.sub(r'\.(llvm|cold|part|constprop|isra)\b.*$', '', fn)[:48])
    return '(no TS/JS frame in %d) %s' % (len(ras), ' < '.join(maker[-3:])), ' < '.join(maker[:3]) or '(direct)', 0

def top(title, counter, n, total, extra=lambda k: ''):
    print('===== %s (total %d) =====' % (title, total))
    for k, v in counter.most_common(n):
        print('%10d %5.1f%% %s| %s' % (v, 100.0 * v / max(1, total), extra(k), k))

print('\n'.join(meta))
print('unresolved addresses: %d of %d' % (sum(1 for a in addrs if not sym.get(a) or sym[a][0][0] == '??'), len(addrs)))
site_n, site_kind, site_dead, site_same, site_maker = collections.Counter(), collections.defaultdict(collections.Counter), collections.Counter(), collections.Counter(), collections.defaultdict(collections.Counter)
mk_n, mk_dead, mk_same, mk_kind = collections.Counter(), collections.Counter(), collections.Counter(), collections.defaultdict(collections.Counter)
tot = collections.Counter()
for kind, n, dead, same, ras in alloc:
    site, maker, p = classify(ras)
    k = KINDS[kind] if kind < len(KINDS) else str(kind)
    s = same[p] if p < len(same) else 0
    site_n[site] += n; site_kind[site][k] += n; site_dead[site] += dead; site_same[site] += s; site_maker[site][maker] += n
    mk_n[maker] += n; mk_dead[maker] += dead; mk_same[maker] += s; mk_kind[maker][k] += n
    tot[k] += n
total = sum(tot.values())
print('===== allocations by kind =====')
for k, v in tot.most_common():
    print('%10d %5.1f%% %s' % (v, 100.0 * v / total, k))
kinds = lambda c: ','.join('%s=%d' % x for x in c.most_common(3))
for title, counter, n, dead, same, kind, mk in (('allocations by TS/JS site: count share [died while the frame is active / ever died] kinds maker', site_n, 40, site_dead, site_same, site_kind, site_maker),
                                             ('allocations by maker (runtime/helper chain)', mk_n, 30, mk_dead, mk_same, mk_kind, None)):
    print('===== %s (total %d) =====' % (title, total))
    for key, v in counter.most_common(n):
        m = ' {%s}' % mk[key].most_common(1)[0][0] if mk else ''
        print('%10d %5.1f%% [%3.0f%% / %3.0f%%] %s%s | %s' % (v, 100.0 * v / total, 100.0 * same[key] / v, 100.0 * dead[key] / v, kinds(kind[key]), m, key))
if 'PLANTED' in site_n:
    print('CONTROL planted allocations=%d (want 1500) same_frame=%d (want 1000) died=%d (want 1000)' % (site_n['PLANTED'], site_same['PLANTED'], site_dead['PLANTED']))
else:
    print('CONTROL planted site MISSING')
for op, name in ((0, 'retain'), (1, 'release')):
    by_site, by_mk = collections.Counter(), collections.Counter()
    for o, n, ras in rc:
        if o != op:
            continue
        site, maker, _ = classify(ras)
        by_site['%s {%s}' % (site, maker)] += n
        by_mk[maker] += n
    t = sum(by_site.values())
    print('CONTROL planted %ss=%d (want %d)' % (name, sum(v for k, v in by_site.items() if k.startswith('PLANTED')), 2000 if op == 0 else 3000))
    top('%s of counted nodes by site {maker}' % name, by_site, 40, t)
    top('%s of counted nodes by maker' % name, by_mk, 30, t)
