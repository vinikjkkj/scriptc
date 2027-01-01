# LAB (ram10): send_1to1 CPU by owner, ours beside Node (cpucore's owner rules, by SOURCE FILE on both sides).
#   ledger.py <perf-dir> <modmap> <c-build-dir> <period-us> burst <n1> <n2> | paced <result-dirs...>
# modmap: "LABMOD m<N> <file>" lines from the compiler build. A sample: kernel, collector, toPacket, else the innermost app or driver module.
import gzip,re,sys,os,glob,collections as C
pdir,modmap,cdir,PER=sys.argv[1],sys.argv[2],sys.argv[3],float(sys.argv[4]); mode=sys.argv[5]
MODS={}
for l in open(modmap,errors='replace'):
    m=re.search(r'LABMOD (m\d+) (\S+)',l)
    if m: MODS[m[1]]=m[2]
def samples(f):
    cur=None
    for l in gzip.open(f,'rt',errors='replace'):
        if not l.strip():
            if cur: yield cur
            cur=None
        elif l[0] not in ' \t':
            if cur: yield cur
            cur=[]
        else:
            p=l.split(None,1)
            if len(p)<2 or cur is None: continue
            m=re.match(r'(.*) \((.*)\)\s*$',p[1])
            if not m: continue
            cur.append((re.sub(r'\+0x[0-9a-f]+$','',m.group(1)),os.path.basename(m.group(2)),'kernel' in m.group(2)))
    if cur: yield cur
# parents of the hashed closure names, from the kept C
DEF=re.compile(r'^[A-Za-z][^=;(]*?\b(sc_[A-Za-z0-9_$]+)\([^;]*\)\s*\{'); REF=re.compile(r'sc_f__x25_fn_([a-z0-9]{6})_')
PAR=C.defaultdict(C.Counter); NC=0
for f in glob.glob(cdir+'/**/*.c',recursive=True)+glob.glob(cdir+'/**/*.ll',recursive=True):
    cur=None
    for l in open(f,errors='replace'):
        if f.endswith('.ll'):
            if l.startswith('define '):
                m=re.search(r'@"?(sc_[A-Za-z0-9_$]+)"?\(',l); cur=m[1] if m else None; NC+=1; continue
        elif l[0].isalpha():
            m=DEF.match(l)
            if m: cur=m[1]; NC+=1; continue
        if l[0]=='}': cur=None; continue
        if cur and 'sc_f__x25_fn_' in l:
            for h in REF.findall(l):
                if f'_fn_{h}_' not in cur: PAR[h][cur]+=1
OURS=re.compile(r'^sc_(?:f|cr|mc|cm|g)_(.*)$'); MOD=re.compile(r'^(?:_x25_)*_?(m\d+)_(.*)$'); FN=re.compile(r'fn_([a-z0-9]{6})_')
def clean(n): return re.sub(r'(_x25_\w+)+$','',re.sub(r'(\$\w+)+$','',n))
def srcfile(name,seen=()):
    m=OURS.match(name)
    if not m: return None
    mm=MOD.match(m[1]) or re.search(r'_(m\d+)_(.*)$',m[1])
    if mm: return MODS.get(mm[1]),clean(mm[2])
    h=FN.search(m[1])
    if h and h[1] not in seen:
        for p,_ in PAR.get(h[1],C.Counter()).most_common(4):
            r=srcfile(p,seen+(h[1],))
            if r: return r
    return None
def nodefile(f,name):
    f=re.sub(r'^.*?/provenance/e224afef[0-9a-f]*/','mysql2/',f)
    f=re.sub(r'^.*?/(bench-work/app/tree|wt)/','',f)
    if name=='toPacket' or re.search(r'mysql2/lib/packets/(execute|typed_parameter|encode_parameter)\.js',f): return 'toPacket'
    if 'mysql2/' in f:
        return 'myr' if re.search(r'parsers/|packet_parser|column_definition|resultset_header|packets/packet\.js',f) else 'myc'
    if 'lru.min' in f or 'lru-cache' in f: return 'myc'
    if re.search(r'store-(mysql|redis|postgres)',f): return 'store'
    if re.search(r'node_modules/(ioredis|redis-parser|redis-errors|denque|standard-as-callback|cluster-key-slot|@ioredis/commands|pg|pg-pool|pg-protocol|pg-types|pg-int8|postgres-array|postgres-date|postgres-interval|postgres-bytea|pgpass)/',f): return 'drv'
    if 'provenance/' in f and re.search(r'/packages/pg[-/]|/provenance/[0-9a-f]+/(lib/(redis|cluster|connectors|Command|DataHandler|Pipeline|utils|autoPipelining|transaction|SubscriptionSet|ScanStream)|src/(parser|serializer|buffer-)|index\.js)',f): return 'drv'
    if 'spec/proto' in f or 'protobuf' in f or 'signal/session/encoding' in f or 'util/protoscan' in f: return 'proto'
    if re.search(r'crypto/|/locks/|SharedExclusiveGate|StoreLock|signal/session/Signal',f): return 'sigc'
    if re.search(r'transport/(binary|noise|keepalive|stream|Wa|node/(WaNode|query))',f): return 'wire'
    if re.search(r'bench-messaging|fake-server',f): return 'bench'
    # a compiled third-party package keeps its lockfile digest as the directory name: the package name is not in the path
    if 'npm-trees/sha512-' in f: return 'drv'
    return 'pipe'
