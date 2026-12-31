# LAB: symb.py <binary> <report>: print the report with each site=<offset from scr_arr_new> named.
import re, subprocess, sys
b, rep = sys.argv[1:3]
base = next(int(l.split()[0], 16) for l in subprocess.check_output(["nm", b], text=True).splitlines() if l.split()[-1] == "scr_arr_new")
cache = {}
def name(off):
    if off not in cache:
        out = subprocess.check_output(["addr2line", "-f", "-s", "-e", b, hex(base + int(off) - 1)], text=True).split("\n")
        cache[off] = f"{out[0]}@{out[1]}"
    return cache[off]
for l in open(rep):
    print(re.sub(r"site=(-?\d+)", lambda m: "site=" + name(m[1]), l.rstrip("\n")))
