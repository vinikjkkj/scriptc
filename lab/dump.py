import re, sys
s = open(sys.argv[1]).read().split("\n")
out, i = [], 0
want = re.compile(r"downloadStream|resolve|sc_rsm|rec_x2e_(width|vconv)|x25_rec|StreamRequest")
while i < len(s):
    l = s[i]
    if re.search(r"\{\s*(/\*.*)?$", l) and l[:1] not in (" ", "\t", "") and want.search(l.split("(")[0]):
        j = i
        while j < len(s) and not s[j].startswith("}"): j += 1
        block = s[i:j+1]
        print("\n".join(block[:220])); i = j + 1; continue
    if "sc_rsm" in l and l.startswith("static const"): print(l)
    i += 1