GC=r'scr_collect_cycles|scr_cycle_collect|scr_cyc_pr_|scr_scan_black|_visit_fn|_trace$|^sc_rtrace_|^sc_trace_|scr_mark_gray|scr_cyc_mg_'
UNH=C.Counter()
def oursown(s):
    if s[0][2]: return 'kernel',None
    names=[x[0] for x in s]
    if any(re.search(GC,n) for n in names): return 'gc',None
    for n in names:
        if 'Execute_toPacket' in n: return 'toPacket','toPacket'
    for n in names:
        if n.startswith('sc_'):
            r=srcfile(n)
            if r and r[0]: return nodefile(r[0],r[1]),r[1]+' @'+'/'.join(r[0].split('/')[-2:])
            if r is None and OURS.match(n): UNH[n]+=1
        if n.startswith('scr_http'): return 'http',None
        if n.startswith('scr_ws'): return 'wire',None
    if any(re.search(r'scr_loop|scr_net|scr_timer|epoll|scr_tls',z) for z in names): return 'loop',None
    return 'un',None
NODE=re.compile(r'^JS:[\^*~+]*(.*?) ((?:file://)?/[^:]+|node:[^:]+):\d+:\d+')
def nodeown(s):
    if s[0][2]: return 'kernel',None
    names=[x[0] for x in s]
    if any(re.search(r'Scavenge|MarkCompact|CollectGarbage|ConcurrentMarking|Sweeper|MinorMark|MinorGC',n) for n in names): return 'gc',None
    for n in names:
        if re.search(r'^JS:\S*toPacket .*mysql2',n): return 'toPacket','toPacket'
    for n in names:
        m=NODE.match(n)
        if m and not m[2].startswith('node:') and not re.search(r'/(tsx|esbuild|get-tsconfig)/',m[2]):
            f=m[2].replace('file://',''); nm=m[1].split('.')[-1]
            return nodefile(f,nm),nm+' @'+'/'.join(f.split('/')[-2:])
        if re.search(r'node:_http_|llhttp|node::http_parser|Parser::on_',n): return 'http',None
    if any(re.search(r'node:net|stream_base|uv__stream|uv__io|uv_run|node:internal/timers|uv__run_timers',n) for n in names): return 'loop',None
    return 'un',None
NAMES={'drv':'database driver library (ioredis, pg)','toPacket':'mysql2 Execute.toPacket','myr':'mysql2 reading results','myc':'mysql2 connection, pool, prepare, promises','store':'zapo store package',
 'proto':'protobuf + signal session codec','sigc':'signal/message crypto and locks','pipe':'zapo pipeline','wire':'binary node, noise, websocket','http':'HTTP','bench':'bench app (the harness program)',
 'loop':'loop, timers, sockets (no owner)','gc':'collector / GC','kernel':'kernel','un':'no owner'}
SYS=C.defaultdict(C.Counter)
def syscall(s):
    names=[x[0] for x in s]
    if any('page_fault' in n or 'handle_mm_fault' in n for n in names): return 'page fault'
    for n in names:
        m=re.match(r'(?:__x64_sys_|__do_sys_|__se_sys_|__sys_|ksys_)(\w+)',n)
        if m: return m[1]
    for k in ('irq','softirq','apic','finish_task_switch','schedule'):
        if any(k in n for n in names): return k
    return 'other '+names[0][:30]
