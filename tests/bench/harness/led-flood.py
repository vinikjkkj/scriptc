# led.py <data-dir>: us a paced message by owner, per store x direction, store minus memory, Node beside (cpucore's method, owners by source path)
import gzip,re,sys,os,glob,json,collections as C
D=sys.argv[1]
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
CDEF=re.compile(r'^[A-Za-z][^=;(]*?\b(sc_[A-Za-z0-9_$]+)\([^;]*\)\s*\{(?:\s*/\* (.*?):\d+ \*/)?')
REF=re.compile(r'sc_f__x25_fn_([a-z0-9]{6})_')
FN=re.compile(r'fn_([a-z0-9]{6})_')
def srcmap(c):
    M={}; P=C.defaultdict(C.Counter); cur=None
    for l in gzip.open(c,'rt',errors='replace'):
        if l[:1].isalpha():
            m=CDEF.match(l)
            if m:
                cur=m[1]
                if m[2]: M[cur]=m[2]
                continue
        if l[:1]=='}': cur=None; continue
        if cur and 'sc_f__x25_fn_' in l:
            for h in REF.findall(l):
                if f'_fn_{h}_' not in cur: P[h][cur]+=1
    return M,{h:[k for k,_ in v.most_common(4)] for h,v in P.items()}
MOD=re.compile(r'_m(\d+)_')
def modpaths(M):
    # a module's path = the commonest path of its non-closure functions
    T=C.defaultdict(C.Counter)
    for f,p in M.items():
        m=MOD.search(f)
        if m and 'fn_' not in f: T[m[1]][p]+=1
    return {k:v.most_common(1)[0][0] for k,v in T.items()}
def short(p): return re.sub(r'^.*/bench-work/|^.*/provenance/','',p)
def modmap(c):
    m={}
    for l in open(glob.glob(os.path.dirname(c)+'/*.build.log')[0],errors='replace'):
        g=re.match(r'\[modmap\] m(\d+)\. (.*)$',l.strip())
        if g:
            if m.setdefault(g[1],g[2])!=g[2]: raise SystemExit('module map not stable: m'+g[1])
    return m
SHA=re.compile(r'/npm-trees/sha512-([0-9a-f]+)/')
def shas(c): return {SHA.search(p)[1] for p in modmap(c).values() if SHA.search(p)}
class Prog:
    def __init__(s,c,st,base):
        M,s.P=srcmap(c); s.mod=modmap(c); s.cache={}; s.unh=C.Counter()
        s.driver=shas(c)-base; s.name='driver ('+{'redis':'ioredis','postgres':'pg'}.get(st,st)+')' 
    def path(s,fn,seen=()):
        if fn in s.cache: return s.cache[fn]
        r=None
        h=FN.search(fn)
        if h:
            for p in s.P.get(h[1],[]):
                g=FN.search(p)
                if g and g[1] in seen: continue
                r=s.path(p,seen+(h[1],))
                if r: break
        else:
            m=MOD.search(fn)
            r=s.mod.get(m[1]) if m else None
        s.cache[fn]=r
        return r
def classify(p,pg=None):
    p=p.replace('file://','')
    if '/compiler/ambient/' in p: return None
    g=SHA.search(p)
    if g:
        if pg and g[1] in pg.driver: return pg.name
        return 'ws (shared npm)' if g[1].startswith('56ca76f1') else 'other npm (in memory too)'
    m=re.search(r'/node_modules/((?:@[^/]+/)?[^/]+)/(?!.*/node_modules/)',p)
    if m and not m[1].startswith('@zapo-js') and m[1]!='zapo-js':
        n=m[1]
        if re.match(r'(ioredis|redis-|denque|cluster-key|@ioredis|standard-as-callback|lodash)',n): return 'driver (ioredis)'
        if re.match(r'(pg$|pg-|postgres-|pgpass|split2|xtend)',n): return 'driver (pg)'
        if re.match(r'better-sqlite3',n): return 'driver (sqlite) + engine'
        if n=='ws': return 'ws (shared npm)'
        if re.match(r'(tsx|esbuild|get-tsconfig)$',n): return None
        return 'other npm (in memory too)'
    if re.search(r'store-(redis|postgres|sqlite|mysql)',p): return 'store package (@zapo-js/store-*)'
    if re.search(r'fake-server|bench-messaging|messaging\.bench',p): return 'bench app'
    if re.search(r'spec/proto|/src/proto\.|protoscan|signal/session/encoding',p): return 'protobuf codec'
    if re.search(r'/src/(crypto|signal)/|Lock|SharedExclusiveGate',p): return 'zapo signal/crypto/locks'
    if re.search(r'/src/transport/',p): return 'zapo wire (binary node, noise, ws)'
    if re.search(r'/src/(store|infra)/',p): return 'zapo store layer (core)'
    return 'zapo pipeline (rest of core)'
