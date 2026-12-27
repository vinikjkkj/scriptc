#!/usr/bin/env python3
"""smapspeak.py <out.json> -- cmd args...   (env passed through)
Runs the lane, polls /proc/<pid>/status every 10 ms; every time VmRSS sets a new maximum it snapshots /proc/<pid>/smaps and keeps the
snapshot taken at the highest VmRSS (the 'peak'). Classifies each mapping: file-backed r-x (code), file-backed r-- (rodata/relro),
file-backed rw (data), [heap] (brk), [stack], anon (mmap: malloc arenas, string/cycle arenas, fiber stacks), [vvar]/[vdso].
Reports per class: Rss, Pss, Private_Dirty, Anonymous (kB). Also records the VmHWM at exit and the Rss timeline summary.
Stdout of the lane goes to <out>.stdout. This is an OUTSIDE measurement with the same instrument for every lane."""
import sys, os, time, json, subprocess, re
out = sys.argv[1]; cmd = sys.argv[sys.argv.index('--') + 1:]
# lab: SMAPS_IDLE_REPS=<n> runs the idle measurement n times in this job; the repeats are named <arm>.idle<i>.smaps.json and only print
if int(os.environ.get('SMAPS_IDLE_REPS') or 0) > 1:
    for i in range(1, int(os.environ['SMAPS_IDLE_REPS'])):
        subprocess.run([sys.executable, os.path.abspath(__file__), out.replace('.smaps.json', '.idle%d.smaps.json' % i), '--'] + cmd, env=dict(os.environ, SMAPS_IDLE_REPS='0', SMAPS_STDOUT=''))
# SMAPS_STDOUT=inherit: the lane's output stays on this process's stdout (the REST scenario reads the app's QR line from it); default: <out>.stdout
so = None if os.environ.get('SMAPS_STDOUT') == 'inherit' else open(out + '.stdout', 'wb')
# lab idle snapshot: SMAPS_IDLE_S=<seconds the lane stays idle>; the idle window starts when the file SMAPS_IDLE_MARK appears or the lane prints IDLE-BEGIN
IDLE_S = float(os.environ.get('SMAPS_IDLE_S') or 0); MARK = os.environ.get('SMAPS_IDLE_MARK') or (out + '.idlemark')
if os.path.exists(MARK): os.remove(MARK)
os.environ['SMAPS_IDLE_MARK'] = MARK
idle_at = None; idle = None
def marked():
    if os.path.exists(MARK): return True
    if so is None: return False
    with open(out + '.stdout', 'rb') as f: return b'IDLE-BEGIN' in f.read()
cs = os.path.abspath(out) + '.cache'  # lab: the cache counters of a lane built from lab/ram10-cachestat
if os.path.exists(cs): os.remove(cs)
import atexit
atexit.register(lambda: os.path.exists(cs) and print('SMAPS|cache-last|%s|%s' % (os.path.basename(out), open(cs).read().strip().split('\n')[-1]), file=sys.stderr))
penv = dict(os.environ, SCR_CACHE_STAT=cs)
lab_cand = os.path.basename(out).startswith('cand')
hsd = out + '.heapsite'
if lab_cand and os.environ.get('SMAPS_HEAPSITE'):  # lab: owners of the live heap as it stands when idle (heapsite.c, HS_NOW)
    hso = out + '.heapsite.so'
    subprocess.run(['gcc', '-O2', '-fPIC', '-shared', '-o', hso, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'heapsite.c'), '-lpthread'], check=True)
    penv.update(LD_PRELOAD=os.path.abspath(hso), HS_ONLY=os.path.basename(cmd[0]), HS_OUT=os.path.abspath(hsd), HS_NOW='1', SCR_CYCLE_ARENA='0')
strace = None
p = subprocess.Popen(cmd, stdout=so, stderr=subprocess.STDOUT, env=penv)
best = (0, None); best_t = 0.0; samples = 0; hwm = 0; t0 = time.time(); tl = []
def rss_kb(pid):
    try:
        with open(f'/proc/{pid}/status') as f:
            for l in f:
                if l.startswith('VmRSS:'): return int(l.split()[1])
    except Exception: return None
