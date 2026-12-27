// A subclass of Uint8Array overriding a method, called through a variable of the base type, beside a write that gates that name.
const other = Buffer.from("x");
Object.assign(other, { tag: 1 });

class Tagged extends Uint8Array {
  override toString(): string {
    return "tagged " + this.length;
  }
}
function read(u: Uint8Array): string {
  return u.toString();
}
console.log(read(new Tagged(3)), read(new Uint8Array([1, 2])));
