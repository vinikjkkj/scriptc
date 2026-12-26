/* LAB ONLY (lab/cpucore-iccen, never land). Per read SITE census of member reads by literal name on untyped receivers: reads, distinct key
 * layouts (same keys in the same order), how often the layout and the position repeat the previous read of the site, and the member count.
 * Built with SCRIPTC_PROF_CFLAGS=-DSCR_ICCEN -fno-omit-frame-pointer (Linux). SCR_ICCEN_OUT=<prefix> receives <prefix>.<pid>, rewritten
 * every 2^19 reads and at exit. SCR_ICCEN_PLANT=1 adds a known population: 1000 reads of one layout at one site, 1000 alternating two. */
#include <link.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define IC_DEPTH 5
#define IC_SITES (1u << 14)
#define IC_LAYS 9

typedef struct {
  uintptr_t ra[IC_DEPTH];
  unsigned path, used, nlay, keylen;
  char key[40];
  unsigned long long n, miss, samelay, samepos, len[5], posbucket[3];
  unsigned long long lay[IC_LAYS], laycnt[IC_LAYS], over;
  unsigned long long lastlay;
  size_t lastpos;
} IcSite;

static IcSite *ic_s;
static unsigned long long ic_total, ic_lost;
static uintptr_t ic_lo, ic_hi, ic_base;

static int ic_init(void);

/* The object side: every OBJ that was given a member is followed until it dies. A prefix hash per append is the transition a shared layout
 * table would hold; the hash at death (or at the dump, for the living) is the object's layout. */
#define IC_LIVE (1u << 20)
#define IC_SET (1u << 17)
typedef struct { const ScrDyn *d; unsigned long long h; unsigned read, late, del; uint32_t members, keybytes, copies; } IcObj;
typedef struct { unsigned long long h, n; } IcCnt;
static IcObj *ic_o;
static IcCnt ic_prefix[IC_SET], ic_final[IC_SET];
static unsigned long long ic_nobj, ic_died, ic_late_obj, ic_del_obj, ic_app_lit, ic_app_copy, ic_copy_bytes, ic_set_lost, ic_obj_lost;
static unsigned long long ic_live, ic_live_members, ic_live_copies, ic_live_bytes, ic_peak[4];

static void ic_count(IcCnt *set, unsigned long long h) {
  unsigned i = (unsigned)(h >> 40) & (IC_SET - 1), probes = 0;
  while (set[i].n != 0 && set[i].h != h) {
    i = (i + 1) & (IC_SET - 1);
    if (++probes > 256) { ic_set_lost++; return; }
  }
  set[i].h = h;
  set[i].n++;
}

static unsigned ic_home(const ScrDyn *d) { return (unsigned)((((uintptr_t)d >> 4) * 0x9E3779B97F4A7C15ull) >> 40) & (IC_LIVE - 1); }

static IcObj *ic_find(const ScrDyn *d, int make) {
  if (ic_o == NULL) {
    if (!make || !ic_init()) return NULL;
    ic_o = calloc(IC_LIVE, sizeof *ic_o);
    if (ic_o == NULL) return NULL;
  }
  unsigned i = ic_home(d), probes = 0;
  while (ic_o[i].d != NULL && ic_o[i].d != d) {
    i = (i + 1) & (IC_LIVE - 1);
    if (++probes > 512) { ic_obj_lost++; return NULL; }
  }
  if (ic_o[i].d == d) return &ic_o[i];
  if (!make) return NULL;
  ic_o[i] = (IcObj){ .d = d, .h = 1469598103934665603ull };
  ic_nobj++;
  ic_live++;
  return &ic_o[i];
}

static unsigned long long ic_step(unsigned long long h, const char *key, size_t len) {
  for (size_t k = 0; k < len; k++) h = (h ^ (unsigned char)key[k]) * 1099511628211ull;
  return (h ^ 0xff) * 1099511628211ull;
}

void ic_append(const ScrDyn *d) {
  IcObj *o = ic_find(d, 1);
  if (o == NULL) return;
  const ScrDynEntry *e = &d->v.obj.entries[d->v.obj.len - 1];
  o->h = ic_step(o->h, e->key, e->key_len);
  ic_count(ic_prefix, o->h);
  if (o->read && !o->late) { o->late = 1; ic_late_obj++; }
  o->members++;
  ic_live_members++;
  if (e->key_static) ic_app_lit++;
  else {
    ic_app_copy++;
    ic_copy_bytes += e->key_len + 1;
    o->copies++;
    o->keybytes += e->key_len + 1;
    ic_live_copies++;
    ic_live_bytes += e->key_len + 1;
  }
  if (ic_live_members > ic_peak[1]) { ic_peak[0] = ic_live; ic_peak[1] = ic_live_members; ic_peak[2] = ic_live_copies; ic_peak[3] = ic_live_bytes; }
}

static unsigned long long ic_hash_obj(const ScrDyn *d) {
  unsigned long long h = 1469598103934665603ull;
  for (size_t i = 0; i < d->v.obj.len; i++) h = ic_step(h, d->v.obj.entries[i].key, d->v.obj.entries[i].key_len);
  return h;
}

