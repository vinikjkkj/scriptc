interface Row { a?: string | null; b?: number; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function use() { const held: any = new Box(); const r: Row = held; r.a = "direct"; held.b = 9; console.log(r.a, held.a, r.b, r === held, r); }
use();
