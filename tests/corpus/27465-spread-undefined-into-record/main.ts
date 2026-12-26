// untyped objects, and one of each
type Dyn = Record<string, unknown>;
type Opts = { a?: number; b?: string; n: number };
function show(label: string, r: Dyn): void {
  console.log(label, String(r.a), String(r.b), "a" in r, "b" in r, Object.keys(r).sort().join(","), JSON.stringify(r));
}
const dbase: Dyn = JSON.parse('{"a":1,"b":"base","n":0}') as Dyn;
const dundef: Dyn = JSON.parse('{"n":1}') as Dyn; dundef.a = undefined; dundef.b = undefined;
const dabsent: Dyn = JSON.parse('{"n":2}') as Dyn;
const dvalue: Dyn = JSON.parse('{"a":7,"b":"user","n":3}') as Dyn;
const base: Opts = { a: 1, b: "base", n: 0 };
const undef: Opts = { a: undefined, b: undefined, n: 1 };
const absent: Opts = { n: 2 };
const value: Opts = { a: 7, b: "user", n: 3 };
const cases: [string, Dyn, Opts][] = [["undef", dundef, undef], ["absent", dabsent, absent], ["value", dvalue, value]];
for (const [name, d, t] of cases) {
  show("dyn-dyn spread " + name, { ...dbase, ...d });
  show("dyn-dyn assign " + name, Object.assign({ ...dbase }, d));
  show("typed-dyn spread " + name, { ...base, ...d });
  show("dyn-typed spread " + name, { ...dbase, ...t });
  show("dyn-typed assign " + name, Object.assign({ ...dbase }, t));
  const { a = 100, b = "dflt" } = d;
  console.log("dyn destr " + name, a, b);
  const asdyn = t as unknown as Dyn;
  show("typed-as-Dyn spread " + name, { ...dbase, ...asdyn });
}
function merge(u: Dyn): Dyn { return { ...dbase, ...u }; }
show("param typed undef", merge(undef));
show("param typed absent", merge(absent));
const ct: Opts = { a: undefined, b: undefined, n: 1 };
const cu: unknown = ct;
console.log("unk", Object.keys(cu as object).join(), JSON.stringify(cu));
const cd = ct as unknown as Dyn;
console.log("cast", Object.keys(cd).join(), "a" in cd);
const cbase: Dyn = JSON.parse('{"a":5}') as Dyn;
console.log("spread", JSON.stringify({ ...cbase, ...ct }), Object.keys({ ...cbase, ...ct }).join());
const cx: Dyn = { ...cbase, ...ct };
console.log("spreadv", String(cx.a));
console.log("assign", String(Object.assign({ ...cbase }, ct).a));
function cm(v: Dyn): void { console.log("param", String({ ...cbase, ...v }.a), Object.keys(v).join()); }
cm(ct);
