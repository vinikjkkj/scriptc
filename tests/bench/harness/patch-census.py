#!/usr/bin/env python3
# patch-census.py <dir with the kept C>: lab. Every compiled function (sc_f_*, the $b body where there is one) counts its calls and the calls whose
# arguments equal one of the last 4 seen at that function: the value for numbers, booleans and strings, identity for objects. Never a product.
import sys, re, glob, os

d = sys.argv[1]
DEF = re.compile(r'^(?!static inline|typedef)[A-Za-z_][^=;(\n]*?[ *](sc_f_[A-Za-z0-9_]+(?:\$[A-Za-z0-9_]+)*)\((.*)\) \{(?:\s*/\*.*\*/)?\s*$')

def params(s):
    out = []
    s = s.strip()
    if s in ('', 'void'):
        return out
    for p in s.split(','):
        m = re.match(r'^\s*(.*?)\s*(\*?)\s*(sc_[A-Za-z0-9_$]+)\s*$', p)
        if not m:
            return None
        ty = (m[1].strip() + (' *' if m[2] or m[1].strip().endswith('*') else '')).replace('* *', '**').strip()
        ty = re.sub(r'\s*\*\s*\*?$', lambda x: ' *' if x[0].count('*') == 1 else ' **', ty)
        out.append((ty, m[3]))
    return out

def key(ty, n):
    if ty == 'double':
        return 'lab_k_num(%s)' % n
    if ty in ('bool', 'int', 'int32_t', 'uint32_t', 'int64_t', 'uint64_t', 'size_t', 'uint8_t'):
        return '((uint64_t)(%s) + 0x1111)' % n
    if ty == 'ScrStr *':
        return 'lab_k_str(%s)' % n
    if ty == 'ScrDyn *':
        return 'lab_k_dyn(%s)' % n
    if ty == 'ScrUnion *':
        return 'lab_k_union(%s)' % n
    m = re.match(r'^(sc_rs_[A-Za-z0-9_]+|sc_o_[A-Za-z0-9_]+) \*$', ty)
    if m:
        return 'lab_k_rec(%s, sizeof *%s)' % (n, n)
    if ty.endswith('*'):
        return '((uint64_t)(uintptr_t)(%s))' % n
    return None

OBJ = re.compile(r'^(ScrDyn|sc_rs_[A-Za-z0-9_]+|sc_o_[A-Za-z0-9_]+) \*$')

def tok(a):
    return r'(?<![A-Za-z0-9_$])' + re.escape(a) + r'(?![A-Za-z0-9_$])'

def reads(body, pname, ty):
    """The fields a function reads of one object parameter, or None when the object is used any other way (passed whole, stored, returned, written)."""
    dyn = ty == 'ScrDyn *'
    lits = dict(re.findall(r'ScrStr \*(sc_t\d+) = \(ScrStr \*\)&(sc_lit_\d+);', '\n'.join(body)))
    al, fields = {pname}, []
    for l in body:
        l = re.sub(r'/\*.*?\*/', '', l)
        for a in list(al):
            if a not in l or not re.search(tok(a), l):
                continue
            m = re.match(r'^\s*[A-Za-z0-9_]+ \*(sc_t\d+) = (?:(?:scr_dyn_retain|sc_r?retain_[A-Za-z0-9_$]+)\()?' + re.escape(a) + r'\)?;\s*$', l)
            if m:
                al.add(m[1])
                continue
            A = tok(a)
            if dyn:
                def got(x):
                    if x[1] not in lits:
                        return x[0]
                    fields.append(lits[x[1]])
                    return 'R'
                l2 = re.sub(r'sc_dyn_key_get_lit\(' + A + r', (sc_t\d+), (?:true|false)\)', got, l)
                l2 = re.sub(r'(?:scr_dyn_truthy|scr_dyn_release|scr_dyn_typeof)\(' + A + r'\)|' + A + r'->kind', 'R', l2)
            else:
                def got(x):
                    fields.append(x[1])
                    return 'R'
                l2 = re.sub(A + r'->(sc_fld_[A-Za-z0-9_$]+)(?![A-Za-z0-9_$])(?!\s*=[^=])', got, l)
                l2 = re.sub(r'(?:sc_r?release_[A-Za-z0-9_$]+)\(' + A + r'\)|' + A + r' [!=]= NULL', 'R', l2)
            if re.search(A, l2):
                return None
    return sorted(set(fields))

files = sorted(f for f in glob.glob(os.path.join(d, '*.c')) if not f.endswith('.icu.c'))
texts = {f: open(f, encoding='utf-8', errors='surrogateescape', newline='').read() for f in files}
bodies = set()
for t in texts.values():
    for l in t.split('\n'):
        m = DEF.match(l)
        if m:
            bodies.add(m[1])
