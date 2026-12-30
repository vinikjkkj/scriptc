// typecount controls: one-kind, two-kind and key-order sites with known counts; boxes that die in their maker and boxes that escape.
const kept: any[] = [];
function oneKind(o: any): any { return o.alpha; }
function twoKind(o: any): any { return o.beta; }
function twoOrder(o: any): any { return o.gamma; }
function sum(a: any, b: any): any { return a + b; }
function look(v: any): number { return typeof v === "number" ? 1 : 0; }
function inside(i: number): number { const v: any = i + 100000.5; return look(v) + look(v) - 1; }
function escapes(i: number): void { const v: any = i + 200000.5; kept.push(v); }
let acc = 0;
for (let i = 0; i < 1000; i++) {
  acc += oneKind({ alpha: 1 }) as number;
  acc += twoKind(i % 2 === 0 ? { beta: 2 } : { beta: 2, extra: "x" }) as number;
  acc += twoOrder(i % 2 === 0 ? { gamma: 3, delta: 1 } : { delta: 1, gamma: 3 }) as number;
  acc += sum(i, 1) as number;
  acc += inside(i);
  escapes(i);
}
console.log(acc, kept.length, sum("a", "b"));
