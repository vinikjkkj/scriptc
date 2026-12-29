class Box { tag = 1; static gone(n: number): number { return n + 1; } static kept(n: number): number { return n + 2; } }
export const GONE_STATIC = [Box.gone(1)];
function legacy(): number[] { const o: number[] = []; for (const v of [1, 2, 3]) o.push(Box.gone(v)); return o; }
export const GONE_PLAIN = legacy();
const key = "kept" as "gone" | "kept";
function call(o: any, k: string): number { return o[k](2); }
console.log(call(Box, key), new Box().tag);
console.log(call(Box, "gone"));
