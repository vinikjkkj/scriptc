# ordersets.py <plain-bin> <pgo-order> <recorder-order> (LAB): what one order file has and the other lacks, by tier, kind and size.
import collections, subprocess, sys
exe, pgo, rec = sys.argv[1:]

def read(path):
    out, tier = {}, "-"
    for line in open(path):
        line = line.strip()
        if line.startswith("# tier:"):
            tier = line[7:].strip()
        elif line and not line.startswith("#"):
            out[line] = tier
    return out

size = collections.Counter()
for row in subprocess.run(["nm", "-S", "--defined-only", exe], capture_output=True, text=True, check=True).stdout.splitlines():
    f = row.split()
    if len(f) == 4 and f[2] in "tTwW":
        size[f[3]] += int(f[1], 16)

def kind(n):
    if n.startswith(("scr_coro", "sc_coro")) or ".resume" in n or "_coro" in n:
        return "coroutine"
    if n.startswith(("scr_", "sc_rt")):
        return "runtime"
    if n.startswith(("sc_", "scm_", "scf_", "sct_")):
        return "program"
    return "other"

a, b = read(pgo), read(rec)
print(f"SETS pgo={len(a)} rec={len(b)} both={len(a.keys() & b.keys())} pgo-only={len(a.keys() - b.keys())} rec-only={len(b.keys() - a.keys())}")
for label, names, src in (("pgo-only", a.keys() - b.keys(), a), ("rec-only", b.keys() - a.keys(), b), ("both", a.keys() & b.keys(), a)):
    have = [n for n in names if n in size]
    print(f"SETS {label}: in-binary={len(have)} not-a-symbol-of-the-plain-binary={len(names) - len(have)} bytes={sum(size[n] for n in have)}")
    for what, key in (("tier", lambda n: src[n]), ("kind", kind)):
        c, s = collections.Counter(), collections.Counter()
        for n in have:
            c[key(n)] += 1
            s[key(n)] += size[n]
        for k, v in c.most_common():
            print(f"SETS {label} {what} [{k}]: {v} functions {s[k]} bytes")
    for n in sorted(have, key=lambda n: -size[n])[:15] if label != "both" else []:
        print(f"SETS {label} large: {size[n]} {n}")
