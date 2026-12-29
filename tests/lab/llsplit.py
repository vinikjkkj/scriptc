# LAB (never land). The bound of splitting the LLVM program module: replay the cc calls of a real build, with the .ll
# whole, pre-split with llvm-split, or optimised whole and split for code generation only. usage:
#   llsplit.py sample <out.json> -- cmd...         run cmd, sample the summed PSS of its process tree
#   llsplit.py bound <ccargv.txt> <workdir> <llvm-split> <jobs>
import json, os, re, shutil, subprocess, sys, threading, time
from concurrent.futures import ThreadPoolExecutor

def tree(root):
    kids = {}
    for p in os.listdir('/proc'):
        if p.isdigit():
            try: s = open(f'/proc/{p}/stat').read()
            except OSError: continue
            kids.setdefault(int(s.rsplit(')', 1)[1].split()[1]), []).append(int(p))
    out, todo = [], [root]
    while todo:
        p = todo.pop(); out.append(p); todo += kids.get(p, [])
    return out

def pss(pid):
    try:
        for l in open(f'/proc/{pid}/smaps_rollup'):
            if l.startswith('Pss:'): return int(l.split()[1]), open(f'/proc/{pid}/comm').read().strip()
    except OSError: pass
    return 0, ''

class Sampler:
    def __init__(self, root):
        self.root, self.peak, self.node_at_cc, self.stop = root, 0, 0, False
        self.t = threading.Thread(target=self.run); self.t.start()
    def run(self):
        while not self.stop:
            rows = [pss(p) for p in tree(self.root)]
            total = sum(k for k, _ in rows)
            self.peak = max(self.peak, total)
            if any(c.startswith(('clang', 'ld', 'llvm')) for _, c in rows):
                self.node_at_cc = max(self.node_at_cc, sum(k for k, c in rows if c in ('node', 'MainThread')))
            time.sleep(0.2)
    def done(self):
        self.stop = True; self.t.join()
        return {'peak_kb': self.peak, 'node_during_cc_kb': self.node_at_cc}

if sys.argv[1] == 'sample':
    out = sys.argv[2]; cmd = sys.argv[sys.argv.index('--') + 1:]
    t = time.time(); p = subprocess.Popen(cmd); s = Sampler(p.pid); rc = p.wait()
    r = s.done(); r['wall_s'] = round(time.time() - t, 1); r['rc'] = rc
    json.dump(r, open(out, 'w')); print('SAMPLE', json.dumps(r)); sys.exit(rc)

argvfile, work, splitter, JOBS = sys.argv[2], os.path.abspath(sys.argv[3]), sys.argv[4], int(sys.argv[5])
os.makedirs(work, exist_ok=True)
calls = [json.loads(l) for l in open(argvfile)]
comp = [c['argv'] for c in calls if '-c' in c['argv']]
link = [c['argv'] for c in calls if '-c' not in c['argv']]
assert len(link) == 1, ('link calls', len(link))
link = link[0]
def unit_of(a): return a[a.index('-c') + 1]
def out_of(a): return a[a.index('-o') + 1]
lls = [a for a in comp if unit_of(a).endswith('.ll')]
assert len(lls) == 1, ('ll compiles', len(lls), [unit_of(a) for a in comp])
llargv = lls[0]; ll = unit_of(llargv)
print('BOUND clang', subprocess.check_output([llargv[0], '--version']).decode().split('\n')[0])
print('BOUND units', len(comp), 'll_bytes', os.path.getsize(ll), 'flags', ' '.join(x for x in llargv[1:] if x.startswith(('-O', '-f', '-m', '-g'))))
flags = llargv[1:llargv.index('-c')]          # everything the module compile is given, before -c

def run(a):
    r = subprocess.run(a, capture_output=True, text=True)
    if r.returncode: print(r.stderr[-4000:]); raise SystemExit('failed: ' + ' '.join(a)[:400])

def trace(path, tag):
    ev = json.load(open(path))['traceEvents']
    tot = sorted(((e['dur'] / 1e6, e['name'][6:]) for e in ev if e.get('name', '').startswith('Total ')), reverse=True)
    print(f'TRACE {tag}', ' | '.join(f'{n} {d:.1f}' for d, n in tot[:9]))

