# LAB: which top-level definitions of the emitted C does nothing reach from main? A name graph over the C text (any occurrence of a defined name is a use).
import glob, gzip, os, re, sys
files = sorted(glob.glob(sys.argv[1] + "/emit.c.*.gz"), key=lambda f: int(os.path.basename(f).split(".")[2]))
text = "".join(gzip.open(f, "rt", errors="replace").read() for f in files)
runtime = sys.argv[2]
out = sys.argv[3]
strip = re.compile(r'"(?:[^"\\]|\\.)*"|\'(?:[^\'\\]|\\.)*\'|/\*.*?\*/|//.*')
ident = re.compile(r"[A-Za-z_]\w*")
chunks, cur, depth, comment = [], [], 0, False
for raw in text.split("\n"):
    l = raw
    if comment:
        k = l.find("*/")
        if k < 0: continue
        l = l[k + 2:]; comment = False
    l = strip.sub(" ", l)
    k = l.find("/*")
    if k >= 0: l = l[:k]; comment = True
    if not cur and (not l.strip() or l.startswith("#")): continue
    cur.append((l, len(raw) + 1))
    depth += l.count("{") - l.count("}")
    end = l.rstrip()
    if depth <= 0 and end.endswith((";", "}")):
        chunks.append(cur); cur, depth = [], 0
defs, size, refs, kind = {}, {}, {}, {}
for ch in chunks:
    body = " ".join(x for x, _ in ch)
    head = body.split("{", 1)[0]
    if head.lstrip().startswith(("typedef", "struct ", "enum ", "union ")) and "=" not in head and "(" not in head: continue
    if "{" not in body and "=" not in body and body.rstrip().endswith(";") and ("(" in body or body.lstrip().startswith("extern")): continue  # prototype
    pre = body.split("=", 1)[0] if "=" in head else head
    if "(" in pre and "=" not in head:
        m = re.search(r"([A-Za-z_]\w*)\s*\(", pre); k = "fn"
    else:
        m = re.search(r"([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)*$", pre.rstrip().rstrip(";")); k = "data"
    if not m: continue
    n = m.group(1)
    kind[n] = k
    size[n] = size.get(n, 0) + sum(s for _, s in ch)
    refs.setdefault(n, set()).update(ident.findall(body))
rt = set()
for f in glob.glob(runtime + "/**/*.[ch]", recursive=True):
    rt.update(re.findall(r"\bsc_\w+", open(f, errors="replace").read()))
roots = {n for n in refs if n == "main" or n in rt}
assert "main" in refs, "no main"
seen, stack = set(roots), list(roots)
while stack:
    for r in refs[stack.pop()]:
        if r in refs and r not in seen: seen.add(r); stack.append(r)
dead = [n for n in refs if n not in seen]
print(f"REACH definitions {len(refs)} bytes {sum(size.values())} roots {len(roots)} ({sorted(roots - {'main'})[:12]})")
for k in ("fn", "data"):
    d = [n for n in dead if kind[n] == k]
    print(f"REACH dead {k} {len(d)} of {sum(1 for n in refs if kind[n] == k)} bytes {sum(size[n] for n in d)} of {sum(size[n] for n in refs if kind[n] == k)}")
groups = {}
for n in dead:
    g = re.match(r"(sc_[a-z]+|[A-Za-z]+)", n).group(1) if re.match(r"(sc_[a-z]+|[A-Za-z]+)", n) else "?"
    c = groups.setdefault(g, [0, 0]); c[0] += 1; c[1] += size[n]
print("REACH dead by prefix", [(g, c, b) for g, (c, b) in sorted(groups.items(), key=lambda kv: -kv[1][1])[:20]])
for n in sorted(dead, key=lambda n: -size[n])[:25]:
    print(f"REACH DEAD {size[n]:9d} {kind[n]} {n}")
for w in ("sc_td_hwsy93", "sc_dc_vtb3gk", "sc_td_vv5pct", "sc_f__x25_m32_buildLegacyConfigView"):
    who = [n for n in refs if w in refs[n] and n != w]
    print(f"REACH WANT {w} defined={w in refs} reached={w in seen} referrers={[(n, n in seen) for n in who[:6]]}")
open(out, "w").write("".join(f"{n}\t{kind[n]}\t{size[n]}\n" for n in dead))
