# LAB ONLY: counters inside the built canDynCheckTo (ES exports cannot be wrapped from outside).
import sys, re
p = sys.argv[1] + '/packages/compiler/dist/ir/nodes.js'
s = open(p, newline='').read()
a = s.index('export function canDynCheckTo(')
b = s.index('export function canBoxFuncIntoDyn(')
body = s[a:b].replace('export function canDynCheckTo(', 'function canDynCheckToImpl(', 1)
body, n = re.subn(r'(const nestedOk = \(x\) => \{)', r'\1\n        if (globalThis.__dcN !== undefined) globalThis.__dcN++;', body)
assert n == 1, 'nestedOk not found'
wrap = '''export function canDynCheckTo(t, getRecord, getUnion, seen, frozen) {
    const d = (globalThis.__dc ??= { calls: 0, types: 0, nested: 0, same: 0, changed: 0, memo: new WeakMap(), stacks: new Map() });
    globalThis.__dcN = 0;
    const r = canDynCheckToImpl(t, getRecord, getUnion, seen, frozen);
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

# call counters of three more functions: how often, on how many distinct inputs, whether an input's answer ever changes
def count(rel, name, extra=''):
    q = sys.argv[1] + '/packages/compiler/dist/' + rel
    s = open(q, newline='').read()
    head = 'export function %s(' % name
    assert s.count(head) == 1, name
    s = s.replace(head, 'function %sImpl(' % name)
    s += """
export function %(n)s(...a) {
    const d = ((globalThis.__cnt ??= {})[%(n)r] ??= { calls: 0, distinct: 0, nonNull: 0, changed: 0, ms: 0, seen: new WeakMap() });
    d.calls++;
    const t0 = performance.now();
    const r = %(n)sImpl(...a);
    d.ms += performance.now() - t0;
    const key = a[a.length - 1];
    const v = r === null || r === undefined ? null : r;
    if (v !== null) d.nonNull++;
    if (!d.seen.has(key)) d.distinct++; else if (d.seen.get(key) !== v) d.changed++;
    d.seen.set(key, v);
    %(x)s
    return r;
}
""" % {'n': name, 'x': extra}
    open(q, 'w', newline='').write(s)
    print('counted', name)

count('frontend/lowering/lower-modules.js', 'jsonRequireTypeOverride', 'd.bindings = a[0].jsonBindingTypes.size;')
count('frontend/lowering/surfaces.js', 'stdlibGlobalNameOf')
count('ir/validate.js', 'validateModule', 'd.sizes = (d.sizes ?? "") + " " + a[0].functions.length + "fn:" + Math.round(performance.now() - t0) + "ms";')
