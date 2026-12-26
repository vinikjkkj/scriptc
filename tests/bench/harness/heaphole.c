/* heaphole.so (LAB): where the free bytes of the main heap are at the resident peak. A thread watches statm; at each new resident maximum (steps of 2 MB) it forks and
 * the child (a consistent copy: fork holds the allocator's locks) walks the glibc chunks and the runtime's 64 KiB cycle arenas and writes HA_OUT.
 * HS_ONLY = the program's basename. HH_TRACEOFF = nm value of scr_cyc_trace_abs (to name what pins sparse pages). */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <malloc.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define PG 4096u
#define MAXPG (1u << 18)
static char *out_path;
static uint32_t freeb[MAXPG];  /* free bytes per page */
static uint8_t resident[MAXPG];
static uintptr_t lo, hi, exe_base;

static void mark(uintptr_t a, uintptr_t e) {
  if (a < lo) a = lo;
  if (e > hi) e = hi;
  while (a < e) {
    size_t i = (a - lo) / PG;
    uintptr_t stop = lo + (i + 1) * PG;
    if (stop > e) stop = e;
    if (i < MAXPG) freeb[i] += (uint32_t)(stop - a);
    a = stop;
  }
}
/* free bytes of [a,e) that sit on resident pages */
static uint64_t res_bytes(uintptr_t a, uintptr_t e) {
  uint64_t n = 0;
  if (e > hi) e = hi;
  while (a < e) {
    size_t i = (a - lo) / PG;
    uintptr_t stop = lo + (i + 1) * PG;
    if (stop > e) stop = e;
    if (i < MAXPG && resident[i]) n += stop - a;
    a = stop;
  }
  return n;
}
static int bucket(size_t n) {
  static const size_t edge[] = {64, 128, 512, 1024, 4096, 16384, 65536};
  int i = 0;
  while (i < 7 && n > edge[i]) i++;
  return i;
}
static const char *bname[8] = {"<=64", "<=128", "<=512", "<=1k", "<=4k", "<=16k", "<=64k", ">64k"};

typedef struct { void *next, **prevp, *raw, *freelist; unsigned char *bump, *lim; uint32_t used, stride; uint8_t blk, avail; } Chunk;
#define NPIN 4096
static struct { uint32_t stride; uintptr_t trace; uint64_t n, bytes; } pin[NPIN];
static uint64_t glive_pin_n[8], glive_pin_b[8];
static void pin_add(uint32_t stride, uintptr_t trace) {
  size_t h = (stride * 31u + trace / 16) % NPIN;
  for (int k = 0; k < NPIN; k++, h = (h + 1) % NPIN) {
    if (!pin[h].n) { pin[h].stride = stride; pin[h].trace = trace; }
    if (pin[h].stride == stride && pin[h].trace == trace) { pin[h].n++; pin[h].bytes += stride; return; }
  }
}

