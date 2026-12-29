# LAB ONLY (slice buildgap): wraps the whole-IR predicates, the two emitters and the steps of the stretch in the built compiler with
# timers, and counts the nodes every walker of ir/nodes.js visits.
import re, sys
root = sys.argv[1] + "/packages/compiler/dist/"
def patch(path, names_re, count=False):
    p = root + path; s = open(p, encoding="utf-8").read(); n = []
    def sub(m):
        exp, asy, name, args = m.group(1) or "", m.group(2) or "", m.group(3), m.group(4)
        if not re.fullmatch(names_re, name): return m.group(0)
        n.append(name)
        return (f"{exp}{asy}function {name}(...a) {{ const g = globalThis.__lab; if (!g) return {name}__lab(...a); const t = g.enter('{name}', a);"
                f" let r; try {{ r = {name}__lab(...a); }} catch (e) {{ g.leave('{name}', t); throw e; }}"
                f" if (r && typeof r.then === 'function') return r.finally(() => g.leave('{name}', t)); g.leave('{name}', t, r); return r; }}\n"
                f"{asy}function {name}__lab({args}) {{")
    s = re.sub(r"^(export )?(async )?function (\w+)\((.*?)\) \{$", sub, s, flags=re.M)
    walkers = 0
    if count:
        s, walkers = re.subn(r"^(\s*const (?:visit|walk) = \(.*\) => \{)$", r"\1 __labV++;", s, flags=re.M)
        s += "\nvar __labV = 0;\nglobalThis.__labVisits = () => __labV;\n"
    open(p, "w", encoding="utf-8").write(s); print("PATCHED", path, "functions", len(n), "walkers", walkers)
    return n, walkers
a, w = patch("ir/nodes.js", r"module(Uses|Boxes|Embeds|Creates|Instance|IcuUse|Lib)\w*", True)
b, _ = patch("ir/coro-plans.js", r"coroPlans")
c, _ = patch("frontend/early-cache.js", r"writeEmitted|publishEarlyBuildCache")
d, _ = patch("backend/cc.js", r"runtimeFingerprint|ccVersionOnce|assertRuntimeUnitsClosed")
e, _ = patch("backend/icu-data.js", r"icuDataSource")
f, _ = patch("index.js", r"programNativeFeatures|sweepStaleOutputs|writeKeepFile|textNames")
g, _ = patch("backend/emission/emitter.js", r"emitModuleProgram")
h, _ = patch("backend/llvm/emitter.js", r"emitLlvmBlocks")
assert len(a) > 60 and w > 60 and b and len(c) == 2 and d and e and f and g and h, (len(a), w, b, c, d, e, f, g, h)
