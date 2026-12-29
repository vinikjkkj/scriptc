interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }
const plain: Row = { a: "p" };
plain.c = "late";
plain.b = 2;
console.log("plain", Object.keys(plain).join("|"), JSON.stringify(plain));
class Box { a: string | null = "x"; b = 1; d = 4 }
function open(): { held: any; view: Row } { const held: any = new Box(); const view: Row = held; return { held, view }; }
function show(tag: string, held: any, view: Row): void { console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e); }
const w = open();
interface N { a?: string | null; c?: string; d?: number }
const n: N = { a: "q" };
n.c = "late";
n.d = 1;
console.log(Object.keys(n).join("|"));
const nv: N = w.view;
console.log(nv.a, nv.d, "c" in nv);
nv.c = "narrow";
show("through narrow", w.held, w.view);
