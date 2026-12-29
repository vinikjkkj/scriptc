# perfsum.py <dir with perf-<arm>.script.gz> (LAB): where the CPU of the paced window goes. task-clock period is 100 us, so 10 samples = 1 ms.
import gzip, re, sys, os, glob, collections as C
def samples(f):
    cur = None
    for l in gzip.open(f, 'rt', errors='replace'):
        if not l.strip():
            if cur: yield cur
            cur = None
        elif l[0] not in ' \t':
            if cur: yield cur
            cur = []
        else:
            p = l.split(None, 1)
            if len(p) < 2 or cur is None: continue
            m = re.match(r'(.*) \((.*)\)\s*$', p[1])
            if not m: continue
            sym = re.sub(r'\+0x[0-9a-f]+$', '', m.group(1))
            dso = os.path.basename(m.group(2))
            cur.append((sym[:90], dso, 'kernel' in m.group(2) or p[0].startswith('ffffffff')))
    if cur: yield cur
for f in sorted(glob.glob(os.path.join(sys.argv[1], '**', 'perf-*.script.gz'), recursive=True)):
    arm = os.path.basename(f)[5:-10]
    n = sysn = 0
    dso, entry, caller, leafu, leafk, incl = (C.Counter() for _ in range(6))
    under = {k: [0, C.Counter(), C.Counter(), C.Counter()] for k in ('Execute_toPacket$b', 'toParameter_x25_0$b', 'writeLengthCodedUtf8String_x25_1$b', 'scr_collect_cycles', 'PacketParser_executeStart_x25_0$b')}
    for s in samples(f):
        if not s: continue
        n += 1
        leaf = s[0]
        user = [x for x in s if not x[2]]
        if leaf[2]:
            sysn += 1
            leafk[leaf[0]] += 1
            e = 'other'
            for x in s:
                m = re.match(r'(?:__x64_sys_|__do_sys_)(\w+)', x[0])
                if m: e = m.group(1); break
                if x[0] in ('asm_exc_page_fault', 'exc_page_fault'): e = 'page_fault'; break
                if x[0].startswith('asm_sysvec') or x[0].startswith('asm_common_interrupt'): e = 'interrupt'; break
            entry[e] += 1
            caller[f"{e} <- {' < '.join(x[0] for x in user[:4])[:200]}"] += 1
        else:
            leafu[f'{leaf[0]} [{leaf[1]}]'] += 1
            dso[leaf[1]] += 1
        for name in {x[0] for x in user}: incl[name] += 1
        for k, u in under.items():
            hit = [i for i, x in enumerate(s) if x[0].endswith(k)]
            if not hit: continue
            i = hit[-1]
            up = [x[0] for x in s[hit[-1] + 1:] if not x[0].startswith('scr_dyn_invoke') and not x[0].startswith('sc_dfk')]
            u[3][' < '.join(up[:5])[:260]] += 1
            u[0] += 1; u[1][f'{leaf[0]} [{leaf[1]}]' + (' K' if leaf[2] else '')] += 1
            chain = [x[0] for x in s[:i] if not x[0].startswith('scr_dyn_invoke') and not x[0].startswith('sc_dfk')]
            u[2][' < '.join(chain[-3:][::-1][::-1])[:200] if chain else '(self)'] += 1
    print(f'ARM {arm}: samples={n} total_ms={n / 10:.0f} system_ms={sysn / 10:.0f} user_ms={(n - sysn) / 10:.0f}')
    def top(title, c, k):
        for name, v in c.most_common(k):
            print(f'{title} {arm} {v / 10:8.1f} {name}')
    for k, u in under.items():
        print(f'UNDER {arm} {u[0] / 10:8.1f} {k}')
        for name, v in u[1].most_common(14): print(f'ULEAF {arm} {v / 10:8.1f} {k.split("_x25")[0]} :: {name}')
        for name, v in u[3].most_common(6): print(f'UCALL {arm} {v / 10:8.1f} {k.split("_x25")[0]} :: {name}')
        for name, v in u[2].most_common(14): print(f'UCHAIN {arm} {v / 10:8.1f} {k.split("_x25")[0]} :: {name}')
    top('DSO', dso, 8); top('ENTRY', entry, 14); top('SYSFROM', caller, 25); top('SELFU', leafu, 40); top('SELFK', leafk, 15); top('INCL', incl, 90)
