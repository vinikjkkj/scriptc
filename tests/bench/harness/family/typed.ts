const src: any = JSON.parse('{"a":1,"b":"x","o":{"a":1,"b":"x"}}')
interface N { a: number }
function empty(x: {}): void { console.log(Object.keys(x).join()) }
function obj(x: object): void { console.log(Object.keys(x).join()) }
function iface(x: N): void { console.log(x.a, Object.keys(x).join(), JSON.stringify(x)); x.a = 4 }
function idx(x: { [k: string]: unknown }): void { console.log(Object.keys(x).join()) }
empty(src.o); obj(src.o); iface(src.o); console.log('alias', src.o.a); idx(src.o)
const e: {} = src.o
console.log(JSON.stringify(e))
const { o }: { o: {} } = src
console.log(JSON.stringify(o))
const { o: p }: { o: N } = src
console.log(p.a, JSON.stringify(p))
const n: N = src.o
src.o.a = 6
console.log('alias', n.a, JSON.stringify(n))