void ic_unset(const ScrDyn *d) {
  IcObj *o = ic_find(d, 0);
  if (o == NULL) return;
  if (!o->del) { o->del = 1; ic_del_obj++; }
  o->h = ic_hash_obj(d);
  if (o->members != 0) { o->members--; ic_live_members--; }
}

void ic_dead(const ScrDyn *d) {
  IcObj *o = ic_find(d, 0);
  if (o == NULL) return;
  ic_count(ic_final, o->h);
  ic_died++;
  ic_live--;
  ic_live_members -= o->members;
  ic_live_copies -= o->copies;
  ic_live_bytes -= o->keybytes;
  unsigned i = (unsigned)(o - ic_o), k = i;
  for (;;) { /* backward shift: no tombstones */
    k = (k + 1) & (IC_LIVE - 1);
    if (ic_o[k].d == NULL) break;
    const unsigned home = ic_home(ic_o[k].d);
    if (((k - home) & (IC_LIVE - 1)) >= ((k - i) & (IC_LIVE - 1))) { ic_o[i] = ic_o[k]; i = k; }
  }
  ic_o[i].d = NULL;
}

static void ic_dump_objs(FILE *f) {
  unsigned long long prefixes = 0, layouts = 0, b[5] = {0}, objs[5] = {0};
  for (unsigned i = 0; i < IC_SET; i++) if (ic_prefix[i].n != 0) prefixes++;
  static IcCnt all[IC_SET];
  memcpy(all, ic_final, sizeof all);
  if (ic_o != NULL)
    for (unsigned i = 0; i < IC_LIVE; i++) if (ic_o[i].d != NULL) ic_count(all, ic_o[i].h);
  for (unsigned i = 0; i < IC_SET; i++) {
    const unsigned long long n = all[i].n;
    if (n == 0) continue;
    layouts++;
    const int c = n == 1 ? 0 : n <= 10 ? 1 : n <= 100 ? 2 : n <= 1000 ? 3 : 4;
    b[c]++;
    objs[c] += n;
  }
  fprintf(f, "O objects=%llu died=%llu layouts=%llu prefixes=%llu late_add=%llu deleted=%llu app_lit=%llu app_copy=%llu copy_bytes=%llu set_lost=%llu obj_lost=%llu\n",
          ic_nobj, ic_died, layouts, prefixes, ic_late_obj, ic_del_obj, ic_app_lit, ic_app_copy, ic_copy_bytes, ic_set_lost, ic_obj_lost);
  fprintf(f, "H layouts_by_objects(1,2-10,11-100,101-1000,more)=%llu,%llu,%llu,%llu,%llu objects=%llu,%llu,%llu,%llu,%llu\n", b[0], b[1], b[2], b[3], b[4], objs[0], objs[1], objs[2], objs[3], objs[4]);
  fprintf(f, "P at_peak_members objects=%llu members=%llu key_copies=%llu key_bytes=%llu\n", ic_peak[0], ic_peak[1], ic_peak[2], ic_peak[3]);
}

static void ic_dump(void) {
  const char *p = getenv("SCR_ICCEN_OUT");
  if (p == NULL || ic_s == NULL) return;
  char path[1024];
  snprintf(path, sizeof path, "%s.%ld", p, (long)getpid());
  FILE *f = fopen(path, "w");
  if (f == NULL) return;
  fprintf(f, "B %lx\nT %llu lost=%llu\n", (unsigned long)ic_base, ic_total, ic_lost);
  for (unsigned i = 0; i < IC_SITES; i++) {
    const IcSite *s = &ic_s[i];
    if (!s->used) continue;
    fprintf(f, "S %u %llu %llu %llu %llu %u %llu", s->path, s->n, s->miss, s->samelay, s->samepos, s->nlay, s->over);
    for (int k = 0; k < 5; k++) fprintf(f, " %llu", s->len[k]);
    for (int k = 0; k < IC_LAYS; k++) fprintf(f, " %llu", s->laycnt[k]);
    for (int k = 0; k < IC_DEPTH; k++) fprintf(f, " x%lx", (unsigned long)s->ra[k]);
    fprintf(f, " =%s\n", s->key);
  }
  ic_dump_objs(f);
  fclose(f);
}

static int ic_base_cb(struct dl_phdr_info *info, size_t size, void *data) {
  (void)size; (void)data;
  ic_base = (uintptr_t)info->dlpi_addr;
  return 1;
}

static int ic_init(void) {
  static int state;
  if (state != 0) return state > 0;
  state = -1;
  if (getenv("SCR_ICCEN_OUT") == NULL) return 0;
  ic_s = calloc(IC_SITES, sizeof *ic_s);
  pthread_attr_t at;
  void *addr;
  size_t len;
  if (ic_s == NULL || pthread_getattr_np(pthread_self(), &at) != 0) return 0;
  pthread_attr_getstack(&at, &addr, &len);
  pthread_attr_destroy(&at);
  ic_lo = (uintptr_t)addr;
  ic_hi = ic_lo + len;
  dl_iterate_phdr(ic_base_cb, NULL);
  atexit(ic_dump);
  state = 1;
  return 1;
}

