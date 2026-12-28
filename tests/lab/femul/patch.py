# patch.py ARM IN.c OUT.c. ARM: B (two-lane feMul), C (avx2 clone, compiler's own vectorising), C4 (avx2 clone, four-lane feMul),
# FMA (C4 with a fused multiply-add: the positive control that must turn the hash comparison red).
import re, sys

arm, src, dst = sys.argv[1:4]
text = open(src).read()
NAMES = ['feMul', 'feSqr', 'feAdd', 'feSub', 'feNeg']


def func(name):
    m = re.search(r'^(?:__attribute__\(\(noinline\)\) )?(?:static )?void (sc_f__x25_(?:m\d+_)?%s)\(([^)]*)\) \{.*$' % name, text, re.M)
    assert m, 'no function ' + name
    end = text.index('\n}\n', m.end()) + 3
    return m.group(1), m.group(2), m.start(), end


def vector(body, lanes, fma):
    lines = body.split('\n')
    start = next(i for i, l in enumerate(lines) if re.match(r'\s*double sc_t\d+ = 38\.0;$', l))
    last = next(i for i, l in enumerate(lines) if re.search(r'sc_l_t15_0 = sc_sp\d+\[15\];', l))
    end = last + 1
    assert lines[end].strip() == '}', lines[end]
    ptr = {p: re.search(r'(sc_fd_sc_l_%s_0) = ' % p, body).group(1) for p in ('a', 'b')}
    w, T, pre = (2, '__m128d', '_mm') if lanes == 2 else (4, '__m256d', '_mm256')
    out = ['    { const double *A = (const double *)%s, *B = (const double *)%s;' % (ptr['a'], ptr['b']),
           '      double U[31], T[16];',
           '      for (int k = 0; k < 15; k++) U[k] = 38.0 * B[k + 1];',
           '      for (int k = 0; k < 16; k++) U[15 + k] = B[k];']
    for i in range(0, 16, w):
        out.append('      { %s s = %s_mul_pd(%s_set1_pd(A[0]), %s_loadu_pd(U + %d));' % (T, pre, pre, pre, i + 15))
        for j in range(1, 16):
            x = '%s_set1_pd(A[%d]), %s_loadu_pd(U + %d)' % (pre, j, pre, i + 15 - j)
            out.append('        s = %s_fmadd_pd(%s, s);' % (pre, x) if fma else '        s = %s_add_pd(s, %s_mul_pd(%s));' % (pre, pre, x))
        out.append('        %s_storeu_pd(T + %d, s); }' % (pre, i))
    out += ['      sc_l_t%d_0 = T[%d];' % (i, i) for i in range(16)]
    out.append('    }')
    return '\n'.join(lines[:start] + out + lines[end + 1:])


head = '#include <immintrin.h>\n'
edits = []
if arm == 'base':
    # the app's functions are not inlined into their callers; hold the one-file micro to the same
    for name in NAMES:
        sym, params, a, b = func(name)
        text = text[:a] + '__attribute__((noinline)) ' + text[a:]
    open(dst, 'w').write(text)
    sys.exit(0)
for name in (['feMul'] if arm == 'B' else NAMES):
    sym, params, a, b = func(name)
    body = text[a:b]
    if arm == 'B':
        edits.append((a, b, vector(body, 2, False)))
        continue
    target = 'avx2,fma' if arm == 'FMA' else 'avx2'
    clone = body
    if name == 'feMul' and arm in ('C4', 'FMA'):
        clone = vector(clone, 4, arm == 'FMA')
    clone = re.sub(r'^(?:__attribute__\(\(noinline\)\) )?(?:static )?void %s\(' % sym, 'static __attribute__((target("%s"), noinline)) void %s_v(' % (target, sym), clone, count=1)
    args = ', '.join(p.strip().split()[-1].lstrip('*') for p in params.split(','))
    nl = body.index('\n') + 1
    orig = body[:nl] + '  if (__builtin_cpu_supports("avx2")) { %s_v(%s); return; }\n' % (sym, args) + body[nl:]
    edits.append((a, b, clone + orig))
for a, b, new in sorted(edits, reverse=True):
    text = text[:a] + new + text[b:]
first = text.index('#include')
open(dst, 'w').write(text[:first] + head + text[first:])
print('PATCHED', arm, len(edits), 'functions')
