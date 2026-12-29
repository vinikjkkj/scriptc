interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }
const plain: Row = { a: "p" };
plain.c = "late";
plain.b = 2;
console.log("plain", Object.keys(plain).join("|"), JSON.stringify(plain));
class LaneTag { tag = "t" }
const laneBoxed: any = new LaneTag();
console.log((laneBoxed as { tag: string }).tag);
const Box: any = function (this: any) {};
function open(): { held: any; view: Row } { const held: any = new Box(); held.a = "x"; held.b = 1; held.d = 4; const view: Row = held; return { held, view }; }
function show(tag: string, held: any, view: Row): void { console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e); }
const w = open();
interface Outer { inner: Row; n: number }
class Holder { inner: any = null; n = 2 }
const holder: any = new Holder();
holder.inner = w.held;
const o: Outer = holder;
o.inner.a = "nested";
o.inner.c = "nc";
show("nested", w.held, w.view);
console.log(o.n, JSON.stringify(o.inner), Object.keys(o.inner).join("|"));
