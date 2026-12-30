# showfn.py <dirs> (LAB, viewlayout): print the bodies of ioredis Command's promise set-up and every function they make a closure of
import glob, re, sys
files = [p for d in sys.argv[1:] for p in glob.glob(d + '/**/*.c', recursive=True)]
src = max(files, key=lambda p: len(open(p, errors='replace').read()))
text = open(src, errors='replace').read()
print('FILE', src, len(text))
defs = {}
for m in re.finditer(r'^(?:static |__attribute__\S+ )*[\w \*]+?\b(sc_\w+(?:\$\w+)?)\([^;{]*\) \{.*?^\}', text, re.M | re.S):
    defs.setdefault(m[1], m[0])
want = [n for n in defs if re.search(r'Command.*(initPromise|_convertValue)', n)]
seen = set(want)
for n in list(want):
    for r in re.findall(r'\b(sc_(?:cl|cr|f|fn|as)_\w+(?:\$\w+)?)\b', defs[n]):
        if r in defs and r not in seen: seen.add(r); want.append(r)
for n in list(want):
    for r in re.findall(r'\b(sc_(?:cl|cr|fn)_\w+(?:\$\w+)?)\b', defs[n]):
        if r in defs and r not in seen: seen.add(r); want.append(r)
for n in want[:24]:
    print('=====', n); print(defs[n][:5000])
# the struct and helpers of closures and boxes
for p in re.findall(r'^typedef struct ScrClosure.*?;|^struct ScrClosure \{.*?^\};|^struct ScrBox \{.*?^\};', text, re.M | re.S): print(p[:1500])
