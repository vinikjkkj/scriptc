# lab/dynmysql, a ceiling measurement and not a compiler change. patch-rowarms.py <a|b> <dir of kept C>
# Hand edits of the compiled mysql2 row loop (BinaryRow.next) around the sunk typeCast:
#   a: no `next` closure, no dyn box of it and no per-cell `i` box when the store's typeCast takes the sunk body; the sunk body calls
#      readCode with plain arguments. The closure and the box are made only if the sunk body bails.
#   b: a, and the six field members the sunk body never takes are not read (made only if it bails). NOT exact: db/table are getters.
# Every edit asserts that it matched once. Counters print at exit so the reach of each path is a fact of the run.
import glob, os, re, sys

arm, d = sys.argv[1], sys.argv[2]

def die(m):
    sys.exit('patch-rowarms: ' + m)

def clean(s):
    return re.sub(r' /\* /[^\n]*?\*/(?=\n)', '', s)

def func(src, namepat):
    m = None
    for m2 in re.finditer(r'^[A-Za-z][^\n;]*?\b(' + namepat + r')\(([^\n]*)\) \{[^\n]*\n', src, re.M):
        if m: die('two definitions of ' + namepat)
        m = m2
    if not m: return None
    end = src.index('\n}\n', m.start()) + 3
    return m.start(), end, m.group(1), src[m.start():end]

def sub(s, pat, new, count=1, flags=0):
    s2, n = re.subn(pat, new, s, flags=flags)
    if n != count: die('%r matched %d, want %d' % (pat, n, count))
    return s2

path = None
for p in sorted(glob.glob(os.path.join(d, '*.c'))):
    if p.endswith('.icu.c'): continue
    src = clean(open(p, encoding='utf-8', errors='surrogateescape').read())
    nx = func(src, r'sc_f__x25__x25_m\d+__x25_cx\d+_BinaryRow_next_x25_0')
    if nx: path = p; break
if not path: die('BinaryRow.next not found')
start, end, next_name, body = nx

sunk = re.search(r'(sc_f__x25_fn_\w+?_x25_sink)\(scr_dyn_closure_of\((sc_t\d+)\), scr_dyn_retain\((sc_t\d+)\), scr_dyn_retain\((sc_t\d+)\)\);', body)
if not sunk: die('sunk call not found')
sink_name = sunk.group(1)
target = sink_name[:-len('_x25_sink')]

mk = re.search(r'( *)ScrClosure \*(sc_t\d+) = scr_closure_new\(\(void \*\)&(sc_f__x25_fn_\w+), 5\);\n(?:[^\n]*\n){5}[^\n]*sc_l_next_0 = \2;\n', body)
if not mk: die('next closure creation not found')
closure_block, next_fn = mk.group(0), mk.group(3)

src_all = [clean(open(p, encoding='utf-8', errors='surrogateescape').read()) for p in glob.glob(os.path.join(d, '*.c')) if not p.endswith('.icu.c')]
def find_anywhere(name):
    for s in [src] + src_all:
        f = func(s, name)
        if f: return f
    die('definition of %s not found' % name)

sink_body = find_anywhere(sink_name)[3]
next_body = find_anywhere(next_fn)[3]

# readCode's caller without its environment
this_type = re.search(r'(sc_o__x25_\w+) \*sc_l_this_0 = \(', next_body).group(1)
nb = sub(next_body, r'^[^\n]*\n', 'static ScrDyn *lab_next(%s *sc_l_this_0, ScrDyn *sc_l_field_0, ScrDyn *sc_l_options_0, double lab_i, ScrDyn *sc_l_packet_0) {\n' % this_type)
nb = sub(nb, r'\n[^\n]*sc_l_this_0 = \([^\n]*scr_cap_raw_ptr\(sc_env->caps\[0\]\);', '')
nb = sub(nb, r'\n[^\n]*sc_l_field_0 = \(ScrDyn \*\)scr_cap_raw_ptr\(sc_env->caps\[1\]\);', '')
nb = sub(nb, r'\n[^\n]*sc_l_options_0 = \(ScrDyn \*\)scr_cap_raw_ptr\(sc_env->caps\[2\]\);', '')
nb = sub(nb, r'\n[^\n]*sc_l_i_0 = sc_env->caps\[3\];', '')
nb = sub(nb, r'\n[^\n]*sc_l_packet_0 = \(ScrDyn \*\)scr_cap_raw_ptr\(sc_env->caps\[4\]\);', '')
nb = sub(nb, r'scr_box_get_f64\(sc_l_i_0\)', 'lab_i')

