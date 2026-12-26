# cutdiff.py <binary> <out-dir>: live bytes at every tenth of the cuts, ours beside Node's, and who holds the growth between the second and the last sample.
import bisect, json, os, re, subprocess, sys

binp, out = sys.argv[1], sys.argv[2]
syms = []
for l in subprocess.run(["nm", "-n", "--defined-only", binp], capture_output=True, text=True).stdout.split("\n"):
    f = l.split()
    if len(f) == 3 and f[1] in "tTwW":
        syms.append((int(f[0], 16), f[2]))
addrs = [a for a, _ in syms]
exe = os.path.basename(binp)
RUNTIME = ("scr_", "scrs_", "lib:", "hs_", "mbedtls", "sqlite3", "psa_", "?", "__")


def load(path):
    head, rows, maps, kern = {}, [], [], {}
    for l in open(path):
        if l.startswith("SAMPLE "):
            head = dict((k, int(v)) for k, v in (p.split("=") for p in l.split()[1:]))
        elif l.startswith("S "):
            f = l.split()
            rows.append((int(f[1]), int(f[2]), int(f[3]), [int(x, 16) for x in f[4:]]))
        elif l.startswith("M "):
            f = l[2:].split()
            lo, hi = (int(x, 16) for x in f[0].split("-"))
            maps.append((lo, hi, f[5] if len(f) > 5 else ""))
        elif l.startswith("K "):
            m = re.match(r"K (VmRSS|VmSwap|Rss|Private_Dirty|Swap):\s+(\d+)", l)
            if m:
                kern[m.group(1)] = int(m.group(2))
    own = [m for m in maps if os.path.basename(m[2]) == exe]
    base = 0
    if own and syms and syms[0][0] < min(m[0] for m in own):
        base = min(m[0] for m in own)

    def name(a):
        for lo, hi, p in maps:
            if lo <= a < hi:
                if os.path.basename(p) != exe:
                    return "lib:" + os.path.basename(p)
                break
        else:
            return "?"
        i = bisect.bisect_right(addrs, a - 1 - base) - 1
        return syms[i][1].split(".llvm.")[0] if i >= 0 else "?"

    agg = {}
    for b, c, r, fr in rows:
        ns = [name(a) for a in fr]
        if ns and ns[0] == "lib:heapsite.so":
            continue
        k = next((i for i, n in enumerate(ns) if not n.startswith(RUNTIME)), None)
        rt = [n for n in (ns if k is None else ns[:k]) if not n.startswith(("lib:", "?"))]
        prog = [n for n in ns if not n.startswith(RUNTIME)][:3]
        key = ((rt[0] if rt else "direct") + (" via " + rt[-1] if len(rt) > 1 else ""), " < ".join(prog) or "(runtime: " + " < ".join(rt[-4:]) + ")")
        v = agg.setdefault(key, [0, 0, 0])
        v[0] += b
        v[1] += c
        v[2] += r
    return head, kern, agg


for mode in ("peer", "reconnect"):
    print(f"\n===== CUTS {mode}")
    mem = f"{out}/node-{mode}.mem"
    node = [json.loads(l) for l in open(mem)] if os.path.exists(mem) else []
    ours = []
    n = 1
    while os.path.exists(f"{out}/bin-{mode}.hs.{n}"):
        ours.append(load(f"{out}/bin-{mode}.hs.{n}"))
        n += 1
    print("cut | node heapUsed+external | node heapUsed | node rss | our live | our live resident | our VmRSS | VmSwap | uordblks | fordblks | hblkhd  (kB)")
    for i in range(max(len(node), len(ours))):
        a = node[i] if i < len(node) else {}
        h, k, _ = ours[i] if i < len(ours) else ({}, {}, {})
        kb = lambda v: str(v // 1024)
        print(" | ".join([str((i + 1) * 20), kb(a.get("heapUsed", 0) + a.get("external", 0)), kb(a.get("heapUsed", 0)), kb(a.get("rss", 0)),
                          kb(h.get("live", 0)), kb(h.get("live_resident", 0)), str(k.get("VmRSS", 0)), str(k.get("VmSwap", 0)),
                          kb(h.get("uordblks", 0)), kb(h.get("fordblks", 0)), kb(h.get("hblkhd", 0))]))
    for label, series in (("node heapUsed+external", [a["heapUsed"] + a["external"] for a in node]), ("our live", [h["live"] for h, _, _ in ours])):
        if len(series) >= 3:
            print(f"SLOPE {mode} {label}: {(series[-1] - series[1]) / (20 * (len(series) - 2)) / 1024:.2f} kB per cut, cut 40 to {20 * len(series)}")
    if len(ours) >= 3:
        first, last = ours[1][2], ours[-1][2]
        d = []
        for key in set(first) | set(last):
            a, b = first.get(key, [0, 0, 0]), last.get(key, [0, 0, 0])
            d.append((b[0] - a[0], b[1] - a[1], b[2] - a[2], b[0], key))
        d.sort(reverse=True)
        print(f"growth between cut 40 and cut {20 * len(ours)}: {sum(x[0] for x in d)} B in all; rows of 8 KiB and more, either way")
        for x in d:
            if abs(x[0]) >= 8192:
                print(f"DIFF|{mode}|{x[0]}|{x[1]}|resident {x[2]}|now {x[3]}|{x[4][0]}|{x[4][1]}")
