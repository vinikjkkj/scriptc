interface Cell { code: number }
type N = "a" | "b" | "c";
const acc = {} as Record<N, Cell>;
acc.a = { code: 1 };
console.log(acc.b === undefined ? "undefined" : "value");
