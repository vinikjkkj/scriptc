# LAB: labll.py <keptdir> <arm>: patch the kept LLVM IR of a build in place, in Execute.toPacket only, and add lab.c to the keep file.
#   m   toParameter's record reused for equal arguments (4 entries, emptied at every toPacket call)
#   b   m, plus the sum, types and values of a repeated run written by growing memcpy, the turns skipped (the ceiling)
#   v   m, plus one window of 8 turns per call site in the types and values loops, keyed by the operands; no turn is skipped
#   vv  v with the values site only
#   pb, pv  the proof of b and of v: each statement is built patched and then plain, the two packets compared, the plain one sent
# Env of a patched binary: LAB_CNT=<file> counters, LAB_PLANT=2 one deliberately wrong copied byte.
import glob, json, re, sys

ROOT, ARM = sys.argv[1], sys.argv[2]
assert ARM in ("m", "b", "v", "vv", "pb", "pv", "c")
B, V, PROOF = ARM in ("b", "pb"), ARM in ("v", "vv", "pv"), ARM in ("pb", "pv")

keep = glob.glob(ROOT + "/*.keep.json")
assert len(keep) == 1, keep
k = json.load(open(keep[0]))
assert k["backend"] == "llvm" and k["parts"] == [], k
llp = ROOT + "/" + k["program"]
t = open(llp, encoding="utf-8", errors="surrogateescape", newline="").read()

def sym(rx):
    m = sorted(set(re.findall(r"^define [^\n]*@\"?(" + rx + r")\"?\(", t, re.M)))
    assert len(m) == 1, "%s: %s" % (rx, m)
    return m[0]

TP = sym(r"sc_f__x25__x25_m\d+_Execute_toPacket_x25_raw\$b")
if ARM == "c":
    # cpucore: count only, on the loops as the build left them: element pointers equal to the one P turns back
    h = re.search(r"^define [^\n]*@\"?%s\"?\([^\n]*\n" % re.escape(TP), t, re.M)
    a, z = h.end(), t.index("\n}\n", h.end()) + 3
    body = t[a:z]
    for n, var in enumerate(("i_5", "i_6")):
        m = re.search(r"\n(loop\.c\d+):\n  %%t\d+ = load double, ptr %%sc_l_%s\n(?:  [^\n]*\n|exc\.[\w.]+:\n)*?  br i1 %%t\d+, label %%(loop\.b\d+), label" % var, body)
        assert m, "loop %s" % var
        b = m[2]
        assert "%%%s ]" % b not in body, "phi names %s" % b
        code = "%s:\n  call void @lab_count(i32 %d, ptr %%sc_l_allParams_0, ptr %%sc_l_%s, ptr %%sc_l_totalParams_0)\n" % (b, n, var)
        body, k1 = re.subn(r"(?<=\n)%s:[^\n]*\n" % re.escape(b), lambda _: code, body)
        assert k1 == 1, "head of " + var
    t = t[:a] + body + t[z:] + "\ndeclare void @lab_count(i32, ptr, ptr, ptr)\n"
    open(llp, "w", encoding="utf-8", errors="surrogateescape", newline="").write(t)
    c = open(__file__.replace("labll.py", "labcount.c.in"), encoding="utf-8").read()
    open(ROOT + "/lab.c", "w", encoding="utf-8").write(c)
    k["parts"] = ["lab.c"]
    json.dump(k, open(keep[0], "w"))
    print("labll c: counting in %s of %s" % (TP, k["program"]))
    sys.exit(0)
PARAM = sym(r"sc_f__x25_m\d+_toParameter_x25_0\$b")
pm = re.match(r"sc_f__x25__x25_(m\d+)_", TP)[1]
pk = re.search(r"^define [^\n]*@\"?sc_f__x25__x25_(m\d+)_Packet_writeInt8_x25_0\$b\"?\(", t, re.M)[1]
WI0 = "sc_f__x25__x25_%s_Packet_writeInt8_x25_0$b" % pk
WI1 = "sc_f__x25__x25_%s_Packet_writeInt8_x25_1$b" % pk
RELP = sym(r"sc_release__x25_%s_Packet" % pk)
KEYGET = sym(r"sc_dyn_key_get")

def export(name):
    """an internal definition the lab unit calls: give it external linkage"""
    global t
    rx = r"^define (?:internal |private )?(?=[^\n]*@\"?%s\"?\()" % re.escape(name)
    t, n = re.subn(rx, "define ", t, flags=re.M)
    assert n == 1, "export %s: %d" % (name, n)

for n in (PARAM, WI0, WI1, RELP, KEYGET): export(n)

head = re.search(r"^define [^\n]*@\"?%s\"?\([^\n]*\n" % re.escape(TP), t, re.M)
start, end = head.start(), t.index("\n}\n", head.end()) + 3
body = t[head.end():end]
decls = []

def declare(d):
    if d not in decls: decls.append(d)

