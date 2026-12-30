interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }
class Box { a: string | null = "x"; b = 1; d = 4 }
function asRow(h: any): Row { return h; }
function open(): { held: any; view: Row } { const held: any = new Box(); const view = asRow(held); return { held, view }; }
function show(tag: string, held: any, view: Row): void { console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e); }
const w = open();
interface S { a?: string; c?: string }
class Two { a = "x"; c = "y" }
const h2: any = new Two();
const s: S = h2;
for (const [k, val] of Object.entries(s)) console.log(k, val);
console.log(Object.values(s).join(","));
