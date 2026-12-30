import subprocess, sys, glob, re, collections
def run(*a): return subprocess.run(a, capture_output=True, text=True).stdout
for be in sys.argv[1:]:
    b = glob.glob(be + "/base/*.bin")[0]; c = glob.glob(be + "/cand/*.bin")[0]
    print("=====", be)
    def sections(p):
        return {l.split()[0]: int(l.split()[1]) for l in run("size", "-A", p).splitlines() if l.startswith(".")}
    sb, sc = sections(b), sections(c)
    for k in sorted(set(sb) | set(sc), key=lambda k: -abs(sc.get(k, 0) - sb.get(k, 0)))[:8]:
        print("section", k, sb.get(k, 0), "->", sc.get(k, 0), sc.get(k, 0) - sb.get(k, 0))
    def syms(p):
        d = collections.Counter()
        for l in run("nm", "-S", "--defined-only", p).splitlines():
            f = l.split()
            if len(f) == 4: d[re.sub(r"\.llvm\.\d+$", "", f[3])] += int(f[1], 16)
        return d
    yb, yc = syms(b), syms(c)
    print("symbols", len(yb), len(yc))
    group = collections.Counter(); n = collections.Counter()
    for k in set(yb) | set(yc):
        delta = yc[k] - yb[k]
        if delta:
            g = re.match(r"(sc_[a-z]+_|scr_|[A-Za-z]{0,4})", k).group(1)
            group[g] += delta; n[g] += 1
    for g, v in sorted(group.items(), key=lambda x: -abs(x[1]))[:10]:
        print("group", g, v, "in", n[g], "symbols")
    for k in sorted(set(yb) | set(yc), key=lambda k: -abs(yc[k] - yb[k]))[:8]:
        print("sym", k, yb[k], "->", yc[k])