def sub(rx, rep, count, what):
    global body
    body, n = re.subn(rx, rep, body)
    assert n == count, "%s: %d sites, expected %d" % (what, n, count)

sub(r"call ptr @\"?%s\"?\(" % re.escape(PARAM), "call ptr @lab_param(", 2, "toParameter")
declare("declare ptr @lab_param(ptr, ptr, ptr, ptr, ptr)")

def loop(var):
    """(label of the loop condition, label of the loop body) of the loop counted by sc_l_<var>"""
    m = re.search(r"\n(loop\.c\d+):\n  %%t\d+ = load double, ptr %%sc_l_%s\n(?:  [^\n]*\n|exc\.[\w.]+:\n)*?  br i1 %%t\d+, label %%(loop\.b\d+), label" % var, body)
    assert m, "loop %s" % var
    return m[1], m[2]

def at_head(var, fn, args, n):
    """call fn at the top of the body of var's loop; true = it moved the counter, go back to the condition"""
    global body
    c, b = loop(var)
    assert "%%%s ]" % b not in body, "phi names %s" % b
    code = "%s:\n  %%lab%d = call zeroext i1 @%s(%s)\n  br i1 %%lab%d, label %%%s, label %%%s.lab\n%s.lab:\n" % (b, n, fn, args, n, c, b, b)
    sub(r"(?<=\n)%s:[^\n]*\n" % re.escape(b), lambda m: code, 1, "head of " + var)
    declare("declare zeroext i1 @%s(%s)" % (fn, ", ".join("ptr" for _ in args.split(","))))

if B:
    at_head("i_3", "lab_b_sum", "ptr %sc_l_allParams_0, ptr %sc_l_i_3, ptr %sc_l_totalParams_0, ptr %sc_l_length_0", 0)
    at_head("i_5", "lab_b_types", "ptr %sc_l_packet_0, ptr %sc_l_allParams_0, ptr %sc_l_i_5, ptr %sc_l_totalParams_0, ptr %sc_l_useQueryAttributes_0, ptr %sc_l_numParams_0", 1)
    at_head("i_6", "lab_b_values", "ptr %sc_l_packet_0, ptr %sc_l_allParams_0, ptr %sc_l_i_6, ptr %sc_l_totalParams_0", 2)

if V:
    c5, _ = loop("i_5")
    c6, _ = loop("i_6")
    lo, hi = body.index("\n%s:\n" % c5), body.index("\n%s:\n" % c6)
    if ARM != "vv":
        seg = body[lo:hi]
        seg, n1 = re.subn(r"call void @\"?%s\"?\(ptr (%%t\d+), ptr (%%t\d+)\)" % re.escape(WI1), r"call void @lab_v_type(ptr \1, ptr \2)", seg)
        site = [0]
        def num(m):
            site[0] += 1
            return "call void @lab_v_num%d(ptr %s, double %s)" % (site[0], m[1], m[2])
        seg, n0 = re.subn(r"call void @\"?%s\"?\(ptr (%%t\d+), double ([^)]+)\)" % re.escape(WI0), num, seg)
        assert n1 == 1 and n0 == 2, "types sites: %d %d" % (n1, n0)
        body = body[:lo] + seg + body[hi:]
        declare("declare void @lab_v_type(ptr, ptr)")
        declare("declare void @lab_v_num1(ptr, double)")
        declare("declare void @lab_v_num2(ptr, double)")
    sub(r"call ptr @scr_dyn_invoke\((ptr %t\d+, ptr @[\w.]+, ptr %s\d+, i64 3, ptr @[\w.]+)\)", r"call ptr @lab_v_value(\1, ptr %sc_l_packet_0)", 1, "writer.call")
    declare("declare ptr @lab_v_value(ptr, ptr, ptr, i64, ptr, ptr)")

new_head = head[0]
if PROOF:
    new_head = re.sub(r"^define (?:internal |private )?", "define ", new_head).replace(TP, "lab_inner_tp")
    declare("declare ptr @%s(ptr)" % TP)
else:
    new_head = re.sub(r"^define (?:internal |private )?", "define ", new_head)
    new_head = new_head.replace(TP, "lab_inner_tp")
    declare("declare ptr @%s(ptr)" % TP)
t = t[:start] + new_head + body + t[end:]
t += "\n" + "\n".join(decls) + "\n"
open(llp, "w", encoding="utf-8", errors="surrogateescape", newline="").write(t)

c = open(__file__.replace("labll.py", "lab.c.in"), encoding="utf-8").read()
for a, b in (("@TP@", TP), ("@PARAM@", PARAM), ("@WI0@", WI0), ("@WI1@", WI1), ("@RELP@", RELP), ("@PROOF@", "1" if PROOF else "0")):
    c = c.replace(a, b)
open(ROOT + "/lab.c", "w", encoding="utf-8").write(c)
k["parts"] = ["lab.c"]
json.dump(k, open(keep[0], "w"))
print("labll %s: patched %s (%d bytes of toPacket)" % (ARM, k["program"], len(body)))