# the sunk body with `next` as a direct call
head = re.match(r'[^\n]*?\(ScrClosure \*sc_env, ScrDyn \*(\w+), ScrDyn \*(\w+)\) \{[^\n]*\n', sink_body)
if not head: die('sunk body signature')
p0, p1 = head.group(1), head.group(2)
sb = 'static ScrDyn *lab_sink(ScrClosure *sc_env, ScrDyn *%s, %s *lab_this, ScrDyn *lab_field, ScrDyn *lab_options, double lab_i, ScrDyn *lab_packet) {\n' % (p0, this_type) + sink_body[head.end():]
sb = sub(sb, r'\n *ScrDyn \*(sc_t\d+) = scr_dyn_retain\(' + p1 + r'\);\n *ScrClosure \*(sc_t\d+) = sc_dc_\w+\(\1, NULL\);\n(?:.*\n)*? *sc_l_next_0 = \2;\n *scr_dyn_release\(\1\);', '')
sb = sub(sb, r'ScrClosure \*(sc_t\d+) = scr_closure_retain\(sc_l_next_0\);\n *ScrDyn \*(sc_t\d+) = \(\(ScrDyn \* \(\*\)\(ScrClosure \*\)\)\1->fn\)\(\1\);',
         r'ScrDyn *\2 = lab_next(lab_this, lab_field, lab_options, lab_i, lab_packet);')
sb = re.sub(r'\n *scr_closure_release\(sc_t\d+\);', '', sb)
sb = re.sub(r'\n *scr_dyn_release\(' + p1 + r'\);', '', sb)
if p1 in sb: die('the next parameter is still used in the sunk body')

# the row loop
b = body
this_var = 'sc_l_this_0'
# 1. the closure only when the typeCast is not the sunk target
b = b.replace(closure_block, '            lab_lazy = sc_l_typeCast_0->kind == SCR_DYN_FUNC && scr_dyn_is_closure_of(sc_l_typeCast_0, (void *)&%s);\n            if (!lab_lazy) {\n%s            } else { sc_l_next_0 = NULL; }\n' % (target, closure_block), 1)
if b == body: die('closure block not replaced')
# 2. no dyn box of it on the lazy path
box = re.search(r'( *)ScrClosure \*(sc_t\d+) = scr_closure_retain\(sc_l_next_0\);\n *ScrDyn \*(sc_t\d+) = (sc_dfb_\w+)\(\2, ("next", "[^\n]*")\);\n(?:.*\n){0,6}? *sc_l_sink0_a0 = \3;\n *scr_closure_release\(\2\);[^\n]*\n', b)
if not box: die('next boxing not found')
b = b[:box.start()] + '              if (lab_lazy) { sc_l_sink0_a0 = scr_dyn_undefined(); } else {\n' + box.group(0) + '              }\n' + b[box.end():]
dfb, dfbargs = box.group(4), box.group(5)
# 3. masks: the boxed next is not there to test
mask = re.search(r'bool (sc_t\d+) = (scr_dyn_is_closure_of\((sc_t\d+), [^\n]*?) && scr_dyn_in_mask\((sc_t\d+), 32u\);', b)
if not mask: die('mask test not found')
if arm == 'a':
    b = b[:mask.start()] + 'bool %s = %s && (lab_lazy || scr_dyn_in_mask(%s, 32u));' % (mask.group(1), mask.group(2), mask.group(4)) + b[mask.end():]
else:
    v0mask = re.search(r'scr_dyn_in_mask\((sc_t\d+), 32u?\)', mask.group(2))
    b = b[:mask.start()] + 'bool %s = lab_lazy ? true : %s && scr_dyn_in_mask(%s, 32u);' % (mask.group(1), mask.group(2), mask.group(4)) + b[mask.end():]
# 4. the call
call = re.search(r'ScrDyn \*(sc_t\d+) = ' + re.escape(sink_name) + r'\(scr_dyn_closure_of\((sc_t\d+)\), scr_dyn_retain\((sc_t\d+)\), scr_dyn_retain\((sc_t\d+)\)\);', b)
r, f, v0, a0 = call.groups()
b = b[:call.start()] + ('ScrDyn *%s;\n                  if (lab_lazy) { lab_fast++; %s = lab_sink(scr_dyn_closure_of(%s), scr_dyn_retain(%s), %s, sc_l_field_0, sc_l_options_0, scr_box_get_f64(sc_l_i_1), sc_l_packet_0); }\n'
    '                  else %s = %s(scr_dyn_closure_of(%s), scr_dyn_retain(%s), scr_dyn_retain(%s));') % (r, r, f, v0, this_var, r, sink_name, f, v0, a0) + b[call.end():]
