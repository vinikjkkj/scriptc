# LAB: register the field names of every coroutine frame of a kept build with the array census.
import os, re, sys
d = sys.argv[1]
files = [os.path.join(r, f) for r, _, fs in os.walk(d) for f in fs if not f.endswith((".bin", ".o", ".obj", ".a", ".json", ".log", ".gz"))]
fields = {}
for p in files:
    for m in re.finditer(r"typedef struct \{((?:(?!typedef)[\s\S])*?)\r?\n\}[ \t]*([\w$]+);", open(p, errors="surrogateescape").read()):
        if re.search(r"ScrCoro(Base|Exc) base;", m[1]):
            fields[m[2]] = re.findall(r"^\s*ScrArr \*\s*(\w+);", m[1], re.M)
sites = 0
for p in files:
    s = open(p, errors="surrogateescape").read()
    def reg(m):
        global sites
        T, res = m[2], m[3]
        fs = fields.get(T, [])
        sites += 1
        body = "".join(f' sc_acf[{i}].off = __builtin_offsetof({T}, {f}); sc_acf[{i}].name = "{f}";' for i, f in enumerate(fs))
        return m[0] + f'\n  {{ static int sc_ac; if (!sc_ac) {{ sc_ac = 1; static ScrArrcenField sc_acf[{max(1, len(fs))}];{body} scr_arrcen_frame_type((void *)&{res}, "{T}", sc_acf, {len(fs)}); }} }}'
    n = re.sub(r"([\w$]+) \*sc_f = \(([\w$]+) \*\)scr_coro_alloc\(sizeof \*sc_f, &([\w$]+),[^\n]*;", reg, s)
    if n != s:
        open(p, "w", errors="surrogateescape").write(n)
if not fields:
    print("ARRCEN files", [os.path.basename(f) for f in files][:12])
    for p in files:
        s = open(p, errors="surrogateescape").read()
        i = max(s.find("ScrCoroBase base;"), s.find("ScrCoroExc base;"))
        if i >= 0:
            print("ARRCEN sample", repr(s[max(0, i - 200):i + 400]))
            break
print(f"ARRCEN frames types={len(fields)} with_arrays={sum(1 for v in fields.values() if v)} sites={sites}")
sys.exit(0 if sites else 1)
