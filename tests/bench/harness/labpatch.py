# LAB: labpatch.py <dir> <arm>: patch the kept C of a build in place. In Execute.toPacket only:
#   m    a 4-entry cache of toParameter's record, keyed by the argument's kind and value bits, the hint's columnType and flags, and the
#        encoding, timezone and jsonAsString handles; emptied at every toPacket call. Only strings and numbers that are not NaN enter.
#   m2   m, plus the later loops' property reads of a cached record answered from the entry
#   p    m2 as the proof: every statement is built cached and then plain, the two packets are compared byte by byte, the plain one is sent
# Env of a patched binary: LAB_CNT=<file> counters (calls, hits, misses, reads reused, compared, mismatches), LAB_MEMO=0 cache off,
# LAB_PLANT=1 a deliberate defect (numbers match by kind alone) that the proof arm has to report.
import glob, re, sys

ROOT, ARM = sys.argv[1], sys.argv[2]
assert ARM in ("m", "b", "w", "pb", "pw")
CACHE, COPY, RAW, PROOF = ARM in ("m", "b", "pb"), ARM in ("b", "pb"), ARM in ("w", "pw"), ARM in ("pb", "pw")
PROPS = ["value", "type", "length", "byteLength", "writer", "unsigned", "isNull"]

HELP = r"""
/* lab helpers */
typedef struct { ScrDyn *key, *rec, *enc, *tz, *js; int hinted; double ct, fl; ScrDyn *f[7]; } LabEnt;
static LabEnt lab_e[4];
static int lab_n, lab_next, lab_off, lab_on, lab_plant, lab_ready;
static uint64_t lab_dummy[8], *lab_c = lab_dummy;
static const SCR_STR_LIT(11) lab_ct = { SCR_STR_IMMORTAL, 10, 10u, "columnType" };
static const SCR_STR_LIT(6) lab_fl = { SCR_STR_IMMORTAL, 5, 5u, "flags" };
static void lab_init(void) {
  const char *f = getenv("LAB_CNT"), *m = getenv("LAB_MEMO"), *pl = getenv("LAB_PLANT");
  lab_ready = 1; lab_on = !(m && m[0] == '0'); lab_plant = pl ? pl[0] - '0' : 0;
  if (f) {
    int fd = open(f, O_RDWR | O_CREAT, 0644);
    if (fd >= 0 && ftruncate(fd, 64) == 0) { void *p = mmap(NULL, 64, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0); if (p != MAP_FAILED) lab_c = p; }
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
    if (v->kind == SCR_DYN_STR ? !scr_str_eq_marker(e->key->v.str, v->v.str) : (lab_plant != 1 && memcmp(&e->key->v.num, &v->v.num, 8) != 0)) continue;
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

EXTRA = r"""
static int lab_planted;
static void lab_set_off(PKT *p, double v) {
  ScrDyn *n = sc_td_lldq5k(v);
  scr_ord_note(p->sc_ord, 4);
  scr_cbit_note(p, n);
  ScrDyn *old = p->sc_fld_offset;
  p->sc_fld_offset = scr_dyn_keep(n);
  scr_dyn_release(old);
}
static int lab_buf(PKT *p, uint8_t **d, size_t *len, double *off) {
  ScrDyn *b = p->sc_fld_buffer, *o = p->sc_fld_offset;
  if (b->kind != SCR_DYN_BYTES || o->kind != SCR_DYN_NUM) return 0;
  ScrBytes *y = b->v.bytes;
  if (scr_bytes_own_of(y) != NULL || y->flavor == SCR_BF_DATAVIEW || !(b->buffer || y->flavor == SCR_BF_BUFFER)) return 0;
  double v = o->v.num;
  if (!(v >= 0 && v <= (double)y->len && (double)(size_t)v == v)) return 0;
  *d = (uint8_t *)y->data; *len = y->len; *off = v;
  return 1;
}
"""
COPYC = r"""
typedef struct { size_t from; double off[8]; } LabHist;
static LabHist lab_h[2];
static size_t lab_find(ScrDyn *all, size_t i, size_t from, size_t total, size_t *period) {
  if (all->kind != SCR_DYN_ARR || all->static_copy || total > all->v.arr.len || i >= total) return 0;
  ScrDyn **a = all->v.arr.items;
  size_t best = 0;
  for (size_t P = 1; P <= 3; P++) {
    if (i < from + P || a[i] != a[i - P]) continue;
    size_t j = i + 1;
    while (j < total && a[j] == a[j - P]) j++;
    size_t k = (j - i) / P;
    if (k >= 2 && k * P > best) { best = k * P; *period = P; }
  }
  return best;
}
/* types and values loops: hist keeps the offset at the start of the last 8 iterations; a repeated run is the bytes of one period, doubled out */
static size_t lab_copy(PKT *p, ScrDyn *all, int h, double di, double total) {
  LabHist *H = &lab_h[h];
  size_t i = (size_t)di, P = 0, n;
  if (lab_off) return 0;
  if (i == 0) H->from = 0;
  uint8_t *d; size_t len; double off;
  if (!lab_buf(p, &d, &len, &off)) { H->from = i + 1; return 0; }
  H->off[i & 7] = off;
  n = lab_find(all, i, H->from, (size_t)total, &P);
  if (n == 0) return 0;
  double off0 = H->off[(i - P) & 7];
  size_t L = (size_t)(off - off0), want = L * (n / P);
  if (L == 0 || off + (double)want > (double)len) return 0;
  uint8_t *dst = d + (size_t)off;
  memcpy(dst, d + (size_t)off0, L);
  for (size_t done = L; done < want;) { size_t c = done < want - done ? done : want - done; memcpy(dst + done, dst, c); done += c; }
  if (lab_plant == 2 && !lab_planted) { dst[want - 1] ^= 1; lab_planted = 1; }
  lab_set_off(p, off + (double)want);
  H->from = i + n;
  lab_c[7] += n;
  return n;
}
static size_t lab_sum(ScrDyn *all, double di, double total, ScrDyn **length) {
  size_t i = (size_t)di, P = 0;
  if (lab_off || (*length)->kind != SCR_DYN_NUM) return 0;
  size_t n = lab_find(all, i, 0, (size_t)total, &P);
  if (n == 0) return 0;
  double S = 0;
  for (size_t j = i - P; j < i; j++) {
    ScrDyn *z = sc_dyn_key_get(all->v.arr.items[j], (ScrStr *)&LIT_isNull, false);
    bool isnull = scr_dyn_truthy(z);
    scr_dyn_release(z);
    if (isnull) continue;
    ScrDyn *l = sc_dyn_key_get(all->v.arr.items[j], (ScrStr *)&LIT_length, false);
    int ok = l->kind == SCR_DYN_NUM;
    if (ok) S += l->v.num;
    scr_dyn_release(l);
    if (!ok) return 0;
  }
  ScrDyn *old = *length;
  *length = sc_td_lldq5k(old->v.num + S * (double)(n / P));
  scr_dyn_release(old);
  return n;
}
"""
RAWC = r"""
static struct { PKT *p; uint8_t *d; size_t len; double off; } lab_w;
static void lab_flush(void) { if (lab_w.p) { PKT *p = lab_w.p; lab_w.p = NULL; lab_set_off(p, lab_w.off); } }
static inline int lab_open(PKT *p) {
  if (lab_w.p == p) return 1;
  lab_flush();
  if (!lab_buf(p, &lab_w.d, &lab_w.len, &lab_w.off)) return 0;
  lab_w.p = p;
  return 1;
}
static inline int lab_put8(double v) {
  if (!(v >= 0 && v <= 255 && (double)(uint8_t)v == v && lab_w.off < (double)lab_w.len)) return 0;
  lab_w.d[(size_t)lab_w.off] = (uint8_t)v;
  lab_w.off += 1; lab_c[6]++;
  return 1;
}
static void lab_wi8(PKT *p, double v) {
  if (!lab_off && lab_open(p) && lab_put8(v)) return;
  lab_flush();
  WI8_0(p, v);
}
static void lab_wi8d(PKT *p, ScrDyn *v) {
  if (!lab_off && v->kind == SCR_DYN_NUM && lab_open(p) && lab_put8(v->v.num)) return;
  lab_flush();
  WI8_1(p, v);
}
static int lab_w_type(PKT *p, ScrDyn *all, double di, int qa, ScrDyn *np) {
  size_t i = (size_t)di;
  if (lab_off) return 0;
  if (all->kind != SCR_DYN_ARR || i >= all->v.arr.len || (qa && !(np->kind == SCR_DYN_NUM && di < np->v.num))) { lab_flush(); return 0; }
  ScrDyn *r = all->v.arr.items[i];
  ScrDyn *t = sc_dyn_key_get(r, (ScrStr *)&LIT_type, false), *u = sc_dyn_key_get(r, (ScrStr *)&LIT_unsigned, false);
  int done = 0;
  if (t->kind == SCR_DYN_NUM && lab_open(p) && lab_w.off + 3 <= (double)lab_w.len && t->v.num >= 0 && t->v.num <= 255 && (double)(uint8_t)t->v.num == t->v.num) {
    lab_put8(t->v.num);
    lab_put8(scr_dyn_truthy(u) ? 128 : 0);
    if (qa) lab_put8(0);
    done = 1;
  }
  scr_dyn_release(t); scr_dyn_release(u);
  if (!done) lab_flush();
  return done;
}
static int lab_w_value(PKT *p, ScrDyn *all, double di) {
  size_t i = (size_t)di;
  if (lab_off) return 0;
  if (all->kind != SCR_DYN_ARR || i >= all->v.arr.len) { lab_flush(); return 0; }
  ScrDyn *r = all->v.arr.items[i];
  ScrDyn *z = sc_dyn_key_get(r, (ScrStr *)&LIT_isNull, false);
  bool isnull = scr_dyn_truthy(z);
  scr_dyn_release(z);
  if (isnull) return 1;
  ScrDyn *w = sc_dyn_key_get(r, (ScrStr *)&LIT_writer, false), *v = sc_dyn_key_get(r, (ScrStr *)&LIT_value, false), *bl = sc_dyn_key_get(r, (ScrStr *)&LIT_byteLength, false);
  int done = 0;
  if (w->kind == SCR_DYN_FUNC && lab_open(p)) {
    ScrClosure *clo = scr_closure_retain(w->v.fn.clo); /* a writer boxed, cast and boxed again sits behind the dyn adapter */
    while (clo->fn == (void *)&ADAPTER) { ScrClosure *inner = (ScrClosure *)scr_box_get_ref(clo->caps[0]); scr_closure_release(clo); clo = inner; }
    if (clo == (ScrClosure *)&FC_double && v->kind == SCR_DYN_NUM && lab_w.off + 8 <= (double)lab_w.len) {
      double x = v->v.num;
      memcpy(lab_w.d + (size_t)lab_w.off, &x, 8);
      if (lab_plant == 2 && !lab_planted) { lab_w.d[(size_t)lab_w.off] ^= 1; lab_planted = 1; }
      lab_w.off += 8; lab_c[6]++; lab_c[3]++; done = 1;
    } else if (clo == (ScrClosure *)&FC_utf8 && v->kind == SCR_DYN_STR && bl->kind == SCR_DYN_NUM && bl->v.num == (double)v->v.str->len && v->v.str->len < 251 && lab_w.off + 1 + bl->v.num <= (double)lab_w.len) {
      lab_put8(bl->v.num);
      memcpy(lab_w.d + (size_t)lab_w.off, v->v.str->data, v->v.str->len);
      if (lab_plant == 2 && !lab_planted) { lab_w.d[(size_t)lab_w.off - 1] ^= 1; lab_planted = 1; }
      lab_w.off += v->v.str->len; lab_c[6]++; lab_c[3]++; done = 1;
    }
    scr_closure_release(clo);
  }
  scr_dyn_release(w); scr_dyn_release(v); scr_dyn_release(bl);
  if (!done) lab_flush();
  return done;
}
"""

def lit_of(name, body):
    ids = [i for i in set(re.findall(r"sc_lit_\d+", body)) if lits.get(i) == name]
    assert len(ids) == 1, "literal %s: %s" % (name, ids)
    return ids[0]

def loop_head(body, idx):
    m = list(re.finditer(r"double sc_t\d+ = sc_l_%s;\n(?:(?!for \(;;\))[^\n]*\n){1,10}?[^\n]*if \(!\(sc_t\d+\)\) break;\n\s*\{\n" % idx, body))
    assert len(m) == 1, "loop head %s: %d" % (idx, len(m))
    return m[0].end()

def insert(body, idx, code):
    at = loop_head(body, idx)
    return body[:at] + code + body[at:]

def helpers(body, pkt, pm):
    out = EXTRA
    if COPY: out += COPYC
    if RAW: out += RAWC
    out = out.replace("PKT", pkt)
    if COPY:
        for n in ("isNull", "length"): out = out.replace("LIT_" + n, lit_of(n, body))
    if RAW:
        ad = sorted(set(re.findall(r"\b(sc_dfa_\w+)\(ScrClosure \*sc_env, ScrDyn \*a0\) \{ /\* dyn fn adapter to func\(dyn\)=>void", "".join(src.values()))))
        assert len(ad) == 1, "adapter: %s" % ad
        out = out.replace("ADAPTER", ad[0])
        for n in ("type", "unsigned", "isNull", "writer", "value", "byteLength"): out = out.replace("LIT_" + n, lit_of(n, body))
        out = out.replace("WI8_0", "sc_f__x25__x25_%s_Packet_writeInt8_x25_0$b" % pm).replace("WI8_1", "sc_f__x25__x25_%s_Packet_writeInt8_x25_1$b" % pm)
        out = out.replace("FC_double", "sc_fc__x25_unbound__x25_%s_Packet_writeDouble_x25_generic" % pm).replace("FC_utf8", "sc_fc__x25_unbound__x25_%s_Packet_writeLengthCodedUtf8String_x25_generic" % pm)
    return out

def loops(body, pm):
    total = "scr_dyn_to_number(sc_l_totalParams_0)"
    if COPY:
        body = insert(body, "i_3", "  { size_t n = lab_sum(sc_l_allParams_0, sc_l_i_3, %s, &sc_l_length_0); if (n) { sc_l_i_3 += (double)n; continue; } }\n" % total)
        lim = "(sc_l_useQueryAttributes_0 != 0 && scr_dyn_to_number(sc_l_numParams_0) < %s ? scr_dyn_to_number(sc_l_numParams_0) : %s)" % (total, total)
        body = insert(body, "i_5", "  { size_t n = lab_copy(sc_l_packet_0, sc_l_allParams_0, 0, sc_l_i_5, %s); if (n) { sc_l_i_5 += (double)n; continue; } }\n" % lim)
        body = insert(body, "i_6", "  { size_t n = lab_copy(sc_l_packet_0, sc_l_allParams_0, 1, sc_l_i_6, %s); if (n) { sc_l_i_6 += (double)n; continue; } }\n" % total)
    if RAW:
        at = body.index("bool sc_", body.index("sc_l_totalParams_0;\n"))  # any point after the header is written
        head, tail = body[:loop_head(body, "i_4")], body[loop_head(body, "i_4"):]
        cut = head.rindex("sc_l_bitmap_0 = ")
        body = head + tail
        body, n0 = re.subn(r"sc_f__x25__x25_%s_Packet_writeInt8_x25_0\$b\((?=sc_t\d+, sc_t\d+\);)" % pm, "lab_wi8(", body[cut:])
        body = head[:cut] + body
        body, n1 = re.subn(r"sc_f__x25__x25_%s_Packet_writeInt8_x25_1\$b\((?=sc_t\d+, sc_t\d+\);)" % pm, "lab_wi8d(", body)
        assert n0 >= 4 and n1 == 1, "writeInt8 sites: %d %d" % (n0, n1)
        body = insert(body, "i_5", "  if (lab_w_type(sc_l_packet_0, sc_l_allParams_0, sc_l_i_5, sc_l_useQueryAttributes_0 != 0, sc_l_numParams_0)) { sc_l_i_5 += 1; continue; }\n")
        body = insert(body, "i_6", "  if (lab_w_value(sc_l_packet_0, sc_l_allParams_0, sc_l_i_6)) { sc_l_i_6 += 1; continue; }\n")
        v = loop_head(body, "i_6")
        m = re.compile(r"\n  sc_o__x25_%s_Packet \*sc_t\d+ = sc_l_packet_0;" % pm).search(body, v)
        assert m, "no statement after the values loop"
        body = body[:m.start()] + "\n  lab_flush();" + body[m.start():]
    return body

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
ncall = 0
if CACHE:
    body, ncall = re.subn(r"= (sc_f__x25_m\d+_toParameter_x25_0\$b)\(", r"= lab_param(\1, ", body)
    assert ncall == 2, "toParameter sites: %d" % ncall
extra = helpers(body, pkt, pm) if (COPY or RAW) else ""
body = loops(body, pm)
wrap = "%s * %s(%s *sc_l_this_0) {\n  if (!lab_ready) lab_init();\n  lab_clear();\n%s  %s *r = lab_inner(sc_l_this_0);\n  lab_clear();\n" % (pkt, name, exe, "  lab_w.p = NULL;\n" if RAW else "", pkt)
if PROOF:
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
new = HELP + extra + "static %s * lab_inner(%s *sc_l_this_0) {\n" % (pkt, exe) + body + wrap
text = text[: d.start()] + new + text[end:]
inc = [x.end() for x in re.finditer(r"^#include [^\n]*\n", text, re.M)][0]
text = "#ifndef _DEFAULT_SOURCE\n#define _DEFAULT_SOURCE 1\n#endif\n" + text[:inc] + "#include <fcntl.h>\n#include <stdlib.h>\n#include <string.h>\n#include <sys/mman.h>\n#include <unistd.h>\n" + text[inc:]
open(f, "w", encoding="utf-8", errors="surrogateescape", newline="").write(text)
print("labpatch %s: %s toParameter sites=%d literals=%d" % (ARM, f.rsplit("/", 1)[-1], ncall, len(lits)))