/* ── untyped (dyn) bytes at the same instant. Node = 8 B cycle header + ScrDyn; kind index 1 in the header. Parked nodes sit on scr_dyn_free_lists, linked through rc. */
#define NDK 18
static const char *dk[NDK] = {"null", "bool", "num", "str", "arr", "obj", "undef", "bytes", "func", "handle", "promise", "jsval", "objinst", "arrbuf", "big", "map", "proxy", "?"};
#define PSZ (1u << 18)
static uintptr_t parked[PSZ];
static void park_add(uintptr_t a) {
  size_t h = (a >> 4) % PSZ;
  for (unsigned k = 0; k < PSZ; k++, h = (h + 1) % PSZ)
    if (!parked[h] || parked[h] == a) { parked[h] = a; return; }
}
static int park_has(uintptr_t a) {
  size_t h = (a >> 4) % PSZ;
  for (unsigned k = 0; k < PSZ; k++, h = (h + 1) % PSZ) {
    if (!parked[h]) return 0;
    if (parked[h] == a) return 1;
  }
  return 0;
}
static struct {
  uint64_t n[NDK], b[NDK], one[NDK], park_n, park_b, park_buf;
  uint64_t obj_used, obj_slack, obj_ovh, obj_empty, obj_n, arr_used, arr_slack, arr_ovh, arr_n, key_n, key_b, key_static, ext_n, ext_b;
  uint64_t ev[NDK], ev_im[NDK], av[NDK], av_im[NDK];
} D;
/* objects by (members, capacity), both capped at 33 */
static uint64_t shape[34][34], shape_parked[2][34];
static int kind_of_node(uintptr_t v) {
  int k = *(int *)(v + 8);
  return k >= 0 && k < NDK - 1 ? k : NDK - 1;
}
static void dyn_node(uintptr_t d, uint32_t stride) {
  int k = kind_of_node(d);
  uint32_t len = *(uint32_t *)(d + 16), cap = *(uint32_t *)(d + 20);
  uintptr_t buf = *(uintptr_t *)(d + 24);
  if (park_has(d)) {
    D.park_n++;
    D.park_b += stride;
    if (k == 4 || k == 5) shape_parked[k == 5][!buf ? 0 : cap > 32 ? 33 : cap]++;
    if ((k == 4 || k == 5) && buf) D.park_buf += malloc_usable_size((void *)buf) + 8;
    return;
  }
  D.n[k]++;
  D.b[k] += stride;
  if (*(size_t *)d == 1) D.one[k]++;
  if (k != 4 && k != 5) return;
  uintptr_t ext = *(uintptr_t *)(d + 32);
  if (ext) D.ext_n++, D.ext_b += malloc_usable_size((void *)ext) + 8;
  if (k == 5) D.obj_n++, D.obj_empty += len == 0, shape[len > 32 ? 33 : len][!buf ? 0 : cap > 32 ? 33 : cap]++;
  else D.arr_n++;
  if (!buf) return;
  size_t each = k == 5 ? 24 : 8, have = malloc_usable_size((void *)buf) + 8;
  if (len > cap || (size_t)cap * each > have) { D.n[NDK - 1]++; return; }
  if (k == 5) D.obj_used += len * each, D.obj_slack += (cap - len) * each, D.obj_ovh += have - cap * each;
  else D.arr_used += len * each, D.arr_slack += (cap - len) * each, D.arr_ovh += have - cap * each;
  for (uint32_t i = 0; i < len; i++) {
    uintptr_t v;
    if (k == 5) {
      uintptr_t e = buf + i * 24, key = *(uintptr_t *)e;
      if (*(uint32_t *)(e + 12) & 1) D.key_static++;
      else if (key) D.key_n++, D.key_b += malloc_usable_size((void *)key) + 8;
      v = *(uintptr_t *)(e + 16);
    } else
      v = *(uintptr_t *)(buf + i * 8);
    if (!v) continue;
    int vk = kind_of_node(v), im = *(size_t *)v == (size_t)-1;
    if (k == 5) D.ev[vk]++, D.ev_im[vk] += im;
    else D.av[vk]++, D.av_im[vk] += im;
  }
}
static void dyn_parked(void) {
  const char *f = getenv("HH_FREEOFF");
  uintptr_t t = f ? strtoull(f, 0, 16) : 0;
  if (!t) return;
  if (t < exe_base) t += exe_base;
  for (int l = 0; l < 6; l++) {
    uintptr_t d = ((uintptr_t *)t)[l];
    for (int g = 0; d && g < 20000; g++, d = *(uintptr_t *)d) park_add(d);
  }
}
static void dyn_print(FILE *o) {
  for (int l = 0; l < 34; l++)
    for (int c = 0; c < 34; c++)
      if (shape[l][c] >= 64) fprintf(o, "HOLE dyn shape members=%d cap=%d n=%llu slack_kb=%llu\n", l, c, (unsigned long long)shape[l][c], (unsigned long long)shape[l][c] * (c > l ? c - l : 0) * 24 >> 10);
  for (int a = 0; a < 2; a++)
    for (int c = 0; c < 34; c++)
      if (shape_parked[a][c]) fprintf(o, "HOLE dyn parked_%s cap=%d n=%llu\n", a ? "obj" : "arr", c, (unsigned long long)shape_parked[a][c]);
  for (int k = 0; k < NDK; k++)
    if (D.n[k]) fprintf(o, "HOLE dyn nodes %s n=%llu kb=%llu rc1=%llu\n", dk[k], (unsigned long long)D.n[k], (unsigned long long)D.b[k] >> 10, (unsigned long long)D.one[k]);
  fprintf(o, "HOLE dyn parked n=%llu node_kb=%llu buffers_kb=%llu\n", (unsigned long long)D.park_n, (unsigned long long)D.park_b >> 10, (unsigned long long)D.park_buf >> 10);
  fprintf(o, "HOLE dyn objects n=%llu empty=%llu entries_used_kb=%llu entries_slack_kb=%llu malloc_kb=%llu\n", (unsigned long long)D.obj_n, (unsigned long long)D.obj_empty,
          (unsigned long long)D.obj_used >> 10, (unsigned long long)D.obj_slack >> 10, (unsigned long long)D.obj_ovh >> 10);
  fprintf(o, "HOLE dyn arrays n=%llu items_used_kb=%llu items_slack_kb=%llu malloc_kb=%llu\n", (unsigned long long)D.arr_n, (unsigned long long)D.arr_used >> 10, (unsigned long long)D.arr_slack >> 10,
          (unsigned long long)D.arr_ovh >> 10);
  fprintf(o, "HOLE dyn keys computed_n=%llu computed_kb=%llu literal_n=%llu ext_n=%llu ext_kb=%llu\n", (unsigned long long)D.key_n, (unsigned long long)D.key_b >> 10, (unsigned long long)D.key_static,
          (unsigned long long)D.ext_n, (unsigned long long)D.ext_b >> 10);
  for (int k = 0; k < NDK; k++)
    if (D.ev[k] || D.av[k]) fprintf(o, "HOLE dyn slots %s object_members=%llu immortal=%llu array_items=%llu immortal=%llu\n", dk[k], (unsigned long long)D.ev[k], (unsigned long long)D.ev_im[k],
                                  (unsigned long long)D.av[k], (unsigned long long)D.av_im[k]);
}

