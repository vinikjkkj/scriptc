import sys, re, glob, os, collections
# tc-report.py <sites.tsv> <dir with tc-<arm>.txt.{start,end}> [dir with perf-<arm>.self.txt] [frames per arm ...]
table, d = sys.argv[1], sys.argv[2]
perfd = sys.argv[3] if len(sys.argv) > 3 else ""
rows = {int(p[0]): p for p in (l.rstrip("\n").split("\t") for l in open(table) if l.strip())}
tags = {}
def load(path):
    S, F, T = {}, {}, {}
    for l in open(path):
        p = l.split()
        if p[0] == "S":
            S[int(p[1])] = (int(p[2]), int(p[3]), {(w.split(":")[1], w.split(":")[2]): int(w.split(":")[3]) for w in p[4:]})
            for w in p[4:]:
                q = w.split(":")
                tags[(path, int(p[1]), (q[1], q[2]))] = int(q[0])
        elif p[0] == "F":
            F[int(p[1])] = [int(x) for x in p[2:]]
        else:
            T[p[1]] = p[2:]
    return S, F, T
def delta(arm):
    a, b = load(f"{d}/tc-{arm}.txt.start"), load(f"{d}/tc-{arm}.txt.end")
    S = {}
    for k, (n, more, ways) in b[0].items():
        n0, m0, w0 = a[0].get(k, (0, 0, {}))
        if n > n0:
            S[k] = (n - n0, more - m0, {w: c - w0.get(w, 0) for w, c in ways.items() if c > w0.get(w, 0)})
    F = {k: [x - y for x, y in zip(v, a[1].get(k, [0] * len(v)))] for k, v in b[1].items()}
    T = {"alloc": [int(x) - int(y) for x, y in zip(b[2]["alloc"], a[2]["alloc"])], "dead": [int(x) - int(y) for x, y in zip(b[2]["dead"], a[2]["dead"])],
         "inside": [int(x) - int(y) for x, y in zip(b[2]["inside"], a[2]["inside"])]}
    m1, m0 = b[2]["mismatch"], a[2]["mismatch"]
    T.update(mismatch=int(m1[0]) - int(m0[0]), nomaker=int(m1[2]) - int(m0[2]), keygets=int(m1[4]) - int(m0[4]), mapdrop=int(m1[6]))
    return S, F, T
def ntypes(s, col):
    n, more, ways = s
    if more:
        return 9
    return len({w[col] for w in ways})
def shares(S, col, keys=None):
    c = collections.Counter()
    for k, s in S.items():
        if keys is None or k in keys:
            t = ntypes(s, col)
            c["1" if t == 1 else "2" if t == 2 else "3+"] += s[0]
    tot = sum(c.values()) or 1
    return tot, " ".join(f"{x}={100 * c[x] / tot:.1f}%" for x in ("1", "2", "3+"))
def perf(arm):
    out = {}
    p = f"{perfd}/perf-{arm}.self.txt"
    if not os.path.exists(p):
        return out
    for l in open(p, errors="replace"):
        m = re.match(r"\s*([\d.]+)%\s+(\S+)\s+\[.\]\s+(\S+)", l)
        if m:
            sym = re.sub(r"(\$\w+|\.(llvm|cold|part|constprop|isra)[.\w]*)+$", "", m.group(3))
            out[sym] = out.get(sym, 0) + float(m.group(1))
    return out
