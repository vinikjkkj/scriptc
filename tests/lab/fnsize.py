# LAB: from a unit dump of the emitted C, print the two named walkers and the largest function definitions.
import glob, gzip, re, sys, os
files = sorted(glob.glob(sys.argv[1] + "/emit.c.*.gz"), key=lambda f: int(os.path.basename(f).split(".")[2]))
want = set(sys.argv[2:])
text = "".join(gzip.open(f, "rt", errors="replace").read() for f in files)
lines = text.split("\n")
fns = []
i = 0
start = None
for n, l in enumerate(lines):
    if start is None and l and not l[0].isspace() and l.endswith(("{", "*/")) and "(" in l and " {" in l:
        start = n
    if start is not None and l == "}":
        fns.append((start, n)); start = None
def name(l):
    m = re.search(r"([A-Za-z_]\w*)\(", l); return m.group(1) if m else l[:60]
byname = {name(lines[a]): (a, b) for a, b in fns}
size = lambda ab: sum(len(x) for x in lines[ab[0]:ab[1] + 1])
print("FNSIZE functions", len(fns), "lines", len(lines))
for nm, ab in sorted(byname.items(), key=lambda kv: -size(kv[1]))[:15]:
    print(f"FNSIZE {size(ab):9d} bytes {ab[1]-ab[0]+1:7d} lines {nm} :: {lines[ab[0]][:300]}")
for w in want:
    if w not in byname: print("FNBODY missing", w); continue
    a, b = byname[w]
    body = lines[a:b + 1]
    calls = {}
    for x in body[1:]:
        for c in re.findall(r"\b(sc_[a-z]+_\w+|scr_\w+)\(", x): calls[c] = calls.get(c, 0) + 1
    print(f"FNBODY {w} lines {len(body)} distinct callees {len(calls)} calls {sum(calls.values())}")
    print("FNBODY head:", lines[a][:2000])
    for x in body[1:80]: print("FNBODY|", x[:220])
    print("FNBODY top callees", sorted(calls.items(), key=lambda kv: -kv[1])[:25])
    callers = [name(lines[s]) for s, e in fns if any(w + "(" in y for y in lines[s + 1:e])]
    print("FNBODY callers", len(callers), callers[:10])
