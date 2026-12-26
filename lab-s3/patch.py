# LAB: hand-written variants of the closures of BinaryRow.next in the generated C of v0.ts. usage: patch.py in.c out.c reuse|stack
import re, sys
src, dst, mode = sys.argv[1:]
s = open(src, encoding="utf-8").read()
m = re.search(r"^static [^\n(]* \* ?sc_f__x25__x25_\w*BinaryRow_next\w*\([^\n;]*\) \{[^\n]*\n", s, re.M)
assert m, "next() not found"
end = s.index("\n}\n", m.end()) + 3
f = s[m.end():end]

def one(pat, rep, count=1):
    global f
    f, n = re.subn(pat, rep, f, count=count, flags=re.M)
    assert n == 1, (pat, n)
def grab(pat):
    g = re.search(pat, f, re.M)
    assert g, pat
    return g

clo = grab(r"^( *)ScrClosure \*(\w+) = scr_closure_new\(\(void \*\)&(\w+), 6\);[^\n]*\n((?: *\w+->caps\[\d\] = [^\n]*\n){6})")
ind, T, FN, capl = clo.groups()
caps = re.findall(r"caps\[(\d)\] = (.*?);(?: */\*[^\n]*)?$", capl, re.M)
assert [c[0] for c in caps] == list("012345")
rec = grab(r"^ *(sc_rs_(r\d+)) \*(\w+) = sc_rnew_\2\(\);(?=(?:[^\n]*\n){1,60}[^\n]*->sc_fld_buffer = )")
RT, RID, R = rec.groups()
buf = grab(r"^( *)ScrClosure \*(\w+) = scr_closure_new\(\(void \*\)&(\w+), 1\);[^\n]*\n *\w+->caps\[0\] = (.*?);(?: */\*[^\n]*)?\n")
bind, B, BFN, bcap = buf.groups()
call = grab(r"^ *ScrDyn \*(\w+) = \(\(ScrDyn \* \(\*\)\([^\n]*\)\)(\w+)->fn\)\(\2, " + R + r", (\w+)\);[^\n]*$")
T58 = call.group(2)
okbox = r"sc_l_field_x25_ok_0 = scr_box_new\(SCR_BOX_BOOL\);"
ibox = r"ScrBox \*(\w+) = scr_box_new\(SCR_BOX_F64\); /\* per-iteration i \*/"

def borrowed(e):  # cap_from_obj over a retained pointer -> over the plain one
    return re.sub(r"sc_retain\w*\((\w+)\), &", r"\1, &", e) if "scr_cap_from_obj" in e else re.sub(r"scr_box_retain\((\w+)\)", r"\1", e)

if mode == "stack":
    decl = ("  ScrBox st_ok = {SIZE_MAX, SCR_BOX_BOOL, 0, 0}, st_i = {SIZE_MAX, SCR_BOX_F64, 0, 0};\n"
            "  union { ScrClosure c; char raw[sizeof(ScrClosure) + 6 * sizeof(ScrBox *)]; } st_next, st_buf;\n"
            f"  {RT} st_rec;\n")
    def mk(var, store, fn, n, lines):
        return (f"ScrClosure *{var} = &{store}.c; {var}->rc = SIZE_MAX; {var}->kind = (uint32_t)SCR_DYN_FUNC; {var}->isdyn = 1; {var}->pad[0] = {var}->pad[1] = 0; "
                f"{var}->w = 0; {var}->fn = (void *)&{fn}; {var}->ncaps8 = {n};\n" + lines)
    new_clo = ind + mk(T, "st_next", FN, 6, "".join(f"{ind}{T}->caps[{k}] = {borrowed(e)};\n" for k, e in caps))
    new_buf = bind + mk(B, "st_buf", BFN, 1, f"{bind}{B}->caps[0] = {borrowed(bcap)};\n")
    f = f.replace(clo.group(0), new_clo, 1).replace(buf.group(0), new_buf, 1)
    one(okbox, "sc_l_field_x25_ok_0 = &st_ok;")
    one(r"sc_l_i_1 = scr_box_new\(SCR_BOX_F64\);", "sc_l_i_1 = &st_i;")
    one(ibox, r"ScrBox *\1 = &st_i;")
    one(re.escape(rec.group(0).strip()), f"{RT} *{R} = &st_rec; memset(&st_rec, 0, sizeof st_rec); st_rec.rc = SIZE_MAX;")
    # the one test the bit costs at the call, then the two strings the record borrowed for the call
    one(re.escape(call.group(0).strip()), lambda _: f"if (__builtin_expect((((volatile ScrClosure *){T58})->w & 2u) != 0, 0)) __builtin_trap();\n" + call.group(0))
    one(r"^( *)scr_closure_release\(" + T58 + r"\);\n( *)scr_closure_release\(sc_l_next_0\);",
        rf"\1scr_str_release(st_rec.sc_fld_type); scr_str_release(st_rec.sc_fld_name);\n\1scr_closure_release({T58});\n\2scr_closure_release(sc_l_next_0);")