static void analyse(long rss_kb) {
  FILE *maps = fopen("/proc/self/maps", "r");
  char line[512], exe[256];
  ssize_t el = readlink("/proc/self/exe", exe, sizeof exe - 1);
  exe[el > 0 ? el : 0] = 0;
  while (fgets(line, sizeof line, maps)) {
    unsigned long a, b;
    if (sscanf(line, "%lx-%lx", &a, &b) != 2) continue;
    if (strstr(line, "[heap]")) { lo = a; hi = b; }
    if (!exe_base && *exe && strstr(line, exe)) exe_base = a;
  }
  fclose(maps);
  if (!lo || (hi - lo) / PG > MAXPG) return;
  int pm = open("/proc/self/pagemap", O_RDONLY);
  size_t npg = (hi - lo) / PG;
  for (size_t i = 0; i < npg; i++) {
    uint64_t e = 0;
    if (pread(pm, &e, 8, (off_t)((lo / PG + i) * 8)) == 8) resident[i] = (e >> 63) & 1;
  }
  const char *to = getenv("HH_TRACEOFF");
  uintptr_t tab = to ? strtoull(to, 0, 16) : 0;
  if (tab && tab < exe_base) tab += exe_base;

  dyn_parked();
  /* first pass: glibc chunks, then arenas */
  uint64_t gfree_n[8] = {0}, gfree_b[8] = {0}, gfree_res[8] = {0}, glive_b = 0, gtop = 0, bad = 0, mism = 0;
  uint64_t ar_chunks = 0, ar_live_b = 0, ar_free_b = 0, ar_free_res = 0, ar_uncarved_res = 0;
  static uint64_t st_chunks[40], st_live[40], st_free[40];
  uintptr_t p = lo;
  while (p + 32 <= hi) {
    size_t sz = *(size_t *)(p + 8) & ~(size_t)7;
    if (sz < 32 || (sz & 15) || p + sz > hi) { bad++; break; }
    if (p + sz + 16 > hi) { gtop = sz; mark(p + 16, p + sz); break; }
    int inuse = *(size_t *)(p + sz + 8) & 1;
    if (!inuse) {
      int b = bucket(sz);
      gfree_n[b]++;
      gfree_b[b] += sz;
      uintptr_t a = p + (sz >= 1024 ? 48 : 32), e = p + sz;
      if (a < e) { mark(a, e); gfree_res[b] += res_bytes(a, e); }
    } else {
      glive_b += sz;
      uintptr_t user = p + 16, base = (user + 255) & ~(uintptr_t)255;
      Chunk *c = (Chunk *)base;
      if (sz >= 65552 && sz <= 65600 && c->raw == (void *)user && c->stride >= 16 && c->stride <= 264 && !(c->stride & 7)) {
        ar_chunks++;
        uintptr_t first = base + 256, bump = (uintptr_t)c->bump, lim = (uintptr_t)c->lim;
        unsigned cls = c->stride / 8;
        st_chunks[cls]++;
        static uint8_t isfree[65536 / 16 + 2];
        memset(isfree, 0, sizeof isfree);
        size_t carved = (bump - first) / c->stride, nf = 0;
        for (void *h = c->freelist; h && nf <= carved; h = *(void **)((char *)h + 8)) {
          uintptr_t a = (uintptr_t)h;
          if (a < first || a >= bump || (a - first) % c->stride) { mism++; break; }
          isfree[(a - first) / c->stride] = 1;
          nf++;
          mark(a, a + c->stride);
          ar_free_b += c->stride;
          ar_free_res += res_bytes(a, a + c->stride);
        }
        if (nf != carved - c->used) mism++;
        for (size_t q = 0; q < carved; q++) {
          uintptr_t a = first + q * c->stride;
          if (!isfree[q] && *(uint8_t *)(a + 3) == 1 && !(*(uint32_t *)(a + 4) >> 28)) dyn_node(a + 8, c->stride);
        }
        st_live[cls] += c->used;
        st_free[cls] += nf;
        ar_live_b += (uint64_t)c->used * c->stride;
        mark(bump, lim);
        ar_uncarved_res += res_bytes(bump, lim);
      }
    }
    p += sz;
  }
  /* page classes */
  uint64_t res_pg = 0, whole = 0, part_n[4] = {0}, part_free[4] = {0};
  for (size_t i = 0; i < npg; i++) {
    if (!resident[i]) continue;
    res_pg++;
    uint32_t f = freeb[i] > PG ? PG : freeb[i];
    if (f >= PG - 64) whole++;
    else if (f) { int q = (int)(f * 4 / PG); if (q > 3) q = 3; part_n[q]++; part_free[q] += f; }
  }
  /* second pass: what is alive on pages that are at least 75% free but not wholly */
  p = lo;
  while (p + 32 <= hi) {
    size_t sz = *(size_t *)(p + 8) & ~(size_t)7;
    if (sz < 32 || (sz & 15) || p + sz + 16 > hi) break;
    if (*(size_t *)(p + sz + 8) & 1) {
      uintptr_t user = p + 16, base = (user + 255) & ~(uintptr_t)255;
      Chunk *c = (Chunk *)base;
      if (sz >= 65552 && sz <= 65600 && c->raw == (void *)user && c->stride >= 16 && c->stride <= 264 && !(c->stride & 7)) {
        static uint8_t isfree[65536 / 16 + 2];
        memset(isfree, 0, sizeof isfree);
        uintptr_t first = base + 256, bump = (uintptr_t)c->bump;
        size_t carved = (bump - first) / c->stride, nf = 0;
        for (void *h = c->freelist; h && nf <= carved; h = *(void **)((char *)h + 8), nf++) {
          uintptr_t a = (uintptr_t)h;
          if (a < first || a >= bump || (a - first) % c->stride) break;
          isfree[(a - first) / c->stride] = 1;
        }
        for (size_t k = 0; k < carved; k++) {
          uintptr_t a = first + k * c->stride;
          size_t i = (a - lo) / PG;
          if (isfree[k] || i >= npg || !resident[i] || freeb[i] < PG * 3 / 4 || freeb[i] >= PG - 64) continue;
          unsigned kind = *(uint8_t *)(a + 3) | ((*(uint32_t *)(a + 4) >> 28) << 8);
          pin_add(c->stride, tab ? ((uintptr_t *)tab)[kind] : kind);
        }
      } else {
        size_t i = (p - lo) / PG;
        if (i < npg && resident[i] && freeb[i] >= PG * 3 / 4 && freeb[i] < PG - 64) { int b = bucket(sz); glive_pin_n[b]++; glive_pin_b[b] += sz; }
      }
    }
    p += sz;
  }
  char tmp[512];
  snprintf(tmp, sizeof tmp, "%s.tmp", out_path);
  FILE *o = fopen(tmp, "w");
  struct mallinfo2 m = mallinfo2();
  fprintf(o, "HOLE rss_kb=%ld heap_kb=%zu heap_resident_kb=%llu inuse_kb=%zu fordblks_kb=%zu mmapped_kb=%zu\n", rss_kb, (size_t)(hi - lo) >> 10, (unsigned long long)res_pg * 4,
          m.uordblks >> 10, m.fordblks >> 10, m.hblkhd >> 10);
  uint64_t gf = 0, gr = 0;
  for (int b = 0; b < 8; b++) { gf += gfree_b[b]; gr += gfree_res[b]; }
  fprintf(o, "HOLE control walk_bad=%llu arena_freelist_mismatch=%llu glibc_free_walk_kb=%llu top_kb=%llu\n", (unsigned long long)bad, (unsigned long long)mism, (unsigned long long)gf >> 10, (unsigned long long)gtop >> 10);
  fprintf(o, "HOLE free_resident_kb glibc_chunks=%llu arena_slots=%llu arena_uncarved=%llu | arenas=%llu live_kb=%llu\n", (unsigned long long)gr >> 10, (unsigned long long)ar_free_res >> 10,
          (unsigned long long)ar_uncarved_res >> 10, (unsigned long long)ar_chunks, (unsigned long long)ar_live_b >> 10);
  fprintf(o, "HOLE pages whole_free_kb=%llu", (unsigned long long)whole * 4);
  for (int q = 0; q < 4; q++) fprintf(o, " part_free%d-%d%%: pages_kb=%llu free_kb=%llu", q * 25, q * 25 + 25, (unsigned long long)part_n[q] * 4, (unsigned long long)part_free[q] >> 10);
  fprintf(o, "\n");
  for (int b = 0; b < 8; b++)
    if (gfree_n[b]) fprintf(o, "HOLE gfree %s n=%llu kb=%llu resident_kb=%llu\n", bname[b], (unsigned long long)gfree_n[b], (unsigned long long)gfree_b[b] >> 10, (unsigned long long)gfree_res[b] >> 10);
  for (int c = 0; c < 40; c++)
    if (st_chunks[c]) fprintf(o, "HOLE arena stride=%d chunks=%llu live_kb=%llu free_slots_kb=%llu\n", c * 8, (unsigned long long)st_chunks[c], (unsigned long long)st_live[c] * c * 8 >> 10, (unsigned long long)st_free[c] * c * 8 >> 10);
  for (int b = 0; b < 8; b++)
    if (glive_pin_n[b]) fprintf(o, "HOLE pin_glibc %s n=%llu kb=%llu\n", bname[b], (unsigned long long)glive_pin_n[b], (unsigned long long)glive_pin_b[b] >> 10);
  for (int i = 0; i < NPIN; i++)
    if (pin[i].n && pin[i].bytes >= 8192) fprintf(o, "HOLE pin_arena stride=%u trace=%llx n=%llu kb=%llu\n", pin[i].stride, (unsigned long long)(tab ? pin[i].trace - exe_base : pin[i].trace), (unsigned long long)pin[i].n, (unsigned long long)pin[i].bytes >> 10);
  dyn_print(o);
  fclose(o);
  rename(tmp, out_path);
}

