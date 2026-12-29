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
interface T { x?: number; y?: number }
const t1: T = { x: 1, y: 2 };
const t2: T = { y: 3, x: 4 };
console.log(Object.keys(t1).join("|"), Object.keys(t2).join("|"));
const h: any = w.held;
h.y = 5;
h.x = 6;
const t: T = h;
console.log(Object.keys(t).join("|"), JSON.stringify(t), Object.entries(t).length);
t.x = 7;
console.log(h.x, t.x);
