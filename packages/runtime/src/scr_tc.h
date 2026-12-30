/* LAB ONLY (typecount, never landed). Included at the end of scr_json.c. */
#include <errno.h>
#include <time.h>
#define TC_SITES (1u << 18)
#define TC_FNS (1u << 17)
#define TC_WAYS 8
#define TC_MAP (1u << 22)
typedef struct { uint64_t ord, set, n; uint32_t tag; } TcWay;
typedef struct { uint64_t total, more; TcWay w[TC_WAYS]; } TcSite;
typedef struct { uint64_t entries, alloc[4], died[4], inside[4]; void *addr; } TcFn;
typedef struct { uint64_t serial; int32_t user; void *fn; } TcFrame;
typedef struct { const void *node; uint64_t serial; int32_t user; } TcBox;
typedef struct { void *fn; uint64_t n; } TcCyg;
static TcSite *tc_sites;
static TcFn *tc_fns;
static TcBox *tc_map;
static TcCyg *tc_cyg;
static TcFrame tc_stack[1 << 16];
static uint32_t tc_depth;
static uint64_t tc_serial, tc_alloc[4], tc_dead[4], tc_dead_inside[4], tc_mismatch, tc_nomaker, tc_mapn, tc_mapdrop;
static uint64_t tc_pend_o[TC_SITES], tc_pend_s[TC_SITES];
static uint32_t tc_pend_t[TC_SITES];
static const char *tc_path;

static uint64_t tc_mix(uint64_t x) {
  x ^= x >> 33; x *= 0xff51afd7ed558ccdull; x ^= x >> 33; x *= 0xc4ceb9fe1a85ec53ull;
  return x ^ (x >> 33);
}
static uint64_t tc_hash(const char *p, size_t n, uint64_t h) {
  for (size_t i = 0; i < n; i++) h = (h ^ (unsigned char)p[i]) * 1099511628211ull;
  return (h ^ 0xFF) * 1099511628211ull;
}
static uint64_t tc_off(const void *p) { return (uint64_t)((const char *)p - (const char *)&scr_dyn_release); }

static void tc_dump(void) {
  if (tc_path == NULL) return;
  char tmp[1024];
  snprintf(tmp, sizeof tmp, "%s.tmp", tc_path);
  FILE *f = fopen(tmp, "w");
  if (f == NULL) {
    fprintf(stderr, "[tc] cannot open %s: %s\n", tmp, strerror(errno));
    return;
  }
  for (uint32_t i = 0; i < TC_SITES; i++) {
    const TcSite *s = &tc_sites[i];
    if (s->total == 0) continue;
    fprintf(f, "S %u %llu %llu", i, (unsigned long long)s->total, (unsigned long long)s->more);
    for (int k = 0; k < TC_WAYS && s->w[k].n; k++)
      fprintf(f, " %u:%llx:%llx:%llu", s->w[k].tag, (unsigned long long)s->w[k].ord, (unsigned long long)s->w[k].set, (unsigned long long)s->w[k].n);
    fputc('\n', f);
  }
  for (uint32_t i = 0; i < TC_FNS; i++) {
    const TcFn *x = &tc_fns[i];
    if (x->entries == 0) continue;
    uint64_t cyg = 0;
    if (x->addr != NULL)
      for (uint32_t h = (uint32_t)tc_mix((uint64_t)(uintptr_t)x->addr) & 0xFFFF;; h = (h + 1) & 0xFFFF) {
        if (tc_cyg[h].fn == x->addr) { cyg = tc_cyg[h].n; break; }
        if (tc_cyg[h].fn == NULL) break;
      }
    fprintf(f, "F %u %llu %llu", i, (unsigned long long)x->entries, (unsigned long long)cyg);
    for (int k = 0; k < 4; k++) fprintf(f, " %llu %llu %llu", (unsigned long long)x->alloc[k], (unsigned long long)x->died[k], (unsigned long long)x->inside[k]);
    fputc('\n', f);
  }
  /* box classes: 0 number (at alloc) / non-shared integer (at death), 1 non-integer (at death), 2 string, 3 other */
  fprintf(f, "T alloc %llu %llu %llu %llu\n", (unsigned long long)tc_alloc[0], (unsigned long long)tc_alloc[1], (unsigned long long)tc_alloc[2], (unsigned long long)tc_alloc[3]);
  fprintf(f, "T dead %llu %llu %llu %llu\n", (unsigned long long)tc_dead[0], (unsigned long long)tc_dead[1], (unsigned long long)tc_dead[2], (unsigned long long)tc_dead[3]);
  fprintf(f, "T inside %llu %llu %llu %llu\n", (unsigned long long)tc_dead_inside[0], (unsigned long long)tc_dead_inside[1], (unsigned long long)tc_dead_inside[2], (unsigned long long)tc_dead_inside[3]);
  fprintf(f, "T mismatch %llu nomaker %llu keygets %llu mapdrop %llu\n", (unsigned long long)tc_mismatch, (unsigned long long)tc_nomaker, (unsigned long long)tc_keygets, (unsigned long long)tc_mapdrop);
  fclose(f);
  if (rename(tmp, tc_path) != 0) fprintf(stderr, "[tc] rename failed: %s\n", strerror(errno));
}
/* dumped from the counting path itself, at most once a second */
static uint32_t tc_ev;
static time_t tc_last;
static void tc_tick(void) {
  if ((++tc_ev & 0x3FFF) != 0) return;
  const time_t now = time(NULL);
  if (now == tc_last) return;
  tc_last = now;
  tc_dump();
}
static void tc_init(void) {
  if (tc_sites != NULL) return;
  tc_sites = calloc(TC_SITES, sizeof *tc_sites);
  tc_fns = calloc(TC_FNS, sizeof *tc_fns);
  tc_map = calloc(TC_MAP, sizeof *tc_map);
  tc_cyg = calloc(1 << 16, sizeof *tc_cyg);
}

