# LAB: small programs, compile wall and cpu, paired base/cand/base2, order rotated. C and LLVM. Also the planted miss.
import os, resource, subprocess, sys, time, statistics, random
cli, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
progs = {
    "hello": 'console.log("hello");\n',
    "dead": 'function t(): number[] { const o: number[] = []; for (let i = 0; i < 3; i++) o.push(i); return o; }\nconst GONE = t();\nfunction used(): number { return 2; }\nconsole.log(used());\n',
}
for n, t in progs.items():
    open(f"{out}/{n}.ts", "w").write(t)
def build(n, be, env, tag):
    e = dict(os.environ, SCRIPTC_NO_CACHE="1", **env)
    r0 = resource.getrusage(resource.RUSAGE_CHILDREN); t0 = time.time()
    p = subprocess.run(["node", cli, "build", f"{out}/{n}.ts", "--backend", be, "-o", f"{out}/{n}-{be}-{tag}.bin"], env=e, capture_output=True, text=True)
    t1 = time.time(); r1 = resource.getrusage(resource.RUSAGE_CHILDREN)
    return p, t1 - t0, r1.ru_utime + r1.ru_stime - r0.ru_utime - r0.ru_stime
arms = [("base", {"SCRIPTC_LAB_ORPHAN": "0"}), ("cand", {}), ("base2", {"SCRIPTC_LAB_ORPHAN": "0"})]
for be in ("c", "llvm"):
    p, _, _ = build("dead", be, {"SCRIPTC_LAB_DEADPLANT": ".used"}, "plant")
    print(f"PLANT {be} rc={p.returncode}", (p.stdout + p.stderr).strip().replace("\n", " | ")[:600])
    for n in progs:
        res = {a: [] for a, _ in arms}
        for i in range(40):
            order = arms[i % 3:] + arms[:i % 3]
            for a, env in order:
                p, w, c = build(n, be, env, a)
                assert p.returncode == 0, p.stdout + p.stderr
                res[a].append((w, c))
        for k, what in ((0, "wall"), (1, "cpu")):
            for num in ("cand", "base2"):
                r = [x[k] / y[k] for x, y in zip(res[num], res["base"])]
                boots = sorted(statistics.median(random.choices(r, k=len(r))) for _ in range(4000))
                print(f"SMALL {be} {n} {what} {num}/base median {statistics.median(r):.4f} ci {boots[100]:.4f}-{boots[3899]:.4f} base_med_s {statistics.median(x[k] for x in res['base']):.3f}")
        print(f"SMALL {be} {n} binary identical cand/base: {open(f'{out}/{n}-{be}-cand.bin','rb').read() == open(f'{out}/{n}-{be}-base.bin','rb').read()}")
