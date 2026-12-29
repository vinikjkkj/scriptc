# LAB: labpatch.py <dir> <arm>: patch the kept C of the REST build in place, one mechanism of the STMT_EXECUTE loop per arm. Bounds, not a repair.
#   a record built in its final slots (and the spread without temporary objects)   b record fields read by slot under a guard
#   c retain/release pairs of borrowed temporaries   d the string writer called directly   f indexed store without a string key   e all of them
import glob, re, sys

ROOT, ARM = sys.argv[1], sys.argv[2]
ON = set("abgdf") if ARM == "h" else set(ARM)
HEAD = re.compile(r"^[A-Za-z].*?\b(sc_f__x25_(?:_x25_)?m\d+_\w[\w$]*)\(.*\)\s*\{")
RET = re.compile(r"^\s*(?:\w[\w ]*\*\s*)(sc_t\d+) = (scr_dyn_retain|scr_closure_retain|sc_retain__\w+|sc_rretain_\w+)\((.*)\);(\s*/\*.*)?$")
count = {k: 0 for k in "abcdfg"}
safe_kinds = {"static closure": 0, "local": 0, "exports bag": 0, "refused": 0}

HELP = r"""
/* lab helpers */
static unsigned long lab_n[6];
static inline void lab_hit(int k) { unsigned long v = ++lab_n[k]; if (v == 1 || v == 1000 || v == 100000) fprintf(stderr, "LABHIT arm=%c n=%lu tu=%s\n", "abxdf"[k], v, __BASE_FILE__); }
static inline void lab_put(ScrDyn *o, const char *key, size_t n, ScrDyn *v) {
  if (o->v.obj.len < o->v.obj.cap) { ScrDynEntry *e = &o->v.obj.entries[o->v.obj.len++]; e->key = (char *)key; e->key_len = (uint32_t)n; e->key_static = 1; e->value_borrowed = 0; e->value = v; lab_hit(0); }
  else scr_dyn_obj_add_lit(o, key, n, v);
}
static inline ScrDyn *lab_slot(const ScrDyn *o, const ScrStr *s, unsigned i7, unsigned i5) {
  if (o->kind != SCR_DYN_OBJ || o->v.obj.ext != NULL) return NULL;
  unsigned i = o->v.obj.len == 7 ? i7 : o->v.obj.len == 5 ? i5 : 99u;
  if (i >= o->v.obj.len) return NULL;
  const ScrDynEntry *e = &o->v.obj.entries[i];
  if (e->key_len != s->len || memcmp(e->key, s->data, s->len) != 0) return NULL;
  lab_hit(1);
  return scr_dyn_retain(e->value);
}
static inline int lab_spread(ScrDyn *t, ScrDyn *s) {
  if (s->kind != SCR_DYN_OBJ || s->v.obj.ext != NULL || s->static_copy) return 0;
  for (uint32_t i = 0; i < s->v.obj.len; i++) { const ScrDynEntry *e = &s->v.obj.entries[i]; if (!e->key_static || (e->key_len == 4 && memcmp(e->key, "type", 4) == 0) || (e->key_len == 8 && memcmp(e->key, "unsigned", 8) == 0)) return 0; }
  scr_dyn_obj_reserve(t, (size_t)s->v.obj.len + 2);
  for (uint32_t i = 0; i < s->v.obj.len; i++) { const ScrDynEntry *e = &s->v.obj.entries[i]; lab_put(t, e->key, e->key_len, scr_dyn_retain(e->value)); }
  return 1;
}
static inline int lab_store(ScrDyn *a, double i, ScrDyn *v) {
  if (a->kind != SCR_DYN_ARR || a->static_copy || a->v.arr.ext != NULL || i != (double)(uint32_t)i || !(i >= 0 && i < (double)a->v.arr.len)) return 0;
  ScrDyn **p = &a->v.arr.items[(uint32_t)i], *old = *p; *p = scr_dyn_retain(v); scr_dyn_release(old); lab_hit(4); return 1;
}
"""
SLOTS = {"value": (0, 0), "type": (1, 3), "length": (2, 1), "byteLength": (3, 99), "writer": (4, 2), "unsigned": (5, 4), "isNull": (6, 99)}