# 5. a bail needs what the lazy path left out, before the object is built
bail = re.search(r'\n( *)bool (sc_t\d+) = scr_dyn_is_sink_bail\(sc_l_sink0_r\);|\n( *)ScrDyn \*(sc_t\d+) = sc_l_sink0_r;\n *bool (sc_t\d+) = scr_dyn_is_sink_bail\(\4\);\n *ScrDyn \*sc_t\d+;\n *if \(\5\) \{\n', b)
if not bail: die('bail branch not found')
last = [m for m in re.finditer(r'ScrDyn \*(sc_t\d+) = sc_l_sink0_r;\n *bool (sc_t\d+) = scr_dyn_is_sink_bail\(\1\);\n *ScrDyn \*sc_t\d+;\n *if \(\2\) \{\n', b)]
if not last: die('bail branch not found')
last = last[-1]
closure_redo = re.sub(r'ScrClosure \*' + mk.group(2) + r' = ', 'ScrClosure *lab_c = ', closure_block).replace(mk.group(2), 'lab_c')
redo = ('if (lab_lazy) {\n lab_bail++; lab_lazy = false;\n' + closure_redo +
        ' scr_dyn_release(sc_l_sink0_a0);\n sc_l_sink0_a0 = %s(sc_l_next_0, %s);\n' % (dfb, dfbargs))
reads = re.findall(r'ScrDyn \*(sc_t\d+) = (sc_dyn_key_get_lit\((sc_t\d+), (sc_t\d+), false\));\n(?:(?!sc_l_sink0_v)[^\n]*\n)*? *(sc_l_sink0_v[1-6]) = \1;', b)
if len(reads) != 6: die('six member reads, found %d' % len(reads))
if arm == 'b':
    for t, expr, obj, key, var in reads:
        lit = re.search(r'ScrStr \*' + key + r' = \(ScrStr \*\)&(sc_lit_\d+);', b).group(1)
        b = sub(b, re.escape('ScrDyn *%s = %s;' % (t, expr)), 'ScrDyn *%s = lab_lazy ? scr_dyn_undefined() : %s;' % (t, expr))
        redo += ' scr_dyn_release(%s); %s = sc_dyn_key_get_lit(sc_l_field_0, (ScrStr *)&%s, false);\n' % (var, var, lit)
redo += '}\n'
last = [m for m in re.finditer(r'bool (sc_t\d+) = scr_dyn_is_sink_bail\((sc_t\d+)\);\n *ScrDyn \*sc_t\d+;\n *if \(\1\) \{\n', b)][-1]
b = b[:last.end()] + redo + b[last.end():]
# 6. no fresh i box for a cell whose closure was never made
ren = re.search(r'( *)ScrBox \*(sc_t\d+) = scr_box_new\(SCR_BOX_F64\); /\* per-iteration i \*/\n(?:.*\n)*? *sc_l_i_1 = \2;\n', b)
if not ren: die('per-iteration box not found')
b = b[:ren.start()] + '      if (!lab_lazy) {\n' + ren.group(0) + '      }\n' + b[ren.end():]
# the flag: one per cell, cleared where the loop body starts
b = sub(b, r'(\n *double (sc_t\d+) = scr_box_get_f64\(sc_l_i_1\);\n *ScrDyn \*(sc_t\d+) = sc_l_fields_0;\n *bool sc_t\d+ = scr_dyn_lt_f_len)', r'\n      lab_lazy = false;\1')
b = sub(b, r'^([^\n]*\n)', r'\1  bool lab_lazy = false;\n')

protos = 'static unsigned long long lab_fast, lab_bail;\nstatic void lab_report(void) { fprintf(stderr, "labrowarm fast=%llu bail=%llu\\n", lab_fast, lab_bail); }\n__attribute__((constructor)) static void lab_init(void) { atexit(lab_report); }\n'
new = protos + nb + sb + b
src = src[:start] + new + src[end:]
open(path, 'w', encoding='utf-8', errors='surrogateescape').write(src)
print('patch-rowarms %s: %s, sink %s, next %s' % (arm, os.path.basename(path), sink_name, next_fn))
