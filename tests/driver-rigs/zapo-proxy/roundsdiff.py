# roundsdiff.py <binary> <out-dir> (generated from cutdiff.py): live bytes after every round of each case, and who holds the growth from round 3 to the last.
import bisect, json, os, re, subprocess, sys

binp, out = sys.argv[1], sys.argv[2]
first_round = int(sys.argv[3]) if len(sys.argv) > 3 else 3
show_round = int(sys.argv[4]) if len(sys.argv) > 4 else 0
syms = []
for l in subprocess.run(["nm", "-n", "--defined-only", binp], capture_output=True, text=True).stdout.split("\n"):
    f = l.split()
    if len(f) == 3 and f[1] in "tTwW":
        syms.append((int(f[0], 16), f[2]))
addrs = [a for a, _ in syms]
exe = os.path.basename(binp)
RUNTIME = ("scr_", "scrs_", "lib:", "hs_", "mbedtls", "sqlite3", "psa_", "?", "__")


def load(path):
    head, rows, maps, kern, notes = {}, [], [], {}, []
    for l in open(path):
        if l.startswith("SAMPLE "):
            head = dict((k, int(v)) for k, v in (p.split("=") for p in l.split()[1:]))
        elif l.startswith(("TOP ", "MAPS ")):
            notes.append(l.strip())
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
    head["notes"] = notes
    return head, kern, agg


for path in sorted(__import__("glob").glob(f"{out}/*.hs.1")):
    stem = path[: -len(".1")]
    rounds, n = [], 1
    while os.path.exists(f"{stem}.{n}"):
        rounds.append(load(f"{stem}.{n}"))
        n += 1
    case = os.path.basename(stem)[: -len(".hs")]
    print(f"\n===== {case}: kind-sessions-mediaKB")
    print("round | live | resident | VmRSS | uordblks | fordblks | hblkhd  (kB)")
    for i, (h, k, _) in enumerate(rounds):
        kb = lambda v: str(v // 1024)
        print(" | ".join([str(i + 1), kb(h.get("live", 0)), kb(h.get("live_resident", 0)), str(k.get("VmRSS", 0)), kb(h.get("uordblks", 0)), kb(h.get("fordblks", 0)), kb(h.get("hblkhd", 0))]))
    for i, (h, _, _) in enumerate(rounds):
        for n in h.get("notes", []):
            print(f"NOTE|{case}|round {i + 1}|{n}")
    if 0 < show_round <= len(rounds):
        top = sorted(((v[2], v[0], v[1], key) for key, v in rounds[show_round - 1][2].items()), reverse=True)[:15]
        print(f"owners at round {show_round} (resident B | live B | count)")
        for x in top:
            print(f"LIVE|{case}|{x[0]}|{x[1]}|{x[2]}|{x[3][0]}|{x[3][1]}")
    if len(rounds) >= first_round + 2:
        first, last = rounds[first_round - 1][2], rounds[-1][2]
        d = []
        for key in set(first) | set(last):
            a, b = first.get(key, [0, 0, 0]), last.get(key, [0, 0, 0])
            d.append((b[0] - a[0], b[1] - a[1], b[2] - a[2], b[0], key))
        d.sort(reverse=True)
        print(f"growth round {first_round} to {len(rounds)}: {sum(x[0] for x in d)} B, resident {sum(x[2] for x in d)} B; rows of 16 KiB and more")
        for x in d[:60]:
            if abs(x[0]) >= 4096 or abs(x[1]) >= 30 or abs(x[2]) >= 65536:
                print(f"DIFF|{case}|{x[0]}|count {x[1]}|resident {x[2]}|now {x[3]}|{x[4][0]}|{x[4][1]}")
