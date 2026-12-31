# LAB (ram10): the forEach site split into machinery / body / view sync / rest, and every array-callback runner in the samples. argv as ledger.py (burst).
import sys,os,glob,re,collections as C
src=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'ledger.py')).read()
exec(src[:src.index('SYS=C.defaultdict')])
BODY=('fn_i4awza_0','sc_dfk_8rb29q')
def part(s):
    names=[x[0] for x in s]
    e=next((i for i,n in enumerate(names) if 'm450_BaseConnection_execute_x25_0_x25_ns' in n and n.endswith('$b')),None)
    if e is None or e==0 or names[e-1]!='scr_dyn_invoke': return None
    inner=names[:e-1]
    cb=any(n=='dyn_call_cb' for n in inner)
    if cb and any('fn_i4awza_0' in n or n.startswith('sc_dfk_') for n in inner): return 'site: callback body and its thunk'
    if cb: return 'site: runner per element (index box, scr_dyn_call)'
    if any('dyn_view_impl' in n for n in inner): return 'site: dyn view sync of the values (once per call, O(n))'
    if any(n.startswith('sc_') for n in inner): return 'another invoke of execute (compiled callee)'
    return 'site: invoke loop itself (hole test, truthy, unsymbolized leaves)'
def runner(s):
    names=[x[0] for x in s]
    if not any(n=='dyn_call_cb' for n in names): return None
    i=next(i for i,n in enumerate(names) if n=='dyn_call_cb')
    return next((n for n in names[i:] if n.startswith('sc_') and not n.startswith('sc_dfk')),'(runtime)')
def tally(f):
    p=C.Counter(); r=C.Counter()
    for s in samples(f):
        if not s or oursown(s)[0] in ('gc','kernel'): continue
        k=part(s)
        if k: p[k]+=PER
        k=runner(s)
        if k: r[k]+=PER
    return p,r
n1,n2=int(sys.argv[6]),int(sys.argv[7]); P=[]; R=[]
for rep in range(1,9):
    f1,f2=(f'{pdir}/perf-cand-{n}-{rep}.script.gz' for n in (n1,n2))
    if not (os.path.exists(f1) and os.path.exists(f2)): continue
    a,b=tally(f1),tally(f2)
    P.append({k:(b[0][k]-a[0][k])/(n2-n1) for k in set(a[0])|set(b[0])}); R.append({k:(b[1][k]-a[1][k])/(n2-n1) for k in set(a[1])|set(b[1])})
for lab,X in (('PART',P),('RUNNER',R)):
    for v,k in sorted(((sum(x.get(k,0) for x in X)/len(X),k) for k in {k for x in X for k in x}),reverse=True):
        if v>=1: print(f'{lab} {v:.0f} [{min(x.get(k,0) for x in X):.0f},{max(x.get(k,0) for x in X):.0f}] {k[:110]}')
