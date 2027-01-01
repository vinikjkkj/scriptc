interface Row { a?: string | null; b?: number; d?: number }
class Box { a: string | null = "x"; b = 1; d = 4 }
function use() { const held: any = new Box(); const view: Row = held; view.a = "direct"; held.b = 9; console.log(view.a, held.a, view.b, view); }
use();
