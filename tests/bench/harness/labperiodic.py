# LAB: labperiodic.py <dir> <arm m|p>: patch the kept LLVM IR of a build in place, in the parameter loop of Execute.toPacket only.
# At element i the record of element i-P is reused when both arguments are strings or numbers (not NaN) of equal kind and bits or
# content and both definitions are absent, or agree in columnType and flags. P is 1..8, searched again on a miss. Any other argument kind
# or a throw empties the window. A record is kept only if its value is a primitive and its writer a function. utf8 encoding only.
#   m   the pass as a compiler could emit it
#   p   the proof: every statement is built with reuse and then without, the two packets compared byte by byte, the plain one is sent
# Env of a patched binary: LAB_CNT=<file> counters, LAB_MEMO=0 off, LAB_PLANT=1 a deliberate defect (numbers match by kind alone).
import glob, json, os, re, sys

ROOT, ARM = sys.argv[1], sys.argv[2]
assert ARM in ("m", "p")

HELP = r"""
/* lab helpers: periodic reuse */
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
#include "scr_runtime.h"
typedef struct { ScrDyn *key, *rec; int hinted; double ct, fl; } LabEnt;
typedef ScrDyn *(*LabFn)(ScrDyn *, ScrDyn *, ScrDyn *, ScrDyn *, ScrDyn *);
extern ScrDyn *lab_get(ScrDyn *, ScrStr *);
static LabEnt lab_w[8];
static int lab_P, lab_have, lab_utf8, lab_isoff, lab_on, lab_plant, lab_ready;
static uint64_t lab_dummy[8], *lab_c = lab_dummy; /* calls, number hits, string hits, misses, other kinds, records refused, compared, mismatches */
static const SCR_STR_LIT(11) lab_ct = { SCR_STR_IMMORTAL, 10, 10u, "columnType" };
static const SCR_STR_LIT(6) lab_fl = { SCR_STR_IMMORTAL, 5, 5u, "flags" };
static const SCR_STR_LIT(6) lab_va = { SCR_STR_IMMORTAL, 5, 5u, "value" };
static const SCR_STR_LIT(7) lab_wr = { SCR_STR_IMMORTAL, 6, 6u, "writer" };
static const SCR_STR_LIT(5) lab_u1 = { SCR_STR_IMMORTAL, 4, 4u, "utf8" };
static const SCR_STR_LIT(6) lab_u2 = { SCR_STR_IMMORTAL, 5, 5u, "utf-8" };
static void lab_init(void) {
  const char *f = getenv("LAB_CNT"), *m = getenv("LAB_MEMO"), *pl = getenv("LAB_PLANT");
  lab_ready = 1; lab_on = !(m && m[0] == '0'); lab_plant = pl && pl[0] == '1';
  if (f) {
    int fd = open(f, O_RDWR | O_CREAT, 0644);
    if (fd >= 0 && ftruncate(fd, 64) == 0) { void *p = mmap(NULL, 64, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0); if (p != MAP_FAILED) lab_c = p; }
    if (fd >= 0) close(fd);
  }
}
static void lab_drop(LabEnt *e) {
  if (e->key) { scr_dyn_release(e->key); scr_dyn_release(e->rec); e->key = NULL; }
}
void lab_end(void) {
  if (lab_have) for (int i = 0; i < 8; i++) lab_drop(&lab_w[i]);
  lab_have = 0;
}
void lab_off(int v) { lab_isoff = v; }
static int lab_match(const LabEnt *e, const ScrDyn *v, int hinted, double ct, double fl) {
  if (!e->key || e->key->kind != v->kind || e->hinted != hinted) return 0;
  if (hinted && (memcmp(&e->ct, &ct, 8) || memcmp(&e->fl, &fl, 8))) return 0;
  if (v->kind == SCR_DYN_STR) return scr_str_eq(e->key->v.str, v->v.str);
  return lab_plant || memcmp(&e->key->v.num, &v->v.num, 8) == 0;
}
ScrDyn *lab_param(LabFn fn, ScrDyn *v, ScrDyn *enc, ScrDyn *tz, ScrDyn *js, ScrDyn *hint, double di) {
  if (!lab_ready) lab_init();
  if (lab_isoff || !lab_on) return fn(v, enc, tz, js, hint);
  int i = (int)di;
  if (i == 0) {
    lab_end(); lab_P = 0;
    lab_utf8 = enc->kind == SCR_DYN_STR && (scr_str_eq(enc->v.str, (ScrStr *)&lab_u1) || scr_str_eq(enc->v.str, (ScrStr *)&lab_u2));
  }
  lab_c[0]++;
  if (!lab_utf8 || !(v->kind == SCR_DYN_STR || (v->kind == SCR_DYN_NUM && v->v.num == v->v.num))) {
    lab_c[4]++; lab_end();
    return fn(v, enc, tz, js, hint);
  }
  int hinted = scr_dyn_truthy(hint);
  double ct = 0, fl = 0;
  if (hinted) {
    ScrDyn *a = lab_get(hint, (ScrStr *)&lab_ct), *b = lab_get(hint, (ScrStr *)&lab_fl);
    int ok = a->kind == SCR_DYN_NUM && b->kind == SCR_DYN_NUM;
    if (ok) { ct = a->v.num; fl = b->v.num; }
    scr_dyn_release(a); scr_dyn_release(b);
    if (!ok) { lab_c[4]++; lab_end(); return fn(v, enc, tz, js, hint); }
  }
  LabEnt *found = NULL;
  if (lab_P && lab_match(&lab_w[(i - lab_P) & 7], v, hinted, ct, fl)) found = &lab_w[(i - lab_P) & 7];
  else for (int d = 1; d <= 8 && d <= i; d++) if (lab_match(&lab_w[(i - d) & 7], v, hinted, ct, fl)) { found = &lab_w[(i - d) & 7]; lab_P = d; break; }
  LabEnt *slot = &lab_w[i & 7];
  if (found) {
    lab_c[v->kind == SCR_DYN_STR ? 2 : 1]++;
    ScrDyn *r = scr_dyn_retain(found->rec);
    if (found != slot) {
      lab_drop(slot);
      *slot = *found;
      slot->key = scr_dyn_retain(found->key); slot->rec = scr_dyn_retain(found->rec);
    }
    scr_dyn_release(v);
    return r;
  }
  lab_c[3]++;
  ScrDyn *k = scr_dyn_retain(v);
  ScrDyn *r = fn(v, enc, tz, js, hint);
  if (scr_exc_pending()) { scr_dyn_release(k); lab_end(); return r; }
  ScrDyn *a = lab_get(r, (ScrStr *)&lab_va), *w = lab_get(r, (ScrStr *)&lab_wr);
  int keep = (a->kind == SCR_DYN_STR || a->kind == SCR_DYN_NUM || a->kind == SCR_DYN_BOOL || a->kind == SCR_DYN_BIG) && w->kind == SCR_DYN_FUNC;
  scr_dyn_release(a); scr_dyn_release(w);
  lab_drop(slot);
  if (keep) { slot->key = k; slot->rec = scr_dyn_retain(r); slot->hinted = hinted; slot->ct = ct; slot->fl = fl; lab_have = 1; }
  else { lab_c[5]++; scr_dyn_release(k); }
  return r;
}
void lab_cmp(ScrDyn *a, ScrDyn *b) {
  lab_c[6]++;
  if (a->kind != SCR_DYN_BYTES || b->kind != SCR_DYN_BYTES || a->v.bytes->len != b->v.bytes->len || memcmp(a->v.bytes->data, b->v.bytes->data, a->v.bytes->len) != 0) lab_c[7]++;
}
"""

