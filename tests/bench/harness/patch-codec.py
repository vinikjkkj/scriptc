#!/usr/bin/env python3
# patch-codec.py <a|b> <kept build dir>: lab/dynmysql bound for the protobufjs codec front. Rewrites the emitted C by hand.
#  a: the encode calls go straight to the compiled encoder behind one byte test (and a site cache that stands for name resolution);
#  b: a + the shared Writer as C structs. Never a product.
import sys, re, glob, os
arm, d = sys.argv[1], sys.argv[2]
rt = sys.argv[3] if len(sys.argv) > 3 else None
if rt:  # the dyn write path pays its bit test, and owns the guard byte
    p = os.path.join(rt, 'scr_json.c')
    s = open(p, encoding='utf-8', newline='').read()
    if 'scr_lab_ns_dirty' not in s:
        hits = 0
        for name, obj in (('void scr_dyn_key_set(', 'recv'), ('void scr_dyn_obj_set(', 'obj'), ('void scr_dyn_obj_set_borrowed(', 'obj'), ('bool scr_dyn_key_delete(', 'recv')):
            m = re.search(r'(?m)^' + re.escape(name) + r'[^\n{]*\{\r?\n', s)
            if not m: sys.exit('patch-codec: no ' + name)
            s = s[:m.end()] + '  if (__builtin_expect((((const unsigned char *)%s)[offsetof(ScrDyn, module_ns)] & 0x80) != 0, 0)) scr_lab_ns_dirty = 1;\n' % obj + s[m.end():]
            hits += 1
        i = s.index('void scr_dyn_key_set(') if False else s.index('#include "scr_runtime.h"')
        i = s.index('\n', i) + 1
        s = s[:i] + 'volatile unsigned char scr_lab_ns_dirty;\n' + s[i:]
        open(p, 'w', encoding='utf-8', newline='').write(s)
        print('patch-codec: runtime write paths patched', hits)
METHODS = 'uint32 int32 uint64 int64 bool fixed32 sfixed32 fixed64 sfixed64 float double bytes raw string fork ldelim'.split()
INVOKE = re.compile(r'^(\s*)ScrDyn \*(sc_t\d+) = scr_dyn_invoke\((sc_t\d+), "encode", (sc_t\d+), ([13]), ("[^"]*")\);(.*)$')
GUARD = re.compile(r'^(\s*)scr_dyn_invoke_guard\((sc_t\d+), "encode"\);')
def clean(l): return re.sub(r'\s*/\*[^*]*/home[^*]*\*/', '', l)
n_site = n_chain = n_outer = 0; protos = []; counts = {}
def patch_fn(lines):
    """lines of one part; returns the patched lines"""
    global n_site, n_chain, n_outer
    lines = [clean(l) for l in lines]
    edits = []  # (first, last, replacement)
    flag_of = {}
    for i, l in enumerate(lines):
        g = GUARD.match(l)
        if not g: continue
        recv = g[2]
        # the guard's exception block ends the chain
        j = i + 1
        if 'scr_exc_pending' not in lines[j]: continue
        while lines[j].strip() != '}': j += 1
        want, k, root = recv, i - 1, None
        while k > 0 and i - k < 120:
            m = re.match(r'\s*ScrDyn \*%s = sc_dyn_key_get_lit\((sc_t\d+),' % want, lines[k])
            if m: want = m[1]; k -= 1; continue
            if re.match(r'\s*ScrDyn \*%s = (\(ScrDyn \*\)scr_box_get_ref|scr_dyn_retain)\((sc_l_j_\d+|sc_g_m\d+_j(_\d+)?)\);' % want, lines[k]): root = k; break
            k -= 1
        if root is None: continue
        flag_of[i] = (root, j)
    out_edits = {}
    for i, l in enumerate(lines):
        m = INVOKE.match(l)
        if not m: continue
        ind, res, recv, args, argc, label, rest = m.groups()
        n_site += 1
        site = 'lab_c%d' % n_site; flag = 'lab_d%d' % n_site
        protos.append(site)
        chain = None
        # the nearest preceding chain whose receiver has this name, inside the same function
        g = None
        for x in range(i - 1, max(i - 600, 0), -1):
            gm = GUARD.match(lines[x])
            if gm and gm[2] == recv: g = x; break
            if re.match(r'^\S.*\)\s*\{', lines[x]): break
        if argc == '3' and g is not None:
            chain = flag_of.get(g)
        if chain:
            n_chain += 1
            root, end = chain
            decls, body = [], []
            for x in range(root, end + 1):
                dm = re.match(r'^(\s*)(ScrDyn|ScrStr) \*(sc_t\d+) = (.*)$', lines[x])
                if dm:
                    decls.append((dm[2], dm[3])); body.append('%s%s = %s' % (dm[1], dm[3], dm[4]))
                else: body.append(lines[x])
            head = [ '%s *%s = %s;' % (t, v, 'scr_dyn_undefined()' if t == 'ScrDyn' else 'NULL') for t, v in decls ]
            head += ['int %s = %s != NULL && !scr_lab_ns_dirty;' % (flag, site), 'if (!%s) {' % flag]
            out_edits[root] = (end, head + body + ['}'])
            call = '%sScrDyn *%s = lab_encode(&%s, %s, %s, %s, %s, %s);' % (ind, res, site, flag, recv, args, argc, label)
        else:
            n_outer += 1
            call = '%sScrDyn *%s = lab_encode(&%s, %s != NULL && !scr_lab_ns_dirty, %s, %s, %s, %s);' % (ind, res, site, site, recv, args, argc, label)
        out_edits[i] = (i, [call])
    res, i = [], 0
    while i < len(lines):
        if i in out_edits:
            end, rep = out_edits[i]; res += rep; i = end + 1
        else: res.append(lines[i]); i += 1
    return res
