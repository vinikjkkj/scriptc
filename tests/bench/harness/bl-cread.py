# bl-cread.py <dir with *.c.gz> <out> <name>... (LAB, backlogcore): the field test of the named emitted function, who asks for proto.Message.encode, and every long run of null tests of one object
import gzip, pathlib, re, sys, collections
src, out, names = pathlib.Path(sys.argv[1]), open(sys.argv[2], 'w'), sys.argv[3:]
head = re.compile(r'^(?:static\s+)?[A-Za-z_][\w \*]*?\b(sc_\w+)\s*\([^;]*\)\s*\{\s*(?:/\*.*\*/)?\s*$')
test = re.compile(r'null!=(\w+)\.([\w$]+)&&Object(?:\.prototype)?\.hasOwnProperty\.call\(\1,\\?"')
runs, calls = [], collections.OrderedDict()
for f in sorted(src.rglob('*.c.gz')):
    lines = gzip.open(f, 'rt', errors='replace').read().split('\n')
    cur, start = None, 0
    for i, l in enumerate(lines):
        m = head.match(l)
        if m:
            cur, start = m.group(1), i
            if cur in names and not l.rstrip().endswith(';'):
                end = next(j for j in range(i, len(lines)) if lines[j] == '}')
                body = lines[i:end + 1]
                out.write(f'=== {cur} in {f.name}, {len(body)} lines\n' + '\n'.join(x[:200] for x in body[:420]) + '\n')
        if 'sc_dfb_' in l and 'function' in l:
            t = test.findall(l)
            if len(t) >= 8:
                q = l.index('function')
                runs.append((len(t), cur, t[0][0], l[q:q + 140]))
        if 'Message.encode' in l or '"encodeDelimited"' in l:
            calls.setdefault((f.name, cur), []).append((i + 1, l.strip()[:200]))
out.write(f'\n=== function sources with 8 or more null-and-own tests of one object: {len(runs)}\n')
for n, c, v, s in sorted(runs, reverse=True):
    out.write(f'{n} tests of {v} in {c}: {s}\n')
out.write(f'\n=== lines naming Message.encode: {len(calls)} functions\n')
for (fn, c), v in calls.items():
    out.write(f'{fn} {c}: {len(v)} lines, first {v[0][0]}: {v[0][1]}\n')
