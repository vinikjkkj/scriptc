# holder-rt.py <runtime/src> (LAB): instruments the runtime, under -DSCR_LAB_HOLD, to name who holds a watched closure, what is buffered as a cycle
# candidate by kind, and which edges close the cycle of a collected command. Every record goes to <exe>.lab.<pid>; symbols are resolved afterwards.
import sys
d = sys.argv[1]
def edit(f, a, b, n=1):
    p = f'{d}/{f}'; s = open(p, encoding='utf-8', errors='surrogateescape').read()
    if s.count(a) != n: sys.exit(f'holder-rt: {f}: expected {n}x {a!r}, found {s.count(a)}')
    open(p, 'w', encoding='utf-8', errors='surrogateescape', newline='\n').write(s.replace(a, b))
DECL = '''#ifdef SCR_LAB_HOLD
extern unsigned lab_watching; void lab_note(void *clo, int what); void lab_watch(void *clo, int which, size_t dynrc); void lab_cmd(void *trace);
#define LAB_NOTE(c, w) do { if (lab_watching) lab_note((c), (w)); } while (0)
#else
#define LAB_NOTE(c, w) ((void)0)
#endif
static inline ScrClosure *scr_closure_retain(ScrClosure *c) {
  if (c->rc != SIZE_MAX) {
    LAB_NOTE(c, 1);'''
edit('scr_runtime.h', '''static inline ScrClosure *scr_closure_retain(ScrClosure *c) {
  if (c->rc != SIZE_MAX) {''', DECL)
