# LAB: dumptp.py <keptdir> <outfile>: the emitted C of Execute.toPacket and the literals it names.
import glob, re, sys
src = {f: open(f, encoding="utf-8", errors="surrogateescape", newline="").read() for f in sorted(glob.glob(sys.argv[1] + "/*.c") + glob.glob(sys.argv[1] + "/*.scrh"))}
lits = {}
for t in src.values():
    for m in re.finditer(r"\b(sc_lit_\d+) =\s*\{\s*SCR_STR_IMMORTAL, \d+, \w+, \"((?:[^\"\\]|\\.)*)\"", t):
        lits[m[1]] = m[2]
DEF = re.compile(r"^(sc_o__x25_(m\d+)_Packet) \* (sc_f__x25__x25_(m\d+)_Execute_toPacket_x25_raw\$b)\((sc_o__x25_m\d+_Execute) \*sc_l_this_0\) \{[^\n]*\n", re.M)
[(f, d)] = [(f, m) for f, t in src.items() for m in DEF.finditer(t)]
body = src[f][d.start(): src[f].index("\n}\n", d.end()) + 3]
used = sorted(set(re.findall(r"sc_lit_\d+", body)))
open(sys.argv[2], "w", encoding="utf-8", errors="surrogateescape").write("/* %s */\n" % f + "".join("// %s = %r\n" % (l, lits.get(l, "?")[:60]) for l in used) + body)
print("dumptp: %d bytes, %d lines" % (len(body), body.count("\n")))
