let calls = 0;
const real = Buffer.byteLength;
(Buffer as any).byteLength = (s: string) => { calls++; return real(s); };
let n = 0;
for (let i = 0; i < 3; i++) n += Buffer.byteLength("abc");
console.log(calls, n);
