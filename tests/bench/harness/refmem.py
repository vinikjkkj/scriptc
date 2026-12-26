#!/usr/bin/env python3
"""refmem.py <store> <outdir> <label:binary>... (LAB): RSS and live heap connected-and-idle before the first send and after the last, and the whole-run
peak with 10, 100 and unbounded sends in flight; compiled arms and Node. RSS of Node is read from /proc by the parent; its live heap is not read."""
import os, subprocess, sys, time, threading, statistics
store, out, arms = sys.argv[1], sys.argv[2], sys.argv[3:]
W, ROOT, NODE, TREE = os.environ['BENCH_WORK'], os.environ['BENCH_DIR'], os.environ.get('BENCH_NODE', 'node'), os.environ['TREE']
os.makedirs(out, exist_ok=True)
so = f'{W}/idlepre.so'
subprocess.run(['gcc', '-O2', '-fPIC', '-shared', '-o', so, f'{ROOT}/harness/idlepre.c', '-lpthread'], check=True)
entry = f'packages/fake-server/bench-messaging-{store}/messaging.bench.ts'
lanes = [(a.split(':', 1)[0], [a.split(':', 1)[1]]) for a in arms] + [('node', [NODE, '--import', 'tsx', entry])]
REPS = int(os.environ.get('REF_REPS', '5'))
def status(pid):
    d = {}
    try:
        for l in open(f'/proc/{pid}/status'):
            if l.startswith(('VmRSS', 'VmHWM')): d[l.split(':')[0]] = int(l.split()[1])
    except OSError: pass
    return d
def one(label, cmd, inflight):
    env = dict(os.environ, ZAPO_BENCH_STORE=store, ZAPO_BENCH_JSON='1', ZAPO_BENCH_INFLIGHT=str(inflight))
    log = f'{out}/idle-{label}.log'
    if label != 'node': env.update(LD_PRELOAD=so, IDLE_OUT=log)
    p = subprocess.Popen(cmd, cwd=TREE, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    marks, hwm, cur = {}, [0], []
    def poll():
        while p.poll() is None:
            s = status(p.pid)
            if s: hwm[0] = max(hwm[0], s.get('VmHWM', 0))
            time.sleep(0.02)
    th = threading.Thread(target=poll); th.start()
    for line in p.stdout:
        if line.startswith('@@IDLE'):
            marks[line.strip()[7:]] = (int(time.clock_gettime(time.CLOCK_MONOTONIC) * 1000), status(p.pid).get('VmRSS', 0))
    p.wait(); th.join()
    r = {'rc': p.returncode, 'peak_rss': hwm[0]}
    samples = []
    if label != 'node' and os.path.exists(log):
        samples = [tuple(int(x) for x in l.split()) for l in open(log) if len(l.split()) == 3]
        if samples: r['peak_live'] = max(s[2] for s in samples)
    for tag in ('before', 'after'):
        if f'{tag} end' in marks:
            t1, rss = marks[f'{tag} end']
            r[f'idle_{tag}_rss'] = rss
            win = [s for s in samples if t1 - 1000 <= s[0] <= t1 - 50]
            if win: r[f'idle_{tag}_live'] = int(statistics.median(s[2] for s in win))
    return r
keys = ['rc', 'idle_before_rss', 'idle_before_live', 'idle_after_rss', 'idle_after_live', 'peak_rss', 'peak_live']
print('REFMEM|lane|inflight|reps|' + '|'.join(keys) + '   (kB, medians)')
for inflight in (10, 100, 0):
    res = {l: [] for l, _ in lanes}
    for rep in range(REPS):
        for label, cmd in lanes:
            res[label].append(one(label, cmd, inflight))
    for label, _ in lanes:
        med = []
        for k in keys:
            v = [r[k] for r in res[label] if k in r]
            med.append(str(int(statistics.median(v))) if v else '-')
        print(f'REFMEM|{label}|{inflight or 1000}|{REPS}|' + '|'.join(med), flush=True)
