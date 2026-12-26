// Destructuring `any` in parameters, assignments (nested, computed, rest, member targets, used as a value), async functions
// and generators; the TypeError names Node chooses; IteratorClose when a default or a nested pattern throws.
const log = (...x: unknown[]) => console.log(...x);
const j = (s: string): any => JSON.parse(s);
let order = "";
const mark = (t: string, v: any = 1): any => { order += t + ";"; return v; };
const fails = (f: () => void) => { try { f(); log("no throw"); } catch (e) { log((e as Error).message); } };
const nul: any = j("null");
const o: any = j('{"a":{"b":null},"e":[1,2]}');
const k: any = "e";
fails(() => { const { q } = o.zz; log(q); });
fails(() => { const {} = nul; });
fails(() => { const { ...r } = nul; log(r); });
fails(() => { const { [mark("key", "x")]: q } = nul; log(q); });
fails(() => { const { a: { b: { c } } } = o; log(c); });
fails(() => { const { zz: { c, d } } = o; log(c, d); });
fails(() => { const { zz: {} } = o; });
fails(() => { (({ p }: any) => p)(undefined); });
fails(() => { (({ p }: any) => p)(nul); });
fails(() => { for (const { m } of j("[null]")) log(m); });
fails(() => { try { throw null; } catch ({ c }: any) { log(c); } });
fails(() => { const [a] = o.a; log(a); });
let x: any, y: any, z: any;
const box: any = {};
const arr: any[] = [0, 0];
({ a: x = mark("dx"), nope: y = mark("dy", "Y"), a: box.p, [k]: [arr[1], z = mark("dz", "Z")] } = o);
log(JSON.stringify(x), y, JSON.stringify(box), arr[1], z, order);
[x, , ...box.rest] = j("[9,8,7,6]");
let p1: any, p2: any;
const ret: any = ([p1, p2] = j("[1,2]"));
log(p1, p2, ret.length);
log(x, JSON.stringify(box.rest), ret.length);
const tracked: any = {
  [Symbol.iterator]() {
    let i = 0;
    return {
      next() { mark("n" + i); return { done: i > 3, value: i++ === 1 ? undefined : i }; },
      return() { mark("ret"); return {}; },
    };
  },
};
order = "";
fails(() => { const [a, b = (() => { throw new Error("boom"); })()] = tracked; log(a, b); });
log(order);
order = "";
const [first, { nested } = mark("dn", { nested: "N" }), third] = tracked;
log(first, nested, third, order);
order = "";
fails(() => { const [u, { w }] = tracked; log(u, w); });
log(order);
order = "";
const [] = tracked;
const [,] = tracked;
log(order);
function defaults({ a, b = mark("pb", 2), ...rest }: any, [c, d = mark("pd", c)]: any = j("[5]")) { log(a, b, c, d, JSON.stringify(rest)); }
order = "";
defaults({ a: 1, z: 2 });
defaults({ a: 1, b: null }, [1, 2]);
log(order);
async function later(v: any) {
  const { p = await Promise.resolve("awaited"), q: [r = await Promise.resolve(3)] = [] } = v;
  log(p, r);
  const [s, t = await Promise.resolve("t")] = j("[1]");
  log(s, t);
}
later(j("{}")).then(() => log("done"));
function* gen(v: any): Generator<any, void, any> { const [a, b = yield "ask"] = v; yield `${a}:${b}`; }
const g = gen(j("[1]"));
log(g.next().value, g.next("sent").value);