def writer(text):
    def inv(m):
        ind, res, recv, name, args, argc, label = m.groups()
        counts[name] = counts.get(name, 0) + 1
        if name == 'finish': return '%sScrDyn *%s = lab_finish(%s, %s);' % (ind, res, recv, label)
        if name == 'reset':
            if '_shared' not in label: return '%sScrDyn *%s = lab_w(LABM_reset, "reset", %s, NULL, 0, %s);' % (ind, res, recv, label)
            counts['reset_shared'] = counts.get('reset_shared', 0) + 1
            return '%sScrDyn *%s = lab_shared_reset(%s, %s);' % (ind, res, recv, label)
        return '%sScrDyn *%s = lab_w(LABM_%s, "%s", %s, %s, %s, %s);' % (ind, res, name, name, recv, args, argc, label)
    names = '|'.join(METHODS + ['finish', 'reset'])
    text = re.sub(r'(?m)^(\s*)ScrDyn \*(sc_t\d+) = scr_dyn_invoke\((sc_t\d+), "(%s)", (sc_t\d+|NULL), (\d+), ("(?:[^"\\]|\\.)*")\);' % names, inv, text)
    text = re.sub(r'scr_dyn_invoke_guard\((sc_t\d+), "(%s)"\);' % '|'.join(METHODS), r'lab_guard(\1, "\2");', text)
    return text
files = sorted(glob.glob(os.path.join(d, 'messaging.bench*.c')))
files = [f for f in files if not f.endswith('.icu.c')]
for f in files:
    t = open(f, encoding='utf-8', errors='surrogateescape', newline='').read()
    o = t
    if '"encode"' in t: t = '\n'.join(patch_fn(t.split('\n')))
    if arm == 'b': t = writer(t)
    if t != o: open(f, 'w', encoding='utf-8', errors='surrogateescape', newline='').write(t)
hdr = glob.glob(os.path.join(d, '*.scrh'))[0]
proto = ['', '/* lab codec */', 'extern volatile unsigned char scr_lab_ns_dirty;',
         'ScrDyn *lab_encode(ScrClosure **site, int direct, ScrDyn *recv, ScrDyn *const *args, size_t argc, const char *what);'] + ['extern ScrClosure *%s;' % s for s in protos]
if arm == 'b':
    proto += ['enum { LABM_uint32 = 1, LABM_int32, LABM_uint64, LABM_int64, LABM_bool, LABM_fixed32, LABM_sfixed32, LABM_fixed64, LABM_sfixed64, LABM_float, LABM_double, LABM_bytes, LABM_raw, LABM_string, LABM_fork, LABM_ldelim, LABM_reset };',
              'void lab_guard(ScrDyn *x, const char *method);',
              'ScrDyn *lab_w(int m, const char *name, ScrDyn *x, ScrDyn *const *args, size_t argc, const char *what);',
              'ScrDyn *lab_shared_reset(ScrDyn *x, const char *what);', 'ScrDyn *lab_finish(ScrDyn *x, const char *what);']
h = open(hdr, encoding='utf-8', errors='surrogateescape', newline='').read()
k = h.rfind('#endif') if h.rstrip().endswith('#endif') else len(h)
open(hdr, 'w', encoding='utf-8', errors='surrogateescape', newline='').write(h[:k] + '\n'.join(proto) + '\n' + h[k:])
lab = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'codec-lab.c')).read()
lab = lab.replace('enum { LABM_uint32', 'enum lab_dup_ { LABDUP_uint32') if False else re.sub(r'(?m)^enum \{ LABM_[^\n]*\n', '', lab)
if arm == 'b': lab = lab.replace('#ifdef LAB_WRITER', '#if 1')
else: lab = lab.replace('#ifdef LAB_WRITER', '#if 0')
p1 = os.path.join(d, 'messaging.bench.part1.c')
open(p1, 'a', encoding='utf-8', newline='').write('\n' + lab + ''.join('ScrClosure *%s;\n' % s for s in protos))
print('patch-codec %s: encode sites %d (chain removed %d, cached at invoke %d), writer calls %s' % (arm, n_site, n_chain, n_outer, counts))
