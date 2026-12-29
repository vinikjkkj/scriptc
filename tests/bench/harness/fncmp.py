import re,sys,collections
def load(p):
    t=open(p,encoding='utf-8',errors='replace').read()
    t=re.sub(r'/\*.*?\*/','',t,flags=re.S)
    t=re.sub(r'\b(sc_t|sc_ul|sc_l_|sc_lbl)\d+',r'\1N',t)
    d=collections.Counter()
    if len(sys.argv)>4 and sys.argv[4]=='llvm':
        for m in re.finditer(r'^define [^\n]*?@([\w.$-]+)\(.*?^\}',t,re.M|re.S):
            d[(m[1],m[0])]=1
        return d,len(t.splitlines())
    for m in re.finditer(r'^[^\s#/][^\n;]*?\b(sc_\w+)\([^;\n]*\) \{[ \t]*\n.*?^\}',t,re.M|re.S):
        d[(m[1],m[0])]+=0; d[(m[1],m[0])]=1
    return d,len(t.splitlines())
a,na=load(sys.argv[1]); b,nb=load(sys.argv[2]); tag=sys.argv[3]
A=set(a); B=set(b)
oa=sorted({n for n,_ in A-B}); ob=sorted({n for n,_ in B-A})
# the same bodies with every number that follows a helper name's prefix folded: what stays different is not renumbering
def fold(x): return re.sub(r'((?:sc_|@|%)[A-Za-z_.]*?)\d+',r'\1N',x)
FA=collections.Counter(fold(s) for _,s in A); FB=collections.Counter(fold(s) for _,s in B)
del_=FA-FB; add=FB-FA
print('CEMIT FOLDED',tag,'only_base=%d only_cand=%d'%(sum(del_.values()),sum(add.values())))
for side,c in (('base',del_),('cand',add)):
    for s in sorted(c)[:60]: print('CEMIT FD',tag,side,s.split('\n')[0][:200])
print('CEMIT DIFF',tag,'functions base=%d cand=%d only_base=%d only_cand=%d lines %d %d'%(len(A),len(B),len(A-B),len(B-A),na,nb))
for n in oa[:12]: print('CEMIT D',tag,'base',n[:120])
for n in ob[:12]: print('CEMIT D',tag,'cand',n[:120])
import difflib
both=[n for n in oa if n in ob]
if both:
    n=both[0]; x=[s for k,s in A-B if k==n][0]; y=[s for k,s in B-A if k==n][0]
    for l in list(difflib.unified_diff(x.split('\n'),y.split('\n'),lineterm='',n=1))[:40]: print('CEMIT D',tag,'sample',l[:180])
for side,d in (('base',A),('cand',B)):
    for n,body in d:
        if re.search(r'readLive|getGroupMetadata|getChatMetadata',n):
            c=tuple(len(re.findall(x,body)) for x in (r'\bsc_dc_\w+\(',r'\bsc_td_\w+\(',r'view_narrow\w*\(',r'\bsc_rsm_\w+_view\('))
            if any(c): print('CEMIT FN',tag,side,n[:100],'dc=%d td=%d narrow=%d rsm=%d'%c)
