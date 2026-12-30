# selfcb-patch.py <program.c> (LAB, viewlayout, unsound by design): the command captured by the closures stored in its own resolve and reject
# is not counted; at the command's death, count a stored closure that somebody else still holds.
import re, sys
p = sys.argv[1]
s = open(p, errors='surrogateescape').read()
head = re.compile(r'^static [^;{=]*?\b(sc_\w+(?:\$b)?)\([^;{]*\) \{', re.M)
def body(name_re):
    for m in head.finditer(s):
        if re.fullmatch(name_re, m[1]):
            e = s.index('\n}\n', m.start()) + 3
            yield m[1], m.start(), e
targets = {n for n, _, _ in body(r'sc_f__x25(_unbound)?__x25_m\d+_Command__convertValue(_x25_direct)?(\$b)?')}
for n, a, b in body(r'sc_f__x25(_unbound)?__x25_m\d+_Command_initPromise(_x25_direct)?(\$b)?'):
    targets |= set(re.findall(r'scr_closure_new\(\(void \*\)&(sc_f__x25_fn_\w+), \d+\)', s[a:b]))
cap = re.compile(r'(->caps\[\d+\] = scr_cap_from_obj\()sc_retain__x25_(m\d+)_Command\((sc_l_this_\d+)\), [^;]*\);')
done = []
for name, a, b in sorted(((n, a, b) for t in targets for n, a, b in body(re.escape(t))), key=lambda x: -x[1]):
    new, k = cap.subn(lambda m: f'{m[1]}{m[3]}, &lab_keep, &lab_drop, (lab_made++, false));', s[a:b])
    if k:
        s = s[:a] + new + s[b:]; done.append((name, k))
# the command's teardown: every release of its resolve or reject field, wherever the emitter put it
fld = re.compile(r'^([ \t]*)if \((\w+)->sc_fld_(resolve|reject)\) scr_dyn_release\(\2->sc_fld_\3\);', re.M)
seen = []
def owner(pos):
    n = None
    for m in head.finditer(s, 0, pos): n = m[1]
    return n
for m in sorted(fld.finditer(s), key=lambda m: -m.start()):
    n = owner(m.start())
    if not n or 'Command' not in n: continue
    ind, o, f = m[1], m[2], m[3]
    add = f'{ind}{{ ScrDyn *d = {o}->sc_fld_{f}; if (d && d->kind == SCR_DYN_FUNC) {{ if (++lab_held % 1000 == 0) lab_say(); if (d->rc > 1) lab_dynheld++; else if (d->v.fn.clo->rc > 1) lab_cloheld++; }} }}\n'
    s = s[:m.start()] + add + s[m.start():]; seen.append((n, f))
# commands the collector frees never release those traced fields: count them apart
gc = 0
for n, a, b in sorted(body(r'sc_\w*gc\w*free\w*_m\d+_Command(\$b)?'), key=lambda x: -x[1]):
    s = s[:a] + s[a:b].replace('{\n', '{\n  lab_gc++;\n', 1) + s[b:]; gc += 1
print('patched', done, 'teardown', seen, 'collector frees hooked', gc)
if not done or not seen: sys.exit(1)
last = list(re.finditer(r'^#include .*$', s, re.M))[-1].end()
s = s[:last] + """
static unsigned long lab_made, lab_dropped, lab_held, lab_dynheld, lab_cloheld, lab_gc;
static void *lab_keep(void *p) { return p; }
static void lab_drop(void *p) { (void)p; lab_dropped++; }
static void lab_say(void) { fprintf(stderr, "LAB uncounted=%lu closures_dead=%lu stored_at_death=%lu held_as_value=%lu held_as_closure=%lu collector_freed_commands=%lu\\n", lab_made, lab_dropped, lab_held, lab_dynheld, lab_cloheld, lab_gc); }
__attribute__((destructor)) static void lab_end(void) { lab_say(); }""" + s[last:]
open(p, 'w', errors='surrogateescape').write(s)
