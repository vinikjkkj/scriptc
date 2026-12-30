# count.py (LAB, viewlayout): calls a frame and us a frame of every converter, from counts.txt, keep/*.script.gz, count-run.txt, perf-run.txt
import collections as C, glob, gzip, json, os, re
def frames(f):
    for l in open(f, errors='replace'):
        if l.startswith('F '): return json.loads(l[2:])
    return None
k = C.defaultdict(C.Counter); t = C.Counter(); ctor = C.Counter()
for l in open('counts.txt', errors='replace'):
    m = re.match(r'@k\[uprobe:/tmp/vl/p:(.+), (\d+)\]: (\d+)', l)
    if m: k[m[1]][int(m[2])] += int(m[3]); continue
    m = re.match(r'@d\[uprobe:/tmp/vl/p:(.+)\]: (\d+)', l)
    if m: t[m[1]] += int(m[2]); continue
    m = re.match(r'@c\[uprobe:/tmp/vl/p:(.+)\]: (\d+)', l)
    if m: ctor[m[1]] += int(m[2])
F = frames('count-run.txt'); n = F['rx']
lane = set(open('lane.txt').read().split())
KIND = {5: 'obj', 12: 'inst', 4: 'arr', 3: 'str', 2: 'num', 6: 'undef', 0: 'null', 11: 'jsval'}
def views(f): return ctor[f] + (k[f][12] if f in lane else 0)
tot = sum(sum(v.values()) for v in k.values())
on_obj = sum(v[5] + v[12] for v in k.values()); vw = sum(views(f) for f in k)
print(f'FRAMES {n}; converter calls a frame {tot/n:.1f}; on an object or instance {on_obj/n:.1f}; answered by a view {vw/n:.2f}; converters called {len(k)}, with a view lane {len(lane & set(k))}')
print(f'DYNTHUNKS calls a frame {sum(t.values())/n:.1f}')
for f, c in t.most_common(8): print(f'DYNTHUNK {f}: {c} calls, {c/n:.3f} a frame')
us = C.Counter(); callers = C.defaultdict(C.Counter); samples = 0; cpu = 0.0
P = frames('perf-run.txt') if os.path.exists('perf-run.txt') else None
for p in glob.glob('keep/*.script.gz'):
    block = []
    for l in list(gzip.open(p, 'rt', errors='replace')) + ['\n']:
        m = re.match(r'\s+[0-9a-f]+\s+(\S+)', l)
        if m: block.append(m[1].split('+')[0]); continue
        if not l.strip() and block:
            samples += 1
            idx = [i for i, x in enumerate(block) if re.match(r'sc_d[ca]_', x)]
            if idx:
                o = idx[-1]; us[block[o]] += 1
                callers[block[o]][block[o + 1] if o + 1 < len(block) else '?'] += 1
            block = []
if samples and P:
    cpu = P['cpuMsFrame'] * 1000
    print(f'PERF samples {samples}, CPU {cpu:.0f} us a frame, under any converter {sum(us.values())/samples*cpu:.1f} us')
def row(f):
    kinds = ' '.join(f'{KIND.get(a, a)}={b/n:.2f}' for a, b in k[f].most_common(3))
    who = ', '.join(c.replace('sc_f__x25_', '')[:60] for c, _ in callers[f].most_common(2))
    return f'{us[f]/samples*cpu if samples else 0:6.1f} us {sum(k[f].values())/n:8.2f}/frame view={views(f)/n:.2f} lane={int(f in lane)} {f} [{kinds}] <- {who}'
print('--- top by us'); [print(row(f)) for f, _ in us.most_common(14)]
print('--- top by calls'); [print(row(f)) for f, _ in sorted(k.items(), key=lambda x: -sum(x[1].values()))[:10]]
top = [f for f, _ in us.most_common(12)] or [f for f, _ in sorted(k.items(), key=lambda x: -sum(x[1].values()))[:12]]
ll = [p for d in (os.environ.get('SCRIPTC_CACHE_DIR', ''), os.environ.get('BENCH_WORK', '')) if d for p in glob.glob(d + '/**/*.ll', recursive=True)]
strs = {}; body = {}
for p in ll:
    cur = None
    for l in open(p, errors='replace'):
        m = re.match(r'(@[\w.$]+) = .*?c"(.*)"', l)
        if m: strs[m[1]] = m[2].replace('\\00', '')
        m = re.match(r'define .*@"?([\w.$]+)"?\(', l)
        if m: cur = m[1] if m[1] in top else None
        if cur: body.setdefault(cur, []).extend(re.findall(r'@[\w.$]+', l))
print(f'--- types ({len(ll)} .ll files)')
for f in top:
    names = [strs[r] for r in dict.fromkeys(body.get(f, [])) if r in strs]
    print(f, len(names), '|'.join(x[:60] for x in names[:12]))
