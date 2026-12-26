type Opts = { a?: number; b?: string; c?: boolean; n: number };
function show(label: string, r: object): void {
  console.log(label, Object.keys(r).sort().join(","), JSON.stringify(r));
}
const base: Opts = { a: 1, b: "base", c: true, n: 0 };
const undef: Opts = { a: undefined, b: undefined, c: undefined, n: 1 };
const absent: Opts = { n: 2 };
const value: Opts = { a: 7, b: "user", c: false, n: 3 };
for (const [name, u] of [["undef", undef], ["absent", absent], ["value", value]] as const) {
  const { n, ...rest } = u;
  console.log("rest", name, n, Object.keys(rest).sort().join(","), "a" in rest, "b" in rest);
  show("restspread " + name, { ...base, ...rest, n });
}
for (const { a, ...others } of [undef, absent]) console.log("of", a, Object.keys(others).sort().join(","));
function f({ n, ...rest }: Opts): void { console.log("param", n, Object.keys(rest).sort().join(",")); }
f(undef);
f(absent);
let n = 0;
let tail: { a?: number; b?: string; c?: boolean } = {};
({ n, ...tail } = undef);
console.log("assign", n, Object.keys(tail).sort().join(","));
class K { a?: number = undefined; b = 2; }
const { b, ...fromClass } = new K();
console.log("class", b, Object.keys(fromClass).join(","), "a" in fromClass);
const [h, ...t] = [undefined, undefined, 3] as (number | undefined)[];
console.log("array", h, t.length, t[0], t[1]);
