let n = 0;
Object.defineProperty(Object.prototype, "253", { get() { n++; return undefined; }, configurable: true });
const t: { [k: number]: number } = { 1: 1 };
const k: any = 253;
console.log(t[k], n);
