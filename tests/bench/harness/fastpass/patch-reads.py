# LAB ONLY: counters at the top of the client's read getters and of the compiler's flattened child reads (files of the CI checkout).
import os, re, sys
wt = sys.argv[1]
ts = os.path.realpath(os.path.join(wt, 'packages/compiler/node_modules/typescript/dist/api/node'))
def patch(path, rx, ins, label):
    s = open(path, newline='').read()
    found = [m for m in re.finditer(rx, s)]
    assert found, (label, path)
    print('PATCH', label, len(found), os.path.basename(path), '|', s[found[0].start():found[0].end() + 200].replace('\n', ' ')[:260])
    s = re.sub(rx, lambda m: m.group(0) + ' ' + ins, s)
    # the file may be a hard link into the package store: write a new file
    os.remove(path)
    open(path, 'w', newline='').write(s)
gen = os.path.join(ts, 'node.generated.js')
patch(os.path.join(ts, 'node.infrastructure.js'), r'get kind\(\) \{', 'globalThis.__rd?.("kind", this);', 'kind')
patch(gen, r'get text\(\) \{', 'globalThis.__rd?.("text", this);', 'text')
patch(gen, r'get expression\(\) \{', 'globalThis.__rd?.("expression", this);', 'expression')
isg = os.path.realpath(os.path.join(wt, 'packages/compiler/node_modules/typescript/dist/ast/is.generated.js'))
patch(isg, r'export function isIdentifier\(\w+\) \{', 'globalThis.__rd?.("isIdentifier", arguments[0]);', 'isIdentifier')
mine = os.path.join(wt, 'packages/compiler/dist/frontend/ts7/node-child-reads.js')
patch(mine, r'const getNamedChild = function \(name\) \{', 'globalThis.__rd?.("namedChild", this, name);', 'namedChild')
patch(mine, r'const forEach = function \(visitNode, visitList\) \{', 'globalThis.__rd?.("forEach", this);', 'forEach')
