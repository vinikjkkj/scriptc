# LAB (ram10): the functions of one owner (myc = mysql2 connection/pool/execute), ours beside Node, self and with callees. Same argv as ledger.py.
# self = samples whose INNERMOST app/driver frame is the function (runtime helpers it calls are inside); incl = the function anywhere on the stack.
import sys,os,glob,re,collections as C
src=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'ledger.py')).read()
exec(src[:src.index('SYS=C.defaultdict')])
OWN='myc'
def key(f,n): return n+' @'+'/'.join(f.split('/')[-2:])
def frames_ours(s):
    for x in s:
        if x[0].startswith('sc_'):
            r=srcfile(x[0])
            if r and r[0]: yield nodefile(r[0],r[1]),key(r[0],r[1])
def frames_node(s):
    for x in s:
        m=NODE.match(x[0])
        if m and not m[2].startswith('node:') and not re.search(r'/(tsx|esbuild|get-tsconfig)/',m[2]):
            f=m[2].replace('file://',''); n=m[1].split('.')[-1]; yield nodefile(f,n),key(f,n.lstrip("'~*^+") or '(anon)')
KINDS=(('refcount',r'retain|release|_drop_ref|_decref|_incref|scr_rc_'),('untyped get/set',r'scr_dyn_obj|dyn_key|dyn_get|dyn_set|member_get|obj_get|key_get|obj_put|set_proto|dynGet|dynSet'),
 ('box/convert',r'box|to_dyn|from_dyn|scr_dyn_new|convert|^sc_conv|_adapt|^sc_td_|^sc_ck_'),('untyped call',r'scr_dyn_call|scr_dyn_invoke|dyn_apply|dyncall'),('alloc/free',r'malloc|^free$|cfree|realloc|calloc|scr_cyc_alloc|_int_free|^scr_.*_free'),
 ('strings/bytes',r'str|utf8|memcpy|memmove|memset|memcmp|memchr|bytes|buf'),('promise',r'promise|coro|resume|await|microtask'),('compiled code',r'^sc_'))
def kind(s,arm):
    n=s[0][0]
    if arm=='node': return 'builtins' if n.startswith('Builtins') else 'JS' if n.startswith('JS:') else 'v8 runtime/other'
    for k,p in KINDS:
        if re.search(p,n): return k
    return 'runtime other'
def tally(f,arm):
    fr=frames_node if arm=='node' else frames_ours; cl=nodeown if arm=='node' else oursown
    sf=C.Counter(); inc=C.Counter(); kd=C.Counter(); tot=0
    for s in samples(f):
        if not s: continue
        k,_=cl(s)
        if k=='kernel' or k=='gc': continue
        fs=list(fr(s))
        for x in {x for o,x in fs if o==OWN}: inc[x]+=PER
        if k==OWN:
            tot+=PER
            if fs: sf[fs[0][1]]+=PER; kd[fs[0][1],kind(s,arm)]+=PER; kd['*',kind(s,arm)]+=PER
            if fs and arm=='cand' and re.match(r'(BaseConnection_execute|Command_execute|BaseConnection_handlePacket) ',fs[0][1]):
                kd['S'+fs[0][1],s[0][0][:70]]+=PER
                inner=[x[0] for x in s]; j=next((i for i,x in enumerate(inner) if x.startswith('sc_')),len(inner))
                kd['V'+fs[0][1],' < '.join(n[:45] for n in inner[max(0,j-3):j+1])]+=PER
            else: sf['(no frame)']+=PER
    return sf,inc,kd,C.Counter(t=tot)
arms=('cand','node'); res={a:[] for a in arms}
if mode=='burst':
    n1,n2=int(sys.argv[6]),int(sys.argv[7])
    for a in arms:
        for r in range(1,9):
            f1,f2=(f'{pdir}/perf-{a}-{n}-{r}.script.gz' for n in (n1,n2))
            if not (os.path.exists(f1) and os.path.exists(f2)): continue
            x,y=tally(f1,a),tally(f2,a)
            res[a].append([{k:(y[i][k]-x[i][k])/(n2-n1) for k in set(x[i])|set(y[i])} for i in range(4)])
else:
    for d in sys.argv[6:]:
        txt=open(d+'/result-summary.txt',errors='replace').read()
        for a in arms:
            tag='all' if a=='cand' else 'node'
            m=re.search(rf'^RUN {tag}: exit=(\d+) msgs=(\d+)',txt,re.M); fs=glob.glob(f'{d}/result/perf-{tag}.script.gz')
            if m and fs: res[a].append([{k:v/int(m[2]) for k,v in c.items()} for c in tally(fs[0],a)])
def mean(a,i,k): return sum(r[i].get(k,0) for r in res[a])/max(1,len(res[a]))
print(f'FUNC {mode} reps={len(res["cand"])}/{len(res["node"])} owner total ours={mean("cand",3,"t"):.0f} node={mean("node",3,"t"):.0f}')
for a in arms:
    ks={k for r in res[a] for k in r[1]}|{k for r in res[a] for k in r[0]}
    for k in sorted(ks,key=lambda k:-max(mean(a,0,k),mean(a,1,k)/10)):
        sf,inc=mean(a,0,k),mean(a,1,k)
        if sf<4 and inc<40: continue
        kinds=sorted(((mean(a,2,x),x[1]) for x in {x for r in res[a] for x in r[2]} if x[0]==k),reverse=True)[:4]
        print(f'FUNC {mode} {a} self={sf:.0f} incl={inc:.0f} {k} | '+', '.join(f'{n} {v:.0f}' for v,n in kinds if v>=3))
    kinds=sorted(((mean(a,2,x),x[1]) for x in {x for r in res[a] for x in r[2]} if x[0]=='*'),reverse=True)
    print(f'FUNC {mode} {a} KINDS '+', '.join(f'{n} {v:.0f}' for v,n in kinds))
for tag,label in (('S','SYM'),('V','VIA')):
    for k in sorted({x[0] for r in res['cand'] for x in r[2] if x[0][0]==tag}):
        top=sorted(((mean('cand',2,x),x[1]) for x in {x for r in res['cand'] for x in r[2]} if x[0]==k),reverse=True)[:16]
        for v,n in top: print(f'{label} {mode} {k[1:].split()[0]} {v:.0f} {n}')
