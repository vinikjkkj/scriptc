(Buffer as any).byteLength = (s: string): number => 1;
console.log(Buffer.byteLength("ab", "utf8"));
