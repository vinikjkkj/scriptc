let n = 0;
const real = Buffer.byteLength;
(Buffer as any).byteLength = (s: string, e?: BufferEncoding): number => { n++; return real(s, e); };
console.log(Buffer.byteLength("ab", "utf8"), n);