GC=r'scr_collect_cycles|scr_cycle_collect|scr_cyc_pr_|scr_scan_black|_visit_fn|_trace$|^sc_rtrace_|^sc_trace_|scr_mark_gray|scr_cyc_mg_'
def native(n,dso):
    if re.match(r'sqlite3|vdbe|btree|pager|pcache|unix[A-Z]',n) or re.match(r'(better_sqlite3\.node|libsqlite)',dso): return 'driver (sqlite) + engine'
    return None
def oursown(pg,s):
    if s[0][2]: return 'kernel'
    if any(re.search(GC,x[0]) for x in s): return 'cycle collector'
    for x in s:
        n=x[0]
        r=native(n,x[1])
        if r: return r
        if n.startswith('sc_'):
            p=pg.path(n)
            if p:
                c=classify(p,pg)
                if c: return c
            else: pg.unh[n[:50]]+=1
        elif re.match(r'scr_sqlite',n): return 'driver (sqlite) + engine'
    if any(re.search(r'scr_loop|scr_net|scr_timer|epoll|scr_tls|scr_ws',x[0]) for x in s): return 'loop, sockets (no owner)'
    return 'no owner'
NODE=re.compile(r'^JS:[\^*~+\x27]*(.*?) ((?:file://)?/[^:]+|node:[^:]+):\d+:\d+')
def nodeown(s):
    if s[0][2]: return 'kernel'
    if any(re.search(r'Scavenge|MarkCompact|CollectGarbage|ConcurrentMarking|Sweeper|MinorMark|MinorGC',x[0]) for x in s): return 'cycle collector'
    for x in s:
        r=native(x[0],x[1])
        if r: return r
        m=NODE.match(x[0])
        if m and not m[2].startswith('node:'):
            c=classify(m[2])
            if c: return c
    if any(re.search(r'node:net|stream_base|uv__stream|uv__io|uv_run|node:internal/timers|uv__run_timers',x[0]) for x in s): return 'loop, sockets (no owner)'
    return 'no owner'
def kind(l,native_):
    n=l[0]
    if l[2]: return 'kernel'
    if native_: return 'native engine'
    if re.search(r'retain|release|scr_cyc_on|free_dead|^sc_rel',n): return 'refcount'
    if re.search(r'malloc|calloc|realloc|memset|^cfree|^free|_int_|memalign|scr_cyc_alloc|scr_cyc_free|unlink_chunk',n): return 'alloc/free'
    if re.search(r'^scr_dyn_(obj|key|get|set|idx|has)|sc_dyn_key|scr_str_intern|scr_str_hash|bcmp|memcmp',n): return 'untyped get/set'
    if re.search(r'^scr_dyn_(invoke|call|this|fn|construct|typeof|instance)',n) or n.startswith('sc_dfk_') or n.startswith('sc_da_'): return 'untyped call'
    if re.search(r'^scr_dyn_new|^sc_td_|^sc_dc_|^sc_fd_|^sc_dm_',n): return 'box/convert'
    if re.search(r'scr_promise|scr_coro|scr_job|scr_async|scr_await|swapcontext|scr_fiber',n): return 'promise/coroutine'
    if re.search(r'scr_str|memcpy|memmove|memchr|scr_bytes|strlen|utf|scr_num',n): return 'strings/bytes'
    if n.startswith('sc_'): return 'compiled code'
    if re.search(r'sha|aes|x25519|fe_|ge_|mbedtls|curve|gcm|hmac|md_',n,re.I): return 'crypto primitives'
    return 'runtime/libc other'
