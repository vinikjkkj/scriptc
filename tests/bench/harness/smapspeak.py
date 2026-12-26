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
p = subprocess.Popen(cmd, stdout=so, stderr=subprocess.STDOUT)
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
def present(pid, s):
    """lab/cpucore: which pages of the main binary's mappings are mapped in (pagemap bit 63), as [start, perms, file offset, bitstring]."""
    out_ = []
    try:
        with open(f'/proc/{pid}/pagemap', 'rb') as pm:
            for l in s.split('\n'):
                m = re.match(r'^([0-9a-f]+)-([0-9a-f]+) (\S+) ([0-9a-f]+) \S+ \S+\s*(/.*)$', l)
                if not m or os.path.basename(m.group(5)) != os.path.basename(cmd[0]): continue
                a, b = int(m.group(1), 16), int(m.group(2), 16)
                pm.seek(a // 4096 * 8); raw = pm.read((b - a) // 4096 * 8)
                out_.append([a, m.group(3), int(m.group(4), 16), ''.join('1' if raw[i + 7] & 0x80 else '0' for i in range(0, len(raw), 8))])
    except Exception as e: out_.append(['error', str(e)])
    return out_
pages = None
while p.poll() is None:
    r = rss_kb(p.pid)
    if r is not None:
        samples += 1
        if samples % 50 == 0: tl.append((round(time.time() - t0, 2), r))
        if r > best[0]:
            s = snap(p.pid)
            if s: best = (r, s); best_t = round(time.time() - t0, 3); pages = present(p.pid, s)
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
            cur = cls.setdefault(c, {'Rss': 0, 'Pss': 0, 'Private_Dirty': 0, 'Anonymous': 0, 'maps': 0}); cur['maps'] += 1
            continue
        m = re.match(r'^(Rss|Pss|Private_Dirty|Anonymous):\s+(\d+) kB', l)
        if m and cur is not None: cur[m.group(1)] += int(m.group(2))
    return cls
res = {'cmd': cmd, 'exit': p.returncode, 'peak_vmrss_kb': best[0], 'peak_at_s': best_t, 'samples': samples, 'timeline': tl[::max(1, len(tl) // 40)]}
if best[1]: res['classes'] = parse(best[1]); res['sum_rss_kb'] = sum(v['Rss'] for v in res['classes'].values())
json.dump(res, open(out, 'w'), indent=1)
if pages is not None:
    import base64, zlib
    # to the job log too, so no artifact is needed: LABPAGES <arm> <base64 zlib json>
    print('LABPAGES', os.path.basename(cmd[0]), base64.b64encode(zlib.compress(json.dumps(pages).encode())).decode(), file=sys.stderr, flush=True)
    json.dump(pages, open(out + '.pages.json', 'w'))
print(out, 'exit', p.returncode, 'peak', best[0], 'kB')
