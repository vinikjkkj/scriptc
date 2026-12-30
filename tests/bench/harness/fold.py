# fold.py (LAB, agentreq): perf script blocks -> "leaf;..;root count"; "top": samples and the top leaves under an _m97_ (session codec) frame
import sys, collections
c = collections.Counter()
if len(sys.argv) > 1:
    tot = sub = 0
    for l in sys.stdin:
        s, n = l.rsplit(' ', 1); n = int(n); tot += n
        if '_m97_' in s:
            sub += n; c[s.split(';', 1)[0]] += n
    print('samples', tot, 'with a codec frame', sub)
    for k, n in c.most_common(12): print('  %d %.1f%% %s' % (n, 100 * n / max(sub, 1), k))
    sys.exit(0)
st = []
def flush():
    if st: c[';'.join(st)] += 1
    st.clear()
for l in sys.stdin:
    p = l.split()
    if not p or (len(p) == 1 and p[0].isdigit()): flush(); continue
    if len(p) >= 2: st.append(' '.join(p[1:]))
flush()
for k, n in c.items(): print(k, n)
