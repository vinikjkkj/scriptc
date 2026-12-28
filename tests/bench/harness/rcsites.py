# lab/cpucore: rcsites.py LO_OUT HI_OUT MESSAGES SRCDIR. Release/retain calls per message by CALL SITE (caller function, source line) from two
# callgrind runs that differ only in the message count (--compress-strings=no --compress-pos=no), with the C text of each site.
import collections, os, re, sys
RC = re.compile(r'(release|retain|unref)', re.I)
INNER = re.compile(r'(release|retain|teardown|dclm|rgcfree|rtrace|_free|scr_cyc_)', re.I)
def read(path):
    calls, inc = collections.Counter(), collections.Counter()
    fn = fl = cur = cfn = None
    count = None
    for line in open(path, errors='replace'):
        if count is not None:
            p = line.split()
            key = (fn, cur, int(p[0]), cfn)
            calls[key] += count
            inc[key] += int(p[1]) if len(p) > 1 else 0
            count = None
        elif line.startswith('fl='): fl = cur = line[3:].strip()
        elif line.startswith(('fi=', 'fe=')): cur = line[3:].strip()
        elif line.startswith('fn='): fn = line[3:].strip(); cur = fl
        elif line.startswith('cfn='): cfn = line[4:].strip()
        elif line.startswith('calls='): count = int(line[6:].split()[0])
    return calls, inc
lo_calls, lo_inc = read(sys.argv[1])
hi_calls, hi_inc = read(sys.argv[2])
msgs, srcdir = int(sys.argv[3]), sys.argv[4]
src = {}
def text(f, ln):
    if f not in src:
        p = f if os.path.isfile(f) else os.path.join(srcdir, os.path.basename(f or ''))
        src[f] = open(p, errors='replace').read().split('\n') if os.path.isfile(p) else []
    s = src[f]
    return ' | '.join(x.strip()[:150] for x in s[max(0, ln - 3):ln]) if ln and ln <= len(s) else ''
rows = []
total_c = total_i = 0
for k in hi_calls:
    fn, f, ln, cfn = k
    if not cfn or not RC.search(cfn) or (fn and INNER.search(fn)):
        continue
    c = (hi_calls[k] - lo_calls[k]) / msgs
    i = (hi_inc[k] - lo_inc[k]) / msgs
    if c <= 0: continue
    total_c += c; total_i += i
    rows.append((c, i, fn, f, ln, cfn))
print('RC total: %.0f release/retain calls and %.0f inclusive Ir per message outside the RC machinery (%d sites)' % (total_c, total_i, len(rows)))
for title, key in (('by calls', 0), ('by inclusive Ir', 1)):
    print('== top 30 ' + title)
    for c, i, fn, f, ln, cfn in sorted(rows, key=lambda r: -r[key])[:30]:
        print('RCSITE calls/msg %.0f Ir/msg %.0f %s:%s %s -> %s' % (c, i, os.path.basename(f or '?'), ln, fn, cfn))
        print('RCSITE     ' + text(f, ln))
byfn = collections.Counter(); byfi = collections.Counter()
for c, i, fn, f, ln, cfn in rows:
    byfn[fn] += c; byfi[fn] += i
print('== top 30 caller functions by inclusive Ir')
for fn, i in byfi.most_common(30):
    print('RCFN Ir/msg %.0f calls/msg %.0f %s' % (i, byfn[fn], fn))
