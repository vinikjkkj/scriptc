# LAB: dumptp.py <keptdir> <outfile>: the emitted C of Execute.toPacket, of the functions it reaches (3 levels) and the structs.
import glob, re, sys
src = {f: open(f, encoding="utf-8", errors="surrogateescape", newline="").read() for f in sorted(glob.glob(sys.argv[1] + "/*.c") + glob.glob(sys.argv[1] + "/*.scrh"))}
defs, structs = {}, {}
for f, t in src.items():
    for m in re.finditer(r"^(?:static )?(?:inline )?[\w\*][\w\*\$ ]*?\b(sc_[\w$]+)\([^;{\n]*\) \{[^\n]*\n", t, re.M):
        end = t.find("\n}\n", m.end())
        if end > 0: defs.setdefault(m[1], (f.rsplit("/", 1)[-1], t[m.start(): end + 3]))
    for m in re.finditer(r"^(?:typedef )?struct (sc_o__x25_m\d+_(?:Packet|Execute))\b[^;{]*\{.*?^\}[^;\n]*;", t, re.M | re.S):
        structs[m[1]] = m[0]
[root] = [n for n in defs if re.fullmatch(r"sc_f__x25__x25_m\d+_Execute_toPacket_x25_raw\$b", n)]
seen, level = [root], [root]
for depth in range(3):
    nxt = []
    for n in level:
        for r in re.findall(r"\b(sc_[\w$]+)\b", defs[n][1]):
            if r in defs and r not in seen and not r.startswith(("sc_release", "sc_retain", "sc_init")): seen.append(r); nxt.append(r)
    level = nxt
for n in defs:
    if n not in seen and re.search(r"toParameter|_Packet_write", n): seen.append(n)
out = "".join(s + "\n" for s in structs.values())
for n in seen:
    if len(defs[n][1]) < 60000 and len(out) < 1500000: out += "/* %s: %s */\n%s" % (defs[n][0], n, defs[n][1])
used = set(re.findall(r"sc_lit_\d+", out))
for t in src.values():
    for m in re.finditer(r"\b(sc_lit_\d+) =\s*\{\s*SCR_STR_IMMORTAL, \d+, \w+, \"((?:[^\"\\]|\\.)*)\"", t):
        if m[1] in used: out = "// %s = %r\n" % (m[1], m[2][:60]) + out; used.discard(m[1])
open(sys.argv[2], "w", encoding="utf-8", errors="surrogateescape").write(out)
print("dumptp: %d bytes, %d functions" % (len(out), len(seen)))
