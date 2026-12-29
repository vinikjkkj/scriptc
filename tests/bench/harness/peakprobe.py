#!/usr/bin/env python3
# peakprobe.py <store> <reps> arm...   arm = label:binary[:K=V,K=V]   (lab) times of the text drops against the time of the RSS peak
import os, subprocess, sys, threading, time

store, reps, arms = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
root, tree, node = os.environ['BENCH_DIR'], os.environ['TREE'], os.environ.get('BENCH_NODE', 'node')

def status(pid):
    try:
        with open('/proc/%d/status' % pid) as f:
            d = dict(l.split(':', 1) for l in f if l.startswith(('VmHWM', 'VmRSS')))
        return int(d['VmHWM'].split()[0]), int(d['VmRSS'].split()[0])
    except (OSError, KeyError, ValueError):
        return None

def run(binary, extra):
    subprocess.run([node, root + '/harness/resetdb.mjs', store], check=True, stdout=subprocess.DEVNULL)
    env = dict(os.environ, ZAPO_BENCH_STORE=store, ZAPO_BENCH_JSON='1', **extra)
    t0 = time.monotonic()
    p = subprocess.Popen([binary], cwd=tree, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    marks, drops, rom = [], [], []
    keep = []
    def rd(f, kind):
        for raw in iter(f.readline, b''):
            t = time.monotonic() - t0
            s = raw.decode('utf-8', 'replace').rstrip()
            if s.startswith('[textdrop]'): drops.append((t, s.split('exeTextKiB ')[-1].split(' ')[0]))
            elif s.startswith('[romdrop]'): rom.append(t)
            elif s.startswith('[keep]'): keep.append((t, s[7:]))
            elif s.startswith('[phase') or s.startswith('=='): marks.append((t, s[:60], hwm[0]))
    hwm = [0]
    th = [threading.Thread(target=rd, args=(p.stdout, 'o')), threading.Thread(target=rd, args=(p.stderr, 'e'))]
    for x in th: x.start()
    series = []
    while p.poll() is None:
        s = status(p.pid)
        if s:
            t = time.monotonic() - t0
            if s[0] > hwm[0]: hwm[0] = s[0]; series.append((t, s[0]))
        time.sleep(0.001)
    for x in th: x.join()
    return p.returncode, hwm[0], series, drops, rom, marks, keep

res = {}
for rep in range(reps):
    for i in range(len(arms)):
        a = arms[(i + rep) % len(arms)].split(':')
        label, binary = a[0], a[1]
        extra = dict(kv.split('=', 1) for kv in a[2].split(',')) if len(a) > 2 else {}
        rc, peak, series, drops, rom, marks, keep = run(binary, extra)
        tp = series[-1][0] if series else 0
        near = [d for d in drops if tp - 3 <= d[0] <= tp]
        gaps = [drops[k][0] - drops[k - 1][0] for k in range(1, len(drops)) if drops[k - 1][0] <= tp + 1]
        print('PEAK %s %s rep=%d exit=%d hwm=%d t_peak=%.3f textdrops=%d before_peak=%d in_3s_before_peak=%d max_gap_before_peak=%.3f romdrops=%d'
              % (store, label, rep, rc, peak, tp, len(drops), sum(d[0] <= tp for d in drops), len(near), max(gaps or [0]), len(rom)))
        print('DROPS %s %s rep=%d %s' % (store, label, rep, ' '.join('%.2f:%s' % d for d in drops[:200])))
        print('ROM %s %s rep=%d %s' % (store, label, rep, ' '.join('%.2f' % t for t in rom[:100])))
        step, last = [], 0
        for t, v in series:
            if v - last >= 1024: step.append('%.2f:%d' % (t, v)); last = v
        print('HWM %s %s rep=%d %s' % (store, label, rep, ' '.join(step)))
        if rep == 0:
            for m in marks: print('MARK %s %s t=%.2f hwm=%d %s' % (store, label, m[0], m[2], m[1]))
        res.setdefault(label, []).append(peak)
        for t, k in keep:
            if t <= tp + 0.5: print('KEEP %s %s rep=%d t=%.2f %s' % (store, label, rep, t, k))
for l, v in res.items():
    print('PEAKMED %s %s %d %s' % (store, l, sorted(v)[len(v) // 2], ','.join(map(str, v))))