static void *sample(void *arg) {
  (void)arg;
  long best = 0, page_kb = sysconf(_SC_PAGESIZE) / 1024;
  const struct timespec nap = {0, 2000000};
  const char *co = getenv("HH_COUNTOFF");
  size_t *count = co && strtoull(co, 0, 16) ? (size_t *)strtoull(co, 0, 16) : NULL;
  size_t at_peak = 0, low = 0, said = (size_t)-1;
  if (count && getenv("HH_PIE")) {
    FILE *m = fopen("/proc/self/maps", "r");
    char l[512], exe[256];
    ssize_t el = readlink("/proc/self/exe", exe, sizeof exe - 1);
    exe[el > 0 ? el : 0] = 0;
    while (m && fgets(l, sizeof l, m))
      if (strstr(l, exe)) {
        uintptr_t b = strtoull(l, 0, 16);
        if ((uintptr_t)count < b) count = (size_t *)((uintptr_t)count + b);
        break;
      }
    if (m) fclose(m);
  }
  char low_path[512];
  snprintf(low_path, sizeof low_path, "%s.low", out_path);
  for (;;) {
    if (count) {
      size_t now = __atomic_load_n(count, __ATOMIC_RELAXED);
      if (now < low) low = now;
      if (low != said) {
        FILE *o = fopen(low_path, "w");
        if (o) { fprintf(o, "parked_at_peak=%zu lowest_after=%zu\n", at_peak, low); fclose(o); }
        said = low;
      }
    }
    char s[128];
    int fd = open("/proc/self/statm", O_RDONLY);
    ssize_t n = fd < 0 ? -1 : read(fd, s, sizeof s - 1);
    if (fd >= 0) close(fd);
    if (n > 0) {
      s[n] = 0;
      long size, res;
      if (sscanf(s, "%ld %ld", &size, &res) == 2 && res * page_kb >= best + 1024) {
        best = res * page_kb;
        if (count) at_peak = low = __atomic_load_n(count, __ATOMIC_RELAXED), said = (size_t)-1;
        pid_t c = fork();
        if (c == 0) { analyse(best); _exit(0); }
        if (c > 0) while (waitpid(c, 0, 0) < 0 && errno == EINTR) {}
      }
    }
    nanosleep(&nap, NULL);
  }
  return NULL;
}
__attribute__((constructor)) static void start(void) {
  const char *only = getenv("HS_ONLY"), *o = getenv("HA_OUT");
  if (!only || !o || strcmp(program_invocation_short_name, only) != 0) return;
  out_path = strdup(o);
  pthread_t t;
  if (pthread_create(&t, NULL, sample, NULL) == 0) pthread_detach(t);
}
