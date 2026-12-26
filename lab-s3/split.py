# split.py lo.out hi.out rows: instructions per row by category and by function, and calls per row
import sys,re,collections
def parse(p):
    names={};cur=None;callee=None;self_=collections.Counter();calls=collections.Counter();pend=None
    def nm(x):
        m=re.match(r'\((\d+)\)(?: (.*))?$',x)
        if not m: return x
        if m.group(2): names[m.group(1)]=m.group(2)
        return names.get(m.group(1),x)
    for l in open(p,errors='replace'):
        if l.startswith('fn='): cur=nm(l[3:].strip())
        elif l.startswith('cfn='): callee=nm(l[4:].strip())
        elif l.startswith('calls='): pend=int(l[6:].split()[0])
        elif l[:1] and (l[0].isdigit() or l[0] in '+-*'):
            q=l.split();v=int(q[1]) if len(q)>1 else 0
            if pend is None: self_[cur]+=v
            else: calls[callee]+=pend;pend=None
    return self_,calls
(a,ac),(b,bc),n=parse(sys.argv[1]),parse(sys.argv[2]),float(sys.argv[3])
S={k:(b[k]-a.get(k,0))/n for k in b};C={k:(bc[k]-ac.get(k,0))/n for k in bc}
CAT=[('refcount: retain/release',r'release|retain'),('allocator',r'malloc|free|calloc|realloc|_int_|cyc_alloc|cyc_free|unlink_chunk'),
     ('allocation: runtime constructors',r'_new\b|_new_|_new$|alloc'),('string decode/build',r'str|utf|decode'),('dyn runtime',r'scr_dyn'),
     ('memcpy/memset/memcmp',r'mem(cpy|set|cmp|move)'),('program functions',r'^sc_'),('other runtime/libc',r'.')]
cat=collections.Counter()
for k,v in S.items():
    for name,p in CAT:
        if re.search(p,k or ''): cat[name]+=v;break
print('total Ir/row',round(sum(S.values())))
for k,v in cat.most_common(): print(f'  {v:8.0f} {k}')
print('functions (Ir/row, calls/row)')
for k,v in sorted(S.items(),key=lambda kv:-kv[1])[:30]: print(f'  {v:8.0f} {C.get(k,0):7.2f} {k[:100]}')
print('closure/box/alloc calls per row')
for k,v in sorted(C.items(),key=lambda kv:-kv[1]):
    if re.search(r'closure|box|alloc|_new|malloc',k or '') and v>0.4: print(f'  {v:7.2f} {k[:90]}')
