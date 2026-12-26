# Transcribes the instruction lines of OpenSSL 3.0.13's fe64 mul/sqr into a plain .s file (SysV); reads the .pl as text, runs nothing from it.
import re,sys
src=open(sys.argv[1],encoding='utf-8').read().split('\n')
reg={f'$acc{i}':f'%r{8+i}' for i in range(8)}
def body(start,end):
    a=next(i for i,l in enumerate(src) if l.startswith(start))
    b=next(i for i in range(a,len(src)) if src[i].startswith(end))
    out=[]
    for l in src[a+1:b]:
        t=l.split('#')[0].strip()
        if not t or t.startswith('.'): continue
        for k,v in reg.items(): t=t.replace(k,v)
        t=t.replace('\\$','$')
        assert re.fullmatch(r'[a-z0-9]+(\s+[%$()0-9a-z*+\-,. L]+)?',t),t
        out.append('\t'+t)
    return out
mul=body('.Lfe64_mul_body:','.Lfe64_mul_epilogue:')
sq=body('.Lfe64_sqr_body:','.Lfe64_sqr_epilogue:')
# the reduction sits after sqr's products and is shared by both
i=next(k for k,l in enumerate(src) if l.startswith('.Lreduce64:'))
j=next(k for k,l in enumerate(src) if l.startswith('.Lfe64_sqr_epilogue:'))
red=body('.Lreduce64:','.Lfe64_sqr_epilogue:')
pro=['\tpush %rbp','\tpush %rbx','\tpush %r12','\tpush %r13','\tpush %r14','\tpush %r15','\tpush %rdi','\tlea -16(%rsp),%rsp']
def cut(x): return x[:next(k for k,l in enumerate(x) if l.strip().startswith('jmp'))]
mulp=cut(mul); sqp=cut(sq)
for name,p in (('ossl_fe64_mul',mulp),('ossl_fe64_sqr',sqp)):
    ins=pro+p+red
    if ins[-1].strip()!='ret': ins.append('\tret')
    print(f'\t.text\n\t.globl {name}\n\t.p2align 5\n{name}:'); print('\n'.join(ins))
    sys.stderr.write(f'{name}: {len(ins)} instructions (products {len(p)}, reduce+epilogue {len(red)}, prologue {len(pro)})\n')
