# holder-patch.py <program.c> <main|cand> (LAB): tells the instrumented runtime which classes are the command, and on the candidate, which closures to watch
import re, sys
p, side = sys.argv[1], sys.argv[2]
s = open(p, errors='surrogateescape').read()
traces = sorted(set(re.findall(r'\bsc_trace__x25_\w*?Command\b', s)))
if not traces: sys.exit('holder-patch: no command trace function')
n = 0
if side == 'cand':
    fld = re.compile(r'^([ \t]*)if \((\w+)->sc_fld_(resolve|reject)\) scr_dyn_release\(\2->sc_fld_\3\);', re.M)
    for m in sorted(fld.finditer(s), key=lambda m: -m.start()):
        head = s.rfind('void sc_reld_', 0, m.start())
        if head < 0 or 'Command' not in s[head:s.index('(', head)]: continue
        ind, o, f = m[1], m[2], m[3]
        s = s[:m.start()] + f'{ind}{{ ScrDyn *d = {o}->sc_fld_{f}; if (d && d->kind == SCR_DYN_FUNC && d->v.fn.clo->rc > 1) lab_watch(d->v.fn.clo, {int(f == "reject")}, d->rc); }}\n' + s[m.start():]
        n += 1
    if not n: sys.exit('holder-patch: no command teardown')
s = '#define SCR_LAB_HOLD 1\n' + s
s += '\n__attribute__((constructor)) static void lab_register(void) { ' + ' '.join(f'lab_cmd((void *)&{t});' for t in traces) + ' }\n'
open(p, 'w', errors='surrogateescape').write(s)
print('holder-patch', side, 'command classes', traces, 'watch sites', n)
