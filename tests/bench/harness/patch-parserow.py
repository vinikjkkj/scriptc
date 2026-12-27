# lab/dynmysql, a ceiling measurement and not a compiler change: put a hand-written body in front of pg's Result.parseRow in the kept C.
# The row is built from a shape read once per `fields` array (names, text format) with direct element reads and direct parser calls;
# anything else (rowAsArray, binary, duplicate or over 64 columns, non-array operands) runs the emitted body.
import glob, os, re, sys

d = sys.argv[1]
head = re.compile(r'^ScrDyn \* (sc_f__x25__x25_(m\d+)_Result_parseRow)\(([^)]*)\) \{', re.M)
for path in sorted(glob.glob(os.path.join(d, '*.c'))):
    if path.endswith('.icu.c'):
        continue
    src = open(path, encoding='utf-8', errors='surrogateescape').read()
    m = head.search(src)
    if m:
        break
else:
    sys.exit('parseRow not found')

name, mod, params = m.group(1), m.group(2), m.group(3)
cls = 'sc_o__x25_%s_Result' % mod
body = src[m.start():src.index('\n}\n', m.start()) + 3]
lits = re.findall(r'ScrStr \*sc_t\d+ = \(ScrStr \*\)&(sc_lit_\d+);\s*\n(?:#line[^\n]*\n)?\s*ScrDyn \*sc_t\d+ = sc_dyn_key_get_lit', body)
if len(lits) < 2:
    sys.exit('field name and format literals not found: %r' % lits)
name_lit, format_lit = lits[0], lits[1]

src = src[:m.start()] + 'static ScrDyn * %s__orig(%s);\n' % (name, params) + body.replace(name + '(', name + '__orig(', 1).replace('ScrDyn * ', 'static ScrDyn * ', 1) + src[m.start() + len(body):]
src += '''
static ScrDyn *lab_fields;
static ScrDyn *lab_names[64];
static uint32_t lab_n;
static bool lab_usable;
static unsigned long long lab_fast, lab_slow;
static void lab_report(void) { fprintf(stderr, "labparserow fast=%%llu slow=%%llu\\n", lab_fast, lab_slow); }

static void lab_shape(ScrDyn *fields) {
  if (lab_fields == NULL) atexit(lab_report);
  for (uint32_t i = 0; i < lab_n; i++) scr_dyn_release(lab_names[i]);
  lab_n = 0;
  lab_usable = false;
  if (lab_fields != NULL) scr_dyn_release(lab_fields);
  lab_fields = scr_dyn_retain(fields);
  uint32_t n = fields->v.arr.len;
  if (n > 64) return;
  for (uint32_t i = 0; i < n; i++) {
    ScrDyn *f = fields->v.arr.items[i];
    ScrDyn *k = sc_dyn_key_get_lit(f, (ScrStr *)&%(name)s, false);
    ScrDyn *fmt = sc_dyn_key_get_lit(f, (ScrStr *)&%(format)s, false);
    bool ok = k->kind == SCR_DYN_STR && !(fmt->kind == SCR_DYN_STR && fmt->v.str->len == 6 && memcmp(fmt->v.str->data, "binary", 6) == 0);
    scr_dyn_release(fmt);
    lab_names[lab_n++] = k;
    for (uint32_t j = 0; ok && j < i; j++) ok = !scr_str_eq(lab_names[j]->v.str, k->v.str);
    if (!ok) return;
  }
  lab_usable = true;
}
''' % {'name': name_lit, 'format': format_lit}
src += '''
ScrDyn * %(fn)s(%(cls)s *self, ScrDyn *row_data) {
  ScrDyn *as_array = self->sc_fld__x23___sc_own_x24_parseRow_x24__parseRowAsArray_x24_rowAsArray;
  ScrDyn *fields = self->sc_fld_fields, *parsers = self->sc_fld__parsers;
  if (!scr_dyn_truthy(as_array) && row_data->kind == SCR_DYN_ARR && fields->kind == SCR_DYN_ARR && parsers->kind == SCR_DYN_ARR) {
    if (fields != lab_fields) lab_shape(fields);
    uint32_t n = row_data->v.arr.len;
    if (lab_usable && n == lab_n && parsers->v.arr.len >= n) {
      lab_fast++;
      ScrDyn *row = scr_dyn_new_obj();
      scr_dyn_obj_reserve(row, n);
      for (uint32_t i = 0; i < n; i++) {
        ScrDyn *raw = row_data->v.arr.items[i];
        ScrDyn *value;
        if (raw->kind == SCR_DYN_NULL) {
          value = scr_dyn_new_null();
        } else {
          ScrDyn *args[1] = { raw };
          value = scr_dyn_call(parsers->v.arr.items[i], args, 1, "this._parsers[i]");
          if (__builtin_expect(scr_exc_pending(), 0)) {
            scr_dyn_release(value);
            scr_dyn_release(row);
            row = NULL;
            break;
          }
        }
        scr_dyn_obj_set(row, lab_names[i]->v.str->data, lab_names[i]->v.str->len, value);
      }
      sc_release__x25_%(mod)s_Result(self);
      scr_dyn_release(row_data);
      return row;
    }
  }
  lab_slow++;
  return %(fn)s__orig(self, row_data);
}
''' % {'fn': name, 'cls': cls, 'mod': mod}
open(path, 'w', encoding='utf-8', errors='surrogateescape').write(src)
print('patched %s in %s (name %s, format %s)' % (name, os.path.basename(path), name_lit, format_lit))
