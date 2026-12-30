# cnt.py <wt> (LAB, agentreq): event counters in the runtime sources of a throwaway checkout, printed at exit, with a planted run of each
import sys, os
R = os.path.join(sys.argv[1], 'packages/runtime/src')
def sub(f, a, b):
    p = os.path.join(R, f); s = open(p, encoding='utf-8').read()
    if s.count(a) != 1: sys.exit('cnt.py: %s: %d times %r' % (f, s.count(a), a))
    open(p, 'w', encoding='utf-8', newline='\n').write(s.replace(a, b))
h = 'scr_runtime.h'
sub(h, '#include <stdint.h>', '#include <stdint.h>\nextern unsigned long long lab_c[16];\nextern int lab_last;')
sub(h, '#define scr_exc_pending() (scr_exc_cur_cell->kind != SCR_EXC_NONE)', '#define scr_exc_pending() (lab_c[0]++, scr_exc_cur_cell->kind != SCR_EXC_NONE)')
sub(h, 'static inline ScrDyn *scr_dyn_retain(ScrDyn *d) {\n  if (d->rc != SIZE_MAX) {\n', 'static inline ScrDyn *scr_dyn_retain(ScrDyn *d) {\n  if (d->rc != SIZE_MAX) {\n    lab_c[1]++;\n')
j = 'scr_json.c'
sub(j, '  if (!d || d->rc == SIZE_MAX) return; /* NULL: an uninitialized `let` local */\n  if (--d->rc != 0) {\n', '  if (!d || d->rc == SIZE_MAX) return; /* NULL: an uninitialized `let` local */\n  lab_c[d->rc > 1 ? 2 : 3]++;\n  if (d->rc > 1 && (d->kind == SCR_DYN_ARR || d->kind == SCR_DYN_OBJ || d->kind == SCR_DYN_FUNC)) lab_c[14]++;\n  if (--d->rc != 0) {\n')
sub(j, '                              uint32_t key_static) {\n#ifdef SCR_DYNCEN_ON', '                              uint32_t key_static) {\n  lab_c[4]++;\n#ifdef SCR_DYNCEN_ON')
sub(j, '    if (SCR_DYN_KEY_EQ(se, key, key_len)) {\n      /* UNLINK BEFORE RELEASE', '    if (SCR_DYN_KEY_EQ(se, key, key_len)) {\n      lab_c[5]++;\n      lab_c[6] += scan_n - n + 1;\n      /* UNLINK BEFORE RELEASE')
c = 'scr_cycle.c'
sub(c, '  size_t phys = scr_pool_bytes(sizeof(ScrCycHdr) + size);\n  ScrCycHdr *h = scr_cyc_ar_pop(phys);\n', '  size_t phys = scr_pool_bytes(sizeof(ScrCycHdr) + size);\n  lab_c[7]++;\n  if (lab_last == (int)(uint8_t)(phys / SCR_POOL_GRAIN)) lab_c[8]++;\n  lab_last = -1;\n  ScrCycHdr *h = scr_cyc_ar_pop(phys);\n')
sub(c, '  ScrCycHdr *h = scr_cyc_hdr(obj);\n  /* THE WEAKMAP DEATH HOOK', '  ScrCycHdr *h = scr_cyc_hdr(obj);\n  lab_c[9]++;\n  lab_last = (int)h->blk;\n  /* THE WEAKMAP DEATH HOOK')
with open(os.path.join(R, j), 'a', encoding='utf-8', newline='\n') as o:
    o.write(r'''
unsigned long long lab_c[16];
int lab_last = -1;
static void lab_print(const char *what, const unsigned long long *from) {
  static const char *const name[15] = {"exc", "retain", "rel_live", "rel_last", "put", "over", "overscan", "cyc_alloc", "cyc_adj", "cyc_free",
                                       "site_hooked", "site_live", "site_last", "site_immortal", "rel_hooked"};
  fprintf(stderr, "LABPROBE %s", what);
  for (int i = 0; i < 15; i++) fprintf(stderr, " %s=%llu", name[i], lab_c[i] - (from ? from[i] : 0));
  fprintf(stderr, "\n");
}
/* at exit: the totals, then a planted run of 1,000 of each event through the real functions, printed as the difference */
__attribute__((destructor)) static void lab_at_exit(void) {
  unsigned long long at[10];
  lab_print("CNT", NULL);
  memcpy(at, lab_c, sizeof at);
  ScrDyn *o = scr_dyn_new_obj();
  for (int i = 0; i < 1001; i++) scr_dyn_obj_put_k(o, (char *)"k", 1, scr_dyn_undefined(), 1);
  for (int i = 0; i < 1000; i++) { scr_dyn_retain(o); scr_dyn_release(o); }
  for (int i = 0; i < 1000; i++) (void)scr_exc_pending();
  for (int i = 0; i < 1000; i++) scr_dyn_release(scr_dyn_new_obj());
  lab_print("PLANT", at);
}
''')
with open(os.path.join(R, h), 'a', encoding='utf-8', newline='\n') as o:
    o.write('''
/* LAB_SITE: one temporary of the shape, about to be released: immortal (absent), its last reference, or left alive (with or without the collector's hook) */
#define LAB_SITE(t) do { ScrDyn *x_ = (t); if (x_) { if (x_->rc == SIZE_MAX) lab_c[13]++; else if (x_->rc == 1) lab_c[12]++; else if (x_->kind == SCR_DYN_ARR || x_->kind == SCR_DYN_OBJ || x_->kind == SCR_DYN_FUNC) lab_c[10]++; else lab_c[11]++; } } while (0)
''')
print('cnt.py: patched')
