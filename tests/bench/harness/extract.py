#!/usr/bin/env python3
# LAB: extract.py <dir>: print Execute.toPacket of the kept units (IR or C), and every definition/declaration line of toParameter and integerHint.
import glob, re, sys
for f in sorted(glob.glob(sys.argv[1] + "/*.ll") + glob.glob(sys.argv[1] + "/*.c") + glob.glob(sys.argv[1] + "/*.scrh")):
    t = open(f, encoding="utf-8", errors="surrogateescape").read()
    for m in re.finditer(r"^(?:define [^\n]*@|[\w ]+\*? \*?)sc_f__x25__x25_m\d+_Execute_toPacket_x25_raw\$b\"?\([^\n]*\{\n", t, re.M):
        end = t.index("\n}\n", m.end()) + 3
        print("EXTRACT-BEGIN %s lines=%d" % (f.rsplit("/", 1)[-1], t[m.start():end].count("\n")))
        print(t[m.start():end])
        print("EXTRACT-END")
    for l in t.split("\n"):
        if re.match(r"(define|declare)\b.*_toParameter_x25|.*\* sc_f__x25_m\d+_toParameter_x25\S*\(", l):
            print("SIG", f.rsplit("/", 1)[-1], l[:400])
