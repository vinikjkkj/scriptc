# cycsim-names.py <binary> <census output>: the output with every code address named by the nearest symbol below it.
import bisect, re, subprocess, sys
syms = []
for line in subprocess.check_output(['nm', '-n', sys.argv[1]], text=True).splitlines():
    p = line.split()
    if len(p) == 3 and p[1] in 'tTwW':
        syms.append((int(p[0], 16), p[2]))
addrs = [a for a, _ in syms]
base = {n: a for a, n in syms}['scr_collect_cycles']
text = open(sys.argv[2], errors='replace').read()
delta = 0
m = re.search(r'CYCSIM anchor=([0-9a-f]+)', text)
if m:
    delta = int(m.group(1), 16) - base
def name(m):
    a = int(m.group(1), 16) - delta
    i = bisect.bisect_right(addrs, a) - 1
    return '@' + (syms[i][1] if i >= 0 else m.group(1))
for line in text.splitlines():
    if line.startswith('CYCSIM') or line.startswith('CONTROL'):
        print(re.sub(r'@([0-9a-f]+)', name, line))
