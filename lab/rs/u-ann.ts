function pick(n: number): string | Uint8Array {
  return n > 100 ? "text" : new Uint8Array([9, 8]);
}
const a = pick(process.argv.length);
console.log(typeof a, a.length);
const b: string | Uint8Array = process.argv.length > 100 ? "text" : new Uint8Array([7]);
console.log(typeof b, b.length);