static uint32_t tc_desc(const ScrDyn *v, uint64_t *ord, uint64_t *set) {
  uint32_t tag = v == NULL ? 0xFF : (uint32_t)v->kind;
  uint64_t o = tc_mix(tag + 1), s = o;
  if (v == NULL) {
  } else if (v->kind == SCR_DYN_NUM) {
    const double n = v->v.num;
    tag = scr_smallint_of(n) != NULL ? 200 : (n == floor(n) && isfinite(n) ? 201 : 202);
    o = s = tc_mix(tag);
  } else if (v->kind == SCR_DYN_OBJ) {
    const char *cn = scr_dyn_ext(v)->cname;
    uint64_t base = tc_hash(cn ? cn : "", cn ? strlen(cn) : 0, 1469598103934665603ull + v->null_proto);
    uint64_t h = base, sum = 0;
    for (size_t i = 0; i < v->v.obj.len; i++) {
      h = tc_hash(v->v.obj.entries[i].key, v->v.obj.entries[i].key_len, h);
      sum += tc_mix(tc_hash(v->v.obj.entries[i].key, v->v.obj.entries[i].key_len, 1469598103934665603ull));
    }
    o = tc_mix(h);
    s = tc_mix(base + sum);
  } else if (v->kind == SCR_DYN_OBJINST) {
    o = s = tc_mix(tc_off(v->v.inst.cls) ^ 0x1111);
  } else if (v->kind == SCR_DYN_FUNC) {
    o = s = tc_mix(tc_off(scr_dyn_fn_clo(v)->fn) ^ 0x2222);
  }
  *ord = o;
  *set = s;
  return tag;
}
static void tc_note(uint32_t site, uint32_t tag, uint64_t ord, uint64_t set) {
  TcSite *s = &tc_sites[site];
  tc_tick();
  s->total++;
  for (int k = 0; k < TC_WAYS; k++) {
    if (s->w[k].n == 0) { s->w[k].tag = tag; s->w[k].ord = ord; s->w[k].set = set; }
    if (s->w[k].ord == ord) { s->w[k].n++; return; }
  }
  s->more++;
}
ScrDyn *scr_tc_probe(ScrDyn *v, double site) {
  uint64_t o, s;
  tc_init();
  const uint32_t t = tc_desc(v, &o, &s);
  if ((uint32_t)site < TC_SITES) tc_note((uint32_t)site, t, o, s);
  return scr_dyn_retain(v);
}
ScrDyn *scr_tc_probe_l(ScrDyn *v, double site) {
  const uint32_t i = (uint32_t)site & (TC_SITES - 1);
  tc_init();
  tc_pend_t[i] = tc_desc(v, &tc_pend_o[i], &tc_pend_s[i]);
  return scr_dyn_retain(v);
}
ScrDyn *scr_tc_probe_r(ScrDyn *v, double site) {
  const uint32_t i = (uint32_t)site & (TC_SITES - 1);
  uint64_t o, s;
  tc_init();
  const uint32_t t = tc_desc(v, &o, &s);
  tc_note(i, tc_pend_t[i] * 256 + t, tc_mix(tc_pend_o[i] * 31 + o), tc_mix(tc_pend_s[i] * 31 + s));
  return scr_dyn_retain(v);
}

