"""probe.py <perf-script.txt> <app pid> <cases.json> (LAB): loop turns of the main thread (epoll return -> next epoll call) and epoll waits, with what was
sampled inside every turn longer than 5 ms; then, for every create whose load SELECT took over 10 ms, the turns and waits inside that window."""
import sys, re, json, collections
txt, pid, cases = sys.argv[1], int(sys.argv[2]), json.load(open(sys.argv[3]))
shift = float(sys.argv[4])  # wall clock minus CLOCK_MONOTONIC, the clock perf records with (tracepoints refuse CLOCK_REALTIME)
head = re.compile(r'^\s*(.+?)\s+(\d+)\s+(\d+\.\d+):\s+(?:\d+\s+)?([\w:-]+):\s*(.*)$')
events = []  # (t, kind, data)
cur = None
for line in open(txt, errors='replace'):
    m = head.match(line)
    if m:
        cur = None
        tid, t, ev, rest = int(m.group(2)), float(m.group(3)) + shift, m.group(4), m.group(5)
        if tid != pid: continue
        if 'sys_enter_epoll' in ev:
            tm = re.search(r'timeout(?:_msecs)?: (0x[0-9a-f]+|-?\d+)', rest)
            events.append((t, 'enter', int(tm.group(1), 0) & 0xffffffff if tm else None))
        elif 'sys_exit_epoll' in ev: events.append((t, 'exit', None))
        elif 'cpu-clock' in ev:
            cur = []; events.append((t, 'sample', cur))
    elif cur is not None and line.strip():
        p = line.split(None, 1)
        if len(p) == 2: cur.append(re.sub(r'\+0x[0-9a-f]+$', '', p[1].rsplit(' (', 1)[0]).strip())
events.sort(key=lambda e: e[0])
turns, waits, start, ent, samples = [], [], None, None, []
for t, k, d in events:
    if k == 'exit':
        if ent: waits.append((ent[0], t, ent[1]))
        start, samples, ent = t, [], None
    elif k == 'enter':
        if start is not None: turns.append((start, t, samples))
        start, ent = None, (t, d)
    elif start is not None: samples.append(d)
def what(s):
    leaf = collections.Counter(x[0] for x in s if x); incl = collections.Counter(f for x in s for f in set(x))
    emitted = [(f, n) for f, n in incl.most_common() if f.startswith(('sc_', 'scr_cyc', 'scr_collect', 'malloc_trim', 'LazyCompile', 'JS:'))]
    return 'samples %d (on cpu %.1f ms) | leaf %s | on stack %s' % (len(s), len(s) * 1000 / 999, ', '.join('%s %d' % (k[:60], v) for k, v in leaf.most_common(6)), ', '.join('%s %d' % (k[:70], v) for k, v in emitted[:10]))
long = [x for x in turns if x[1] - x[0] > 0.005]
span = events[-1][0] - events[0][0] if events else 0
print('PROBE events: %d epoll enters, %d samples' % (sum(1 for e in events if e[1] == 'enter'), sum(1 for e in events if e[1] == 'sample')))
print('PROBE turns %d over %.1f s; longer than 5 ms: %d, than 10 ms: %d; longest %.1f ms' % (len(turns), span, len(long), sum(1 for x in turns if x[1] - x[0] > 0.01), max((x[1] - x[0] for x in turns), default=0) * 1000))
tot = collections.Counter(); 
for a, b, s in long:
    for x in s:
        if x: tot[x[0]] += 1
print('PROBE leaf samples over all long turns:', ', '.join('%s %d' % (k[:60], v) for k, v in tot.most_common(15)))
for a, b, s in sorted(long, key=lambda x: x[0] - x[1])[:8]:
    print('PROBE TURN %.1f ms at +%.3f s: %s' % ((b - a) * 1000, a - events[0][0], what(s)))
slow = [c for c in cases if c.get('loadAt') and c['loadAt'] - c['createSent'] > 0.010]
print('PROBE creates with load SELECT later than 10 ms: %d of %d' % (len(slow), sum(1 for c in cases if c.get('loadAt'))))
for c in sorted(slow, key=lambda c: c['createSent'] - c['loadAt'])[:12]:
    a, b = c['createSent'], c['loadAt']
    print('PROBE CASE %s create->load %.1f ms' % (c['id'], (b - a) * 1000))
    for x, y, s in turns:
        if y > a and x < b and y - x > 0.002: print('   turn %.1f ms at +%.1f: %s' % ((y - x) * 1000, (x - a) * 1000, what(s)))
    for x, y, to in waits:
        if y > a and x < b and y - x > 0.004: print('   wait %.1f ms at +%.1f (epoll timeout %s)' % ((y - x) * 1000, (x - a) * 1000, to if to is None or to < 1 << 31 else -1))
