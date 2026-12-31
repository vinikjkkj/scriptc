# LAB: labpatch.py <dir> <arm>: patch the kept C of a build in place. In Execute.toPacket only:
#   m    a 4-entry cache of toParameter's record, keyed by the argument's kind and value bits, the hint's columnType and flags, and the
#        encoding, timezone and jsonAsString handles; emptied at every toPacket call. Only strings and numbers that are not NaN enter.
#   m2   m, plus the later loops' property reads of a cached record answered from the entry
#   p    m2 as the proof: every statement is built cached and then plain, the two packets are compared byte by byte, the plain one is sent
# Env of a patched binary: LAB_CNT=<file> counters (calls, hits, misses, reads reused, compared, mismatches), LAB_MEMO=0 cache off,
# LAB_PLANT=1 a deliberate defect (numbers match by kind alone) that the proof arm has to report.
import glob, re, sys

ROOT, ARM = sys.argv[1], sys.argv[2]
assert ARM in ("m", "m2", "p")
PROPS = ["value", "type", "length", "byteLength", "writer", "unsigned", "isNull"]

HELP = r"""
/* lab helpers */
typedef struct { ScrDyn *key, *rec, *enc, *tz, *js; int hinted; double ct, fl; ScrDyn *f[7]; } LabEnt;
static LabEnt lab_e[4];
static int lab_n, lab_next, lab_off, lab_on, lab_plant, lab_ready;
static uint64_t lab_dummy[6], *lab_c = lab_dummy;
static const SCR_STR_LIT(11) lab_ct = { SCR_STR_IMMORTAL, 10, 10u, "columnType" };
static const SCR_STR_LIT(6) lab_fl = { SCR_STR_IMMORTAL, 5, 5u, "flags" };
static void lab_init(void) {
  const char *f = getenv("LAB_CNT"), *m = getenv("LAB_MEMO"), *pl = getenv("LAB_PLANT");
  lab_ready = 1; lab_on = !(m && m[0] == '0'); lab_plant = pl && pl[0] == '1';
  if (f) {
    int fd = open(f, O_RDWR | O_CREAT, 0644);
    if (fd >= 0 && ftruncate(fd, 48) == 0) { void *p = mmap(NULL, 48, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0); if (p != MAP_FAILED) lab_c = p; }
    if (fd >= 0) close(fd);
  }
}
static void lab_drop(LabEnt *e) {
  scr_dyn_release(e->key); scr_dyn_release(e->rec);
  for (int i = 0; i < 7; i++) if (e->f[i]) scr_dyn_release(e->f[i]);
  memset(e, 0, sizeof *e);
}
static void lab_clear(void) { for (int i = 0; i < lab_n; i++) lab_drop(&lab_e[i]); lab_n = 0; lab_next = 0; }
typedef ScrDyn *(*LabFn)(ScrDyn *, ScrDyn *, ScrDyn *, ScrDyn *, ScrDyn *);
static ScrDyn *lab_param(LabFn fn, ScrDyn *v, ScrDyn *enc, ScrDyn *tz, ScrDyn *js, ScrDyn *hint) {
  if (lab_off) return fn(v, enc, tz, js, hint);
  lab_c[0]++;
  if (!lab_on || !(v->kind == SCR_DYN_STR || (v->kind == SCR_DYN_NUM && v->v.num == v->v.num))) { lab_c[2]++; return fn(v, enc, tz, js, hint); }
  int hinted = scr_dyn_truthy(hint);
  double ct = 0, fl = 0;
  if (hinted) {
    ScrDyn *a = sc_dyn_key_get(hint, (ScrStr *)&lab_ct, false), *b = sc_dyn_key_get(hint, (ScrStr *)&lab_fl, false);
    int ok = a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM;
    if (ok) { ct = a->v.num; fl = b->v.num; }
    scr_dyn_release(a); scr_dyn_release(b);
    if (!ok) { lab_c[2]++; return fn(v, enc, tz, js, hint); }
  }
  for (int i = 0; i < lab_n; i++) {
    LabEnt *e = &lab_e[i];
    if (e->key->kind != v->kind || e->hinted != hinted || memcmp(&e->ct, &ct, 8) || memcmp(&e->fl, &fl, 8) || e->enc != enc || e->tz != tz || e->js != js) continue;
    if (v->kind == SCR_DYN_STR ? !scr_str_eq_marker(e->key->v.str, v->v.str) : (!lab_plant && memcmp(&e->key->v.num, &v->v.num, 8) != 0)) continue;
    lab_c[1]++;
    ScrDyn *r = scr_dyn_retain(e->rec);
    scr_dyn_release(v);
    return r;
  }
  lab_c[2]++;
  ScrDyn *k = scr_dyn_retain(v);
  ScrDyn *r = fn(v, enc, tz, js, hint);
  if (scr_exc_pending()) { scr_dyn_release(k); return r; }
  LabEnt *e;
  if (lab_n < 4) e = &lab_e[lab_n++];
  else { e = &lab_e[lab_next]; lab_next = (lab_next + 1) & 3; lab_drop(e); }
  e->key = k; e->rec = scr_dyn_retain(r); e->enc = enc; e->tz = tz; e->js = js; e->hinted = hinted; e->ct = ct; e->fl = fl;
  return r;
}
static inline ScrDyn *lab_read(ScrDyn *o, ScrStr *s, int p, ScrDyn *(*get)(ScrDyn *, ScrStr *, bool)) {
  if (!lab_off) for (int i = 0; i < lab_n; i++) if (lab_e[i].rec == o) {
    if (lab_e[i].f[p]) { lab_c[3]++; return scr_dyn_retain(lab_e[i].f[p]); }
    ScrDyn *r = get(o, s, false);
    if (!scr_exc_pending()) lab_e[i].f[p] = scr_dyn_retain(r);
    return r;
  }
  return get(o, s, false);
}
"""

