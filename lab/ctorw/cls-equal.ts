interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }
const plain: Row = { a: "p" };
plain.c = "late";
plain.b = 2;
console.log("plain", Object.keys(plain).join("|"), JSON.stringify(plain));
class Box { a: string | null = "x"; b = 1; d = 4 }
function open(): { held: any; view: Row } { const held: any = new Box(); const view: Row = held; return { held, view }; }
function show(tag: string, held: any, view: Row): void { console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e); }
const w = open();
const again: Row = w.held;
const other = open();
console.log(w.view === again, w.view === other.view, w.view !== again);
const arr = [w.view];
console.log(arr.includes(again), arr.indexOf(other.view));
const m = new Map<Row, number>([[w.view, 1]]);
console.log(m.get(again), m.has(other.view));
