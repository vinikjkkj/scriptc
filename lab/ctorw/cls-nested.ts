interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }
const plain: Row = { a: "p" };
plain.c = "late";
plain.b = 2;
console.log("plain", Object.keys(plain).join("|"), JSON.stringify(plain));
class Box { a: string | null = "x"; b = 1; d = 4 }
function open(): { held: any; view: Row } { const held: any = new Box(); const view: Row = held; return { held, view }; }
function show(tag: string, held: any, view: Row): void { console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e); }
const w = open();
interface Outer { inner?: Row; n?: number }
const plainOuter: Outer = {};
plainOuter.n = 1;
const h: any = w.held;
const box: any = { inner: h, n: 2 };
const o: Outer = box;
o.inner!.a = "nested";
o.inner!.c = "nc";
show("nested", w.held, w.view);
console.log(JSON.stringify(o), Object.keys(o.inner!).join("|"));