static unsigned long long ic_layout(const ScrDynEntry *e, size_t n) {
  unsigned long long h = 1469598103934665603ull ^ n;
  for (size_t i = 0; i < n; i++) {
    for (size_t k = 0; k < e[i].key_len; k++) h = (h ^ (unsigned char)e[i].key[k]) * 1099511628211ull;
    h = (h ^ 0xff) * 1099511628211ull;
  }
  return h | 1;
}

/* The hash of a large table is kept per (entries, count): hashing hundreds of keys on every read would stop the program. */
static unsigned long long ic_layout_memo(const ScrDynEntry *e, size_t n) {
  if (n < 24) return ic_layout(e, n);
  static struct { const ScrDynEntry *e; size_t n; unsigned long long h; } m[4096];
  const size_t at = (((uintptr_t)e >> 4) ^ n) & 4095;
  if (m[at].e != e || m[at].n != n) {
    m[at].e = e;
    m[at].n = n;
    m[at].h = ic_layout(e, n);
  }
  return m[at].h;
}

/* path: 0 the keyed read (scr_dyn_obj_key_get), 1 the switch-case compare (scr_dyn_member_strict_eq), 2 the class instance read. For an
 * instance, `lay` is the identity of its class and n / pos are absent. */
static __attribute__((noinline)) void ic_note(unsigned path, const char *key, size_t key_len, unsigned long long lay, size_t n, size_t pos) {
  if (!ic_init()) return;
  uintptr_t ra[IC_DEPTH] = {0}, fp = (uintptr_t)__builtin_frame_address(0);
  int depth = 0; /* every return address, the runtime ones too: the reader takes the first frame in the program */
  while (depth < IC_DEPTH && fp >= ic_lo && fp + 16 <= ic_hi && (fp & 7) == 0) {
    const uintptr_t next = ((const uintptr_t *)fp)[0];
    ra[depth] = ((const uintptr_t *)fp)[1];
    depth++;
    if (next <= fp) break;
    fp = next;
  }
  unsigned long long h = 1469598103934665603ull ^ path ^ (uintptr_t)key;
  for (int k = 0; k < IC_DEPTH; k++) h = (h ^ ra[k]) * 1099511628211ull;
  unsigned i = (unsigned)(h >> 32) & (IC_SITES - 1), probes = 0;
  const unsigned kl = key_len < 39 ? (unsigned)key_len : 39;
  while (ic_s[i].used && (ic_s[i].path != path || ic_s[i].keylen != kl || memcmp(ic_s[i].ra, ra, sizeof ra) != 0 || memcmp(ic_s[i].key, key, kl) != 0)) {
    i = (i + 1) & (IC_SITES - 1);
    if (++probes > 64) { ic_lost++; return; }
  }
  IcSite *s = &ic_s[i];
  if (!s->used) {
    s->used = 1;
    s->path = path;
    s->keylen = kl;
    memcpy(s->ra, ra, sizeof ra);
    memcpy(s->key, key, kl);
  }
  s->n++;
  if (pos == (size_t)-1 && path != 2) s->miss++;
  if (s->n > 1 && lay == s->lastlay) s->samelay++;
  if (s->n > 1 && pos == s->lastpos) s->samepos++;
  s->lastlay = lay;
  s->lastpos = pos;
  s->len[path == 2 ? 0 : n <= 1 ? 1 : n <= 8 ? 2 : n < 32 ? 3 : 4]++;
  unsigned k = 0;
  while (k < s->nlay && s->lay[k] != lay) k++;
  if (k < s->nlay) s->laycnt[k]++;
  else if (s->nlay < IC_LAYS) { s->lay[k] = lay; s->laycnt[k] = 1; s->nlay++; }
  else s->over++;
  if ((++ic_total & ((1u << 19) - 1)) == 0) ic_dump();
}

static __attribute__((noinline)) void ic_obj(unsigned path, const ScrDyn *o, const char *key, size_t key_len) {
  const ScrDynEntry *e = o->v.obj.entries;
  const size_t n = o->v.obj.len;
  size_t pos = 0;
  while (pos < n && !(e[pos].key_len == key_len && memcmp(e[pos].key, key, key_len) == 0)) pos++;
  if (!ic_init()) return;
  ic_note(path, key, key_len, ic_layout_memo(e, n), n, pos < n ? pos : (size_t)-1);
  { IcObj *ob = ic_find(o, 0); if (ob != NULL) ob->read = 1; }
  static int planted;
  if (!planted && getenv("SCR_ICCEN_PLANT") != NULL) {
    planted = 1;
    for (int r = 0; r < 1000; r++) ic_note(0, "plantedOne", 10, 11, 3, 1);
    for (int r = 0; r < 1000; r++) ic_note(0, "plantedTwo", 10, r & 1 ? 13 : 15, 3, (size_t)(r & 1));
  }
}

void scr_iccen_inst(const void *cls, const char *key, size_t key_len) { ic_note(2, key, key_len, (unsigned long long)(uintptr_t)cls, 0, (size_t)-1); }
