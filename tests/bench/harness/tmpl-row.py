# writes row.ts: the correctness rows of the prototype template (LAB, ram10)
import sys
N = 110
L = ['interface M { ' + ' '.join('f%d?: number | null;' % i for i in range(N)) + ' }',
     'const P: any = {};'] + ['P.f%d = null;' % i for i in range(N)] + [
     'function mk(proto: any, k: number): any { const o: any = Object.create(proto); o.f5 = k; return o; }',
     'function show(tag: string, o: any): void { const m: M = o; console.log(tag, m.f0, m.f3, m.f5, m.f8, m.f50, m.f108, m.f109, JSON.stringify(Object.keys(o))); }',
     'for (let i = 0; i < 3000; i++) { const m: M = mk(P, i); if (m.f5 !== i || m.f0 !== null) console.log("bad", i); }',
     'show("plain", mk(P, 1));',
     'P.f3 = 42; show("changed", mk(P, 2));',
     'P.f3 = null; show("restored", mk(P, 3));',
     'const own = mk(P, 4); own.f0 = 11; own.f108 = 12; show("own", own);',
     'const hid = mk(P, 5); Object.defineProperty(hid, "f8", { value: 13, enumerable: false }); show("hidden", hid);',
     'const Q: any = {}; Q.f0 = 14; show("other", mk(Q, 6));',
     'delete P.f50; P.zz = null; show("deladd", mk(P, 7));',
     'for (let i = 0; i < 2000; i++) { const m: M = mk(P, i); if (m.f5 !== i) console.log("bad", i); }',
     'Object.defineProperty(P, "f8", { get() { return 15; }, enumerable: true, configurable: true }); show("accessor", mk(P, 8));',
]
open(sys.argv[1], 'w').write('\n'.join(L) + '\n')