def idle_counters(pid):  # lab: CPU ticks of the process, voluntary context switches over its threads (wake-ups), thread count
    try:
        with open(f'/proc/{pid}/stat') as f: p_ = f.read().rsplit(')', 1)[1].split()
        ticks = int(p_[11]) + int(p_[12]); flt = int(p_[7]); sw = 0; n = 0
        for t in os.listdir(f'/proc/{pid}/task'):
            with open(f'/proc/{pid}/task/{t}/status') as f:
                for l in f:
                    if l.startswith('voluntary_ctxt_switches'): sw += int(l.split()[1]); n += 1
        return (time.time(), ticks, sw, n, flt)
    except Exception: return None
wake0 = None
idle_rss = []  # lab: (time, VmRSS) over the idle window; its median is the idle figure, not one sample
def snap(pid):
    try:
        with open(f'/proc/{pid}/smaps') as f: return f.read()
    except Exception: return None
while p.poll() is None:
    r = rss_kb(p.pid)
    if r is not None and wake0 is not None and idle is None and (not idle_rss or time.time() - idle_rss[-1][0] >= 0.25): idle_rss.append((time.time(), r))
    if r is not None:
        samples += 1
        if samples % 50 == 0: tl.append((round(time.time() - t0, 2), r))
        if r > best[0]:
            s = snap(p.pid)
            if s: best = (r, s); best_t = round(time.time() - t0, 3)
    if IDLE_S and idle is None:
        if idle_at is None:
            if samples % 20 == 0 and marked(): idle_at = time.time()
        elif wake0 is None and time.time() - idle_at >= 5:
            wake0 = idle_counters(p.pid)
            if lab_cand and os.environ.get('SMAPS_STRACE'):  # lab: what each idle wake-up is
                subprocess.run('command -v strace >/dev/null || sudo apt-get install -y -qq strace >/dev/null', shell=True)
                strace = subprocess.Popen(['sudo', 'strace', '-f', '-tt', '-T', '-p', str(p.pid), '-o', out + '.strace'])
        elif time.time() - idle_at >= IDLE_S - 5:
            s = snap(p.pid)
            if s and r: idle = (r, s)
            if lab_cand and os.environ.get('SMAPS_IDLEMAP'):
                import idlemap
                idlemap.report(p.pid, cmd[0], os.path.basename(out))
            if strace:
                subprocess.run(['sudo', 'kill', '-INT', str(strace.pid)])
                strace.wait(timeout=20); strace = None
                subprocess.run(['sudo', 'chmod', 'a+r', out + '.strace'])
                lines = open(out + '.strace', errors='replace').read().split('\n')
                calls = {}
                for l in lines:
                    m = re.match(r'\d+\s+[\d:.]+\s+(\w+)\(', l)
                    if m: calls[m.group(1)] = calls.get(m.group(1), 0) + 1
                print('SMAPSTRACE|calls|%d lines|%s' % (len(lines), ' '.join('%s=%d' % kv for kv in sorted(calls.items(), key=lambda kv: -kv[1]))), file=sys.stderr)
                for l in lines[:700]: print('SMAPSTRACE|' + l[:200], file=sys.stderr)
            w = idle_counters(p.pid)
            if idle_rss:
                v = sorted(x for _, x in idle_rss)
                print('SMAPS|%s|IDLERSS|n=%d|median=%d|min=%d|max=%d' % (os.path.basename(out), len(v), v[len(v) // 2], v[0], v[-1]), file=sys.stderr)
            if w and wake0:
                print('SMAPS|%s|IDLEWAKE|secs=%.1f|cpu_ms=%d|wakeups=%d|threads=%d|minflt=%d|rss=%d' % (os.path.basename(out), w[0] - wake0[0], (w[1] - wake0[1]) * 1000 // os.sysconf('SC_CLK_TCK'), w[2] - wake0[2], w[3], w[4] - wake0[4], r or 0), file=sys.stderr)
    time.sleep(0.01)
def parse(s):
    cls = {}; cur = None; perms = ''; name = ''
    for l in s.split('\n'):
        m = re.match(r'^[0-9a-f]+-[0-9a-f]+ (\S+) \S+ \S+ \S+\s*(.*)$', l)
        if m:
            perms, name = m.group(1), m.group(2).strip()
            if name == '[heap]': c = 'heap(brk)'
            elif name.startswith('[stack'): c = 'stack'
            elif name.startswith('[v'): c = 'vdso/vvar'
            elif name == '': c = 'anon-mmap'
            elif name.startswith('/'):
                base = os.path.basename(name)
                kind = 'main-binary' if base == os.path.basename(cmd[0]) else 'shared-libs'
                c = f'{kind}:' + ('code(r-x)' if 'x' in perms else 'rw-data' if 'w' in perms else 'rodata(r--)')
            else: c = 'other:' + name
            cur = cls.setdefault(c, {'Rss': 0, 'Pss': 0, 'Private_Dirty': 0, 'Anonymous': 0, 'Shared_Clean': 0, 'Shared_Dirty': 0, 'Private_Clean': 0, 'maps': 0}); cur['maps'] += 1
            continue
        m = re.match(r'^(Rss|Pss|Private_Dirty|Anonymous|Shared_Clean|Shared_Dirty|Private_Clean):\s+(\d+) kB', l)
        if m and cur is not None: cur[m.group(1)] += int(m.group(2))
    return cls
res = {'cmd': cmd, 'exit': p.returncode, 'peak_vmrss_kb': best[0], 'peak_at_s': best_t, 'samples': samples, 'timeline': tl[::max(1, len(tl) // 40)]}
if best[1]: res['classes'] = parse(best[1]); res['sum_rss_kb'] = sum(v['Rss'] for v in res['classes'].values())
if idle: res['idle'] = {'vmrss_kb': idle[0], 'classes': parse(idle[1])}
for tag, st in (('PEAK', best[1]), ('IDLE', idle[1] if idle else None)):
    if not st: continue
    for k, v in sorted(parse(st).items(), key=lambda kv: -kv[1]['Rss']):
        print('SMAPS|%s|%s|%s|rss=%d|pdirty=%d|pclean=%d|sclean=%d|anon=%d' % (os.path.basename(out), tag, k, v['Rss'], v['Private_Dirty'], v['Private_Clean'], v['Shared_Clean'], v['Anonymous']), file=sys.stderr)
    files = {}; name = None
    for l in st.split('\n'):
        m = re.match(r'^[0-9a-f]+-[0-9a-f]+ (\S+) \S+ \S+ \S+\s*(.*)$', l)
        if m: name = os.path.basename(m.group(2).strip()) or 'anon'; continue
        m = re.match(r'^Rss:\s+(\d+) kB', l)
        if m and name: files[name] = files.get(name, 0) + int(m.group(1))
    print('SMAPSFILES|%s|%s|%s' % (os.path.basename(out), tag, ' '.join('%s=%d' % kv for kv in sorted(files.items(), key=lambda kv: -kv[1])[:14])), file=sys.stderr)
json.dump(res, open(out, 'w'), indent=1)
if lab_cand and os.environ.get('SMAPS_HEAPSITE') and os.path.exists(hsd):
    rep = subprocess.run(['python3', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'heapsite.py'), cmd[0], hsd], capture_output=True, text=True)
    for l in (rep.stdout + rep.stderr[-2000:]).split('\n')[:110]: print('SMAPSHEAP|' + l[:260], file=sys.stderr)
    for l in [x for x in rep.stdout.split('\n')[110:] if 'sc_td_' in x or 'rec_capture' in x][:60]: print('SMAPSHEAP|' + l[:600], file=sys.stderr)
print(out, 'exit', p.returncode, 'peak', best[0], 'kB')