files = sorted(glob.glob(ROOT + "/*.c") + glob.glob(ROOT + "/*.scrh"))
src = {f: open(f, encoding="utf-8", errors="surrogateescape", newline="").read() for f in files}
lits = {}
for t in src.values():
    for m in re.finditer(r"\b(sc_lit_\d+) =\s*\{\s*SCR_STR_IMMORTAL, \d+, \w+, \"(\w+)\"", t):
        lits[m[1]] = m[2]
DEF = re.compile(r"^(sc_o__x25_(m\d+)_Packet) \* (sc_f__x25__x25_(m\d+)_Execute_toPacket_x25_raw\$b)\((sc_o__x25_m\d+_Execute) \*sc_l_this_0\) \{[^\n]*\n", re.M)
hits = [(f, m) for f, t in src.items() for m in DEF.finditer(t)]
assert len(hits) == 1, "toPacket definitions: %d" % len(hits)
f, d = hits[0]
text = src[f]
end = text.index("\n}\n", d.end()) + 3
body = text[d.end() : end]
pkt, pm, name, exe = d[1], d[2], d[3], d[5]
body, ncall = re.subn(r"= (sc_f__x25_m\d+_toParameter_x25_0\$b)\(", r"= lab_param(\1, ", body)
assert ncall == 2, "toParameter sites: %d" % ncall
nread = {}
if ARM in ("m2", "p"):
    strs = dict(re.findall(r"ScrStr \*(sc_t\d+) = \(ScrStr \*\)&(sc_lit_\d+);", body))
    def read(m):
        prop = lits.get(strs.get(m[3]))
        if prop not in PROPS:
            return m[0]
        nread[prop] = nread.get(prop, 0) + 1
        return "= lab_read(%s, %s, %d, %s);" % (m[2], m[3], PROPS.index(prop), m[1])
    body = re.sub(r"= (sc_dyn_key_get(?:_lit)?)\((sc_t\d+), (sc_t\d+), false\);", read, body)
    assert all(p in nread for p in ("type", "writer", "isNull", "value")), "reads: %s" % nread

wrap = "%s * %s(%s *sc_l_this_0) {\n  if (!lab_ready) lab_init();\n  lab_clear();\n  %s *r = lab_inner(sc_l_this_0);\n  lab_clear();\n" % (pkt, name, exe, pkt)
if ARM == "p":
    wrap += """  if (scr_exc_pending()) return r;
  lab_off = 1;
  %s *q = lab_inner(sc_l_this_0);
  lab_off = 0;
  if (scr_exc_pending()) return q;
  ScrDyn *a = r->sc_fld_buffer, *b = q->sc_fld_buffer;
  lab_c[4]++;
  if (a->kind != SCR_DYN_BYTES || b->kind != SCR_DYN_BYTES || a->v.bytes->len != b->v.bytes->len || memcmp(a->v.bytes->data, b->v.bytes->data, a->v.bytes->len) != 0) lab_c[5]++;
  sc_release__x25_%s_Packet(r);
  return q;
}
""" % (pkt, pm)
else:
    wrap += "  return r;\n}\n"
new = HELP + "static %s * lab_inner(%s *sc_l_this_0) {\n" % (pkt, exe) + body + wrap
text = text[: d.start()] + new + text[end:]
inc = [x.end() for x in re.finditer(r"^#include [^\n]*\n", text, re.M)][0]
text = "#ifndef _DEFAULT_SOURCE\n#define _DEFAULT_SOURCE 1\n#endif\n" + text[:inc] + "#include <fcntl.h>\n#include <stdlib.h>\n#include <string.h>\n#include <sys/mman.h>\n#include <unistd.h>\n" + text[inc:]
open(f, "w", encoding="utf-8", errors="surrogateescape", newline="").write(text)
print("labpatch %s: %s toParameter sites=%d reads=%s literals=%d" % (ARM, f.rsplit("/", 1)[-1], ncall, nread, len(lits)))