edit('scr_closure.c', "if (!c || c->rc == SIZE_MAX) return; /* NULL: an uninitialized `let` local */\n", "if (!c || c->rc == SIZE_MAX) return; /* NULL: an uninitialized `let` local */\n  LAB_NOTE(c, -1);\n")
edit('scr_closure.c', 'static void scr_closure_gcfree(void *o) {\n', 'static void scr_closure_gcfree(void *o) {\n  LAB_NOTE(o, 0);\n')
# candidates, deaths of candidates, passes and their origin
edit('scr_cycle.c', '    scr_roots[scr_nroots++] = obj;\n  }\n  /* Threshold trigger.', '    scr_roots[scr_nroots++] = obj;\n    LAB_K(0, h);\n  }\n  /* Threshold trigger.')
edit('scr_cycle.c', '  if (!SCR_CYC_BUFFERED(h)) return;\n  /* O(1) removal', '  if (!SCR_CYC_BUFFERED(h)) return;\n  LAB_K(1, h);\n  /* O(1) removal')
edit('scr_cycle.c', '    if (h->color == SCR_CYC_PURPLE) {\n      scr_mark_gray(obj);', '    if (h->color == SCR_CYC_PURPLE) {\n      LAB_K(2, h);\n      scr_mark_gray(obj);')
edit('scr_cycle.c', '  scr_cyc_repace();\n  /* Teardowns run', '  scr_cyc_repace();\n  LAB_PASS();\n  /* Teardowns run')
edit('scr_cycle.c', '  if (scr_nroots >= (paced > base ? paced : base)) scr_collect_cycles();', '  if (scr_nroots >= (paced > base ? paced : base)) { LAB_FROM(1); scr_collect_cycles(); }')
edit('scr_cycle.c', '  if (scr_cyc_idle_hook != NULL) scr_cyc_idle_hook();\n', '  if (scr_cyc_idle_hook != NULL) scr_cyc_idle_hook();\n  LAB_TURN();\n')
edit('scr_cycle.c', '    if (scr_nroots < want) return;\n  }\n  scr_collect_cycles();', '    if (scr_nroots < want) return;\n  }\n  LAB_FROM(2);\n  scr_collect_cycles();')
edit('scr_cycle.c', '  size_t between = scr_cyc_backoff, roots = scr_nroots, live = scr_cyc_live;\n', '  size_t between = scr_cyc_backoff, roots = scr_nroots, live = scr_cyc_live;\n  LAB_FROM(3);\n')
TOP = '''#ifdef SCR_LAB_HOLD
static unsigned long long lab_k[4][4096], lab_from_n[4], lab_turns;
static int lab_from;
static void lab_turn(void);
static void lab_pass(void);
#define LAB_K(i, h) (lab_k[i][scr_cyc_kind(h)]++)
#define LAB_FROM(x) (lab_from = (x))
#define LAB_TURN() lab_turn()
#define LAB_PASS() lab_pass()
#else
#define LAB_K(i, h) ((void)0)
#define LAB_FROM(x) ((void)0)
#define LAB_TURN() ((void)0)
#define LAB_PASS() ((void)0)
#endif
'''
edit('scr_cycle.c', '#include "scr_cyc_pass.h"\n', '#include "scr_cyc_pass.h"\n' + TOP)
END = r'''
#ifdef SCR_LAB_HOLD
#include <execinfo.h>
#include <time.h>
#include <unistd.h>
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
static FILE *lab_f;
static unsigned long long lab_now(void) { struct timespec t; clock_gettime(CLOCK_REALTIME, &t); return (unsigned long long)t.tv_sec * 1000000u + t.tv_nsec / 1000; }
static void lab_dump(void);
static FILE *lab_out(void) {
  if (!lab_f) {
    char exe[512] = {0}, path[600]; Dl_info di;
    if (readlink("/proc/self/exe", exe, sizeof exe - 1) < 0) abort();
    snprintf(path, sizeof path, "%s.lab.%ld", exe, (long)getpid());
    lab_f = fopen(path, "w"); if (!lab_f) abort();
    dladdr((void *)&scr_collect_cycles, &di);
    fprintf(lab_f, "BASE %llx %llu\n", (unsigned long long)(uintptr_t)di.dli_fbase, lab_now());
    atexit(lab_dump);
  }
  return lab_f;
}
static void lab_dump(void) {
  FILE *f = lab_out();
  fprintf(f, "SNAP %llu %llu %llu %llu %llu", lab_now(), lab_turns, lab_from_n[1], lab_from_n[2], lab_from_n[3]);
  for (unsigned k = 1; k < 4096; k++)
    if (lab_k[0][k] | lab_k[1][k] | lab_k[2][k] | lab_k[3][k])
      fprintf(f, " %llx:%llu,%llu,%llu,%llu", (unsigned long long)(uintptr_t)scr_cyc_trace_abs[k], lab_k[0][k], lab_k[1][k], lab_k[2][k], lab_k[3][k]);
  fputc('\n', f); fflush(f);
}
static void lab_turn(void) {
  static unsigned long long last;
  lab_turns++;
  unsigned long long t = lab_now();
  if (t - last >= 500000) { last = t; lab_dump(); }
}
/* watched closures: open addressing, a released slot stays as a tombstone */
#define LAB_N (1u << 20)
static struct { void *c; unsigned seq, which; } lab_w[LAB_N];
unsigned lab_watching;
static unsigned lab_seq, lab_used;
static unsigned lab_slot(void *c) {
  unsigned i = (unsigned)(((uintptr_t)c >> 3) * 2654435761u) & (LAB_N - 1);
  while (lab_w[i].c != NULL && lab_w[i].c != c) i = (i + 1) & (LAB_N - 1);
  return i;
}
static void lab_bt(FILE *f) {
  void *a[14]; int n = backtrace(a, 14);
  for (int i = 1; i < n; i++) fprintf(f, " %llx", (unsigned long long)(uintptr_t)a[i]);
}
void lab_watch(void *clo, int which, size_t dynrc) {
  if (lab_used > LAB_N / 2) return;
  unsigned i = lab_slot(clo);
  if (lab_w[i].c == NULL) { lab_used++; lab_watching++; }
  lab_w[i].c = clo; lab_w[i].seq = ++lab_seq; lab_w[i].which = (unsigned)which;
  FILE *f = lab_out();
  fprintf(f, "H %u watch %d %zu %zu %llu %llu", lab_seq, which, ((ScrClosure *)clo)->rc, dynrc, lab_now(), lab_turns); lab_bt(f); fputc('\n', f);
}
void lab_note(void *clo, int what) {
  unsigned i = lab_slot(clo);
  if (lab_w[i].c == NULL || lab_w[i].seq == 0) return;
  size_t rc = ((ScrClosure *)clo)->rc;
  FILE *f = lab_out();
  fprintf(f, "H %u %s %u %zu 0 %llu %llu", lab_w[i].seq, what > 0 ? "retain" : what < 0 ? "release" : "collected", lab_w[i].which, rc, lab_now(), lab_turns); lab_bt(f); fputc('\n', f);
  if (what == 0 || (what < 0 && rc == 1)) { lab_w[i].seq = 0; lab_watching--; }
}
/* the cycle of a collected command: the nodes that the command reaches and that reach it, among this pass's white set */
static void *lab_ct[4]; static int lab_nct;
void lab_cmd(void *trace) { if (lab_nct < 4) lab_ct[lab_nct++] = trace; }
#define LAB_G 400
static void *lab_g[LAB_G]; static int lab_ng;
static struct { int u, v, ord; } lab_e[4 * LAB_G]; static int lab_ne, lab_u, lab_ord;
static void **lab_ws; static size_t lab_wcap;
static int lab_white(void *o) { size_t i = (((uintptr_t)o >> 3) * 2654435761u) & (lab_wcap - 1); while (lab_ws[i]) { if (lab_ws[i] == o) return 1; i = (i + 1) & (lab_wcap - 1); } return 0; }
static void lab_edge(void *child, void *ctx) {
  (void)ctx; int ord = lab_ord++;
  if (child == NULL || !lab_white(child)) return;
  int v = 0; while (v < lab_ng && lab_g[v] != child) v++;
  if (v == lab_ng) { if (lab_ng == LAB_G) return; lab_g[lab_ng++] = child; }
  if (lab_ne < 4 * LAB_G) { lab_e[lab_ne].u = lab_u; lab_e[lab_ne].v = v; lab_e[lab_ne].ord = ord; lab_ne++; }
}
static void lab_cycle(void *cmd, unsigned id) {
  lab_g[0] = cmd; lab_ng = 1; lab_ne = 0;
  for (lab_u = 0; lab_u < lab_ng; lab_u++) { lab_ord = 0; scr_cyc_trace_call(scr_cyc_hdr(lab_g[lab_u]), lab_g[lab_u], lab_edge, NULL); }
  static char back[LAB_G]; memset(back, 0, sizeof back); back[0] = 1;
  for (int more = 1; more;) { more = 0; for (int i = 0; i < lab_ne; i++) if (back[lab_e[i].v] && !back[lab_e[i].u]) { back[lab_e[i].u] = 1; more = 1; } }
  FILE *f = lab_out(); int n = 0;
  for (int i = 0; i < lab_ne; i++) {
    if (!back[lab_e[i].u] || !back[lab_e[i].v]) continue;
    void *u = lab_g[lab_e[i].u], *v = lab_g[lab_e[i].v];
    unsigned ku = scr_cyc_kind(scr_cyc_hdr(u)), kv = scr_cyc_kind(scr_cyc_hdr(v));
    fprintf(f, "E %u %d %llx %llx %d %d %llx %llx\n", id, lab_e[i].u, (unsigned long long)(uintptr_t)scr_cyc_trace_abs[ku], ku == SCR_CYC_KIND_CLOSURE ? (unsigned long long)(uintptr_t)((ScrClosure *)u)->fn : 0ull, lab_e[i].ord,
            lab_e[i].v, (unsigned long long)(uintptr_t)scr_cyc_trace_abs[kv], kv == SCR_CYC_KIND_CLOSURE ? (unsigned long long)(uintptr_t)((ScrClosure *)v)->fn : 0ull);
    n++;
  }
  fprintf(f, "ECMD %u reach=%d incycle_edges=%d\n", id, lab_ng, n);
}
static void lab_pass(void) {
  static unsigned done, passes;
  lab_from_n[lab_from ? lab_from : 1]++; lab_from = 0;
  for (size_t i = 0; i < scr_nwhite; i++) lab_k[3][scr_cyc_kind(scr_cyc_hdr(scr_white[i]))]++;
  lab_dump();
  if (++passes % 5 != 0 || done >= 300 || scr_nwhite == 0) return;
  size_t cap = 1024; while (cap < 2 * scr_nwhite) cap *= 2;
  if (cap > lab_wcap) { free(lab_ws); lab_ws = malloc(cap * sizeof *lab_ws); if (!lab_ws) abort(); lab_wcap = cap; }
  memset(lab_ws, 0, lab_wcap * sizeof *lab_ws);
  for (size_t i = 0; i < scr_nwhite; i++) { size_t j = (((uintptr_t)scr_white[i] >> 3) * 2654435761u) & (lab_wcap - 1); while (lab_ws[j]) j = (j + 1) & (lab_wcap - 1); lab_ws[j] = scr_white[i]; }
  int here = 0;
  for (size_t i = 0; i < scr_nwhite && here < 5; i++) {
    void *t = (void *)scr_cyc_trace_abs[scr_cyc_kind(scr_cyc_hdr(scr_white[i]))];
    for (int c = 0; c < lab_nct; c++) if (t == lab_ct[c]) { lab_cycle(scr_white[i], ++done); here++; break; }
  }
}
#endif
'''
p = f'{d}/scr_cycle.c'; s = open(p, encoding='utf-8', errors='surrogateescape').read()
open(p, 'w', encoding='utf-8', errors='surrogateescape', newline='\n').write(s + END)
print('holder-rt: runtime instrumented')