sites, skipped, names = 0, 0, []
globals_in = None
for f in files:
    lines = texts[f].split('\n')
    out, hit = [], False
    for li, l in enumerate(lines):
        out.append(l)
        m = DEF.match(l)
        if not m:
            continue
        name = m[1]
        if name + '$b' in bodies:
            continue  # the wrapper: its body is counted
        ps = params(m[2])
        ks = None if ps is None else [key(t, n) for t, n in ps]
        if ks is None or any(k is None for k in ks):
            skipped += 1
            continue
        end = li + 1
        while end < len(lines) and lines[end] != '}':
            end += 1
        body = lines[li + 1:end]
        bk, nobj, nprov = list(ks), 0, 0
        for i, (ty, pn) in enumerate(ps):
            if not OBJ.match(ty):
                continue
            nobj += 1
            fl = reads(body, pn, ty)
            if fl is None:
                continue
            nprov += 1
            if ty == 'ScrDyn *':
                h = 'lab_mix(7, 0)'
                for fld in fl:
                    h = 'lab_mix(%s, ({ ScrDyn *lab_v = sc_dyn_key_get_lit(%s, (ScrStr *)&%s, false); uint64_t lab_h = lab_k_dyn(lab_v); scr_dyn_release(lab_v); lab_h; }))' % (h, pn, fld)
                bk[i] = '(lab_is_obj(%s) ? %s : %s)' % (pn, h, ks[i])
            else:
                h = '1'
                for fld in fl:
                    h = 'lab_mix(%s, LAB_F(%s->%s))' % (h, pn, fld)
                bk[i] = '(%s ? %s : 0)' % (pn, h)
        neg = 'lab_neg();' if 'toParameter' in name else ''
        n = max(len(ks), 1)
        arr = ', '.join(ks) if ks else '0'
        brr = ', '.join(bk) if bk else '0'
        out.append('  { static LabSite lab_s = { "%s", 0, %d, %d }; uint64_t lab_a[] = { %s }; uint64_t lab_b[] = { %s }; lab_call(&lab_s, lab_a, lab_b, %d); %s }' % (name, nobj, nprov, arr, brr, n, neg))
        sites += 1
        hit = True
    if hit:
        # after the last #include of the file's head
        last = 0
        for i, l in enumerate(out[:200]):
            if l.startswith('#include'):
                last = i
        out.insert(last + 1, '#include "lab_census.h"')
        if globals_in is None:
            globals_in = f
        open(f, 'w', encoding='utf-8', errors='surrogateescape', newline='').write('\n'.join(out))

