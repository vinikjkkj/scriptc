import re,sys
def load(f):
    d={}
    for l in open(f,errors='replace'):
        m=re.match(r'\s*([\d,]+) \([^)]*\)\s+(.+?)(?: \[[^\]]*\])?$',l.rstrip())
        if not m: continue
        name=m[2].rsplit(':',1)[-1] if m[2]!='PROGRAM TOTALS' else 'TOTAL'
        d[name]=d.get(name,0)+int(m[1].replace(',',''))
    return d
side,a,b=sys.argv[1:]
a,b=load(a),load(b)
m={k:(b.get(k,0)-a.get(k,0))/100 for k in set(a)|set(b)}
top=sorted(m,key=lambda k:-abs(m[k]))[:250]
for k in top: print(f'IRM {side} {m[k]:.0f} {k}')
for k in m:
    if k.startswith('scr_bc') or k.startswith('scr_cr'): print(f'IRBC {side} {m[k]:.0f} {k}')