# --- flood arms (LAB, viewlayout): argv[1] holds build-<store>/{program.c.gz,*.build.log} and res-<store>-<rep>/{result.txt,perf-*.script.gz}; us a frame by owner
def clean(n): return re.sub(r'^sc_(f|cr|mc|cm|g)_(_x25_)*_?','',re.sub(r'\$\w+','',n))[:70]
base=shas(f'{D}/build-messaging-memory/program.c.gz')
for st in ('redis','postgres','sqlite'):
    pg=Prog(f'{D}/build-messaging-{st}/program.c.gz',st,base)
    res=C.defaultdict(list); plain=C.defaultdict(list)
    for d in sorted(glob.glob(f'{D}/res-messaging-{st}-*')):
        rows=[json.loads(l[2:]) for l in open(f'{d}/result.txt',errors='replace') if l.startswith('F {')]
        for r in rows:
            arm=r['arm']
            if not r['ok']: print('INVALID',st,arm,d[-2:]); continue
            plain[arm].append(r)
            if not arm.endswith('-perf'): continue
            S=[s for s in samples(f"{d}/perf-{arm}-{r['size']}-{r['backlog']}.script.gz") if s]
            us=r['cpuMsFrame']*1000/len(S)
            c=C.Counter(); Fn=C.defaultdict(C.Counter); js=0; nodearm=arm.startswith('node')
            for s in S:
                if not nodearm:
                    o=oursown(pg,s); c[o]+=us
                    for x in s:
                        if x[0].startswith('sc_'):
                            p=pg.path(x[0]); Fn[o][clean(x[0])+'  ['+short(p or '?')[-45:]+']']+=us; break
                else:
                    o=nodeown(s); c[o]+=us; js+=any(x[0].startswith('JS:') for x in s)
                    for x in s:
                        g=NODE.match(x[0])
                        if g: Fn[o][g[1][-40:]+'  ['+g[2].split('/')[-1]+']']+=us; break
            if nodearm and js<0.2*len(S): print('UNSYMBOLIZED',st,arm,d[-2:]); continue
            res[arm].append((c,Fn,len(S)))
    mean=lambda arm,k: sum(x[0][k] for x in res[arm])/max(1,len(res[arm]))
    print(f"\n=== {st}: perf reps "+' '.join(f'{a}={len(v)}(samples {sum(x[2] for x in v)//max(1,len(v))})' for a,v in res.items()))
    print('untraced and perf cpu us/frame, peak MB: '+' | '.join(f"{a} {sum(r['cpuMsFrame'] for r in v)*1000/len(v):.0f} {sum(r['peakKb'] for r in v)/len(v)/1024:.0f}MB n={len(v)}" for a,v in plain.items()))
    owners=sorted(set().union(*[x[0].keys() for v in res.values() for x in v]),key=lambda k:-mean('ours-perf',k))
    print('owner | ours | node | ours-node | ours planted')
    for o in owners: print(f"{o} | {mean('ours-perf',o):.0f} | {mean('node-perf',o):.0f} | {mean('ours-perf',o)-mean('node-perf',o):+.0f} | {mean('ours-plant-perf',o):.0f}")
    print('total | '+' | '.join(f"{sum(mean(a,o) for o in owners):.0f}" for a in ('ours-perf','node-perf'))+f" | | {sum(mean('ours-plant-perf',o) for o in owners):.0f}")
    for arm in ('ours-perf','node-perf'):
        for o in [x for x in owners if x.startswith('driver')]:
            tot=C.Counter()
            for x in res[arm]: tot.update(x[1][o])
            print(f'-- {arm} ten largest functions of {o} (us/frame)')
            for k,v in tot.most_common(10): print(f'   {v/max(1,len(res[arm])):.1f}  {k}')
