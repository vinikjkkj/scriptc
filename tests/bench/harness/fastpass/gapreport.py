import json, sys, collections
p = json.load(open(sys.argv[1])); tag = sys.argv[2]
nodes = {n["id"]: n for n in p["nodes"]}
parent = {c: n["id"] for n in p["nodes"] for c in n.get("children", [])}
own = collections.Counter()
for s, d in zip(p["samples"], p["timeDeltas"]):
    own[s] += max(d, 0)
def name(i):
    f = nodes[i]["callFrame"]
    u = f["url"].split("/packages/")[-1] if "/packages/" in f["url"] else f["url"].split("/")[-1]
    return f"{f['functionName'] or '(anon)'} {u}:{f['lineNumber']+1}" if u else f["functionName"]
def stack(i):
    r = []
    while i is not None:
        r.append(i); i = parent.get(i)
    return r[::-1]
selfby, owner, incl = collections.Counter(), collections.Counter(), collections.Counter()
for i, us in own.items():
    st = stack(i); names = [name(x) for x in st]
    selfby[names[-1]] += us
    for n in set(names): incl[n] += us
    fn = [nodes[x]["callFrame"]["functionName"] for x in st]
    o = None
    for k, f in enumerate(fn):
        if f in ("labPlantedBusyLoop", "writeEmitted", "textNames", "programNativeFeatures", "publishEarlyBuildCache", "compileC", "sweepStaleOutputs", "writeKeepFile", "warnIfLayoutOrderStale"):
            o = f; break
    if fn[-1] in ("(garbage collector)", "(idle)", "(program)"): o = fn[-1]
    owner[o or "other: " + names[-1]] += us
tot = sum(own.values()) / 1e6
print(f"GAPPROF {tag} total_s={tot:.2f} samples={len(p['samples'])}")
for k, v in owner.most_common(16): print(f"GAPOWN {tag} {v/1e6:8.2f} {k}")
for k, v in selfby.most_common(30): print(f"GAPSELF {tag} {v/1e6:8.2f} {k}")
for k, v in incl.most_common(200):
    if ("moduleUses" in k or "moduleBoxes" in k or "moduleEmbeds" in k or "coroPlans" in k) and v > 200000: print(f"GAPPRED {tag} {v/1e6:8.2f} {k}")
