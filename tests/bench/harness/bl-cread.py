# bl-cread.py <dir with *.c.gz> <out> <regex>... (LAB, backlogcore): every line matching one of the patterns, with its enclosing function and three lines around
import gzip, pathlib, re, sys
src, out, pats = pathlib.Path(sys.argv[1]), open(sys.argv[2], 'w'), [re.compile(p) for p in sys.argv[3:]]
head = re.compile(r'^(?:static\s+)?[A-Za-z_][\w \*]*?[\s\*]([A-Za-z_][\w$]*)\s*\([^;]*\)\s*\{\s*(?:/\*.*\*/)?\s*$')
n = [0] * len(pats)
for f in sorted(src.rglob('*.[ch].gz')):
    lines = gzip.open(f, 'rt', errors='replace').read().split('\n')
    cur = None
    for i, l in enumerate(lines):
        m = head.match(l)
        if m: cur = m.group(1)
        for k, p in enumerate(pats):
            if p.search(l):
                n[k] += 1
                if n[k] <= 6: out.write(f'--- [{p.pattern}] {f.name}:{i + 1} in {cur}\n' + '\n'.join(x[:220] for x in lines[max(0, i - 2):i + 45]) + '\n')
out.write('matches ' + str(dict(zip([p.pattern for p in pats], n))) + '\n')