def patch_fn(name, body, lits):
    if "a" in ON and "toParameter" in name:
        for i, l in enumerate(body):
            body[i], n = re.subn(r"scr_dyn_obj_add_lit\((sc_t\d+), (\"\w+\"), (\d+), ", r"lab_put(\1, \2, \3, ", l); count["a"] += n
    if "a" in ON and "encodeTypedParameter" in name and "sc_l_encoded_0" in "".join(body):
        text = "".join(body)
        a = re.search(r"  ScrDyn \*(sc_t\d+) = scr_dyn_new_obj\(\);[^\n]*\n  ScrDyn \*(sc_t\d+) = scr_dyn_retain\(sc_l_encoded_0\);", text)
        asg = list(re.finditer(r"  ScrDyn \*(sc_t\d+) = scr_dyn_assign\((sc_t\d+), (sc_t\d+)\);[^\n]*\n", text))
        assert a and len(asg) == 2, "spread shape"
        target, src = a[1], a[2]
        lit = re.search(r"  ScrDyn \*%s = scr_dyn_new_obj\(\);[^\n]*\n  scr_dyn_obj_reserve\(%s, 2\);[^\n]*\n" % (asg[1][3], asg[1][3]), text)
        assert lit, "literal shape"
        first = asg[0]
        copy = ("  int lab_ok = lab_spread(%s, %s);\n  if (!lab_ok) scr_dyn_release(scr_dyn_assign(%s, %s));\n"
                "  ScrDyn *%s = scr_dyn_retain(%s);\n") % (target, src, target, src, first[1], target)
        text = text[: first.start()] + copy + text[first.end() :]
        lit = re.search(r"  ScrDyn \*%s = scr_dyn_new_obj\(\);[^\n]*\n  scr_dyn_obj_reserve\(%s, 2\);[^\n]*\n" % (asg[1][3], asg[1][3]), text)
        text = text[: lit.start()] + "  ScrDyn *%s = scr_dyn_retain(%s);\n" % (asg[1][3], target) + text[lit.end() :]
        text = text.replace(asg[1][0], "  ScrDyn *%s = scr_dyn_retain(%s);\n" % (asg[1][1], target))
        text, n = re.subn(r"scr_dyn_obj_add_lit\(%s, (\"\w+\"), (\d+), " % asg[1][3], r"(lab_ok ? lab_put : scr_dyn_obj_set_lit)(%s, \1, \2, " % asg[1][3], text)
        assert n == 2
        count["a"] += n + 1
        body = text.splitlines(True)
    if "b" in ON and "Execute_toPacket" in name:
        for i, l in enumerate(body):
            m = re.match(r"(\s*)ScrDyn \*(sc_t\d+) = sc_dyn_key_get_lit\((sc_t\d+), (sc_t\d+), false\);", l)
            if not m:
                continue
            s = re.search(r"ScrStr \*%s = \(ScrStr \*\)&(sc_lit_\d+);" % m[4], "".join(body[:i]))
            prop = lits.get(s[1]) if s else None
            if prop in SLOTS:
                body[i] = "%sScrDyn *%s = lab_slot(%s, %s, %d, %d); if (!%s) %s = sc_dyn_key_get_lit(%s, %s, false);\n" % (m[1], m[2], m[3], m[4], *SLOTS[prop], m[2], m[2], m[3], m[4])
                count["b"] += 1
    if "f" in ON and "Execute_toPacket" in name and "sc_l_allParams_0" in "".join(body):
        text = "".join(body)
        m = re.search(r"  ScrStr \*(sc_t\d+) = scr_f64_to_scrstr\((sc_t\d+)\);[^\n]*\n", text)
        k = m and re.search(r"( *)scr_dyn_key_set\((sc_t\d+), %s, (sc_t\d+)\);[^\n]*\n" % m[1], text)
        assert m and k, "store shape"
        text = text[: k.start()] + "%sif (!lab_store(%s, %s, %s)) { ScrStr *lab_k = scr_f64_to_scrstr(%s); scr_dyn_key_set(%s, lab_k, %s); scr_str_release(lab_k); }\n" % (k[1], k[2], m[2], k[3], m[2], k[2], k[3]) + text[k.end() :]
        text = text.replace(m[0], "  ScrStr *%s = NULL;\n" % m[1])
        count["f"] += 1
        body = text.splitlines(True)
    if "d" in ON and "Execute_toPacket" in name and '"parameter.writer.call"' in "".join(body):
        text = "".join(body)
        m = re.search(r"( *)ScrDyn \*(sc_t\d+) = scr_dyn_invoke\((sc_t\d+), \"call\", (sc_t\d+), 3, \"parameter\.writer\.call\"\);[^\n]*\n", text)
        a = m and re.search(r"ScrDyn \*%s\[3\] = \{ (sc_t\d+), (sc_t\d+), (sc_t\d+) \};" % m[4], text)
        pk = m and re.search(r"sc_o__x25_(m\d+)_Packet \*(sc_t\d+) = sc_retain__\w+\(sc_l_packet_0\);[^\n]*\n\s*ScrDyn \*%s = " % a[1], text)
        assert m and a and pk, "call shape"
        fc = "sc_fc__x25_unbound__x25_%s_Packet_writeLengthCodedUtf8String_x25_generic" % pk[1]
        fn = "sc_f__x25__x25_%s_Packet_writeLengthCodedUtf8String_x25_0$b" % pk[1]
        new = ("%sScrDyn *%s;\n%sif (%s->kind == SCR_DYN_FUNC && scr_dyn_fn_clo(%s) == (ScrClosure *)&%s) { %s(sc_l_packet_0, %s, %s); lab_hit(3); %s = scr_dyn_undefined(); }\n"
               "%selse %s = scr_dyn_invoke(%s, \"call\", %s, 3, \"parameter.writer.call\");\n") % (m[1], m[2], m[1], m[3], m[3], fc, fn, a[2], a[3], m[2], m[1], m[2], m[3], m[4])
        text = text[: m.start()] + new + text[m.end() :]
        count["d"] += 1
        body = text.splitlines(True)
    if "c" in ON or "g" in ON:
        text = "".join(body)
        drop, keep = set(), {}
        for i, l in enumerate(body):
            m = RET.match(l.rstrip("\n"))
            if not m:
                continue
            t = m[1]
            if re.search(r"(=\s*%s\s*;|return %s\s*;)" % (t, t), text) or not re.search(r"\b(scr_dyn_release|scr_closure_release|sc_release__\w+|sc_rrelease_\w+)\(%s\);" % t, text):
                continue
            if "g" in ON:
                e = m[3]
                rel = [k for k, x in enumerate(body) if re.match(r"\s*(?:scr_dyn_release|scr_closure_release|sc_release__\w+|sc_rrelease_\w+)\(%s\);" % t, x)]
                span = "".join(body[i + 1 : max(rel) + 1])
                if re.fullmatch(r"\(ScrClosure \*\)&sc_fc_\w+", e): safe_kinds["static closure"] += 1
                elif re.fullmatch(r"sc_g_m\d+__x25_exportsbag", e) and e not in late: safe_kinds["exports bag"] += 1
                elif re.fullmatch(r"sc_l_\w+", e) and max(rel) > i and not re.search(r"(?<![\w$])%s = |&%s\b|release\w*\(%s\)" % ((re.escape(e),) * 3), span): safe_kinds["local"] += 1
                else:
                    safe_kinds["refused"] += 1
                    continue
            keep[i] = re.sub(r"= %s\((.*)\);" % re.escape(m[2]), r"= \1;", l, count=1)
            drop.add(t)
        for i, l in keep.items():
            body[i] = l
        for i, l in enumerate(body):
            m = re.match(r"\s*(?:scr_dyn_release|scr_closure_release|sc_release__\w+|sc_rrelease_\w+)\((sc_t\d+)\);", l)
            if m and m[1] in drop:
                body[i] = "\n"
        count["g" if "g" in ON else "c"] += len(drop)
    return body

