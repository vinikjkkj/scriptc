/* LAB CENSUS (cpucore, never lands): who makes the collector's candidates, what a pass walks, who holds the biggest walk, how much is garbage.
 * Compiled with -DSCR_CYCLAB (SCRIPTC_PROF_CFLAGS); the report goes to the file SCR_CYCLAB_OUT names, at exit. */
#include <unistd.h>
#define LAB_N 16384
typedef struct { const void *trace, *ra0, *ra1; int dk; uint64_t ins, leafonly, rc1; } LabKey;
typedef struct { const void *obj; const void *trace; int dk; uint64_t passes, visits, max; size_t ext_min, ext_max; uint64_t samples; size_t kids; const void *ptrace[6]; int pdk[6]; uint64_t pn[6]; int global_direct; uintptr_t gaddr, pgaddr; char keys[96]; } LabHub;
static LabKey lab_keys[LAB_N], lab_freed[LAB_N];
static LabHub lab_hubs[256];
static uint64_t lab_calls, lab_ins, lab_passes, lab_roots, lab_dropped, lab_freed_n, lab_passes_freed, lab_visits, lab_top1, lab_walk_hist[8];
static void *lab_top_obj, *lab_watch;
static uint64_t lab_top_size;

static int lab_dk(const ScrCycHdr *h, void *o) { return h->kind_lo == SCR_CYC_KIND_DYN ? (int)((ScrDyn *)o)->kind : -1; }
static void lab_count_kid(void *c, void *ctx) {
  if (SCR_CYC_SKIP(c)) return;
  ScrCycHdr *h = scr_cyc_hdr(c);
  if (h->kind_lo == SCR_CYC_KIND_DYN && ((1u << (unsigned)((ScrDyn *)c)->kind) & SCR_DYN_TRACED_MASK) == 0) return;
  ++*(size_t *)ctx;
}
static size_t lab_kids(void *o) { size_t n = 0; scr_cyc_trace_call(scr_cyc_hdr(o), o, lab_count_kid, &n); return n; }
static LabKey *lab_slot(LabKey *t, const void *trace, const void *ra0, const void *ra1, int dk) {
  size_t i = (((uintptr_t)trace >> 3) * 31 + ((uintptr_t)ra0) * 7 + (uintptr_t)ra1 + (unsigned)dk) % LAB_N;
  for (size_t n = 0; n < LAB_N; n++, i = (i + 1) % LAB_N) {
    if (t[i].trace == NULL) { t[i].trace = trace; t[i].ra0 = ra0; t[i].ra1 = ra1; t[i].dk = dk; return &t[i]; }
    if (t[i].trace == trace && t[i].ra0 == ra0 && t[i].ra1 == ra1 && t[i].dk == dk) return &t[i];
  }
  return &t[0];
}
static void lab_insert(void *obj, const void *ra0, const void *ra1) {
  ScrCycHdr *h = scr_cyc_hdr(obj);
  LabKey *k = lab_slot(lab_keys, (const void *)scr_cyc_trace_of(h), ra0, ra1, lab_dk(h, obj));
  k->ins++; lab_ins++;
  if (lab_kids(obj) == 0) k->leafonly++;
  if (SCR_RC(obj) == 1) k->rc1++;
}
static LabHub *lab_hub(void *obj) {
  for (int i = 0; i < 256; i++) {
    LabHub *u = &lab_hubs[i];
    if (u->obj == NULL) {
      ScrCycHdr *h = scr_cyc_hdr(obj);
      u->obj = obj; u->trace = (const void *)scr_cyc_trace_of(h); u->dk = lab_dk(h, obj); u->ext_min = SIZE_MAX;
      return u;
    }
    if (u->obj == obj && u->trace == (const void *)scr_cyc_trace_of(scr_cyc_hdr(obj))) return u;
  }
  return &lab_hubs[255];
}
extern char __data_start[], _end[];
static uintptr_t lab_global_holding(const void *p) {
  for (uintptr_t *w = (uintptr_t *)__data_start; (char *)(w + 1) <= _end; w++) {
    if (*w == (uintptr_t)p && (char *)w != (char *)&lab_watch && (char *)w != (char *)&lab_top_obj &&
        !((char *)w >= (char *)lab_hubs && (char *)w < (char *)(lab_hubs + 256))) return (uintptr_t)w;
  }
  return 0;
}
static int lab_parent;
static void lab_check_child(void *c, void *ctx) { if (c == ctx) lab_parent = 1; }
/* called for every node the gray walk pops, on a sampled pass */
static void lab_popped(void *o) {
  if (!lab_watch || o == lab_watch) return;
  lab_parent = 0;
  scr_cyc_trace_call(scr_cyc_hdr(o), o, lab_check_child, lab_watch);
  if (!lab_parent) return;
  LabHub *u = lab_hub(lab_watch);
  const void *t = (const void *)scr_cyc_trace_of(scr_cyc_hdr(o));
  int dk = lab_dk(scr_cyc_hdr(o), o);
  for (int i = 0; i < 6; i++) {
    if (u->pn[i] == 0 || (u->ptrace[i] == t && u->pdk[i] == dk)) { u->ptrace[i] = t; u->pdk[i] = dk; u->pn[i]++; break; }
  }
  if (!u->pgaddr) u->pgaddr = lab_global_holding(o);
}
static void lab_root(void *obj, uint64_t walked) {
  lab_visits += walked;
  int b = 0; for (uint64_t w = walked; w >= 10 && b < 7; w /= 10) b++;
  lab_walk_hist[b]++;
  if (walked > lab_top_size) { lab_top_size = walked; lab_top_obj = obj; }
}
/* THE PERFECT PIN: after the gray walk a count above zero is a reference from outside the walked graph (an open handle, a timer, a queued job, a coroutine
 * frame, a global; a stack temporary on a release-triggered pass). Walk the pass's roots again without touching anything and stop at every such node: the
 * nodes still visited are what a pass would cost if every externally held object were treated as alive on sight. */
