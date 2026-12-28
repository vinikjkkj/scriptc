# irsum.py CALLGRIND_FILE ARM: self Ir per call of the field functions (a clone counts with its original).
import collections, re, sys
ir, calls = collections.Counter(), collections.Counter()
fn = callee = None
skip = False
for line in open(sys.argv[1], errors='replace'):
    if line.startswith('fn='):
        fn = line[3:].rstrip('\n')
    elif line.startswith('cfn='):
        callee = line[4:].rstrip('\n')
    elif line.startswith('calls='):
        calls[callee] += int(line[6:].split()[0])
        skip = True
    elif line[:1].isdigit():
        if skip:
            skip = False
            continue
        p = line.split()
        if len(p) > 1:
            ir[fn] += int(p[1])
for name in ('feMul', 'feSqr', 'feAdd', 'feSub', 'feNeg'):
    keys = [k for k in ir if re.match(r'sc_f__x25_(m\d+_)?%s(_v)?(\.|$|\')' % name, k)]
    orig = [k for k in calls if re.match(r'sc_f__x25_(m\d+_)?%s($|\.|\')' % name, k)]
    n = sum(calls[k] for k in orig)
    print('IR', sys.argv[2], name, 'calls', n, 'self_per_call', round(sum(ir[k] for k in keys) / n, 1) if n else 'n/a')
