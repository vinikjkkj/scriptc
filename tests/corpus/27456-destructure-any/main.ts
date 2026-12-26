// Destructuring a value typed `any`: defaults only for undefined, lazy and in order; computed keys; nested patterns; object
// rest; arrays step the iterator protocol and close it; null and undefined throw Node's TypeError; for-of and catch heads.
const log = (...x: unknown[]) => console.log(...x);
const make = (): any => JSON.parse('{"a":1,"b":null,"n":{"c":[1,2,3]},"k1":"v"}');
const src: any = make();
let order = "";
const d = (t: string, v: number) => { order += t; return v; };
const { a, b = d("b", 5), z = d("z", a + 1), n: { c: [c0, c1 = 9, , c3 = 7] } } = src;
log(a, b, z, c0, c1, c3, order);
const key = () => { order += "K"; return "k1"; };
const { [key()]: kv, ["a"]: a2, ...rest } = src;
log(kv, a2, JSON.stringify(rest), order);
const getters: any = { get x() { order += "x"; return 1; }, get y() { order += "y"; return 2; } };
const { y, x } = getters;
log(x, y, order);
const cases: any[] = JSON.parse("[null]");
cases.push(undefined);
for (const bad of cases) {
  try { const { q } = bad; log(q); } catch (e) { log((e as Error).constructor.name, (e as Error).message); }
  try { const [q] = bad; log(q); } catch (e) { log((e as Error).message); }
}
let count = 0;
const gen: any = { [Symbol.iterator]() { let i = 0; return { next() { count++; return { done: i >= 10, value: i++ }; }, return() { order += "R"; return {}; } }; } };
const [g0, g1] = gen;
log(g0, g1, count, order);
const [...all] = gen;
log(all.length, order);
const num: any = 5;
try { const [w] = num; log(w); } catch (e) { log((e as Error).message); }
const { toFixed } = num;
log(typeof toFixed);
function f({ p, q = 2 }: any, [r, ...s]: any) { log(p, q, r, s.length); }
f({ p: 1 }, [3, 4, 5]);
const ms: any[] = JSON.parse('[{"m":1},{"m":2,"o":null}]');
for (const { m, o = "d" } of ms) log(m, o);
try { throw { code: "E", extra: 1 }; } catch ({ code, ...more }: any) { log(code, JSON.stringify(more)); }
let u: any, v: any, w: any;
({ a: u, zz: v = 3 } = src);
[w, u] = [u, v] as any;
log(u, v, w);
const [t0, t1 = d("t", t0)] = [4] as any;
log(t0, t1, order);
