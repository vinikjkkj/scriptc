# LAB ONLY: hooks in the built compiler of the CI checkout: after the node reads are installed, and around walkPreorder.
import os, sys
d = os.path.join(sys.argv[1], 'packages/compiler/dist/frontend/ts7')
def sub(name, a, b):
    p = os.path.join(d, name); s = open(p, newline='').read()
    assert s.count(a) == 1, (name, a, s.count(a))
    os.remove(p); open(p, 'w', newline='').write(s.replace(a, b)); print('PATCH', name, a)
sub('node-child-reads.js', 'status = "patched";', 'status = "patched"; globalThis.__walkHook?.(proto);')
sub('ast.js', 'export function walkPreorder(root, cb) {', 'export function walkPreorder(root, cb) { return globalThis.__pre ? globalThis.__pre(walkPreorderPlain, root, cb) : walkPreorderPlain(root, cb); }\nfunction walkPreorderPlain(root, cb) {')
sub('ast.js', 'n.forEachChild(', 'globalThis.__inPre = true; n.forEachChild(')
sub('ast.js', 'for (let i = children.length - 1', 'globalThis.__inPre = false; for (let i = children.length - 1')
