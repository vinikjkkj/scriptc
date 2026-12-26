# lab/dynmysql: labpk.py DIR: count which classes reach the `packet` parameter of ColumnDefinition's constructor and of readCode (kept C, one counter per function).
import sys, glob, re
HELPER = r'''
#include <stdio.h>
#include <stdlib.h>
static struct { const char *name; unsigned long long n; } labpk_%(tag)s[32];
static void labpk_dump_%(tag)s(void) { for (int i = 0; i < 32 && labpk_%(tag)s[i].name; i++) fprintf(stderr, "LABPK %(tag)s class=%%s calls=%%llu\n", labpk_%(tag)s[i].name, labpk_%(tag)s[i].n); }
static void labpk_note_%(tag)s(const ScrDyn *d) {
  static int armed;
  if (!armed) { armed = 1; atexit(labpk_dump_%(tag)s); }
  const char *k = d->kind == SCR_DYN_OBJINST ? scr_dyn_objinst_class_of(d)->name : "(not an instance)";
  for (int i = 0; i < 32; i++) {
    if (!labpk_%(tag)s[i].name) labpk_%(tag)s[i].name = k;
    if (labpk_%(tag)s[i].name == k) { labpk_%(tag)s[i].n++; return; }
  }
}
'''
WANT = {'ctor': r'sc_f__x25__x25_m\d+_ColumnDefinition_constructor\w*', 'readCode': r'sc_f__x25_fn_\w+_readCode'}
done = {}
for f in glob.glob(sys.argv[1] + '/*.c'):
    s = open(f, encoding='utf8', errors='replace').read()
    changed = False
    for tag, name in WANT.items():
        m = re.search(r'^ScrDyn \*[^\n;]*\b' + name + r'\(([^\n]*)\) \{[^\n]*\n|^void [^\n;]*\b' + name + r'\(([^\n]*)\) \{[^\n]*\n', s, re.M)
        if not m: continue
        params = m.group(1) or m.group(2)
        p = re.search(r'ScrDyn \*(sc_l_packet\w*)', params)
        if not p: print('no dyn packet parameter:', f, tag, params[:300]); sys.exit(1)
        s = s[:m.end()] + '  labpk_note_%s(%s);\n' % (tag, p.group(1)) + s[m.end():]
        d = s.rfind('\n', 0, m.start()) + 1
        s = s[:d] + HELPER % {'tag': tag} + s[d:]
        done[tag] = f; changed = True
    if changed: open(f, 'w', encoding='utf8').write(s)
print('patched', done)
sys.exit(0 if len(done) == len(WANT) else 1)
