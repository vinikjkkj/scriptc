"""prof.py <cpuprofile dir> <log with --trace-gc lines>: top self and total time of the largest profile, and the time in GC pauses"""
import collections, glob, json, os, re, sys

pauses = collections.Counter()
for line in open(sys.argv[2], errors="replace"):
    m = re.search(r"ms: (Scavenge|Mark-Compact|Mark-sweep)[^,]*?([\d.]+) / [\d.]+ +ms", line)
    if m:
        pauses[m[1]] += float(m[2])
print("GC pause seconds", {k: round(v / 1000) for k, v in pauses.items()})
p = json.load(open(max(glob.glob(sys.argv[1] + "/*.cpuprofile"), key=os.path.getsize)))
nodes = {n["id"]: n for n in p["nodes"]}
parent = {c: n["id"] for n in p["nodes"] for c in n.get("children", [])}
self_us = collections.Counter()
for sample, dt in zip(p["samples"], p["timeDeltas"]):
    self_us[sample] += dt
name = lambda i: "%s %s:%d" % (nodes[i]["callFrame"]["functionName"] or "(anon)", nodes[i]["callFrame"]["url"].split("/dist/")[-1], nodes[i]["callFrame"]["lineNumber"] + 1)
own, total = collections.Counter(), collections.Counter()
for i, t in self_us.items():
    own[name(i)] += t
    seen = set()
    while i is not None:
        k = name(i)
        if k not in seen:
            total[k] += t
            seen.add(k)
        i = parent.get(i)
all_us = sum(own.values())
print("profile seconds", round(all_us / 1e6))
for title, c in (("SELF", own), ("TOTAL", total)):
    for k, t in c.most_common(30):
        print(title, f"{100 * t / all_us:5.1f}% {t / 1e6:7.1f}s {k}")
