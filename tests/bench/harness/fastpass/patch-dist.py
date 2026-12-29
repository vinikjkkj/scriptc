# LAB ONLY: counters inside the built canDynCheckTo (ES exports cannot be wrapped from outside).
import sys, re
p = sys.argv[1] + '/packages/compiler/dist/ir/nodes.js'
s = open(p, newline='').read()
a = s.index('export function canDynCheckTo(')
b = s.index('export function canBoxFuncIntoDyn(')
body = s[a:b].replace('export function canDynCheckTo(', 'function canDynCheckToImpl(', 1)
body, n = re.subn(r'(const nestedOk = \(x\) => \{)', r'\1\n        if (globalThis.__dcN !== undefined) globalThis.__dcN++;', body)
assert n == 1, 'nestedOk not found'
wrap = '''export function canDynCheckTo(t, getRecord, getUnion, seen) {
    const d = (globalThis.__dc ??= { calls: 0, types: 0, nested: 0, same: 0, changed: 0, memo: new WeakMap(), stacks: new Map() });
    globalThis.__dcN = 0;
    const r = canDynCheckToImpl(t, getRecord, getUnion, seen);
    d.calls++; d.nested += globalThis.__dcN;
    const prev = d.memo.get(t);
    if (prev === undefined) d.types++; else if (prev === r) d.same++; else d.changed++;
    d.memo.set(t, r);
    const lim = Error.stackTraceLimit; Error.stackTraceLimit = 12;
    const e = {}; Error.captureStackTrace(e); Error.stackTraceLimit = lim;
    const k = e.stack.split('\\n').slice(2).filter((l) => l.includes('/compiler/dist/')).slice(0, 3).map((l) => l.trim().replace(/^at /, '').replace(/\\(?file:\\S*\\/compiler\\/dist\\//, '').replace(/:\\d+\\)?$/, '')).join(' < ');
    const v = d.stacks.get(k) ?? { n: 0, nested: 0 }; v.n++; v.nested += globalThis.__dcN; d.stacks.set(k, v);
    return r;
}
'''
s = s[:a] + body + wrap + s[b:]
open(p, 'w', newline='').write(s)
print('patched', p)
