# lab/cpucore: fncalls.py LO_OUT HI_OUT MESSAGES. Calls per message of every emitted function, from two callgrind runs (--compress-strings=no).
import collections, sys
def read(path):
    calls = collections.Counter()
    cfn = None
    skip = False
    for line in open(path, errors='replace'):
        if skip:
            skip = False
        elif line.startswith('cfn='):
            cfn = line[4:].strip()
        elif line.startswith('calls='):
            calls[cfn] += int(line[6:].split()[0])
            skip = True
    return calls
lo, hi, n = read(sys.argv[1]), read(sys.argv[2]), int(sys.argv[3])
for f in sorted(hi, key=lambda f: -(hi[f] - lo[f])):
    d = (hi[f] - lo[f]) / n
    if d >= 1 and f.startswith('sc_'):
        print('%.1f %s' % (d, f))
