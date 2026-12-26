"""cpuwin.py <perf-script.txt> <app pid> <cases.json> <shift> (LAB): the on-CPU samples taken between each create request and the arrival of its
load SELECT (the fastest 90% of each mode): milliseconds per case, leaves, inclusive functions; the folded stacks go to cpuwin-folded.txt."""
import sys, os, re, json, bisect, collections
txt, pid, cases, shift = sys.argv[1], int(sys.argv[2]), json.load(open(sys.argv[3])), float(sys.argv[4])
HZ = 20000
head = re.compile(r'^\s*(\d+)\s+(\d+\.\d+):\s*$')
samples, cur = [], None
for line in open(txt, errors='replace'):
    m = head.match(line)
    if m:
        cur = []
        samples.append((float(m.group(2)) + shift, int(m.group(1)) == pid, cur))
    elif cur is not None and line.strip():
        p = line.split(None, 1)
        if len(p) == 2:
            sym, _, dso = p[1].rstrip().rpartition(' (')
            sym = re.sub(r'\+0x[0-9a-f]+$', '', sym or p[1].strip())
            cur.append(('[k] ' if 'kernel' in dso else '') + sym)
samples.sort(key=lambda s: s[0])
ts = [s[0] for s in samples]
win, n, span = [], 0, 0.0
by_mode = collections.defaultdict(list)
for c in cases:
    if c.get('loadAt') is not None: by_mode[c.get('mode')].append(c)
for mode, l in by_mode.items():
    l.sort(key=lambda c: c['loadAt'] - c['createSent'])
    for c in l[: max(1, int(len(l) * 0.9))]:
        n += 1
        span += c['loadAt'] - c['createSent']
        win.extend(samples[bisect.bisect_left(ts, c['createSent']):bisect.bisect_right(ts, c['loadAt'])])
main = [s for s in win if s[1]]
ms = lambda k: k * 1000 / HZ / n
print('CPU cases %d, window ms per case %.3f, on-CPU ms per case: main %.3f, other threads %.3f (samples %d)' % (n, span * 1000 / n, ms(len(main)), ms(len(win) - len(main)), len(win)))
leaf = collections.Counter(s[2][0] for s in main if s[2])
incl = collections.Counter(f for s in main for f in set(s[2]))
print('CPU kernel self ms per case %.3f' % ms(sum(v for k, v in leaf.items() if k.startswith('[k] '))))
for k, v in leaf.most_common(60): print('CPUSELF %.4f %s' % (ms(v), k[:150]))
for k, v in incl.most_common(80): print('CPUINCL %.4f %s' % (ms(v), k[:150]))
folded = collections.Counter((s[1], ';'.join(reversed(s[2]))) for s in win)
with open(os.path.join(os.path.dirname(sys.argv[3]), 'cpuwin-folded.txt'), 'w') as f:
    f.write('# cases %d hz %d\n' % (n, HZ))
    for (m, k), v in folded.most_common(): f.write('%s %d %s\n' % ('M' if m else 'o', v, k))
