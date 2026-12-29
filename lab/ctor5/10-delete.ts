interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }
class Box { a: string | null = "x"; b = 1; d = 4 }
function asRow(h: any): Row { return h; }
function open(): { held: any; view: Row } { const held: any = new Box(); const view = asRow(held); return { held, view }; }
function show(tag: string, held: any, view: Row): void { console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e); }
const w = open();
function drop(r: Row, k: keyof Row): void { delete r[k]; }
drop(w.view, "d");
show("deleted", w.held, w.view);
console.log(JSON.stringify(w.view));
