# bl-count.py (LAB, backlogcore)
#   patch <runtime src dir>          count every keyed read of an untyped object: own member, found on a prototype, or absent, by site
#   sum <table> <binary> <frames>    symbolize the sites and print a frame's reads
import collections as C
import re
import subprocess
import sys

CODE = r'''
/* LAB (backlogcore): reads of untyped objects by site and path; SIGUSR2 opens the window, the next SIGUSR2 writes the table */
#include <execinfo.h>
#include <signal.h>
#define BL_SLOTS (1u << 16)
#define BL_DEPTH 4
typedef struct { void *a[BL_DEPTH]; const char *key; uint64_t n, fields, pfields; int api, path, depth, kind, nullish; char cls[24], name[32]; } BlSlot;
static BlSlot bl_tab[BL_SLOTS];
static volatile sig_atomic_t bl_on;
static uint64_t bl_lost;
static void bl_dump(void) {
  const char *out = getenv("BL_COUNT_OUT");
  FILE *f = out ? fopen(out, "w") : NULL;
  if (f == NULL) return;
  fprintf(f, "base %p lost %llu\n", (void *)bl_tab, (unsigned long long)bl_lost);
  for (size_t i = 0; i < BL_SLOTS; i++) {
    const BlSlot *s = &bl_tab[i];
    if (s->n == 0) continue;
    fprintf(f, "%llu\t%d\t%d\t%d\t%d\t%d\t%.2f\t%.2f\t%s\t%s", (unsigned long long)s->n, s->api, s->path, s->depth, s->kind, s->nullish,
            (double)s->fields / (double)s->n, (double)s->pfields / (double)s->n, s->cls, s->name);
    for (int k = 0; k < BL_DEPTH; k++) fprintf(f, "\t%p", s->a[k]);
    fprintf(f, "\n");
  }
  fclose(f);
}
static void bl_toggle(int sig) {
  (void)sig;
  if (bl_on) { bl_on = 0; bl_dump(); } else bl_on = 1;
}
__attribute__((constructor)) static void bl_arm(void) {
  if (getenv("BL_COUNT_OUT") != NULL) signal(SIGUSR2, bl_toggle);
}
static __attribute__((noinline)) void bl_count(const ScrDyn *d, const char *key, size_t key_len, int api) {
  int path = 3, depth = 0, nullish = 1;
  uint32_t fields = 0, pfields = 0;
  const char *cls = "-";
  const ScrDyn *v = NULL;
  if (d->kind == SCR_DYN_OBJ) {
    fields = d->v.obj.len;
    if (d->v.obj.ext != NULL && d->v.obj.ext->cname != NULL) cls = d->v.obj.ext->cname;
    v = scr_dyn_obj_get(d, key, key_len);
    if (v != NULL) path = 1;
    else {
      const ScrDyn *p = d->rc != SIZE_MAX && d->v.obj.ext != NULL ? d->v.obj.ext->proto : NULL;
      for (depth = 1; p != NULL && p->kind == SCR_DYN_OBJ && depth < 8; depth++) {
        if (pfields == 0) pfields = p->v.obj.len;
        v = scr_dyn_obj_get(p, key, key_len);
        if (v != NULL) { path = 2; break; }
        p = p->v.obj.ext != NULL ? p->v.obj.ext->proto : NULL;
      }
    }
    if (v != NULL) nullish = v->kind == SCR_DYN_NULL || v->kind == SCR_DYN_UNDEFINED;
  } else path = 0;
  void *bt[BL_DEPTH + 3];
  const int got = backtrace(bt, BL_DEPTH + 3);
  void *a[BL_DEPTH] = {0};
  for (int i = 0; i < BL_DEPTH && i + 2 < got; i++) a[i] = bt[i + 2]; /* [0] here, [1] the runtime getter */
  uint64_t h = 1469598103934665603ull;
  for (int i = 0; i < BL_DEPTH; i++) h = (h ^ (uint64_t)(uintptr_t)a[i]) * 1099511628211ull;
  h = (h ^ (uint64_t)(uintptr_t)key ^ ((uint64_t)api << 1) ^ ((uint64_t)path << 4) ^ ((uint64_t)d->kind << 8)) * 1099511628211ull;
  for (size_t probe = 0; probe < 64; probe++) {
    BlSlot *s = &bl_tab[(h + probe) & (BL_SLOTS - 1)];
    if (s->n != 0 && (s->key != key || s->api != api || s->path != path || s->kind != (int)d->kind || memcmp(s->a, a, sizeof a) != 0 ||
                      strncmp(s->cls, cls, sizeof s->cls - 1) != 0)) continue;
    if (s->n == 0) {
      memcpy(s->a, a, sizeof a);
      s->key = key; s->api = api; s->path = path; s->depth = depth; s->kind = (int)d->kind; s->nullish = nullish;
      snprintf(s->cls, sizeof s->cls, "%s", cls);
      snprintf(s->name, sizeof s->name, "%.*s", (int)(key_len > 30 ? 30 : key_len), key);
    }
    s->n++;
    s->fields += fields;
    s->pfields += pfields;
    return;
  }
  bl_lost++;
}
'''


