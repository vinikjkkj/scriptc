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
  static int planted;
  if (!planted && getenv("SCR_ICCEN_PLANT") != NULL) {
    planted = 1;
    for (int r = 0; r < 1000; r++) ic_note(0, "plantedOne", 10, 11, 3, 1);
    for (int r = 0; r < 1000; r++) ic_note(0, "plantedTwo", 10, r & 1 ? 13 : 15, 3, (size_t)(r & 1));
  }
}

void scr_iccen_inst(const void *cls, const char *key, size_t key_len) { ic_note(2, key, key_len, (unsigned long long)(uintptr_t)cls, 0, (size_t)-1); }
