// A write that can put a named own property on SOME bytes value makes subarray, slice and toString check the receiver: a value with an own
// property answers it, every other value takes the native method, and the receiver and arguments are evaluated once either way.
const plain = Buffer.from("abcdefgh");
const shadowed = Buffer.from("ijklmnop");
const table: any = shadowed;
Object.assign(table, { tag: 1 });
table.subarray = (a: number, b: number) => Buffer.from("own-sub " + a + " " + b);
table.toString = () => "own-string";

let receivers = 0;
let args = 0;
function pick(b: Buffer): Buffer {
  receivers += 1;
  return b;
}
function at(n: number): number {
  args += 1;
  return n;
}

for (const b of [plain, shadowed]) {
  console.log(String(pick(b).subarray(at(1), at(4))));
  console.log(String(pick(b).slice(at(2), at(5))));
  console.log(pick(b).toString());
  console.log(pick(b).toString("utf8", at(0), at(3)));
}
console.log(receivers, args);

class Cursor {
  reads = 0;
  constructor(private readonly data: Buffer, private readonly encoding: BufferEncoding) {}
  get bytes(): Buffer {
    this.reads += 1;
    return this.data;
  }
  take(from: number, to: number): string {
    return this.bytes.toString(this.encoding, from, to);
  }
}
const a = new Cursor(plain, "hex");
const b = new Cursor(shadowed, "utf8");
console.log(a.take(0, 4), b.take(0, 4), a.reads, b.reads);

const u = new Uint8Array([1, 2, 3, 4, 5]);
const view = u.subarray(1, 4);
view[0] = 9;
console.log(u.join(","), view.join(","), u.slice(0, 2).join(","));
