let n = 0;
const real = String.prototype.toString;
(String.prototype as any).toString = function (this: string): string { n++; return real.call(this); };
const xs: any[] = ["a", "b"];
for (const x of xs) console.log(x.toString());
console.log(n);