arms = sorted(os.path.basename(p)[3:-len(".txt.end")] for p in glob.glob(f"{d}/tc-*.txt.end"))
data = {a: delta(a) for a in arms}
tagof = {(a, k, w): t for a in arms for (path, k, w), t in tags.items() if path == f"{d}/tc-{a}.txt.end"}
for a in arms:
    S, F, T = data[a]
    print(f"\n=== {a}")
    n, s = shares(S, 0); print(f"executions {n}  sites run {len(S)}  one-type by ORDERED keys: {s}")
    print(f"  by key SET: {shares(S, 1)[1]}")
    for op in sorted({rows[k][1] for k in S}):
        ks = {k for k in S if rows[k][1] == op}
        n, s = shares(S, 0, ks); print(f"  {op:9s} n={n:9d} sites={len(ks):5d} {s} | set {shares(S, 1, ks)[1]}")
    nums = collections.Counter()
    for k, x in S.items():
        for w, c in x[2].items():
            t = tagof.get((a, k, w))
            if t in (200, 201, 202):
                nums[t] += c
    tn = sum(nums.values()) or 1
    print(f"  number operands {sum(nums.values())}: small shared {100 * nums[200] / tn:.1f}% other integer {100 * nums[201] / tn:.1f}% non-integer {100 * nums[202] / tn:.1f}%")
    pf = perf(a)
    if pf:
        em = sum(v for s, v in pf.items() if s.startswith("sc_"))
        fs = {rows[k][3] for k in S}
        inst = sum(v for s, v in pf.items() if s in fs)
        print(f"  emitted-symbol self {em:.1f}% of samples, of which in functions with counted sites {inst:.1f}%; runtime and libc and kernel {100 - em:.1f}%")
    for col, label in ((0, "ordered"), (1, "set")):
        fn = collections.defaultdict(list)
        for k, x in S.items():
            fn[rows[k][3]].append((x[0], ntypes(x, col) == 1))
        allone = {f for f, v in fn.items() if all(o for _, o in v)}
        tot = sum(c for v in fn.values() for c, _ in v) or 1
        print(f"  FUNCTION level ({label}): functions {len(fn)}, all-one-type {len(allone)}, executions in them {100 * sum(c for f in allone for c, _ in fn[f]) / tot:.1f}%")
        pf = perf(a)
        if pf:
            comp = sum(v for s, v in pf.items() if s.startswith("sc_"))
            have = sum(v for s, v in pf.items() if s in fn)
            one = sum(v for s, v in pf.items() if s in allone)
            print(f"    perf self (plain build, INFERRED weight): emitted sc_* {comp:.1f}% of samples; functions with counted sites {have:.1f}%; in all-one-type functions {one:.1f}%")
    pf = perf(a)
    if pf:
        print("  top functions by perf self: share | sites one/all executions")
        fns = collections.defaultdict(lambda: [0, 0, 0, 0])
        for k, x in S.items():
            e = fns[rows[k][3]]; o = ntypes(x, 0) == 1
            e[0] += o; e[1] += 1; e[2] += x[0] * o; e[3] += x[0]
        for s, v in sorted(pf.items(), key=lambda kv: -kv[1])[:30]:
            e = fns.get(s)
            print(f"    {v:5.2f}% {s[:90]}" + (f"  sites {e[0]}/{e[1]} exec {100 * e[2] / e[3]:.0f}%" if e else "  (no counted site)"))
    frames = int(os.environ.get("FRAMES_" + a.replace("-", "_"), "0")) or 1
    names = ("int/num-at-alloc", "non-int", "string", "other")
    al, de, ins = T["alloc"], T["dead"], T["inside"]
    print(f"  boxes per message (frames={frames}): made num={al[0] / frames:.1f} str={al[2] / frames:.1f} other={al[3] / frames:.1f}")
    print(f"    freed per message: int(not shared)={de[0] / frames:.1f} non-int={de[1] / frames:.1f} str={de[2] / frames:.1f} other={de[3] / frames:.1f}")
    print("    died while the maker ran (upper bound of no-escape): " + " ".join(f"{names[i]}={100 * ins[i] / de[i]:.0f}%" for i in (0, 1, 2, 3) if de[i]))
    ps = sum(x[0] for k, x in S.items() if rows[k][1] == "param")
    pe = sum(F[int(rows[k][2])][0] for k in S if rows[k][1] == "param" and int(rows[k][2]) in F)
    pc = sum(F[int(rows[k][2])][1] for k in S if rows[k][1] == "param" and int(rows[k][2]) in F)
    print(f"  CHECK param-site executions {ps} = function entries {pe} (function hooks {pc}); read-site executions {sum(x[0] for k, x in S.items() if rows[k][1] == 'read')}, runtime key_get entries {T['keygets']};"
          f" boxes by function {sum(sum(v[2::3]) for v in F.values())} + no maker {T['nomaker']} = allocator {sum(al)}; hook mismatches {T['mismatch']}; map drops {T['mapdrop']}")
print("\n=== stability (train -> test): of the TEST executions on sites one-type in TEST, share whose type is the train's single type")
for tr in arms:
    for te in arms:
        if tr == te:
            continue
        A, B = data[tr][0], data[te][0]
        for col, label in ((0, "ordered"), (1, "set")):
            one = same = unseen = many = 0
            for k, x in B.items():
                if ntypes(x, col) != 1:
                    continue
                one += x[0]
                if k not in A:
                    unseen += x[0]
                elif ntypes(A[k], col) != 1:
                    many += x[0]
                elif {w[col] for w in A[k][2]} == {w[col] for w in x[2]}:
                    same += x[0]
            o = one or 1
            print(f"{tr} -> {te} ({label}): stays {100 * same / o:.1f}% not-in-train {100 * unseen / o:.1f}% train-had-more {100 * many / o:.1f}% changed {100 * (o - same - unseen - many) / o:.1f}%")
