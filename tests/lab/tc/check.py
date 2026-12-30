import sys
table, dump, backend = sys.argv[1:4]
rows = [l.rstrip("\n").split("\t") for l in open(table) if l.strip()]
S, F, T = {}, {}, {}
for l in open(dump):
    p = l.split()
    if p[0] == "S":
        S[int(p[1])] = (int(p[2]), int(p[3]), [tuple(w.split(":")) for w in p[4:]])
    elif p[0] == "F":
        F[int(p[1])] = [int(x) for x in p[2:]]
    else:
        T[p[1]] = p[2:]
def site(fn, op, extra):
    for r in rows:
        if r[3] == "sc_f_" + fn and r[1] == op and (extra is None or r[6] == extra):
            n, more, ways = S.get(int(r[0]), (0, 0, []))
            return (n, len(ways), len({w[2] for w in ways}), [int(w[3]) for w in ways], int(r[2]))
    print("no site", fn, op, extra)
    return (0, 0, 0, [], -1)
bad = 0
def want(what, got, exp):
    global bad
    ok = got == exp
    bad += not ok
    print(("ok  " if ok else "BAD ") + what, "got", got, "want", exp)
for name, fn, op, extra, exp in [("one-kind read", "oneKind", "read", "alpha", (1000, 1, 1)), ("two-kind read", "twoKind", "read", "beta", (1000, 2, 2)),
                                 ("two-order read (ordered 2, set 1)", "twoOrder", "read", "gamma", (1000, 2, 1)), ("arith joint", "sum", "arith", "dyn.add", (1001, 2, 2)),
                                 ("param", "sum", "param", "a", (1001, 2, 2))]:
    want(name, site(fn, op, extra)[:3], exp)
if backend == "llvm":
    for fn, exp_inside in [("inside", True), ("escapes", False)]:
        i = [r for r in rows if r[3] == "sc_f_" + fn]
        x = F.get(int(i[0][2]), [0] * 14) if i else [0] * 14
        entries, cyg = x[0], x[1]
        alloc = x[2] + x[5] + x[8] + x[11]
        died = sum(x[3::3]); ins = sum(x[4::3])
        print(fn, "entries", entries, "cyg", cyg, "alloc", alloc, "died", died, "inside", ins)
        want(fn + " entries = function hooks", cyg, entries)
        want(fn + " boxes made", alloc >= 1000, True)
        want(fn + " share dying inside", ins >= 900 if exp_inside else ins <= 50, True)
per_fn = sum(sum(v[2::3]) for v in F.values())
nomaker = int(T["mismatch"][2])
total = sum(int(a) for a in T["alloc"])
want("boxes: per-function + no-maker = allocator total", per_fn + nomaker, total)
print("totals", T)
sys.exit(1 if bad else 0)