void __cyg_profile_func_enter(void *fn, void *call) {
  (void)call;
  tc_init();
  uint32_t h = (uint32_t)tc_mix((uint64_t)(uintptr_t)fn) & 0xFFFF;
  while (tc_cyg[h].fn != NULL && tc_cyg[h].fn != fn) h = (h + 1) & 0xFFFF;
  tc_cyg[h].fn = fn;
  tc_cyg[h].n++;
  if (tc_depth < (1u << 16)) {
    TcFrame *f = &tc_stack[tc_depth];
    f->serial = ++tc_serial;
    f->user = -1;
    f->fn = fn;
  }
  tc_depth++;
}
void __cyg_profile_func_exit(void *fn, void *call) {
  (void)call;
  if (tc_depth == 0) { tc_mismatch++; return; }
  if (tc_depth <= (1u << 16) && tc_stack[tc_depth - 1].fn != fn) {
    tc_mismatch++;
    uint32_t d = tc_depth;
    while (d > 0 && tc_stack[d - 1].fn != fn) d--;
    if (d > 0) tc_depth = d - 1;
    return;
  }
  tc_depth--;
}
void scr_tc_enter(double fn) {
  tc_init();
  /* the output is opened here, from emitted code: the first box is made before the environment can be read */
  static bool opened;
  if (__builtin_expect(!opened, 0)) {
    opened = true;
    tc_path = getenv("SCR_TC_OUT");
    if (tc_path != NULL) {
      fprintf(stderr, "[tc] counting to %s\n", tc_path);
      atexit(tc_dump);
    }
  }
  const uint32_t i = (uint32_t)fn & (TC_FNS - 1);
  tc_fns[i].entries++;
  if (tc_depth > 0 && tc_depth <= (1u << 16)) {
    tc_stack[tc_depth - 1].user = (int32_t)i;
    tc_fns[i].addr = tc_stack[tc_depth - 1].fn;
  }
}

static uint32_t tc_slot(const void *d) { return (uint32_t)tc_mix((uint64_t)(uintptr_t)d) & (TC_MAP - 1); }
static void scr_tc_box(const ScrDyn *d, ScrDynKind kind) {
  tc_init();
  const int cls = kind == SCR_DYN_NUM ? 0 : kind == SCR_DYN_STR ? 2 : 3;
  tc_alloc[cls]++;
  uint32_t n = tc_depth < (1u << 16) ? tc_depth : (1u << 16);
  while (n > 0 && tc_stack[n - 1].user < 0) n--;
  const int32_t user = n ? tc_stack[n - 1].user : -1;
  if (user < 0) tc_nomaker++;
  else tc_fns[user].alloc[cls]++;
  if (tc_mapn > TC_MAP / 2) { tc_mapdrop++; return; }
  uint32_t h = tc_slot(d);
  while (tc_map[h].node != NULL && tc_map[h].node != d) h = (h + 1) & (TC_MAP - 1);
  if (tc_map[h].node == NULL) tc_mapn++;
  tc_map[h].node = d;
  tc_map[h].serial = n ? tc_stack[n - 1].serial : 0;
  tc_map[h].user = user;
}
static void scr_tc_dead(const ScrDyn *d) {
  tc_init();
  uint32_t h = tc_slot(d);
  while (tc_map[h].node != NULL && tc_map[h].node != d) h = (h + 1) & (TC_MAP - 1);
  if (tc_map[h].node == NULL) return;
  const uint64_t serial = tc_map[h].serial;
  const int32_t user = tc_map[h].user;
  int cls = 3;
  if (d->kind == SCR_DYN_STR) cls = 2;
  else if (d->kind == SCR_DYN_NUM) cls = d->v.num == floor(d->v.num) && isfinite(d->v.num) ? 0 : 1;
  /* serials rise with depth: binary search for the maker's activation */
  uint32_t lo = 0, hi = tc_depth < (1u << 16) ? tc_depth : (1u << 16);
  while (lo < hi) {
    const uint32_t mid = (lo + hi) / 2;
    if (tc_stack[mid].serial < serial) lo = mid + 1;
    else hi = mid;
  }
  const bool inside = serial != 0 && lo < tc_depth && lo < (1u << 16) && tc_stack[lo].serial == serial;
  tc_dead[cls]++;
  tc_dead_inside[cls] += inside;
  if (user >= 0) { tc_fns[user].died[cls]++; tc_fns[user].inside[cls] += inside; }
  /* backward-shift delete */
  uint32_t hole = h;
  for (uint32_t j = (h + 1) & (TC_MAP - 1); tc_map[j].node != NULL; j = (j + 1) & (TC_MAP - 1)) {
    const uint32_t want = tc_slot(tc_map[j].node);
    if (((j - want) & (TC_MAP - 1)) >= ((j - hole) & (TC_MAP - 1))) { tc_map[hole] = tc_map[j]; hole = j; }
  }
  tc_map[hole].node = NULL;
  tc_mapn--;
}
