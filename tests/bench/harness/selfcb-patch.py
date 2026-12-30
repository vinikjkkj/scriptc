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
rel = re.search(r'^static void sc_release__x25_(m\d+)_Command\((sc_o__x25_m\d+_Command) \*(\w+)\) \{', s, re.M)
print('patched', done, 'targets', sorted(targets), 'release', bool(rel))
if not done or not rel: sys.exit(1)
v = rel[3]
field = lambda f: f'{{ ScrDyn *d = {v}->sc_fld_{f}; if (d && d->kind == SCR_DYN_FUNC) {{ lab_held++; if (d->rc > 1 || d->v.fn.clo->rc > 1) lab_outlived++; }} }}'
death = f'\n  if ({v} && {v}->rc == 1) {{ if (++lab_deaths % 500 == 0) lab_say(); {field("resolve")} {field("reject")} }}'
s = s[:rel.end()] + death + s[rel.end():]
last = list(re.finditer(r'^#include .*$', s, re.M))[-1].end()
s = s[:last] + '''
static unsigned long lab_made, lab_deaths, lab_held, lab_outlived;
static void *lab_keep(void *p) { return p; }
static void lab_drop(void *p) { (void)p; }
static void lab_say(void) { fprintf(stderr, "LAB uncounted=%lu command_deaths=%lu stored_at_death=%lu outlived=%lu\\n", lab_made, lab_deaths, lab_held, lab_outlived); }
__attribute__((destructor)) static void lab_end(void) { lab_say(); }''' + s[last:]
open(p, 'w', errors='surrogateescape').write(s)
i = s.index(rel[0]); print(s[i:i + 1400])
