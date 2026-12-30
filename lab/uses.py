import re, sys, glob, collections
text = "".join(open(f, encoding="utf-8", errors="replace").read() for f in glob.glob(sys.argv[1] + "/*.c"))
lines = text.split("\n")
# function spans: a definition starts at column 0 and ends with "{" (maybe followed by a comment), and ends at "}" in column 0
funcs = []
cur = None
for i, l in enumerate(lines):
    if cur is None:
        if l and not l[0].isspace() and "(" in l and re.search(r"\{(\s*/\*.*\*/)?\s*$", l) and not l.startswith(("struct", "typedef", "static const")):
            cur = (i, l)
    elif l.startswith("}"):
        funcs.append((cur[0], i, cur[1]))
        cur = None
def fname(h):
    m = re.search(r"([A-Za-z_][A-Za-z_0-9]*)\s*\(", h)
    return m.group(1) if m else h[:60]
ids = {}
for s, e, h in funcs:
    for l in lines[s:e]:
        m = re.search(r'"IV (r\d+) (\d+) ([^"\\]*)', l)
        if m:
            t = re.search(r"\b(sc_rs_[A-Za-z0-9_]+) \*", h)
            ids[m.group(1)] = (m.group(3), t.group(1) if t else None, fname(h))
want = sys.argv[2].split()
print("record types with an instance view:", len(ids))
for rid, (desc, T, walker) in ids.items():
    if not any(desc.startswith(w) for w in want):
        continue
    suf = T[len("sc_rs_"):] if T else "?"
    print("==", rid, desc, T, walker)
    own = re.search(r"struct %s \{(.*?)\n\};" % T, text, re.S) or re.search(r"typedef struct[^{;]*\{((?:(?!typedef).)*?)\} %s;" % T, text, re.S)
    body = own.group(1) if own else ""
    print("  struct: own-mask", "sc_own" in body, "| key list", "sc_ol" in body, "| found", bool(own))
    internal = re.compile(r"^sc_(rnew|rretain|rrelease|rtrace|rfree|rdrop|dc|da|td|vsync)_|^sc_r(release|retain|trace)")
    for s, e, h in funcs:
        chunk = lines[s:e]
        joined = "\n".join(chunk)
        if T not in joined and ("_" + suf) not in joined:
            continue
        name = fname(h)
        if internal.match(name):
            continue
        vars_ = set(re.findall(r"%s \*\s*([A-Za-z_][A-Za-z0-9_]*)" % T, joined))
        kinds = collections.Counter()
        first = {}
        for l in chunk:
            for v in vars_:
                if re.search(r"\b%s->sc_fld_[A-Za-z0-9_]+ = " % re.escape(v), l): kinds["field write"] += 1
                if re.search(r"\b%s->sc_own\b" % re.escape(v), l): kinds["presence test"] += 1
                if re.search(r"\b%s->sc_view\b" % re.escape(v), l): kinds["view test"] += 1
            if re.search(r"sc_dyn_key_set|scr_dyn_key_set|scr_dyn_set", l) and vars_: kinds["dynamic key set (any object)"] += 1
            if ("sc_rretain_%s_v" % suf) in l or ("&sc_rrelease_%s" % suf) in l or ("sc_rrelease_%s_v" % suf) in l: kinds["used as container element"] += 1
        loc = re.search(r"/\* ([^*]+?:\d+) \*/", joined)
        shown = []
        for n, l in enumerate(chunk):
            if any(re.search(r"\b%s->sc_fld_[A-Za-z0-9_]+ = " % re.escape(v), l) for v in vars_) and len(shown) < 3:
                shown.append([x.strip()[:200] for x in chunk[max(0, n - 8):n + 1]])
        for block in shown:
            for x in block: print("      |", x)
        print("  fn", name, "vars", len(vars_), dict(kinds), loc.group(1)[-90:] if loc else "")
