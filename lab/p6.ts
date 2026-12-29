class Box { tag = 1; static gone(n: number): number { return n + 1; } static kept(n: number): number { return n + 2; } }
export const GONE_STATIC = [Box.gone(1)];
function legacy(): number[] { const o: number[] = []; for (const v of [1, 2, 3]) o.push(Box.gone(v)); return o; }
export const GONE_PLAIN = legacy();
const key = "kept" as "gone" | "kept";
const boxed: any = Box;
console.log(boxed[key](2), new Box().tag);
const other = "gone" as "gone" | "kept";
console.log(boxed[other](5));
