# late.py <result dir> <artifact dir> (LAB): per arm the ms from history notification 1 to its history_sync_chunk; for slow reps of a traced arm, the syscalls of that window
import json, sys, os, glob, re, gzip, shutil
res, art = sys.argv[1], sys.argv[2]
rows = {}
for f in glob.glob(res + '/*/arm/http.json'):
    run = os.path.dirname(os.path.dirname(f)); name = os.path.basename(run); arm, rep = name.rsplit('.', 1)
    ev = None
    for r in json.load(open(f, encoding='utf-8')):
        if r.get('path') == '/events' and r.get('body_resp'):
            j = json.loads(r['body_resp']).get('result') or []
            if sum(e['type'] == 'history_sync_chunk' for e in j) >= 2: ev = j; break
    if not ev: print(name, 'no events'); continue
    n = [e['at'] for e in ev if e['type'] == 'message_protocol' and e['data'].get('protocolMessage', {}).get('type') == 5]
    c = [e['at'] for e in ev if e['type'] == 'history_sync_chunk']
    rows.setdefault(arm, []).append((c[0] - n[0], c[1] - n[1], int(rep), n, c, run))
for arm, v in sorted(rows.items()):
    d = sorted(x[0] for x in v)
    print(f'LATE {arm:12} n={len(v)} p50={d[len(d)//2]} max={d[-1]} >80ms={sum(x > 80 for x in d)} chunk2>80ms={sum(x[1] > 80 for x in v)}  values={d}')
line = re.compile(r'^(\d+) +(\d+\.\d+) (.*)$')
for arm, v in sorted(rows.items()):
    if not arm.endswith('st'): continue
    v.sort(key=lambda x: -max(x[0], x[1]))
    slow = [x for x in v if max(x[0], x[1]) > 80][:4]
    for x in slow + v[-2:]:
        d1, d2, rep, n, c, run = x
        t = os.path.join(run, 'arm', 'strace.txt')
        if not os.path.exists(t): print('no trace', run); continue
        k = 0 if d1 >= d2 else 1
        lo, hi = n[k] / 1000 - 0.003, c[k] / 1000 + 0.003
        win = []
        for l in open(t, errors='replace'):
            m = line.match(l)
            if m and lo <= float(m[2]) <= hi: win.append((float(m[2]), m[1], m[3].rstrip()))
        win.sort()
        os.makedirs(art + '/late', exist_ok=True)
        with gzip.open(f'{art}/late/{arm}.{rep}.win.gz', 'wt') as o:
            for w in win: o.write(f'{(w[0]-lo)*1000:9.3f} {w[1]} {w[2][:300]}\n')
        if x in slow:
            count = {}
            for w in win: count[w[2].split('(')[0][:24]] = count.get(w[2].split('(')[0][:24], 0) + 1
            print(f'\n=== {arm}.{rep} chunk{k+1} {max(d1,d2)} ms, {len(win)} trace lines; calls: {sorted(count.items(), key=lambda z: -z[1])[:14]}')
            # the gaps: 12 largest silences of the whole process, with the line before and after
            gaps = sorted(((win[i+1][0] - win[i][0], i) for i in range(len(win) - 1)), reverse=True)[:8]
            for g, i in sorted(gaps, key=lambda z: z[1]):
                print(f'  gap {g*1000:7.1f} ms at +{(win[i][0]-lo)*1000:.1f}: [{win[i][1]}] {win[i][2][:170]}  -->  [{win[i+1][1]}] {win[i+1][2][:170]}')

# page faults and disk reads per rep (time -v)
for arm, v in sorted(rows.items()):
    out = []
    for x in v:
        t = os.path.join(x[5], 'arm', 'time.txt')
        if not os.path.exists(t): continue
        s = open(t, errors='replace').read()
        g = lambda k: int(re.search(re.escape(k) + r': (\d+)', s)[1])
        out.append((x[0], g('Major (requiring I/O) page faults'), g('Minor (reclaiming a frame) page faults'), g('File system inputs'), x[2]))
    if out:
        print(f'FAULTS {arm}: (chunk ms, major, minor, fs inputs, rep) slowest 6 {sorted(out, reverse=True)[:6]}')
        med = lambda i: sorted(o[i] for o in out)[len(out) // 2]
        print(f'FAULTS {arm}: median major={med(1)} minor={med(2)} fsin={med(3)}; max major={max(o[1] for o in out)}')
