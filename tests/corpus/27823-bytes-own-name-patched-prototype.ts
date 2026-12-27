// A method patched onto Buffer.prototype, called through a typed variable, beside a write that gates that name.
const other = Buffer.from("x");
Object.assign(other, { tag: 1 });

(Buffer.prototype as any).toString = function (): string {
  return "patched";
};
function read(b: Buffer): string {
  return b.toString();
}
console.log(read(Buffer.from("abc")));