def variant(name, mode, parts):
    d = f'{work}/{name}'; os.makedirs(d, exist_ok=True)
    objs, times = {}, {}
    rt = [a for a in comp if a is not llargv]
    pool = ThreadPoolExecutor(JOBS)
    futures, lock = [], threading.Lock()
    def submit(f, *x):
        with lock: futures.append(pool.submit(f, *x))
    def timed(key, a):
        t = time.time(); run(a); times[key] = time.time() - t
    def runtime(a):
        o = f'{d}/{os.path.basename(out_of(a))}'; objs[out_of(a)] = [o]
        timed('rt:' + os.path.basename(unit_of(a)), [o if x == out_of(a) else x for x in a])
    def part(src, extra):
        timed('part:' + os.path.basename(src), [llargv[0], *flags, *extra, '-c', src, '-o', src + '.o'])
    def splitparts(src, extra):
        t = time.time(); run([splitter, f'-j{parts}', src, '-o', f'{d}/p']); times['llvm-split'] = time.time() - t
        ps = sorted((f'{d}/{f}' for f in os.listdir(d) if re.fullmatch(r'p\d+', f)), key=os.path.getsize, reverse=True)
        print(f'PARTS {name} bytes', [os.path.getsize(p) for p in ps])
        renamed = []
        for p in ps: os.rename(p, p + '.bc'); renamed.append(p + '.bc')
        objs[out_of(llargv)] = [p + '.o' for p in renamed]
        for p in renamed: submit(part, p, extra)
    def whole():
        o = f'{d}/module.o'; objs[out_of(llargv)] = [o]
        timed('module', [llargv[0], *flags, '-ftime-trace', '-c', ll, '-o', o]); trace(f'{d}/module.json', name)
    def presplit():
        splitparts(ll, [])
    def optsplit():
        bc = f'{d}/opt.bc'
        timed('opt', [llargv[0], *flags, '-ftime-trace', '-emit-llvm', '-c', ll, '-o', bc]); trace(f'{d}/opt.json', name + ':opt')
        splitparts(bc, ['-Xclang', '-disable-llvm-passes'])
    t0 = time.time(); s = Sampler(os.getpid())
    submit({'whole': whole, 'presplit': presplit, 'optsplit': optsplit}[mode])   # the module is the largest unit: first
    for a in sorted(rt, key=lambda a: -os.path.getsize(unit_of(a))): submit(runtime, a)
    i = 0
    while True:
        with lock:
            if i >= len(futures): break
            f = futures[i]
        f.result(); i += 1
    pool.shutdown()
    units = time.time() - t0
    binp = f'{d}/out.bin'
    argv = []
    for x in link:
        if x == out_of(link): argv.append(binp)
        else: argv += objs.get(x, [x])
    run(argv)
    wall = time.time() - t0; mem = s.done()
    sec = subprocess.check_output(['readelf', '-SW', binp]).decode()
    text = sum(int(m.group(2), 16) for m in re.finditer(r'\]\s+(\.text\S*)\s+\S+\s+\S+\s+\S+\s+([0-9a-f]+)', sec))
    top = sorted(times.items(), key=lambda kv: -kv[1])[:6]
    print(f'BOUND {name} cc_wall_s={wall:.1f} units_s={units:.1f} link_s={wall-units:.1f} cpu_sum_s={sum(times.values()):.0f} '
          f'peak_pss_kb={mem["peak_kb"]} text={text} bin={os.path.getsize(binp)}')
    print(f'BOUND {name} longest', ' '.join(f'{k}={v:.1f}' for k, v in top))
    shutil.copy(binp, f'{work}/{name}.bin')
    for f in os.listdir(d):
        if not f.endswith('.json'): os.remove(f'{d}/{f}')
    sys.stdout.flush()

variant('whole', 'whole', 1)
for n in (4, 8, 16): variant(f'presplit{n}', 'presplit', n)
for n in (4, 8): variant(f'optsplit{n}', 'optsplit', n)
variant('whole2', 'whole', 1)
