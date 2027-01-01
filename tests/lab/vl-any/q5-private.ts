interface Row { a?: string | null; b?: number; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4; #s = 1; peek(): number { return this.#s } }
function open() { const box = new Box(); return { held: box, view: box as Row }; }
const w = open(); const v: Row = w.view; v.a = "direct"; w.held.b = 9;
console.log(v.a, w.held.a, v.b);
console.log(v);
