# conv-sym.py <conv.txt> <binary> (LAB, ram10): replaces each row's return address by the function holding it
import bisect, subprocess, sys
syms = []
for l in subprocess.run(['nm', '-n', '--defined-only', sys.argv[2]], capture_output=True, text=True, check=True).stdout.split('\n'):
    p = l.split()
    if len(p) == 3 and p[1] in 'tT': syms.append((int(p[0], 16), p[2]))
addrs = [a for a, _ in syms]
dump = next(a for a, n in syms if n.split('.')[0] == 'sc_lab_dump')
out, delta = [], 0
for l in open(sys.argv[1], errors='replace'):
    p = l.rstrip('\n').split(' ')
    if p[0] == 'SNAP': delta = int(p[3], 16) - dump
    elif p[0] == 'R':
        i = bisect.bisect_right(addrs, int(p[2], 16) - delta) - 1
        p[2] = syms[i][1] if i >= 0 else '?'
    out.append(' '.join(p))
open(sys.argv[1] + '.sym', 'w').write('\n'.join(out) + '\n')
print('snapshots', sum(1 for l in out if l.startswith('SNAP')), 'rows', sum(1 for l in out if l.startswith('R ')))
