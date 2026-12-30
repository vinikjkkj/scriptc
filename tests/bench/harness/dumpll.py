# LAB: dumpll.py <keptdir> <outfile>: the emitted LLVM IR of Execute.toPacket, the types and the globals it names.
import glob, re, sys
src = {f: open(f, encoding="utf-8", errors="surrogateescape").read() for f in sorted(glob.glob(sys.argv[1] + "/*.ll"))}
DEF = re.compile(r"^define [^\n]*@\"?(sc_f__x25__x25_m\d+_Execute_toPacket_x25_raw\$b)\"?\(", re.M)
[(f, m)] = [(f, m) for f, t in src.items() for m in DEF.finditer(t)]
t = src[f]
body = t[m.start(): t.index("\n}\n", m.end()) + 3]
names = set(re.findall(r'@("[^"]+"|[\w.$]+)', body))
extra = [l for l in t.split("\n") if l.startswith("%") and re.search(r"Packet|Execute|ScrDyn|ScrStr", l)]
for l in t.split("\n"):
    g = re.match(r'(?:@("[^"]+"|[\w.$]+) =|declare [^@]*@("[^"]+"|[\w.$]+)\()', l)
    if g and (g[1] or g[2]) in names: extra.append(l[:200])
for n in sorted(names):
    if "toParameter" in n: extra += [l for l in t.split("\n") if l.startswith("define ") and n in l]
open(sys.argv[2], "w", encoding="utf-8", errors="surrogateescape").write("; %s\n" % f.rsplit("/", 1)[-1] + "\n".join(extra) + "\n" + body)
print("dumpll: %d bytes, %d files" % (len(body), len(src)))
