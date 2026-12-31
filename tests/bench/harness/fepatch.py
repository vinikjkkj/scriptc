# LAB (ram10), HAND CEILING of the direct forEach at ONE site (Connection.execute's values check). Never lands.
#   fepatch.py runtime <wt>   : the runtime helper (the run-time gate, the view sync and the walk), before pnpm build, both arms
#   fepatch.py ll <build-dir> : the patched call site in the kept .ll (cand arm only)
import sys,re,glob
def sub1(s,a,b):
    assert s.count(a)==1,(a[:60],s.count(a)); return s.replace(a,b)
if sys.argv[1]=='runtime':
    p=sys.argv[2]+'/packages/runtime/src/scr_dyn_invoke.c'; s=open(p).read()
    s=sub1(s,'ScrDyn *scr_dyn_invoke(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, const char *what) {\n','''static size_t lab_fe_calls, lab_fe_el, lab_fe_refused;
__attribute__((destructor)) static void lab_fe_report(void) { if (getenv("LAB_FE_STATS")) fprintf(stderr, "LABFE calls=%zu el=%zu refused=%zu\\n", lab_fe_calls, lab_fe_el, lab_fe_refused); }
bool scr_lab_fe(ScrDyn *recv, void *env, void (*fn)(void *, ScrDyn *)) {
  if (recv->kind != SCR_DYN_ARR) { lab_fe_refused++; return false; }
  if (recv->static_copy) scr_dyn_view_sync_deep(recv);
  lab_fe_calls++;
  size_t n = recv->v.arr.len; /* taken once, as the spec does */
  for (size_t i = 0; i < n && i < recv->v.arr.len; i++) {
    ScrDyn *it = recv->v.arr.items[i];
    if (scr_dyn_is_hole(it)) continue;
    lab_fe_el++;
    fn(env, scr_dyn_retain(scr_dyn_elem_val(it))); /* the callback owns its argument */
    if (scr_exc_pending()) break;
  }
  return true;
}

ScrDyn *scr_dyn_invoke(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc, const char *what) {
''')
    open(p,'w').write(s); print('FEPATCH runtime ok')
else:
    fs=glob.glob(sys.argv[2]+'/*.ll'); assert len(fs)==1,fs
    s=open(fs[0]).read()
    a=s.index('\ndefine internal void @sc_f__x25__x25_m450_BaseConnection_execute_x25_0_x25_ns$b(') if '\ndefine internal void @sc_f__x25__x25_m450_BaseConnection_execute_x25_0_x25_ns$b(' in s else None
    if a is None:
        m=re.search(r'\ndefine [^\n]*@"?sc_f__x25__x25_m\d+_BaseConnection_execute_x25_0_x25_ns\$b"?\(',s); assert m; a=m.start()
    b=s.index('\n}',a); f=s[a:b]
    m=re.search(r'(  (%\w+) = call ptr @scr_closure_new\(ptr @(sc_f__x25_fn_\w+_0), i64 1\)\n(?:  [^\n]*\n){5})(  %\w+ = call ptr @sc_dfb_\w+\(ptr \2,[^\n]*\n(?:  [^\n]*\n){2}  %\w+ = call ptr @scr_dyn_invoke\(ptr (%\w+),[^\n]*\n)',f); assert m,'site'
    assert len(re.findall(re.escape(m[3]),m[0]))==1
    clo,fn,recv=m[2],m[3],m[5]
    k=re.search(r'exc\.k\d+:\n  call void @scr_dyn_release\(ptr (%\w+)\)\n  call void @scr_dyn_release\(ptr '+recv+r'\)\n  call void @scr_closure_release\(ptr '+clo+r'\)\n(?:  [^\n]*\n){2}  br label %([\w.]+)(?=\n)',f[m.end():]); assert k,'exit'
    other,join=k[1],k[2]
    u=re.findall(r'\n([\w.]+):\n  call void @scr_dyn_release\(ptr %\w+\)\n  br label %([\w.]+)(?=\n)',f[m.end():m.end()+k.start()]); assert len(u)>=2,u
    err=u[1][1]
    new=m[1]+f'''  %lab0 = call zeroext i1 @scr_lab_fe(ptr {recv}, ptr {clo}, ptr @{fn})
  br i1 %lab0, label %lab.fast, label %lab.slow
lab.fast:
  %lab1 = call zeroext i1 @scr_exc_pending()
  br i1 %lab1, label %lab.err, label %lab.ok
lab.err:
  br label %{err}
lab.ok:
  call void @scr_dyn_release(ptr {other})
  call void @scr_dyn_release(ptr {recv})
  call void @scr_closure_release(ptr {clo})
  br label %{join}
lab.slow:
'''+m[4]
    f=f[:m.start()]+new+f[m.end():]
    s=s[:a]+f+s[b:]
    s=sub1(s,'\ndeclare ','\ndeclare zeroext i1 @scr_lab_fe(ptr, ptr, ptr)\ndeclare ') if s.count('\ndeclare ')==1 else s.replace('\ndeclare ','\ndeclare zeroext i1 @scr_lab_fe(ptr, ptr, ptr)\ndeclare ',1)
    open(fs[0],'w').write(s); print('FEPATCH ll ok',fn,recv,clo,'err->',err,'ok->',join)
