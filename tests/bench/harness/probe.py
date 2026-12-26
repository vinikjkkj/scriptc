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
        elif 'scr_collect' in ev:
            cur = []; events.append((t, 'gc', ('idle' if '_idle' in ev else 'pass', 'return' in ev, cur)))
        elif 'sched_switch' in ev:
            sm = re.search(r'prev_state[=:]\s*([\w+|]+)', rest)
            cur = []; events.append((t, 'off', (sm.group(1) if sm else rest[-30:], cur)))
        elif 'cpu-clock' in ev:
            cur = []; events.append((t, 'sample', cur))
    elif cur is not None and line.strip():
        p = line.split(None, 1)
        if len(p) == 2: cur.append(re.sub(r'\+0x[0-9a-f]+$', '', p[1].rsplit(' (', 1)[0]).strip())
events.sort(key=lambda e: e[0])
# collector passes (uprobe entry to return) and off-CPU intervals (switch out to the app's next event)
passes, open_p, offs = [], {}, []
allp = sorted(events, key=lambda e: e[0])
for i, (t, k, d) in enumerate(allp):
    if k == 'gc':
        fn, ret, chain = d
        if not ret: open_p[fn] = (t, chain)
        elif fn in open_p:
            t0, ch = open_p.pop(fn); passes.append((t0, t, fn, ch))
    elif k == 'off':
        state, chain = d
        nxt = next((e[0] for e in allp[i + 1:i + 50] if e[1] != 'off'), None)
        if nxt is not None and nxt - t > 0.002: offs.append((t, nxt, state, chain))
events = [e for e in events if e[1] in ('enter', 'exit', 'sample')]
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

# collector passes over the whole run
dur = sorted((b - a) * 1000 for a, b, f, c in passes if f == 'pass')
if dur:
    print('PROBE GC passes %d, total %.0f ms of %.1f s, p50 %.2f p90 %.2f max %.2f ms; over 5 ms: %d' % (len(dur), sum(dur), span, dur[len(dur) // 2], dur[int(.9 * len(dur))], dur[-1], sum(x > 5 for x in dur)))
    idles = [(a, b) for a, b, f, c in passes if f == 'idle']
    inside = sum(1 for a, b, f, c in passes if f == 'pass' and any(x <= a and b <= y for x, y in idles))
    print('PROBE GC passes run from the between-turns entry: %d, from elsewhere (release trigger inside a turn): %d' % (inside, len(dur) - inside))
    by = collections.Counter(' < '.join(c[1:7]) for a, b, f, c in passes if f == 'pass' and b - a > 0.005)
    for k, v in by.most_common(8): print('PROBE GC long pass caller (%d): %s' % (v, k[:600]))
print('PROBE off-CPU gaps over 2 ms inside a turn:')
ins = [(a, b, st, c) for a, b, st, c in offs if any(x <= a < y for x, y, s in turns)]
by = collections.Counter((st, ' < '.join(c[:14])) for a, b, st, c in ins)
print('PROBE OFF count %d, total %.0f ms' % (len(ins), sum(b - a for a, b, st, c in ins) * 1000))
for (st, k), v in by.most_common(8): print('PROBE OFF (%d, state %s): %s' % (v, st, k[:900]))
for c in sorted(slow, key=lambda c: c['createSent'] - c['loadAt'])[:40]:
    a, b = c['createSent'], c['loadAt']
    turn_ms = lambda f: sum(max(0, min(y, b) - max(x, a)) for x, y in f) * 1000
    print('PROBE SLOW %s %.1f ms: collector %.1f, off-CPU in turns %.1f, on-CPU samples %d, waiting in epoll %.1f | %s' % (c['id'], (b - a) * 1000,
        turn_ms([(x, y) for x, y, f, ch in passes if f == 'pass']), turn_ms([(x, y) for x, y, st, ch in ins]),
        sum(1 for e in events if e[1] == 'sample' and a <= e[0] <= b), turn_ms([(x, y) for x, y, to in waits]),
        '; '.join('%s %.1f: %s' % (st, (y - x) * 1000, ' < '.join(ch[:8])[:300]) for x, y, st, ch in ins if y > a and x < b)))
