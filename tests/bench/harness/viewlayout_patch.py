#!/usr/bin/env python3
# lab/viewlayout: hand patch of the kept C, the device pair only. Argument 1: the kept build directory. Argument 2: "cand" or "check".
# W = the stored record { altUserJid, deviceJids, expiresAtMs, updatedAtMs, userJid } gets the narrow fields first; N, the narrow shape
# readLive returns, gets one 8 byte pad where expiresAtMs sits in W, so the hidden slots of both are at the same offsets. The narrowing
# then retains the source. Every other member of the two releases and traces is identical, so no release dispatch is needed for this pair.
# Not exact outside this bound: the own-key mask bits still follow the sorted field order, which no surface of the measured path reads.
import glob, os, re, sys

root, mode = sys.argv[1], sys.argv[2]
files = [f for f in glob.glob(os.path.join(root, '*')) if f.endswith(('.c', '.scrh')) and not f.endswith('.icu.c')]
text = {f: open(f, encoding='utf-8', errors='surrogateescape').read() for f in files}

def the(pattern, what):
    hits = [(f, m) for f, s in text.items() for m in re.finditer(pattern, s, re.M)]
    if len(hits) != 1:
        sys.exit('viewlayout_patch: %s matched %d times' % (what, len(hits)))
    return hits[0]

def struct_of(fields):
    head = r'^struct (sc_rs_r\d+) \{ /\* record r\d+ \{ %s \} \*/\n((?:  .*\n)*?)\};' % '; '.join(fields)
    out = []
    for f, s in text.items():
        for m in re.finditer(head, s, re.M):
            out.append((f, m))
    return out

wide = struct_of(['altUserJid', 'deviceJids', 'expiresAtMs', 'updatedAtMs', 'userJid'])
if len(wide) != 1:
    sys.exit('viewlayout_patch: wide struct matched %d times' % len(wide))
W = wide[0][1].group(1)
# the pair is read off the program: the struct view whose map takes W as its source
_, view = the(r'^const ScrRecSrcMap (sc_rsm_\w+) = \{ 4, [^\n]*sc_rretain_%s_v[^\n]*offsetof\((sc_rs_r\d+), sc_view\), [^\n]*\};$' % W[len('sc_rs_'):], 'view map of W')
rsm, N = view.group(1), view.group(2)

def reorder(name, edit):
    f, m = the(r'^struct %s \{ /\*[^\n]*\n(?:  .*\n)*?\};' % name, 'struct ' + name)
    lines = m.group(0).split('\n')
    lines = edit(lines)
    text[f] = text[f][:m.start()] + '\n'.join(lines) + text[f][m.end():]

def index_of(lines, field):
    hits = [i for i, l in enumerate(lines) if l.endswith('sc_fld_%s; /* %s */' % (field, field))]
    if len(hits) != 1:
        sys.exit('viewlayout_patch: member %s matched %d times' % (field, len(hits)))
    return hits[0]

def move(lines):
    e = lines.pop(index_of(lines, 'expiresAtMs'))
    lines.insert(index_of(lines, 'userJid') + 1, e)
    return lines

def pad(lines):
    lines.insert(index_of(lines, 'userJid') + 1, '  double sc_vl_pad; /* lab: where the wide record keeps expiresAtMs */')
    return lines

reorder(W, move)
reorder(N, pad)

ws = W[len('sc_rs_'):]
body = ['%s *%s_view(void *p) { /* lab/viewlayout: the narrowed value is the source */' % (N, rsm)]
if mode == 'check':
    body += [
        '  static unsigned long n; static int armed;',
        '  if (!armed) { armed = 1; sc_vl_n = &n; atexit(sc_vl_report); }',
        '  n++;',
    ]
body += ['  return (%s *)sc_rretain_%s((%s *)p);' % (N, ws, W), '}']
f, m = the(r'^%s \*%s_view\(void \*p\) \{[^\n]*\n(?:  .*\n)*?\}' % (N, rsm), 'view function')
repl = '\n'.join(body)
if mode == 'check':
    repl = ('static unsigned long *sc_vl_n;\n'
            'static void sc_vl_report(void) { fprintf(stderr, "LAB viewlayout narrowings=%lu pad=%zu\\n", *sc_vl_n, sizeof(' + W + ') - sizeof(' + N + ')); }\n') + repl
text[f] = text[f][:m.start()] + repl + text[f][m.end():]

# both structs must end up the same size with the view slot at the same offset: the C compiler proves it
f, m = the(r'^const ScrRecSrcMap %s = [^\n]*$' % rsm, 'view map line')
proof = ('\n_Static_assert(__builtin_offsetof(%s, sc_view) == __builtin_offsetof(%s, sc_view), "lab: view slot");'
         '\n_Static_assert(__builtin_offsetof(%s, sc_fld_userJid) == __builtin_offsetof(%s, sc_fld_userJid), "lab: prefix");' % (N, W, N, W))
text[f] = text[f][:m.end()] + proof + text[f][m.end():]

for f, s in text.items():
    open(f, 'w', encoding='utf-8', errors='surrogateescape', newline='').write(s)
print('viewlayout_patch mode=%s W=%s N=%s map=%s patched' % (mode, W, N, rsm))
