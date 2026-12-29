# LAB ONLY: are small programs slower? env WT (candidate), WT_BASE, OUT. Emission only, PAIRS triples of base/cand/base2 in all six orders,
# then one whole build per arm for the emitted text.
import hashlib, itertools, json, os, random, shutil, statistics as st, subprocess, sys, time

H = os.path.dirname(os.path.abspath(__file__))
WT, BASE, OUT = os.environ["WT"], os.environ["WT_BASE"], os.environ["OUT"]
PAIRS = int(os.environ.get("PAIRS", "20"))
BACKENDS = os.environ.get("SMALL_BACKENDS", "c llvm").split()
ONLY = os.environ.get("SMALL_PROGRAMS", "").split()
work = os.path.join(OUT, "small")
os.makedirs(work, exist_ok=True)
corpus = os.path.join(BASE, "tests", "corpus")
with open(os.path.join(work, "hello.ts"), "w") as f:
    f.write('console.log("hello world");\n')
shutil.copy(os.path.join(corpus, "1780-http-res-surface.ts"), work)
shutil.copy(os.path.join(corpus, "27421-method-call-on-a-union-of-classes.ts"), work)
shutil.copytree(os.path.join(corpus, "8600-typescript-emitted-commonjs-reexports"), os.path.join(work, "cjs"), dirs_exist_ok=True)
PROGRAMS = [("hello", work, "hello.ts"), ("http", work, "1780-http-res-surface.ts"),
            ("commonjs", os.path.join(work, "cjs"), "main.js"), ("classes-unions", work, "27421-method-call-on-a-union-of-classes.ts")]
env = dict(os.environ, SCRIPTC_NO_CACHE="1")

def run(tree, cwd, entry, be, extra, preload):
    argv = ["node"] + (["--import", os.path.join(H, "emitonly.mjs")] if preload else []) + [
        os.path.join(tree, "packages/cli/dist/main.js"), "build", entry, "--backend", be] + extra
    log = os.path.join(work, "run.log")
    with open(log, "wb") as fh:
        t = time.perf_counter()
        p = subprocess.Popen(argv, cwd=cwd, env=env, stdout=fh, stderr=subprocess.STDOUT)
        _, status, ru = os.wait4(p.pid, 0)
        wall = time.perf_counter() - t
    p.returncode = os.waitstatus_to_exitcode(status)
    text = open(log, errors="replace").read()
    if p.returncode != 0 or (preload and "EMITTED" not in text):
        print(text[-3000:])
        sys.exit(f"FAILED rc={p.returncode} {argv}")
    return wall, ru.ru_utime + ru.ru_stime, ru.ru_maxrss

def ci(xs):
    rnd = random.Random(1)
    m = sorted(st.median(rnd.choices(xs, k=len(xs))) for _ in range(4000))
    return m[99], m[3899]

orders = list(itertools.permutations(["base", "cand", "base2"]))
trees = {"base": BASE, "cand": WT, "base2": BASE}
if ONLY:
    PROGRAMS = [p for p in PROGRAMS if p[0] in ONLY]

def profile(tree, cwd, entry, be, runs=20):
    """Where the start-up of one small build goes: sampled time under installNodeChildReads and inside node-child-reads.js, mean of `runs`."""
    totals = {"all": 0.0, "install": 0.0, "childReadsSelf": 0.0}
    for i in range(runs):
        d = os.path.join(work, "prof")
        shutil.rmtree(d, ignore_errors=True)
        argv = ["node", "--cpu-prof", "--cpu-prof-interval=50", "--cpu-prof-dir=" + d, "--import", os.path.join(H, "emitonly.mjs"),
                os.path.join(tree, "packages/cli/dist/main.js"), "build", entry, "--backend", be, "-o", os.path.join(work, "x.bin")]
        subprocess.run(argv, cwd=cwd, env=env, check=True, capture_output=True)
        for f in os.listdir(d):
            prof = json.load(open(os.path.join(d, f)))
            nodes = {n["id"]: n for n in prof["nodes"]}
            parent = {c: n["id"] for n in prof["nodes"] for c in n.get("children", [])}
            for s, dt in zip(prof["samples"], prof["timeDeltas"]):
                frame = nodes[s]["callFrame"]
                totals["all"] += max(dt, 0)
                if frame["url"].endswith("node-child-reads.js"):
                    totals["childReadsSelf"] += max(dt, 0)
                j = s
                while j:
                    if nodes[j]["callFrame"]["functionName"] == "installNodeChildReads":
                        totals["install"] += max(dt, 0)
                        break
                    j = parent.get(j)
    print("SMALLPROF " + be + " " + " ".join(f"{k}_ms={v / runs / 1000:.2f}" for k, v in totals.items()))

for be in BACKENDS:
    for name, cwd, entry in PROGRAMS:
        if os.environ.get("PROF"):
            profile(WT, cwd, entry, be)
        for arm in ["base", "cand"]:
            run(trees[arm], cwd, entry, be, ["-o", os.path.join(work, "warm.bin")], True)
        rows = []
        for i in range(PAIRS):
            row = {arm: run(trees[arm], cwd, entry, be, ["-o", os.path.join(work, "x.bin")], True) for arm in orders[i % 6]}
            rows.append(row)
            print(f"SMALLRAW {name} {be} {i} " + " ".join(f"{a}={row[a][0]:.3f}s/{row[a][2]}kb" for a in ["base", "cand", "base2"]))
        for k, what in enumerate(["wall", "cpu", "peakrss"]):
            cand = [r["cand"][k] / r["base"][k] for r in rows]
            aa = [r["base2"][k] / r["base"][k] for r in rows]
            lo, hi = ci(aa)
            clo, chi = ci(cand)
            m = st.median(cand)
            print(f"SMALL {name} {be} {what} base_median={st.median(r['base'][k] for r in rows):.3f} cand/base median={m:.4f} ci95=[{clo:.4f},{chi:.4f}] "
                  f"A/A median={st.median(aa):.4f} ci95=[{lo:.4f},{hi:.4f}] {'PASS' if m <= max(1.01, hi) else 'FAIL'}")
        hashes = {}
        for arm in ["base", "cand"]:
            out = os.path.join(work, "full")
            shutil.rmtree(out, ignore_errors=True)
            os.makedirs(out)
            wall = run(trees[arm], cwd, entry, be, ["--keep-c", "-o", os.path.join(out, "x.bin")], False)[0]
            h = hashlib.sha256()
            files = sorted(f for f in os.listdir(out) if f != "x.bin")
            for f in files:
                h.update(f.encode() + b"\0" + open(os.path.join(out, f), "rb").read())
            hashes[arm] = h.hexdigest()[:16]
            print(f"SMALLFULL {name} {be} {arm} wall={wall:.2f}s files={len(files)} text_hash={hashes[arm]}")
        print(f"SMALLTEXT {name} {be} identical={hashes['base'] == hashes['cand']}")
        sys.stdout.flush()