static void **lab_seen, **lab_stk;
static size_t lab_seen_cap, lab_seen_n, lab_stk_cap, lab_stk_n;
static uint64_t lab_pin_visits, lab_pin_stops, lab_pin_rootstops;
static LabKey lab_pinned[LAB_N];
static int lab_seen_add(void *o) {
  if (lab_seen_n * 2 >= lab_seen_cap) {
    size_t cap = lab_seen_cap ? lab_seen_cap * 2 : 1 << 12;
    void **t = calloc(cap, sizeof *t);
    for (size_t i = 0; i < lab_seen_cap; i++) if (lab_seen[i]) { size_t j = ((uintptr_t)lab_seen[i] >> 4) * 2654435761u & (cap - 1); while (t[j]) j = (j + 1) & (cap - 1); t[j] = lab_seen[i]; }
    free(lab_seen); lab_seen = t; lab_seen_cap = cap;
  }
  size_t j = ((uintptr_t)o >> 4) * 2654435761u & (lab_seen_cap - 1);
  while (lab_seen[j]) { if (lab_seen[j] == o) return 0; j = (j + 1) & (lab_seen_cap - 1); }
  lab_seen[j] = o; lab_seen_n++;
  return 1;
}
static void lab_pin_child(void *c, void *ctx) {
  (void)ctx;
  if (SCR_CYC_SKIP(c)) return;
  ScrCycHdr *h = scr_cyc_hdr(c);
  if (h->kind_lo == SCR_CYC_KIND_DYN && ((1u << (unsigned)((ScrDyn *)c)->kind) & SCR_DYN_TRACED_MASK) == 0) return;
  if (!lab_seen_add(c)) return;
  if (SCR_RC(c) > 0) { lab_pin_stops++; lab_slot(lab_pinned, (const void *)scr_cyc_trace_of(h), NULL, NULL, lab_dk(h, c))->ins++; return; }
  if (lab_stk_n == lab_stk_cap) { lab_stk_cap = lab_stk_cap ? lab_stk_cap * 2 : 1 << 12; lab_stk = realloc(lab_stk, lab_stk_cap * sizeof *lab_stk); }
  lab_stk[lab_stk_n++] = c;
}
static void lab_pin_walk(size_t kept) {
  if (lab_seen_cap) memset(lab_seen, 0, lab_seen_cap * sizeof *lab_seen);
  lab_seen_n = 0;
  for (size_t i = 0; i < kept; i++) {
    void *r = scr_roots[i];
    if (!lab_seen_add(r)) continue;
    if (SCR_RC(r) > 0) { lab_pin_rootstops++; continue; }
    lab_stk_n = 0; lab_stk = lab_stk ? lab_stk : malloc((lab_stk_cap = 1 << 12) * sizeof *lab_stk); lab_stk[lab_stk_n++] = r;
    while (lab_stk_n) { void *o = lab_stk[--lab_stk_n]; lab_pin_visits++; scr_cyc_trace_call(scr_cyc_hdr(o), o, lab_pin_child, NULL); }
  }
}
static void lab_marked(size_t kept) {
  lab_pin_walk(kept);
  lab_passes++; lab_roots += kept;
  if (lab_top_obj) {
    LabHub *u = lab_hub(lab_top_obj);
    u->passes++; u->visits += lab_top_size; lab_top1 += lab_top_size;
    if (lab_top_size > u->max) u->max = lab_top_size;
  }
  if (lab_watch && lab_watch == lab_top_obj) {
    LabHub *u = lab_hub(lab_watch);
    size_t ext = SCR_RC(lab_watch); /* what the walk could not account for: references from outside the walked graph */
    if (ext < u->ext_min) u->ext_min = ext;
    if (ext > u->ext_max) u->ext_max = ext;
    u->samples++; u->kids = lab_kids(lab_watch);
    uintptr_t g = lab_global_holding(lab_watch);
    if (g) { u->global_direct = 1; u->gaddr = g; }
    if (u->dk == SCR_DYN_OBJ && !u->keys[0]) {
      ScrDyn *d = (ScrDyn *)lab_watch;
      size_t at = 0;
      for (size_t i = 0; i < d->v.obj.len && i < 6 && at < 80; i++) at += (size_t)snprintf(u->keys + at, sizeof u->keys - at, "%.*s,", (int)(d->v.obj.entries[i].key_len > 14 ? 14 : d->v.obj.entries[i].key_len), d->v.obj.entries[i].key);
    }
  }
  /* every 50th pass: watch the biggest root of the pass before it */
  lab_watch = (lab_passes % 50 == 49) ? lab_top_obj : NULL;
  lab_top_obj = NULL; lab_top_size = 0;
}
static void lab_free_obj(void *o) {
  ScrCycHdr *h = scr_cyc_hdr(o);
  lab_slot(lab_freed, (const void *)scr_cyc_trace_of(h), NULL, NULL, lab_dk(h, o))->ins++;
  lab_freed_n++;
}
static void lab_sym(FILE *f, const char *exe, uintptr_t base, const void *p) {
  if (!p) { fputs("-", f); return; }
  char cmd[1200], line[512];
  snprintf(cmd, sizeof cmd, "addr2line -f -s -e %s 0x%lx 2>/dev/null", exe, (unsigned long)((uintptr_t)p - base - 1));
  FILE *q = popen(cmd, "r");
  if (!q) { fprintf(f, "%p", p); return; }
  int n = 0;
  while (fgets(line, sizeof line, q)) { line[strcspn(line, "\n")] = 0; fprintf(f, "%s%s", n++ ? " " : "", line); }
  pclose(q);
}
static void lab_data_sym(FILE *f, const char *exe, uintptr_t base, uintptr_t a) {
  if (!a) { fputs("-", f); return; }
  char cmd[1200], line[512];
  snprintf(cmd, sizeof cmd, "nm -n %s | awk '$1<=\"%016lx\" && ($2 ~ /[bBdD]/){n=$3} END{print n}'", exe, (unsigned long)(a - base));
  FILE *q = popen(cmd, "r");
  if (!q) return;
  if (fgets(line, sizeof line, q)) { line[strcspn(line, "\n")] = 0; fputs(line, f); }
  pclose(q);
}
static int lab_cmp(const void *a, const void *b) { uint64_t x = ((const LabKey *)a)->ins, y = ((const LabKey *)b)->ins; return x < y ? 1 : x > y ? -1 : 0; }
static int lab_hcmp(const void *a, const void *b) { uint64_t x = ((const LabHub *)a)->visits, y = ((const LabHub *)b)->visits; return x < y ? 1 : x > y ? -1 : 0; }
static void lab_dump(void) {
  const char *p = getenv("SCR_CYCLAB_OUT");
  if (!p) return;
  FILE *f = fopen(p, "w");
  if (!f) return;
  char exe[1024]; ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1); if (n < 0) n = 0; exe[n] = 0;
  uintptr_t base = 0;
  { FILE *m = fopen("/proc/self/maps", "r"); char l[2048]; unsigned long lo, hi;
    if (m) { while (fgets(l, sizeof l, m)) if (strstr(l, exe) && sscanf(l, "%lx-%lx", &lo, &hi) == 2) { base = lo; break; } fclose(m); } }
  if (base == 0x400000) base = 0; /* not position independent */
  fprintf(f, "CYCLAB passes %llu release-calls %llu buffered %llu roots-walked %llu freed %llu passes-that-freed %llu gray-visits %llu top-root-visits %llu walk-size-hist(1,10,100,1k,10k..)",
    (unsigned long long)lab_passes, (unsigned long long)lab_calls, (unsigned long long)lab_ins, (unsigned long long)lab_roots, (unsigned long long)lab_freed_n, (unsigned long long)lab_passes_freed, (unsigned long long)lab_visits, (unsigned long long)lab_top1);
  for (int i = 0; i < 8; i++) fprintf(f, " %llu", (unsigned long long)lab_walk_hist[i]);
  fputc('\n', f);
  fprintf(f, "PIN visits-left %llu of gray-visits %llu, roots stopped at once %llu, pinned nodes met %llu\n",
    (unsigned long long)lab_pin_visits, (unsigned long long)lab_visits, (unsigned long long)lab_pin_rootstops, (unsigned long long)lab_pin_stops);
  qsort(lab_pinned, LAB_N, sizeof *lab_pinned, lab_cmp);
  for (int i = 0; i < 10 && lab_pinned[i].ins; i++) {
    fprintf(f, "PINNED %llu dynkind %d type ", (unsigned long long)lab_pinned[i].ins, lab_pinned[i].dk); lab_sym(f, exe, base, (const char *)lab_pinned[i].trace + 1); fputc('\n', f);
  }
  qsort(lab_keys, LAB_N, sizeof *lab_keys, lab_cmp);
  for (int i = 0; i < 30 && lab_keys[i].ins; i++) {
    LabKey *k = &lab_keys[i];
    fprintf(f, "CAND %llu leafonly %llu rc1 %llu dynkind %d type ", (unsigned long long)k->ins, (unsigned long long)k->leafonly, (unsigned long long)k->rc1, k->dk);
    lab_sym(f, exe, base, (const char *)k->trace + 1); fputs(" | site ", f); lab_sym(f, exe, base, k->ra0); fputs(" | from ", f); lab_sym(f, exe, base, k->ra1); fputc('\n', f);
  }
  qsort(lab_freed, LAB_N, sizeof *lab_freed, lab_cmp);
  for (int i = 0; i < 12 && lab_freed[i].ins; i++) {
    fprintf(f, "FREED %llu dynkind %d type ", (unsigned long long)lab_freed[i].ins, lab_freed[i].dk); lab_sym(f, exe, base, (const char *)lab_freed[i].trace + 1); fputc('\n', f);
  }
  int nh = 0; while (nh < 256 && lab_hubs[nh].obj) nh++;
  qsort(lab_hubs, (size_t)nh, sizeof *lab_hubs, lab_hcmp);
  fprintf(f, "HUBS distinct %d\n", nh);
  for (int i = 0; i < 8 && i < nh; i++) {
    LabHub *u = &lab_hubs[i];
    fprintf(f, "HUB passes-as-top %llu visits %llu max %llu samples %llu external-rc %lld..%llu kids %llu dynkind %d global-direct %d global ", (unsigned long long)u->passes, (unsigned long long)u->visits, (unsigned long long)u->max,
      (unsigned long long)u->samples, u->samples ? (long long)u->ext_min : -1LL, (unsigned long long)u->ext_max, (unsigned long long)u->kids, u->dk, u->global_direct);
    lab_data_sym(f, exe, base, u->gaddr); fputs(" parent-global ", f); lab_data_sym(f, exe, base, u->pgaddr);
    fprintf(f, " keys [%s] type ", u->keys); lab_sym(f, exe, base, (const char *)u->trace + 1);
    for (int j = 0; j < 6 && u->pn[j]; j++) { fprintf(f, " | parent x%llu dk %d ", (unsigned long long)u->pn[j], u->pdk[j]); lab_sym(f, exe, base, (const char *)u->ptrace[j] + 1); }
    fputc('\n', f);
  }
  fclose(f);
}
__attribute__((constructor)) static void lab_init(void) { atexit(lab_dump); }
