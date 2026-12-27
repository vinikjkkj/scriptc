# lab/dynmysql: paramir.py KIND callgrind.out N: inclusive Ir of Execute.toPacket and toParameter per execute.
import sys, re, collections
kind, path, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
names = {}
cur = callee = None
self_ = collections.Counter()
inc = collections.Counter()
pending = False
def nm(x):
    m = re.match(r'\((\d+)\)(?: (.*))?$', x)
    if not m:
        return x
    if m.group(2):
        names[m.group(1)] = m.group(2)
    return names.get(m.group(1), x)
for line in open(path, errors='replace'):
    if line.startswith('fn='):
        cur = nm(line[3:].strip())
    elif line.startswith('cfn='):
        callee = nm(line[4:].strip())
    elif line.startswith('calls='):
        pending = True
    elif line[:1].isdigit() or line[:1] in '+-*':
        f = line.split()
        v = int(f[1]) if len(f) > 1 else 0
        if not pending:
            self_[cur] += v
            inc[cur] += v
        else:
            if callee != cur:
                inc[cur] += v
            pending = False
for label, pat in (('toPacket', r'Execute_toPacket_x25_raw'), ('toParameter', r'_toParameter_x25_0$'), ('integerHint', r'_integerHint_x25_0$'), ('writeUtf8', r'writeLengthCodedUtf8String'), ('writeBuffer', r'writeLengthCodedBuffer'), ('writeInt8', r'Packet_writeInt8')):
    hits = [k for k in inc if k and re.search(pat, k)]
    total = max([inc[k] for k in hits], default=0)
    print(f'MICROIR {kind} {label} per_execute={total / n:.0f}')