H = r'''#ifndef LAB_CENSUS_H
#define LAB_CENSUS_H
#include <stdint.h>
#include <string.h>
typedef struct LabWin { uint64_t rep, wide, last[4], far[64]; uint8_t used, at, fused, fat; } LabWin;
typedef struct LabSite { const char *name; struct LabSite *next; uint32_t nobj, nprov; uint64_t calls; LabWin a, b; uint8_t traced; } LabSite;
void lab_call(LabSite *s, const uint64_t *a, const uint64_t *b, int n);
void lab_neg(void);
static inline uint64_t lab_mix(uint64_t h, uint64_t v) { h ^= v + 0x9e3779b97f4a7c15ull + (h << 6) + (h >> 2); return h * 0xff51afd7ed558ccdull; }
static inline uint64_t lab_k_bytes(const void *p, size_t n) {
  const unsigned char *c = (const unsigned char *)p; uint64_t h = 1469598103934665603ull;
  for (size_t i = 0; i < n; i++) { h ^= c[i]; h *= 1099511628211ull; }
  return h;
}
static inline uint64_t lab_k_num(double v) { uint64_t u; memcpy(&u, &v, 8); return u; }
static inline uint64_t lab_k_str(const ScrStr *s) { return s ? lab_mix(s->len, lab_k_bytes(s->data, s->len)) : 0; }
static inline uint64_t lab_k_dyn(const ScrDyn *d) {
  if (!d) return 0;
  switch (d->kind) {
    case SCR_DYN_NULL: return 1;
    case SCR_DYN_UNDEF: return 2;
    case SCR_DYN_BOOL: return 3 + (d->v.b ? 1 : 0);
    case SCR_DYN_NUM: return lab_mix(5, lab_k_num(d->v.num));
    case SCR_DYN_STR: return lab_mix(6, lab_k_str(d->v.str));
    default: return lab_mix(7, (uint64_t)(uintptr_t)d);
  }
}
static inline uint64_t lab_k_union(const ScrUnion *u) { return u ? lab_mix(u->tag, u->slot) : 0; }
/* identity, with the first bytes past the header so that a new object at a freed address does not read as the old one */
static inline uint64_t lab_k_rec(const void *p, size_t n) {
  if (!p) return 0;
  if (n > 128) n = 128;
  return lab_mix((uint64_t)(uintptr_t)p, n > 16 ? lab_k_bytes((const char *)p + 16, n - 16) : 0);
}
static inline int lab_is_obj(const ScrDyn *d) { return d && d->kind != SCR_DYN_NULL && d->kind != SCR_DYN_UNDEF && d->kind != SCR_DYN_BOOL && d->kind != SCR_DYN_NUM && d->kind != SCR_DYN_STR; }
static inline uint64_t lab_k_field(const void *p, size_t n, int kind) {
  if (kind == 1) return lab_k_str(*(ScrStr *const *)p);
  if (kind == 2) return lab_k_dyn(*(ScrDyn *const *)p);
  return lab_k_bytes(p, n);
}
#define LAB_F(x) lab_k_field(&(x), sizeof(x), _Generic((x), ScrStr *: 1, ScrDyn *: 2, default: 0))
#endif
'''
G = r'''
/* ==== lab census: HAND PATCH, never a product ==== */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
static LabSite *lab_sites;
static volatile sig_atomic_t lab_flag;
static int lab_dumps;
static uint64_t lab_negn;
static void lab_on(int sig) { (void)sig; lab_flag = 1; }
static void lab_dump(void) {
  const char *base = getenv("LAB_CENSUS_OUT");
  if (!base) return;
  char path[512];
  snprintf(path, sizeof path, "%s.%d", base, lab_dumps++);
  FILE *f = fopen(path, "w");
  if (!f) return;
  for (LabSite *s = lab_sites; s; s = s->next) fprintf(f, "%s %llu %llu %llu %llu %llu %u %u\n", s->name, (unsigned long long)s->calls, (unsigned long long)s->a.rep, (unsigned long long)s->a.wide, (unsigned long long)s->b.rep, (unsigned long long)s->b.wide, s->nobj, s->nprov);
  fclose(f);
}
__attribute__((constructor)) static void lab_init(void) {
  if (getenv("LAB_CENSUS_OUT")) { signal(SIGUSR2, lab_on); atexit(lab_dump); }
}
static uint64_t lab_hash(const uint64_t *a, int n) {
  uint64_t k = 1469598103934665603ull;
  for (int i = 0; i < n; i++) k = lab_mix(k, a[i]);
  return k;
}
static void lab_win(LabWin *w, uint64_t k) {
  int hit = 0;
  for (int i = 0; i < w->used; i++) if (w->last[i] == k) { w->rep++; hit = 1; break; }
  if (!hit) { w->last[w->at] = k; w->at = (uint8_t)((w->at + 1) & 3); if (w->used < 4) w->used++; }
  for (int i = 0; i < w->fused; i++) if (w->far[i] == k) { w->wide++; return; }
  w->far[w->fat] = k;
  w->fat = (uint8_t)((w->fat + 1) & 63);
  if (w->fused < 64) w->fused++;
}
void lab_call(LabSite *s, const uint64_t *a, const uint64_t *b, int n) {
  if (lab_flag) { lab_flag = 0; lab_dump(); }
  if (!s->calls) { s->next = lab_sites; lab_sites = s; }
  s->calls++;
  if (lab_dumps == 1 && s->traced < 40 && strstr(s->name, "toParameter")) {
    const char *base = getenv("LAB_CENSUS_OUT");
    char path[512];
    snprintf(path, sizeof path, "%s.args", base ? base : "census");
    FILE *f = fopen(path, "a");
    if (f) { fprintf(f, "%s", s->name); for (int i = 0; i < n; i++) fprintf(f, " %016llx/%016llx", (unsigned long long)a[i], (unsigned long long)b[i]); fputc('\n', f); fclose(f); }
    s->traced++;
  }
  lab_win(&s->a, lab_hash(a, n));
  lab_win(&s->b, lab_hash(b, n));
}
/* negative control: a counter for an argument, never the same twice */
void lab_neg(void) { static LabSite s = { "lab_negative_control" }; uint64_t a = ++lab_negn; lab_call(&s, &a, &a, 1); }
'''
open(os.path.join(d, 'lab_census.h'), 'w', newline='').write(H)
if globals_in is None:
    sys.exit('patch-census: no site')
open(globals_in, 'a', encoding='utf-8', newline='').write('\n' + G)
print('patch-census: %d sites, %d functions skipped (a parameter type with no key)' % (sites, skipped))
