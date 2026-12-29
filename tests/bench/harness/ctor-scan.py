# ctor-scan.py <root>... (LAB, ram10): every write on a constructor read off a value, in installed JS/TS. Self-test first (planted forms must all hit).
import os, re, sys, collections as C
ACC = r'(?:\??\.[\w$]+|\[[^\]\n]{0,80}\])'
ASSIGN = r'\s*(?:=(?![=>])|\+=|-=|\*=|\|=|&=|\?\?=|\|\|=|&&=|\+\+|--)'
PATS = {
    'write': re.compile(r'\??\.constructor(?![\w$])' + ACC + '+' + ASSIGN),
    'write-cast': re.compile(r'\??\.constructor\s+as\s+[^()\n]{1,60}\)' + ACC + '+' + ASSIGN),
    'define': re.compile(r'\b(?:Object\.(?:assign|defineProperty|defineProperties|setPrototypeOf)|Reflect\.(?:set|defineProperty|deleteProperty))\(\s*\(?[\w$.?\[\]]*\.constructor(?![\w$])(?:\.prototype)?\s*[,)]'),
    'delete': re.compile(r'\bdelete\s+[\w$.?\[\]]*\.constructor' + ACC),
}
ALIAS = re.compile(r'(?:\b(?:const|let|var)\s+|[,;]\s*)([\w$]+)\s*(?::[^=;\n]{1,60})?=\s*\(?[\w$.?]+\.constructor(?![\w$.\[(])')
READ = re.compile(r'\.constructor(?![\w$])')

def scan(s):
    hits = []
    for k, p in PATS.items():
        for m in p.finditer(s): hits.append((k, m.start()))
    for m in ALIAS.finditer(s):
        v = re.escape(m.group(1))
        tail = s[m.end():m.end() + 2500]
        w = re.search(r'(?<![\w$.])' + v + r'(?![\w$])' + ACC + '+' + ASSIGN + r'|\b(?:Object\.(?:assign|defineProperty|defineProperties|setPrototypeOf)|Reflect\.(?:set|defineProperty))\(\s*' + v + r'(?![\w$.])', tail)
        if w: hits.append(('alias', m.start()))
    return hits

planted = ['a.constructor.name = 1', 'this.constructor[key] = v', 'x.constructor.prototype.y = 2', 'Object.assign(o.constructor, {})', "Object.defineProperty(this.constructor, 'name', d)",
           'const C = x.constructor; C.y = 3', 'var K = this.constructor\n K["a"] += 1', '(this.constructor as typeof Foo).count = 1', 'delete a.constructor.b', 'x.constructor.count++']
missed = [p for p in planted if not scan(p)]
clean = ['a.constructor.name === 1', 'if (x.constructor == Object) {}', 'const C = x.constructor; C.y === 3', 'const n = a.constructor.name']
false = [p for p in clean if scan(p)]
print('SELFTEST planted', len(planted), 'missed', missed, 'clean false hits', false)
if missed or false: sys.exit(1)

files = 0; reads = C.Counter(); found = []; seen = set()
for root in sys.argv[1:]:
    for d, ds, fs in os.walk(root):
        for f in fs:
            if not re.search(r'\.(js|mjs|cjs|ts|mts|cts)$', f) or re.search(r'\.d\.(ts|mts|cts)$', f): continue
            p = os.path.join(d, f)
            r = os.path.realpath(p)
            if r in seen: continue
            seen.add(r)
            s = open(p, errors='replace').read()
            if '.constructor' not in s: files += 1; continue
            files += 1
            rel = os.path.relpath(p, os.path.dirname(root)).replace(os.sep, '/')
            pkg = rel.split('node_modules/')[-1].split('/')
            reads['/'.join(pkg[:2] if pkg[0].startswith('@') else pkg[:1]) if 'node_modules/' in rel else 'tree:' + '/'.join(rel.split('/')[:4])] += len(READ.findall(s))
            for k, at in scan(s):
                line = s.count('\n', 0, at) + 1
                a = s.rfind('\n', 0, at) + 1
                found.append((rel, line, k, s[max(a, at - 60):at + 140].replace('\n', '\\n')))
print('files scanned', files, 'hits', len(found))
print('CONTROL constructor reads in mysql2:', reads.get('mysql2', 0))
for f in sorted(found): print('HIT %s:%d [%s] %s' % f)
if reads.get('mysql2', 0) == 0: sys.exit('control failed: no constructor read found in mysql2')
