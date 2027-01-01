interface Row { a?: string | null; b?: number; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function cast(h: any): Row { return h }
function open() { const held = new Box(); return { held, view: cast(held) }; }
const w = open(); const v: Row = w.view; v.a = "direct"; const h = w.held; h.b = 9;
console.log(v.a, w.held.a, v.b, v === (w.held as Row));
console.log(v);
