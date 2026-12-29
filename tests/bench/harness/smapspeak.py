#!/usr/bin/env python3
"""smapspeak.py <out.json> -- cmd args...   (env passed through)
Runs the lane, polls /proc/<pid>/status every 10 ms; every time VmRSS sets a new maximum it snapshots /proc/<pid>/smaps and keeps the
snapshot taken at the highest VmRSS (the 'peak'). Classifies each mapping: file-backed r-x (code), file-backed r-- (rodata/relro),
file-backed rw (data), [heap] (brk), [stack], anon (mmap: malloc arenas, string/cycle arenas, fiber stacks), [vvar]/[vdso].
Reports per class: Rss, Pss, Private_Dirty, Anonymous (kB). Also records the VmHWM at exit and the Rss timeline summary.
Stdout of the lane goes to <out>.stdout. This is an OUTSIDE measurement with the same instrument for every lane."""
import sys, os, time, json, subprocess, re
out = sys.argv[1]; cmd = sys.argv[sys.argv.index('--') + 1:]
# SMAPS_STDOUT=inherit: the lane's output stays on this process's stdout (the REST scenario reads the app's QR line from it); default: <out>.stdout
so = None if os.environ.get('SMAPS_STDOUT') == 'inherit' else open(out + '.stdout', 'wb')
t0m = time.monotonic()
p = subprocess.Popen(cmd, stdout=so, stderr=subprocess.STDOUT)
hw = 0; cpu_at = []
def cpu_ms(pid):
    # ns on the CPU, summed over the threads alive now
    try:
        return sum(int(open(f'/proc/{pid}/task/{t}/schedstat').read().split()[0]) for t in os.listdir(f'/proc/{pid}/task')) / 1e6
    except Exception: return None
def hwm_kb(pid):
    try:
        with open(f'/proc/{pid}/status') as f:
            for l in f:
                if l.startswith('VmHWM:'): return int(l.split()[1])
    except Exception: return None
best = (0, None); best_t = 0.0; samples = 0; hwm = 0; t0 = time.time(); tl = []
def rss_kb(pid):
    try:
        with open(f'/proc/{pid}/status') as f:
            for l in f:
                if l.startswith('VmRSS:'): return int(l.split()[1])
    except Exception: return None
def snap(pid):
    try:
        with open(f'/proc/{pid}/smaps') as f: return f.read()
    except Exception: return None
while p.poll() is None:
    r = rss_kb(p.pid)
    h = hwm_kb(p.pid); c = cpu_ms(p.pid)
    if h: hw = max(hw, h)
    if c is not None: cpu_at.append((time.monotonic() - t0m, c))
    if r is not None:
        samples += 1
        if samples % 50 == 0: tl.append((round(time.time() - t0, 2), r))
        if r > best[0]:
            s = snap(p.pid)
            if s: best = (r, s); best_t = round(time.time() - t0, 3)
    time.sleep(0.01)
def parse(s):
    cls = {}; cur = None; perms = ''; name = ''
    # an anonymous rw region whose PROT_NONE tail brings it to exactly 16 MiB is a big-array reservation (SCR_ARR_VM_RESERVE)
    heads = [(int(a, 16), int(b, 16), pm, nm.strip()) for a, b, pm, nm in re.findall(r'^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \S+[ \t]*(.*)$', s, re.M)]
    arr = {h[0] for h, t in zip(heads, heads[1:]) if not h[3] and h[2].startswith('rw') and not t[3] and t[2].startswith('---') and t[0] == h[1] and t[1] - h[0] == 16 << 20}
    for l in s.split('\n'):
        m = re.match(r'^([0-9a-f]+)-[0-9a-f]+ (\S+) \S+ \S+ \S+\s*(.*)$', l)
        if m:
            perms, name = m.group(2), m.group(3).strip()
            if name == '[heap]': c = 'heap(brk)'
            elif name.startswith('[stack'): c = 'stack'
            elif name.startswith('[v'): c = 'vdso/vvar'
            elif name == '': c = 'array-reservation' if int(m.group(1), 16) in arr else 'anon-mmap'
            elif name.startswith('/'):
                base = os.path.basename(name)
                kind = 'main-binary' if base == os.path.basename(cmd[0]) else 'shared-libs'
                c = f'{kind}:' + ('code(r-x)' if 'x' in perms else 'rw-data' if 'w' in perms else 'rodata(r--)')
            else: c = 'other:' + name
            cur = cls.setdefault(c, {'Rss': 0, 'Pss': 0, 'Private_Dirty': 0, 'Anonymous': 0, 'maps': 0}); cur['maps'] += 1
            continue
        m = re.match(r'^(Rss|Pss|Private_Dirty|Anonymous):\s+(\d+) kB', l)
        if m and cur is not None: cur[m.group(1)] += int(m.group(2))
    return cls
res = {'cmd': cmd, 'exit': p.returncode, 'peak_vmrss_kb': best[0], 'peak_at_s': best_t, 'samples': samples, 'timeline': tl[::max(1, len(tl) // 40)]}
if best[1]: res['classes'] = parse(best[1]); res['sum_rss_kb'] = sum(v['Rss'] for v in res['classes'].values())
import resource
ru = resource.getrusage(resource.RUSAGE_CHILDREN)
total = (ru.ru_utime + ru.ru_stime) * 1000
before = [c for t, c in cpu_at if t <= 10.0]
res.update({'t0_monotonic': t0m, 'vmhwm_kb': hw, 'cpu_ms': round(total, 1), 'burst_cpu_ms': round(total - before[-1], 1) if before else None})
json.dump(res, open(out, 'w'), indent=1)
print(out, 'exit', p.returncode, 'peak', best[0], 'kB')