files = sorted(glob.glob(ROOT + "/*.c") + glob.glob(ROOT + "/*.scrh"))
src = {f: open(f, encoding="utf-8", errors="surrogateescape", newline="").read() for f in files}
found = sorted({m[1] for t in src.values() for m in re.finditer(r"\bsc_f__x25_(?:_x25_)?m(\d+)_(?:Execute_toPacket|toParameter|integerHint|Packet_writeInt8)_x25", t)})
assert found, "no module of the loop"
MODS = r"m(%s)_" % "|".join(found)
print("labpatch modules", found)
# a module global may be borrowed only when nothing but a module init writes it
late = set()
for t in src.values():
    fn = ""
    for l in t.splitlines():
        h = HEAD.match(l)
        if h: fn = h[1]
        w = re.match(r"\s*(sc_g_m\d+__x25_exportsbag) = ", l)
        if w and "_init_" not in fn and not l.rstrip().endswith("= NULL;"): late.add(w[1])
lits = {}
for t in src.values():
    for m in re.finditer(r"\b(sc_lit_\d+) =\s*\{\s*SCR_STR_IMMORTAL, \d+, \w+, \"(\w+)\"", t):
        lits[m[1]] = m[2]
for f, text in src.items():
    lines, out, i, touched = text.splitlines(True), [], 0, False
    while i < len(lines):
        m = HEAD.match(lines[i])
        if m and re.search(MODS, m[1]):
            j = i
            while j < len(lines) and lines[j].rstrip("\n") != "}":
                j += 1
            body = patch_fn(m[1], lines[i : j + 1], lits)
            touched = True
            out += body
            i = j + 1
        else:
            out.append(lines[i]); i += 1
    if touched and not f.endswith(".scrh"):
        s = "".join(out)
        at = [x.end() for x in re.finditer(r"^#include [^\n]*\n", s, re.M)][-1]
        s = s[:at] + "#include <stdio.h>\n" + s[at:]
        k = re.search(r"^(static |)[A-Za-z][^\n]*\bsc_f__x25_[^\n]*\)\s*\{", s, re.M)
        s = s[: k.start()] + HELP + s[k.start() :]
        open(f, "w", encoding="utf-8", errors="surrogateescape", newline="").write(s)
print("labpatch %s: sites %s literals=%d safe=%s" % (ARM, count, len(lits), safe_kinds))
sys.exit(0 if all(count[k] for k in ON) else 1)
