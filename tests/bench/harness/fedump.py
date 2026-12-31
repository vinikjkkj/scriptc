# LAB (ram10): what the kept code of the forEach site looks like, and every untyped array-method invoke in the program. fedump.py <dir>
import glob,re,sys,os,collections as C
files=[f for f in glob.glob(sys.argv[1]+'/**/*',recursive=True) if os.path.isfile(f)]
print('FILES',[(os.path.basename(f),os.path.getsize(f)) for f in files][:20])
FUNCS={}; per=C.defaultdict(C.Counter)
METH=('forEach','map','filter','some','every','find','findIndex','reduce','flatMap')
for f in files:
    if not f.endswith(('.c','.ll')): continue
    ll=f.endswith('.ll'); L=open(f,errors='replace').read().split('\n')
    strs={}
    if ll:
        for l in L:
            m=re.match(r'(@[\w.$"]+) = .*c"([A-Za-z]+)\\00"',l)
            if m and m[2] in METH: strs[m[1]]=m[2]
    cur=None; start=0
    for i,l in enumerate(L):
        if ll and l.startswith('define '):
            m=re.search(r'@"?([\w$.]+)"?\(',l); cur=m[1] if m else None; start=i; continue
        if not ll and l[:1].isalpha():
            m=re.match(r'^[A-Za-z][^=;(]*?\b(sc_[\w$]+)\([^;]*\)\s*\{',l)
            if m: cur=m[1]; start=i; continue
        if l[:1]=='}':
            if cur: FUNCS[cur]=(f,start,i,L)
            cur=None; continue
        if cur and 'invoke' in l:
            if ll:
                for t in re.findall(r'@[\w.$"]+',l):
                    if t in strs: per[strs[t]][cur]+=1
            else:
                for m in METH:
                    if f'"{m}"' in l: per[m][cur]+=1
    print('STRS',len(strs))
for m in METH:
    print(f'SITES {m} total={sum(per[m].values())} functions={len(per[m])}')
    for fn,n in sorted(per[m].items()): print(f'SITE {m} {n} {fn[:110]}')
def dump(pat,cap):
    for k,(f,a,b,L) in FUNCS.items():
        if re.search(pat,k):
            print(f'==== {k} {os.path.basename(f)} lines={b-a}')
            body=L[a:b+1]
            hits=[i for i,l in enumerate(body) if 'invoke' in l or 'closure' in l or 'i4awza' in l]
            if b-a>cap:
                want=set()
                for h in hits:
                    if 'i4awza' in body[h] or 'invoke' in body[h]: want|=set(range(max(0,h-25),min(len(body),h+12)))
                for i in sorted(want): print(f'  {i}: {body[i][:220]}')
            else:
                for l in body: print('  '+l[:220])
for m in ('map','some','filter','find'):
    print(f'NAMES {m}: '+' '.join(sorted(re.sub(r'^sc_(f|cr|mc|cm|g)_(_x25_)*','',k)[:60] for k in per[m])))
dump(r'm450_BaseConnection_execute_x25_0_x25_ns\$b$',150)
