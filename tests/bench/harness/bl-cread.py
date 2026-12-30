# bl-cread.py <dir with *.c.gz> <out> <function regex>... (LAB, backlogcore): print matching emitted functions, and count retain ... release of one local with no call between
import gzip, pathlib, re, sys, collections
src, out, pats = pathlib.Path(sys.argv[1]), open(sys.argv[2], 'w'), [re.compile(p) for p in sys.argv[3:]]
head = re.compile(r'^(?:static\s+)?[A-Za-z_][\w \*]*?[\s\*]([A-Za-z_][\w$]*)\s*\([^;]*\)\s*\{\s*(?:/\*.*\*/)?\s*$')
ret = re.compile(r'^\s*(?:[A-Za-z_][\w \*]*?[\s\*])?(\w+) = (\w*retain\w*)\((\w+)\);')
shown = collections.Counter()
shapes, kinds, examples = collections.Counter(), collections.Counter(), []
for f in sorted(src.rglob('*.c.gz')):
    lines = gzip.open(f, 'rt', errors='replace').read().split('\n')
    cur = None
    for i, l in enumerate(lines):
        m = head.match(l)
        if m:
            cur = m.group(1)
            for k, p in enumerate(pats):
                if p.search(cur) and shown[k] < 6:
                    end = next(j for j in range(i, len(lines)) if lines[j] == '}')
                    shown[k] += 1
                    body = [x[:200] for x in lines[i:end + 1]]
                    out.write(f'=== {cur} in {f.name}, {len(body)} lines\n' + '\n'.join(body[:220]) + '\n')
        r = ret.match(l)
        if not r: continue
        v = r.group(3)
        rel = re.compile(r'^\s*(\w*release\w*)\(%s\);' % re.escape(v))
        word = re.compile(r'(?<![\w.>])%s(?!\w)' % re.escape(v))
        for j in range(i + 1, min(i + 14, len(lines))):
            if rel.match(lines[j]):
                between = [x.strip() for x in lines[i + 1:j]]
                shape = tuple(re.sub(r'sc_\w+', 'N', re.sub(r'/\*.*\*/', '', x)).strip() for x in between)
                shapes[shape] += 1
                kinds[r.group(2)] += 1
                if shapes[shape] <= 1 and len(examples) < 40: examples.append((f.name, cur, i + 1, [x[:160] for x in lines[i:j + 2]]))
                break
            if word.search(lines[j]) or lines[j].startswith('}') or re.match(r'^\s*\w+:', lines[j]): break
out.write(f'\n=== retain then release of one local within 12 lines, untouched between: {sum(shapes.values())} sites; by retain {kinds.most_common(12)}\n')
for s, n in shapes.most_common(30): out.write(f'{n}: ' + ' || '.join(x[:90] for x in s) + '\n')
for name, c, ln, b in examples: out.write(f'--- {name}:{ln} {c}\n' + '\n'.join(b) + '\n')
