# bl-cread.py <dir with *.c.gz> <out> <name>... (LAB, backlogcore): print the named emitted functions, every reference to them with its enclosing function, and nothing else
import gzip, pathlib, re, sys
src, out, names = pathlib.Path(sys.argv[1]), open(sys.argv[2], 'w'), sys.argv[3:]
head = re.compile(r'^(?:static\s+)?[A-Za-z_][\w \*]*?\b(sc_\w+)\s*\([^;]*\)\s*\{\s*(?:/\*.*\*/)?\s*$')
for f in sorted(src.rglob('*.c.gz')):
    lines = gzip.open(f, 'rt', errors='replace').read().split('\n')
    out.write(f'FILE {f.name} lines={len(lines)}\n')
    cur, start = None, 0
    refs = {}
    for i, l in enumerate(lines):
        m = head.match(l)
        if m and m.group(1) in names:
            end = next(j for j in range(i, len(lines)) if lines[j] == '}')
            for c in re.findall(r'\b(sc_(?:f|m)_\w+)\s*\(', '\n'.join(lines[i + 1:end])):
                if c not in names: names.append(c)
        if m: cur, start = m.group(1), i
        for n in names:
            if re.search(r'\b%s\b' % re.escape(n), l): refs.setdefault(n, []).append((i, cur, l.strip()[:220]))
        if l == '}' and cur:
            if cur in names:
                body = lines[start:i + 1]
                out.write(f'=== {cur} at {start + 1}, {len(body)} lines\n')
                keep = body if len(body) <= 700 else body[:500] + [f'... {len(body) - 650} lines cut ...'] + body[-150:]
                out.write('\n'.join(x[:240] for x in keep) + '\n')
            cur = None
    for n, r in refs.items():
        out.write(f'--- refs of {n}: {len(r)}\n')
        for i, c, l in r[:60]:
            out.write(f'{i + 1} in {c}: {l}\n')
            if 'new_func' in l: out.write('\n'.join(x[:1500] for x in lines[max(0, i - 25):i + 3]) + '\n')

# every function that mentions a key: how often, and the lines around its first mention
key = 'acp2SettingMessage'
for f in sorted(src.rglob('*.c.gz')):
    lines = gzip.open(f, 'rt', errors='replace').read().split('\n')
    cur, start, hits = None, 0, []
    for i, l in enumerate(lines):
        m = head.match(l)
        if m: cur, start = m.group(1), i
        if key in l: hits.append((i, cur, start))
    out.write(f'KEY {key} in {f.name}: {len(hits)} lines ' + ' '.join(f'{c}@{i + 1}' for i, c, _ in hits[:40]) + '\n')
    seen = set()
    for i, c, st in hits:
        if c in seen or not c or len(seen) >= 8: continue
        seen.add(c)
        out.write(f'=== {c} of {f.name} at {st + 1}: head, then around line {i + 1}\n')
        out.write('\n'.join(x[:260] for x in lines[st:st + 40]) + '\n...\n' + '\n'.join(x[:260] for x in lines[max(st, i - 30):i + 45]) + '\n')
