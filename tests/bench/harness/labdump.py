# lab/dynmysql: print the emitted C of the functions whose name matches, location comments stripped.
import glob, re, sys

pat = re.compile(r'^[A-Za-z][^\n;]*\b(sc_[A-Za-z0-9_]*(?:' + sys.argv[2] + r')[A-Za-z0-9_]*)\([^\n]*\) \{[^\n]*\n.*?^\}', re.M | re.S)
n = 0
for path in sorted(glob.glob(sys.argv[1] + '/**/*.c', recursive=True)):
    for m in pat.finditer(open(path, encoding='utf-8', errors='replace').read()):
        n += 1
        print('LABFN', m.group(1), path)
        for line in m.group(0).split('\n'):
            print('LAB|' + re.sub(r' */\*[^*]*\*/', '', line))
print('LABFN total', n)
