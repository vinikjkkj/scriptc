# tiers.py <out-dir> <result-dir> <rep> <ordered-bin> <rec-bin> <pgo-order> <recorder-order> (LAB): where each list puts a function, and which functions
# hold the resident code pages of each arm (pages-<arm>-<rep>.json: per sample, the file offsets of the mapped executable pages).
import bisect, collections, json, subprocess, sys
res, rep, obin, rbin, pgo, rec = sys.argv[1:]

def read(path):
    out, tier = {}, None
    for line in open(path):
        line = line.strip()
        if line.startswith("# tier:"):
            tier = int(line.split()[-1]) if line.split()[-1].isdigit() else line[7:]
        elif line and not line.startswith("#"):
            out[line] = tier
    return out

A, B = read(pgo), read(rec)
top = max(t for t in A.values() if isinstance(t, int))
def cls(d, n):
    return "absent" if n not in d else "steady" if d[n] == top else "startup"

def binary(exe):
    syms = []
    for row in subprocess.run(["nm", "-S", "-n", "--defined-only", exe], capture_output=True, text=True, check=True).stdout.splitlines():
        f = row.split()
        if len(f) == 4 and f[2] in "tTwW" and int(f[1], 16):
            syms.append((int(f[0], 16), int(f[1], 16), f[3]))
    for row in subprocess.run(["readelf", "-lW", exe], capture_output=True, text=True, check=True).stdout.splitlines():
        f = row.split()
        if f and f[0] == "LOAD" and "E" in f[6:-1]:
            return syms, [s[0] for s in syms], int(f[2], 16) - int(f[1], 16)
    raise SystemExit("no executable LOAD in " + exe)

def resident(exe_info, pages):
    syms, starts, shift = exe_info
    out = collections.Counter()
    for off in pages:
        lo = off + shift
        hi = lo + 4096
        i = max(bisect.bisect_right(starts, lo) - 1, 0)
        used = 0
        while i < len(syms) and syms[i][0] < hi:
            n = min(hi, syms[i][0] + syms[i][1]) - max(lo, syms[i][0])
            if n > 0:
                out[syms[i][2]] += n
                used += n
            i += 1
        if used < 4096:
            out["(no symbol)"] += 4096 - used
    return out

names = set(A) | set(B)
obi, rbi = binary(obin), binary(rbin)
size = {s[2]: s[1] for s in rbi[0]}
if rep in ("6", "1"):
    c, k = collections.Counter(), collections.Counter()
    for n in names:
        c[(cls(A, n), cls(B, n))] += 1
        k[(cls(A, n), cls(B, n))] += size.get(n, 0)
    print("TIERS steady=epoch %s; (pgo, rec): functions kB" % top)
    for key in sorted(c):
        print("TIERS  %-8s %-8s %5d %7.1f" % (key[0], key[1], c[key], k[key] / 1024))

seen = {}
for arm, info in (("ordered", obi), ("rec", rbi)):
    samples = json.load(open("%s/pages-%s-%s.json" % (res, arm, rep)))
    mid = sorted(samples, key=len)[len(samples) // 2]
    got = resident(info, mid)
    seen[arm] = got
    by = collections.Counter()
    for n, b in got.items():
        by[cls(A, n)[:3] + "/" + cls(B, n)[:3]] += b
    print("PAGES rep=%s %s: samples=%d present_kB=%d windows64=%d pgo/rec-tier-kB: %s" % (rep, arm, len(samples), len(mid) * 4, len({p >> 16 for p in mid}), " ".join("%s=%d" % (x, v // 1024) for x, v in sorted(by.items()))))

only = {n: b for n, b in seen["rec"].items() if n not in seen["ordered"]}
lost = sum(b for n, b in seen["ordered"].items() if n not in seen["rec"])
by = collections.Counter()
for n, b in only.items():
    by[cls(A, n)[:3] + "/" + cls(B, n)[:3]] += b
print("PAGEDIFF rep=%s resident in rec and not in ordered kB=%d (%s); the reverse kB=%d" % (rep, sum(only.values()) // 1024, " ".join("%s=%d" % (x, v // 1024) for x, v in sorted(by.items())), lost // 1024))
for n, b in sorted(only.items(), key=lambda x: -x[1])[:10]:
    print("PAGEFN rep=%s %6d %s/%s %s" % (rep, b, cls(A, n), cls(B, n), n))
