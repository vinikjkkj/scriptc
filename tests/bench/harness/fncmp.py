import re,sys,collections,os,hashlib
BLIND=[]
def load(p):
    t=open(p,encoding='utf-8',errors='replace').read()
    llvm=os.environ.get('CEMIT_BE')=='llvm'
    # C comments only, and never inside a literal ("*/*" once swallowed every body up to the next comment end); the .ll has none
    if not llvm: t=re.sub(r'("(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\')|/\*.*?\*/',lambda m:m[1] or '',t,flags=re.S)
    t=re.sub(r'\b(sc_t|sc_ul|sc_l_|sc_lbl)\d+',r'\1N',t)
    if llvm:
        t=re.sub(r'^[ \t]*;.*$','',t,flags=re.M)
        t=re.sub(r'![0-9]+','!N',t); t=re.sub(r'#[0-9]+','#N',t)
        t=re.sub(r'(@[A-Za-z_.$]*?)[0-9]+\b',r'\1N',t)
    # line by line, so that nothing about an opening line (a trailing `; comment` once hid two bodies in three) can lose a body: an llvm body
    # opens at `define `, a C one at a column-0 line that names a parameter list and ends in `{`; both close at a column-0 `}`
    opens=(lambda l: l.startswith('define ')) if llvm else (lambda l: l[:1] not in ('',' ','\t','#','/','}') and re.search(r'\w\)?\(.*\)\s*\{\s*(//.*)?$',l) is not None)
    d=collections.Counter(); body=None; name=None; lost=[]
    for l in t.split('\n'):
        if opens(l):
            if body is not None: lost.append(body[0])
            m=re.search(r'@"?([^"(\s]+)"?\(' if llvm else r'\b(\w+)\)?\(',l)
            name=m[1] if m else '?'; body=[l]
        elif body is not None:
            body.append(l)
            if l.startswith('}'):
                d[(name,'\n'.join(body))]+=1; body=None
    if body is not None: lost.append(body[0])
    # the other count is made without the scan: llvm's `define` lines, C's closing braces alone on a line (a table or a type closes with `};`)
    want=len(re.findall(r'^define ' if llvm else r'^\}[ \t]*$',t,re.M))
    got=sum(d.values())
    print('CEMIT COVER',sys.argv[3],os.path.basename(p),'bodies=%d %s=%d distinct=%d'%(got,'define_lines' if llvm else 'closing_lines',want,len(d)))
    if got!=want or lost:
        BLIND.append(os.path.basename(p))
        print('CEMIT BLIND',sys.argv[3],os.path.basename(p),'unclosed=%d'%len(lost))
        for h in lost[:5]: print('CEMIT UNSEEN',sys.argv[3],h[:200])
    return d,len(t.splitlines())
a,na=load(sys.argv[1]); b,nb=load(sys.argv[2]); tag=sys.argv[3]
A=a; B=b
oa=sorted({n for n,_ in A-B}); ob=sorted({n for n,_ in B-A})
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
# every differing function, numbering of dyn closures masked
norm=lambda s: re.sub(r'fn_[a-z0-9]{6}_|(?<=%fn\.)[a-z0-9]{6}(?=\.)',lambda m: 'fn_H_' if m[0][:3]=='fn_' else 'H',re.sub(r'(anykey|sc_dclm_|sc_dc_fn_|sc_dcl_|sc_lit_)\d+',r'\1N',s))
def bag(d):
    c=collections.Counter()
    for (_,s),n in d.items(): c[norm(s)]+=n
    return c
xa,xb=bag(a),bag(b); ra=sorted((xa-xb).elements()); rb=sorted((xb-xa).elements())
head=lambda s: s.split('\n',1)[0][:150]
# PLANT (positive control): one closure equal on both sides gets a new name hash and one changed statement; the masked count must grow by one
pick=next((s for _,s in sorted(b) if re.search(r'fn_[a-z0-9]{6}_',s.split('\n',1)[0]) and ('return ' in s or ' ret ' in s) and norm(s) in xa),None)
if pick is not None:
    bad=re.sub(r'fn_[a-z0-9]{6}_','fn_zzzzzz_',pick).replace('return ','return 1 + ',1).replace(' ret ',' ret 1 + ',1)
    ren=re.sub(r'fn_[a-z0-9]{6}_','fn_zzzzzz_',pick)
    for name,new in (('renamed only',ren),('renamed and changed',bad)):
        xp=xb-collections.Counter([norm(pick)])+collections.Counter([norm(new)])
        print('CEMIT PLANT',tag,name,'only_base=%d only_cand=%d'%(len(list((xa-xp).elements())),len(list((xp-xa).elements()))))
# every differing body by name and digest: two runs' deltas are compared line by line
be=os.environ.get('CEMIT_BE','c')
for sign,rows in (('-',ra),('+',rb)):
    for s in rows:
        n=re.search(r'@"?([\w.$%]+)|\b(sc_[\w$]+)\)?\(|\b(main)\(',s.split('\n',1)[0])
        print('CEMIT H',tag,be,sign,hashlib.sha1(s.encode('utf-8','replace')).hexdigest()[:16],re.sub(r'fn_[a-z0-9]{6}_','fn_H_',(n[1] or n[2] or n[3]) if n else '?')[:120])
print('CEMIT MASKED',tag,'only_base=%d only_cand=%d'%(len(ra),len(rb)))
for s in ra[:30]: print('CEMIT MB',tag,head(s))
for s in rb[:30]: print('CEMIT MC',tag,head(s))
na_={head(s):s for s in ra}
shown=0
for s in rb:
    o=na_.get(head(s))
    if o is None or shown>=8: continue
    shown+=1
    for l in list(difflib.unified_diff(o.split('\n'),s.split('\n'),lineterm='',n=2))[:30]: print('CEMIT ML',tag,l[:200])
if BLIND: sys.exit('CEMIT RED: not every body was compared in '+' '.join(BLIND))
