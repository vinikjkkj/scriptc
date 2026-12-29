# LAB: sum.py <dir>: paired CPU of stand-in over base, per lane, from the LEAF lines (lane rep arm value).
import collections, glob, random, statistics as st, sys
v = collections.defaultdict(list)
for f in glob.glob(sys.argv[1] + "/**/leaf.txt", recursive=True):
    for l in open(f):
        _, lane, rep, arm, x = l.split()
        v[(lane, int(rep), arm)].append(float(x))
random.seed(1)
for lane in ("send", "recv", "bench"):
    reps = sorted({r for (l, r, _) in v if l == lane})
    ratio, aa, base, stand = [], [], [], []
    for r in reps:
        if not all((lane, r, a) in v for a in ("base", "stand", "base2")):
            print(f"SUM {lane} rep {r} incomplete")
            continue
        b1, s, b2 = (st.median(v[(lane, r, a)]) for a in ("base", "stand", "base2"))
        ratio.append(s / ((b1 + b2) / 2)); aa.append(b2 / b1); base.append((b1 + b2) / 2); stand.append(s)
    if not ratio:
        continue
    for name, xs in (("stand/base", ratio), ("A/A base2/base1", aa)):
        boot = sorted(st.median(random.choices(xs, k=len(xs))) for _ in range(20000))
        print(f"SUM {lane} {name}: n={len(xs)} gain={100 * (1 - st.median(xs)):.2f}% 95%=[{100 * (1 - boot[-500]):.2f}, {100 * (1 - boot[500]):.2f}] min={100 * (1 - max(xs)):.2f} max={100 * (1 - min(xs)):.2f}")
    print(f"SUM {lane} cpu_ms median base={st.median(base):.3f} stand={st.median(stand):.3f}")
    print(f"SUM {lane} per-rep gain% " + " ".join(f"{100 * (1 - x):.1f}" for x in ratio))