else:
    decl = (f"  ScrClosure *ru_next = NULL; {RT} *ru_rec = NULL; ScrBox *ru_ok = NULL, *ru_i = NULL;\n")
    def objswap(var, k, e):
        g = re.match(r"scr_cap_from_obj\((sc_retain\w*\(\w+\)), &\w+, &(\w+), ", e)
        return (f"{{ ScrBox *o = {var}->caps[{k}]; {var}->caps[{k}] = {e}; {g.group(2)}((void *)((uintptr_t)o & (uintptr_t)0x0000FFFFFFFFFFF8ull)); }}\n")
    def boxswap(var, k, e, spare):
        take = f"if (o->rc == 1 && {spare} == NULL) {spare} = o; else " if spare else ""
        return f"{{ ScrBox *o = {var}->caps[{k}]; {var}->caps[{k}] = {e}; {take}scr_box_release(o); }}\n"
    body = ""
    for k, e in caps:
        if "scr_cap_from_obj" in e: body += ind + "  " + objswap(T, k, e)
        else:
            body += ind + "  " + boxswap(T, k, e, "ru_ok" if "field_x25_ok" in e else "ru_i" if "sc_l_i_1" in e else None)
    new_clo = (f"{ind}ScrClosure *{T};\n{ind}if (ru_next != NULL && ru_next->rc == 1) {{\n{ind}  {T} = ru_next; ru_next = NULL;\n" + body +
               f"{ind}}} else {{\n{ind}  {T} = scr_closure_new((void *)&{FN}, 6);\n" + "".join(f"{ind}  {T}->caps[{k}] = {e};\n" for k, e in caps) + f"{ind}}}\n")
    f = f.replace(clo.group(0), new_clo, 1)
    new_buf = (f"{bind}ScrClosure *{B} = {R}->sc_fld_buffer;\n{bind}if ({B} != NULL && {B}->rc == 1) {{\n{bind}  " + objswap(B, 0, bcap) +
               f"{bind}}} else {{\n{bind}  if ({B}) scr_closure_release({B});\n{bind}  {B} = scr_closure_new((void *)&{BFN}, 1);\n{bind}  {B}->caps[0] = {bcap};\n{bind}}}\n")
    f = f.replace(buf.group(0), new_buf, 1)
    one(okbox, "if (ru_ok != NULL) { sc_l_field_x25_ok_0 = ru_ok; ru_ok = NULL; } else sc_l_field_x25_ok_0 = scr_box_new(SCR_BOX_BOOL);")
    one(ibox, r"ScrBox *\1; if (ru_i != NULL) { \1 = ru_i; ru_i = NULL; } else \1 = scr_box_new(SCR_BOX_F64);")
    one(re.escape(rec.group(0).strip()),
        f"{RT} *{R}; if (ru_rec != NULL) {{ {R} = ru_rec; ru_rec = NULL; scr_str_release({R}->sc_fld_type); scr_str_release({R}->sc_fld_name); }} else {R} = sc_rnew_{RID}();")
    one(re.escape(call.group(0).strip()), lambda _: f"{R}->rc++; /* the caller keeps it past the callee's release */\n" + call.group(0))
    one(r"^( *)scr_closure_release\(" + T58 + r"\);\n( *)scr_closure_release\(sc_l_next_0\);",
        rf"\1if ({R}->rc == 1) ru_rec = {R}; else sc_rrelease_{RID}({R});\n\1scr_closure_release({T58});\n"
        rf"\2if (sc_l_next_0->rc == 1 && ru_next == NULL) ru_next = sc_l_next_0; else scr_closure_release(sc_l_next_0);")
    last = list(re.finditer(r"^ *sc_rs_r\d+ \*\w+ = sc_rretain_r\d+\(sc_l_result_0\);", f, re.M))[-1]
    f = f[:last.start()] + f"  scr_closure_release(ru_next); if (ru_rec) sc_rrelease_{RID}(ru_rec); scr_box_release(ru_ok); scr_box_release(ru_i);\n" + f[last.start():]
s = s[:m.end()] + decl + f + s[end:]
open(dst, "w", encoding="utf-8", newline="\n").write(s)
print("patched", mode, "closure", T, "record", R, "buffer", B)
