# bl-pieces.py <runtime src> <pieces> (LAB, backlogcore): hand patches of the runtime, one switch each. a = shared marker row, d = no listener
# snapshot allocation for one listener, e = pacing sampler every 1024 shared boxes, stat = pass and removed-pair counters, written at exit to $BL_STAT.
import pathlib, sys
src, pieces = pathlib.Path(sys.argv[1]), sys.argv[2].split(',')
def edit(name, old, new, count=1):
    p = src / name
    s = p.read_bytes().decode('utf-8', 'surrogateescape')
    crlf = '\r\n' in s
    s = s.replace('\r\n', '\n')
    n = s.count(old)
    assert n == count, (name, old[:60], n, count)
    s = s.replace(old, new)
    p.write_bytes((s.replace('\n', '\r\n') if crlf else s).encode('utf-8', 'surrogateescape'))

if 'a' in pieces:
    edit('scr_dyn_invoke.c', '''bool scr_cls_props_note(ScrDyn *tbl, const ScrStr *key) {''', '''static ScrDyn *scr_lab_marker;
static ScrDyn *scr_lab_marker_row(void) {
  ScrDyn *row = scr_dyn_new_arr();
  scr_dyn_arr_push(row, scr_dyn_new_bool(true));
  scr_dyn_arr_push(row, scr_dyn_retain(scr_dyn_undefined()));
  scr_dyn_arr_push(row, scr_dyn_new_bool(true));
  scr_dyn_arr_push(row, scr_dyn_new_bool(true));
  scr_dyn_arr_push(row, scr_dyn_new_bool(false));
  scr_dyn_arr_push(row, scr_dyn_new_bool(true));
  return row;
}
bool scr_cls_props_note(ScrDyn *tbl, const ScrStr *key) {''')
    edit('scr_dyn_invoke.c', '''  ScrDyn *row = scr_dyn_new_arr();
  scr_dyn_arr_push(row, scr_dyn_new_bool(true));
  scr_dyn_arr_push(row, scr_dyn_retain(scr_dyn_undefined()));
  scr_dyn_arr_push(row, scr_dyn_new_bool(true));
  scr_dyn_arr_push(row, scr_dyn_new_bool(true));
  scr_dyn_arr_push(row, scr_dyn_new_bool(false));
  scr_dyn_arr_push(row, scr_dyn_new_bool(true));
  scr_dyn_obj_set(tbl, key->data, key->len, row); /* ownership moves in */''', '''  if (scr_lab_marker == NULL) {
    scr_lab_marker = scr_lab_marker_row();
    scr_lab_marker->rc = SIZE_MAX;
  }
  scr_dyn_obj_set(tbl, key->data, key->len, scr_lab_marker);''')
    # the one writer into a row: give the table its own row first
    edit('scr_dyn_invoke.c', '''  ScrDyn *ent = pe != NULL ? pe->value : NULL;
  if (ent != NULL && ent->kind == SCR_DYN_ARR && ent->v.arr.len >= 5) {''', '''  ScrDyn *ent = pe != NULL ? pe->value : NULL;
  if (ent != NULL && ent == scr_lab_marker) ((ScrDynEntry *)pe)->value = ent = scr_lab_marker_row();
  if (ent != NULL && ent->kind == SCR_DYN_ARR && ent->v.arr.len >= 5) {''')

if 'd' in pieces:
    edit('scr_events_emitter.c', '''  ScrEeEntry **snap = malloc(n * sizeof *snap);
  if (!snap) scr_ee_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = b->ls[i];
    snap[i]->refs++;
  }
  /* A listener may drop''', '''  ScrEeEntry *one[1];
  ScrEeEntry **snap = n == 1 ? one : malloc(n * sizeof *snap);
  if (!snap) scr_ee_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = b->ls[i];
    snap[i]->refs++;
  }
  /* A listener may drop''')
    edit('scr_events_emitter.c', '''    ScrEeEntry **snap = malloc(n * sizeof *snap);
    if (!snap) scr_ee_oom();''', '''    ScrEeEntry *one[1];
    ScrEeEntry **snap = n == 1 ? one : malloc(n * sizeof *snap);
    if (!snap) scr_ee_oom();''')
    s = (src / 'scr_events_emitter.c').read_bytes().decode('utf-8', 'surrogateescape').replace('\r\n', '\n')
    # the two emit passes are the functions that now declare `one`
    parts = s.split('ScrEeEntry *one[1];')
    assert len(parts) == 3
    for k in (1, 2):
        assert 'free(snap);' in parts[k]
        parts[k] = parts[k].replace('free(snap);', 'if (snap != one) free(snap);', 1)
    (src / 'scr_events_emitter.c').write_bytes('ScrEeEntry *one[1];'.join(parts).encode('utf-8', 'surrogateescape'))

if 'e' in pieces:
    edit('scr_json.c', 'static uint8_t scr_ph_tick = 0;', 'static uint16_t scr_ph_tick = 0;')
    edit('scr_json.c', 'if (scr_ph_hook != NULL && ++scr_ph_tick == 0) scr_ph_hook();', 'if (scr_ph_hook != NULL && (++scr_ph_tick & 1023) == 0) scr_ph_hook();')

if 'stat' in pieces:
    edit('scr_cycle.c', '#include "scr_runtime.h"', '#include "scr_runtime.h"\n#include <signal.h>')
    edit('scr_cycle.c', '''static __attribute__((noinline, minsize)) void scr_cyc_repace(void) {''', '''unsigned long long sc_lab_pairs, sc_lab_boxes;
static unsigned long long scr_lab_passes, scr_lab_freed;
static void scr_lab_report(void) {
  const char *p = getenv("BL_STAT");
  FILE *f = p ? fopen(p, "w") : NULL;
  if (f == NULL) return;
  fprintf(f, "passes %llu freed %llu pairs %llu boxes %llu\\n", scr_lab_passes, scr_lab_freed, sc_lab_pairs, sc_lab_boxes);
  fclose(f);
}
static void scr_lab_sig(int sig) { (void)sig; scr_lab_report(); }
static __attribute__((constructor)) void scr_lab_arm(void) { atexit(scr_lab_report); signal(SIGUSR2, scr_lab_sig); }
static __attribute__((noinline, minsize)) void scr_cyc_repace(void) {
  scr_lab_passes++;
  scr_lab_freed += scr_nwhite;''')
if 'b' in pieces or 'c' in pieces:
    emission = src.parent.parent / 'compiler/src/backend/emission'
    (emission / 'lab-patch.ts').write_bytes((pathlib.Path(__file__).parent / 'lab/lab-patch.ts').read_bytes())
    p = emission / 'emitter.ts'
    s = p.read_text(encoding='utf-8')
    assert s.count('  E.layoutOrder = layout;\n  return E.emitProgram();') == 1
    s = s.replace('  E.layoutOrder = layout;\n  return E.emitProgram();', '  E.layoutOrder = layout;\n  return labPatch(E.emitProgram());')
    first = s.index('\nimport ')
    s = s[:first] + '\nimport { labPatch } from "./lab-patch.js";' + s[first:]
    p.write_text(s, encoding='utf-8')
print('PIECES', ','.join(pieces), 'applied')