def patch(d):
    p = d + '/scr_json.c'
    s = open(p, 'rb').read().decode()
    nl = '\r\n' if '\r\n' in s else '\n'

    def before(anchor, text):
        nonlocal s
        assert s.count(anchor) == 1, anchor
        s = s.replace(anchor, text.replace('\n', nl) + anchor)

    def inside(sig, api):
        nonlocal s
        assert s.count(sig + ' {') == 1, sig
        i = s.index('\n', s.index(sig + ' {')) + 1
        recv = 'recv' if 'recv' in sig else 'd'
        s = s[:i] + f'  if (__builtin_expect(bl_on, 0)) bl_count({recv}, key, key_len, {api});\n' + s[i:]

    before('ScrDyn *scr_dyn_obj_data_get(const ScrDyn *d, const char *key, size_t key_len) {', CODE)
    inside('ScrDyn *scr_dyn_obj_data_get(const ScrDyn *d, const char *key, size_t key_len)', 1)
    inside('ScrDyn *scr_dyn_obj_member_get(const ScrDyn *d, const char *key, size_t key_len)', 2)
    inside('ScrDyn *scr_dyn_obj_key_get(ScrDyn *recv, const char *key, size_t key_len)', 0)
    open(p, 'wb').write(s.encode())
    print('bl-count: patched')


def clean(n):
    n = re.sub(r'(\$\w+)+$', '', n)
    n = re.sub(r'(_x25_\w+)+$', '', n)
    return re.sub(r'^sc_(?:f|cr|mc|cm|g)_(?:_x25_)*_?', '', n)


def summary(table, binary, frames):
    syms = []
    for line in subprocess.run(['nm', '-n', '--defined-only', binary], capture_output=True, text=True, check=True).stdout.splitlines():
        f = line.split()
        if len(f) == 3 and (f[1] in 'tTwW' or f[2].startswith('bl_tab')):
            syms.append((int(f[0], 16), f[2]))
    addrs = [a for a, _ in syms]
    import bisect
    lines = open(table).read().splitlines()
    base = int(lines[0].split()[1], 16) - next(a for a, n in syms if n.startswith('bl_tab'))
    name = lambda x: clean(syms[bisect.bisect_right(addrs, x - base - 1) - 1][1]) if x else '-'
    rows = []
    for line in lines[1:]:
        f = line.split('\t')
        chain = [name(int(x, 16) if x != '(nil)' else 0) for x in f[10:]]
        # the site: the first caller that is a program function; runtime helpers in between are skipped
        site = next((c for c in chain if not c.startswith(('scr_', 'sc_dyn', 'sc_conv', 'sc_td', 'sc_ck', 'sc_rt'))), chain[0])
        rows.append((int(f[0]) / frames, ('get', 'data', 'member')[int(f[1])], ('not-object', 'own', 'proto', 'absent')[int(f[2])], int(f[3]), int(f[4]), int(f[5]), float(f[6]), float(f[7]), f[8], f[9], site, chain))
    print('table', lines[0])
    tot = sum(r[0] for r in rows)
    print(f'READS a frame: {tot:.1f}, sites(function,key,path) {len(rows)}, functions {len({r[10] for r in rows})}')
    for title, key in (('path', lambda r: r[2]), ('api, path', lambda r: (r[1], r[2])), ('class, path', lambda r: (r[8], r[2])), ('result only nullish, path', lambda r: (bool(r[5]), r[2]))):
        c, fl, pf = C.Counter(), C.Counter(), C.Counter()
        for r in rows:
            c[key(r)] += r[0]
            fl[key(r)] += r[0] * r[6]
            pf[key(r)] += r[0] * r[7]
        print(f'-- by {title}: reads a frame (own fields, prototype fields, averaged)')
        for k, v in c.most_common(30):
            print(f'   {k} {v:.1f} ({fl[k] / v:.1f}, {pf[k] / v:.1f})')
    f = C.defaultdict(C.Counter)
    for r in rows:
        f[r[10]][r[2]] += r[0]
    print('-- by function: reads a frame total | own | proto | absent')
    for k, v in sorted(f.items(), key=lambda kv: -sum(kv[1].values()))[:60]:
        print(f'   {k[:90]} {sum(v.values()):.1f} | {v["own"]:.1f} | {v["proto"]:.1f} | {v["absent"]:.1f}')
    kinds = C.defaultdict(set)
    for r in rows:
        kinds[(r[10], r[9])].add((r[2], r[8]))
    print(f'-- sites (function, key) {len(kinds)}; with one (path, class) only {sum(len(v) == 1 for v in kinds.values())}')
    print('-- every row >= 0.5 a frame: reads | api | path | depth | class | key | function < callers')
    for r in sorted(rows, reverse=True):
        if r[0] >= 0.5:
            print(f'   {r[0]:.2f} | {r[1]} | {r[2]} | {r[3]} | {r[8]} | {r[9]} | {r[10][:70]} < {" < ".join(x[:40] for x in r[11][1:])}')


if __name__ == '__main__':
    if sys.argv[1] == 'patch':
        patch(sys.argv[2])
    else:
        summary(sys.argv[2], sys.argv[3], int(sys.argv[4]))