def tally(f,arm):
    fn=nodeown if arm=='node' else oursown; o=C.Counter(); t=C.Counter()
    for s in samples(f):
        if not s: continue
        k,top=fn(s); o[k]+=PER
        if k=='kernel': o['#'+syscall(s)]+=PER
        if top: t[k,top]+=PER
    return o,t
arms=('cand','node'); res={a:[] for a in arms}; tops={a:C.Counter() for a in arms}
if mode=='burst':
    n1,n2=int(sys.argv[6]),int(sys.argv[7])
    for a in arms:
        for r in range(1,9):
            f1,f2=(f'{pdir}/perf-{a}-{n}-{r}.script.gz' for n in (n1,n2))
            if not (os.path.exists(f1) and os.path.exists(f2)): continue
            o1,t1=tally(f1,a); o2,t2=tally(f2,a)
            res[a].append({k:(o2[k]-o1[k])/(n2-n1) for k in set(o1)|set(o2)})
            for k in set(t1)|set(t2): tops[a][k]+=(t2[k]-t1[k])/(n2-n1)
            print(f'REP {a} {r}: samples-us/msg marginal={sum(v for k,v in res[a][-1].items() if k[0]!='#'):.0f}')
else:
    for d in sys.argv[6:]:
        txt=open(d+'/result-summary.txt',errors='replace').read()
        for a in arms:
            tag='all' if a=='cand' else 'node'
            m=re.search(rf'^RUN {tag}: exit=(\d+) msgs=(\d+).*?sched=(\d+)ms',txt,re.M)
            fs=glob.glob(f'{d}/result/perf-{tag}.script.gz')
            if not (m and fs): print(f'MISSING {tag} in {d}'); continue
            n=int(m[2]); o,t=tally(fs[0],a)
            res[a].append({k:v/n for k,v in o.items()})
            for k,v in t.items(): tops[a][k]+=v/n
            print(f'REP {a} {os.path.basename(d)}: msgs={n} exit={m[1]} sched us/msg={int(m[3])*1000/n:.0f} samples us/msg={sum(v for k,v in res[a][-1].items() if k[0]!='#'):.0f}')
tot={a:sum(sum(v for k,v in r.items() if k[0]!='#') for r in res[a])/max(1,len(res[a])) for a in arms}
prov=C.defaultdict(list)
for f in MODS.values():
    m=re.search(r'provenance/([0-9a-f]{8})[0-9a-f]*/(.*)',f)
    if m: prov[m[1]].append(m[2])
for k,v in prov.items(): print(f'PROV {k} files={len(v)} {v[:3]}')
print(f'modules mapped={len(MODS)} c-functions={NC} hashed-parents={len(PAR)} unresolved={len(UNH)} {UNH.most_common(5)}')
print(f'LEDGER {mode} total us/msg ours={tot["cand"]:.0f} node={tot["node"]:.0f} gap={tot["cand"]-tot["node"]:+.0f} reps={len(res["cand"])}/{len(res["node"])}')
rows=[]
for k in NAMES:
    v={a:[r.get(k,0) for r in res[a]] or [0] for a in arms}
    mu={a:sum(v[a])/len(v[a]) for a in arms}
    rows.append((mu['cand']-mu['node'],k,mu,v))
print('LEDGER owner | ours [range] | node [range] | ours-node | % of our msg')
for gap,k,mu,v in sorted(rows,reverse=True):
    print(f'LEDGER {NAMES[k]} | {mu["cand"]:.0f} [{min(v["cand"]):.0f},{max(v["cand"]):.0f}] | {mu["node"]:.0f} [{min(v["node"]):.0f},{max(v["node"]):.0f}] | {gap:+.0f} | {100*gap/max(1,tot["cand"]):+.1f}')
for a in arms:
    for k in ('drv','pipe','myc','store','myr','toPacket','proto','sigc','wire','bench'):
        n=max(1,len(res[a]))
        top=sorted(((v/n,x) for (o,x),v in tops[a].items() if o==k),reverse=True)[:8]
        print(f'TOP {a} {k}: '+', '.join(f'{x}={v:.0f}' for v,x in top))
keys=sorted({k for a in arms for r in res[a] for k in r if k[0]=='#'})
kr=[]
for k in keys:
    m={a:sum(r.get(k,0) for r in res[a])/max(1,len(res[a])) for a in arms}; kr.append((abs(m['cand']-m['node']),k,m))
for _,k,m in sorted(kr,reverse=True)[:12]: print(f'KERNEL {mode} {k[1:]}: ours={m["cand"]:.0f} node={m["node"]:.0f}')