def one(pat):
    r = glob.glob(ROOT + "/" + pat)
    assert len(r) == 1, "%s: %s" % (pat, r)
    return r[0]

llf = one("*.ll")
text = open(llf, encoding="utf-8", errors="surrogateescape", newline="").read()
DEF = re.compile(r"^define internal ptr @(sc_f__x25__x25_m\d+_Execute_toPacket_x25_raw\$b)\(ptr %p_sc_l_this_0\)[^\n]*\n", re.M)
hits = list(DEF.finditer(text))
assert len(hits) == 1, "toPacket definitions: %d" % len(hits)
d = hits[0]
name = d[1]
end = text.index("\n}\n", d.end()) + 3
body = text[d.end():end]
CALL = re.compile(r"call ptr @(sc_f__x25_m\d+_toParameter_x25_0\$b)\((ptr %t\d+), (ptr %t\d+), (ptr %t\d+), (ptr %t\d+), (ptr %t\d+)\)")
calls = list(CALL.finditer(body))
assert len(calls) == 2, "toParameter sites: %d" % len(calls)
c = calls[0]
# the loop index: the last load of sc_l_i_0 before the call
idx = re.findall(r"(%t\d+) = load double, ptr %sc_l_i_0\n", body[:c.start()])[-1]
tail = body[c.end():]
ex = re.search(r"^loop\.e\d+:\n", tail, re.M)
assert ex, "loop exit"
tail = tail[:ex.end()] + "  call void @lab_end()\n" + tail[ex.end():]
new_call = "call ptr @lab_param(ptr @%s, %s, %s, %s, %s, %s, double %s)" % (c[1], c[2], c[3], c[4], c[5], c[6], idx)
body = body[:c.start()] + new_call + tail
head = d[0]
wrap = ""
if ARM == "p":
    pk = re.findall(r"@sc_new__x25_(m\d+)_Packet\(", body)
    assert pk, "packet class"
    rel = "@sc_release__x25_%s_Packet" % pk[0]
    assert re.search(r"^define [^\n]*%s\(" % re.escape(rel), text, re.M), "release"
    head = head.replace("@%s(" % name, "@lab_inner(")
    wrap = """define internal ptr @%s(ptr %%t) #0 {
  %%r = call ptr @lab_inner(ptr %%t)
  %%e = call zeroext i1 @scr_exc_pending()
  br i1 %%e, label %%ret, label %%go
ret:
  ret ptr %%r
go:
  call void @lab_off(i32 1)
  %%q = call ptr @lab_inner(ptr %%t)
  call void @lab_off(i32 0)
  %%e2 = call zeroext i1 @scr_exc_pending()
  br i1 %%e2, label %%retq, label %%cmp
retq:
  call void %s(ptr %%r)
  ret ptr %%q
cmp:
  %%ga = getelementptr inbounds %%sc_o__x25_%s_Packet, ptr %%r, i64 0, i32 4
  %%a = load ptr, ptr %%ga
  %%gb = getelementptr inbounds %%sc_o__x25_%s_Packet, ptr %%q, i64 0, i32 4
  %%b = load ptr, ptr %%gb
  call void @lab_cmp(ptr %%a, ptr %%b)
  call void %s(ptr %%r)
  ret ptr %%q
}
""" % (name, rel, pk[0], pk[0], rel)
extra = """declare ptr @lab_param(ptr, ptr, ptr, ptr, ptr, ptr, double)
declare void @lab_end()
declare void @lab_off(i32)
declare void @lab_cmp(ptr, ptr)
define ptr @lab_get(ptr %o, ptr %k) #0 {
  %r = call ptr @sc_dyn_key_get(ptr %o, ptr %k, i1 zeroext false)
  ret ptr %r
}
"""
text = text[:d.start()] + head + body + wrap + extra + text[end:]
open(llf, "w", encoding="utf-8", errors="surrogateescape", newline="").write(text)
open(ROOT + "/lab_periodic.c", "w", newline="").write("#ifndef _DEFAULT_SOURCE\n#define _DEFAULT_SOURCE 1\n#endif\n" + HELP)
kf = one("*.keep.json")
k = json.load(open(kf))
if "lab_periodic.c" not in k["parts"]:
    k["parts"].append("lab_periodic.c")
json.dump(k, open(kf, "w"))
print("labperiodic %s: %s in %s, index %s" % (ARM, name, llf.rsplit("/", 1)[-1], idx))
