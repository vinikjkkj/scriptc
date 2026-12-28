# lab/dynmysql: patch-count.py <dir of kept C>: in every PacketParser.executeStart, counts calls, iterations of each loop, entries into the
# copy over numbers and early leaves; each process appends one "labloop ..." line to $LABOUT at exit. Prints each patched function (LAB| lines).
import glob, os, re, sys

total = 0
for p in sorted(glob.glob(os.path.join(sys.argv[1], '*.c'))):
    if p.endswith('.icu.c'):
        continue
    s = open(p, encoding='utf-8', errors='surrogateescape').read()
    defs = list(re.finditer(r'^[A-Za-z][^\n;]*?\b(sc_f\w*_PacketParser_executeStart_x25_[01])\([^\n]*\) \{[^\n]*\n', s, re.M))
    for m in reversed(defs):
        name, tag = m.group(1), m.group(1)[-1]
        end = s.index('\n}\n', m.start()) + 3
        body = s[m.end():end]
        for line in body.split('\n'):
            print('LAB|' + line)
        print('LABFN ' + name)
        marks = []
        loops = [x.start() for x in re.finditer(r'for \(;;\) \{', body)]
        for k, at in enumerate(loops):
            c = re.compile(r'if \(!\(sc_t\d+\)\) break;\n').search(body, at)
            if c:
                marks.append((c.end(), 'loop%d_iterations' % k))
        flags = list(re.finditer(r'^\s*sc_l_whole\w* = [^;\n]*;[^\n]*\n', body, re.M))
        for k, f in enumerate(flags):
            marks.append((f.end(), 'flag_set%d' % k))
        names = ['calls'] + [n for _, n in sorted(marks)]
        for at, n in sorted(marks, reverse=True):
            body = body[:at] + '  lab_%s_%s++;\n' % (tag, n) + body[at:]
        body = '  lab_%s_calls++;\n' % tag + body
        pre = '#include <stdio.h>\n#include <stdlib.h>\n' + ''.join('static unsigned long long lab_%s_%s;\n' % (tag, n) for n in names)
        fmt = ' '.join('es%s_%s=%%llu' % (tag, n) for n in names)
        pre += ('static void lab_%s_report(void) { const char *o = getenv("LABOUT"); FILE *f = o != NULL ? fopen(o, "a") : NULL; if (f == NULL) return; '
                'fprintf(f, "labloop %s\\n", %s); fclose(f); }\n__attribute__((constructor)) static void lab_%s_init(void) { atexit(lab_%s_report); }\n') % (
                    tag, fmt, ', '.join('lab_%s_%s' % (tag, n) for n in names), tag, tag)
        print('LABCOUNT %s: loops %d, flag writes %d' % (name, len(loops), len(flags)))
        s = s[:m.start()] + pre + s[m.start():m.end()] + body + s[end:]
        total += 1
    if defs:
        open(p, 'w', encoding='utf-8', errors='surrogateescape').write(s)
print('LABCOUNT total %d' % total)
if total == 0:
    sys.exit(1)
