#!/usr/bin/env python3
# LAB: cmpplain.py A B [needle...]: what differs between two ELF binaries, section by section, and in the order of the function symbols.
import hashlib, subprocess, sys
def sections(p):
    out = subprocess.run(['readelf', '-SW', p], capture_output=True, text=True, check=True).stdout
    data = open(p, 'rb').read(); res = {}
    for l in out.splitlines():
        l = l.strip()
        if not l.startswith('['): continue
        f = l.split(']', 1)[1].split()
        if len(f) < 5 or not f[0].startswith('.'): continue
        off, size = int(f[3], 16), int(f[4], 16)
        res[f[0]] = (size, '-' if f[1] == 'NOBITS' else hashlib.sha256(data[off:off + size]).hexdigest()[:12])
    return res
def symbols(p):
    out = subprocess.run(['nm', '-n', p], capture_output=True, text=True).stdout
    return [f[2] for f in (l.split() for l in out.splitlines()) if len(f) == 3 and f[1] in 'tTwW']
a, b, needles = sys.argv[1], sys.argv[2], sys.argv[3:]
for p in (a, b):
    d = open(p, 'rb').read()
    print(f'CMPFILE {p} bytes={len(d)} sha={hashlib.sha256(d).hexdigest()[:12]} ' + ' '.join(f'{n}={d.count(n.encode())}' for n in needles))
sa, sb = sections(a), sections(b)
for n in list(sa) + [n for n in sb if n not in sa]:
    x, y = sa.get(n, (0, 'absent')), sb.get(n, (0, 'absent'))
    print(f'CMPSEC {n:22} {"same" if x == y else "DIFF"} size={x[0]}/{y[0]} sha={x[1]}/{y[1]}')
na, nb = symbols(a), symbols(b)
print(f'CMPSYM functions={len(na)}/{len(nb)} same-order={na == nb} only-a={len(set(na) - set(nb))} only-b={len(set(nb) - set(na))}')
for p in (a, b):
    s = subprocess.run(['strings', '-n', '8', p], capture_output=True, text=True, errors='replace').stdout.splitlines()
    hits = sorted({l for l in s if any(n in l for n in needles)})
    print(f'CMPSTR {p} distinct-strings-with-a-checkout-path={len(hits)}'); [print('   ', h[:220]) for h in hits[:8]]
