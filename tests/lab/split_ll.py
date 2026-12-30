# LAB (never land): split one textual .ll into N modules the way an emitter would. Functions go to parts as contiguous chunks of
# balanced size (order kept); every global lives in part 0; a symbol another part owns is declared there; locals become hidden.
# small=K also gives the other parts an available_externally copy of functions of at most K lines and of short constants, so
# the inliner still sees what a `static inline` in the C split's header shows it.
import re, sys

SYM = re.compile(r'@("(?:[^"\\]|\\.)*"|[-A-Za-z$._0-9]+)')
LINK = re.compile(r'^(?:(private|internal|linkonce_odr|linkonce|weak_odr|weak|external|dso_local|hidden|protected|local_unnamed_addr|unnamed_addr|available_externally|common)\s+)+')
LOCAL = ('private', 'internal')

def strip_linkage(s):
    """(linkage words, rest)"""
    words = []
    while True:
        w, _, rest = s.partition(' ')
        if w in ('private', 'internal', 'linkonce_odr', 'linkonce', 'weak_odr', 'weak', 'external', 'dso_local', 'hidden', 'protected', 'available_externally', 'common'):
            words.append(w); s = rest
        else:
            return words, s

def parse(path):
    common, funcs, globs, appending = [], [], [], []
    with open(path, encoding='utf-8', errors='surrogateescape') as f:
        it = iter(f)
        for line in it:
            if line.startswith('define '):
                body = [line]
                for l in it:
                    body.append(l)
                    if l == '}\n' or l == '}': break
                funcs.append((SYM.search(line).group(1), body))
            elif line.startswith('@'):
                name = SYM.match(line).group(1)
                if ' appending ' in line: appending.append(line)
                else: globs.append((name, line))
            elif line.startswith(('declare ', '%', 'attributes ', '!', 'target ', 'source_filename', '$')):
                common.append(line)
            elif line.strip() == '' or line.startswith(';'):
                continue
            else:
                raise SystemExit('unknown top-level line: ' + line[:200])
    return common, funcs, globs, appending

def declare_of(header):
    h = header.rstrip('\n')
    h = h[:h.rindex('{')].rstrip()
    words, rest = strip_linkage(h[len('define '):])
    rest = re.sub(r' %(?:"[^"]*"|[-A-Za-z$._0-9]+)(?=\s*[,)])', '', rest)
    rest = re.sub(r'\)([^)]*?)\s+personality .*$', r')\1', rest)
    rest = re.sub(r' !dbg !\d+', '', rest)
    vis = 'hidden ' if any(w in LOCAL for w in words) or 'hidden' in words else ''
    return f'declare {vis}{rest}\n'

def exported(header):
    words, rest = strip_linkage(header[len('define '):])
    if any(w in LOCAL for w in words): return 'define hidden ' + rest
    return header

def copy_of(body):
    words, rest = strip_linkage(body[0][len('define '):])
    if any(w.startswith(('linkonce', 'weak')) for w in words): return None
    vis = 'hidden ' if any(w in LOCAL for w in words) or 'hidden' in words else ''
    return [f'define available_externally {vis}{rest}'] + body[1:]

GLOBAL = re.compile(r'^(@(?:"(?:[^"\\]|\\.)*"|[-A-Za-z$._0-9]+)) = (.*)$', re.S)

def global_forms(line):
    """(definition for part 0, declaration elsewhere, copy elsewhere or None)"""
    name, rest = GLOBAL.match(line.rstrip('\n')).groups()
    words, rest = strip_linkage(rest)
    local = any(w in LOCAL for w in words)
    tls = ''
    m = re.match(r'(thread_local(?:\(\w+\))? )', rest)
    probe = rest.replace('unnamed_addr ', '').replace('local_unnamed_addr ', '')
    if 'thread_local' in probe.split(' constant ')[0].split(' global ')[0]: tls = 'thread_local '
    if probe.startswith('alias ') or ' alias ' in probe[:40]:
        raise SystemExit('alias: ' + line[:200])
    define = f'{name} = hidden {rest}\n' if local else line
    vis = 'hidden ' if local or 'hidden' in words else ''
    decl = f'{name} = external {vis}{tls}global i8\n'
    copy = f'{name} = available_externally {vis}{rest}\n' if probe.startswith('constant ') and len(line) <= 300 else None
    return define, decl, copy

def split(path, prefix, n, small=0):
    common, funcs, globs, appending = parse(path)
    sizes = [sum(map(len, b)) for _, b in funcs]
    total = sum(sizes); part_of = []; acc = 0
    for s in sizes:
        part_of.append(min(n - 1, int((acc + s / 2) * n / total))); acc += s
    owner, decls, copies, defs0 = {}, {}, {}, []
    for (name, body), p in zip(funcs, part_of):
        owner[name] = p; decls[name] = declare_of(body[0])
        if small and len(body) <= small:
            c = copy_of(body)
            if c: copies[name] = ''.join(c)
    for name, line in globs:
        d, decl, c = global_forms(line)
        owner[name] = 0; decls[name] = decl; defs0.append(d)
        if small and c: copies[name] = c
    common_text = ''.join(common)
    out = []
    for p in range(n):
        own = [''.join([exported(b[0])] + b[1:]) for (_, b), q in zip(funcs, part_of) if q == p]
        text = [*(defs0 + appending if p == 0 else []), *own]
        have = {name for name, q in owner.items() if q == p}
        need, extra, todo = set(), [], []
        for chunk in text:
            need.update(SYM.findall(chunk))
        todo = [s for s in need if s in owner and s not in have]
        while todo:
            s = todo.pop()
            if s in copies:
                extra.append(copies[s])
                for t in SYM.findall(copies[s]):
                    if t not in need:
                        need.add(t)
                        if t in owner and t not in have: todo.append(t)
            else:
                extra.append(decls[s])
        f = f'{prefix}{p}.ll'
        with open(f, 'w', encoding='utf-8', errors='surrogateescape') as o:
            o.write(common_text); o.writelines(extra); o.writelines(text)
        out.append(f)
    print(f'SPLIT functions={len(funcs)} globals={len(globs)} parts={n} small={small}', flush=True)
    return out

if __name__ == '__main__':
    print(split(sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]) if len(sys.argv) > 4 else 0))
