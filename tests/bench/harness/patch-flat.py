# lab/dynmysql: patch-flat.py <dir of kept C>: names every %flat function in the emitted C and counts its calls; each process appends
# "labflat <symbol>=<calls>" to $LABOUT at exit. A measurement, never a product.
import glob, os, re, sys

paths = [p for p in sorted(glob.glob(os.path.join(sys.argv[1], '*.c'))) if not p.endswith('.icu.c')]
n = 0
for p in paths:
    s = open(p, encoding='utf-8', errors='surrogateescape').read()
    defs = list(re.finditer(r'^[A-Za-z][^\n;]*?\b(sc_\w*_x25_flat\w*)\([^\n]*\) \{[^\n]*\n', s, re.M))
    for m in reversed(defs):
        name, i = m.group(1), n
        n += 1
        calls = sum(len(re.findall(r'\b%s\(' % name, open(q, encoding='utf-8', errors='surrogateescape').read())) for q in paths)
        print('LABFLAT %s in %s, call-shaped mentions %d' % (name, os.path.basename(p), calls))
        pre = ('#include <stdio.h>\n#include <stdlib.h>\nstatic unsigned long long lab_fc_%d;\n'
               'static void lab_fr_%d(void) { const char *o = getenv("LABOUT"); FILE *f = o != NULL ? fopen(o, "a") : NULL; if (f == NULL) return; '
               'fprintf(f, "labflat %s=%%llu\\n", lab_fc_%d); fclose(f); }\n'
               '__attribute__((constructor)) static void lab_fi_%d(void) { atexit(lab_fr_%d); }\n') % (i, i, name, i, i, i)
        s = s[:m.start()] + pre + s[m.start():m.end()] + '  lab_fc_%d++;\n' % i + s[m.end():]
    if defs:
        open(p, 'w', encoding='utf-8', errors='surrogateescape').write(s)
print('LABFLAT total %d' % n)
if n == 0:
    sys.exit(1)
