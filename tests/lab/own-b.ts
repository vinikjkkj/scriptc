// A write that can put a named own property on SOME bytes value makes subarray, slice and toString look at the receiver: a value with an
// own property answers it, and a value whose run-time flavor is not the one its static type says takes the method its flavor has. Receiver
// and arguments are evaluated once.
function show(b: Buffer, from: number, to: number): void {
  console.log(String(b.subarray(from, to)), String(b.slice(from, to)), b.toString(), b.toString("hex", from, to));
}

const plain = Buffer.from("abcdefgh");
const assigned = Buffer.from("ijklmnop");
Object.assign(assigned as any, { toString: () => "own-assign" });
// an own method installed while the arguments are evaluated is not the one this call runs
const late = Buffer.from("WXYZ");
function install(): number {
  Object.assign(late as any, { subarray: () => Buffer.from("late-own") });
  return 1;
}
console.log(String(late.subarray(install(), 3)));
console.log(String(late.subarray(1, 3)));

class Cursor {
  reads = 0;
  private readonly data: Buffer;
  private readonly encoding: BufferEncoding;
  constructor(data: Buffer, encoding: BufferEncoding) {
    this.data = data;
    this.encoding = encoding;
  }
  get bytes(): Buffer {
    this.reads += 1;
    return this.data;
  }
  take(from: number, to: number): string {
    return this.bytes.toString(this.encoding, from, to);
  }
}
const a = new Cursor(plain, "hex");
const b = new Cursor(assigned, "utf8");
console.log(a.take(0, 4), b.take(0, 4), a.reads, b.reads);

const numbered = Buffer.from("nn");
Object.assign(numbered as any, { toString: () => 42 });
function label(x: Buffer): string {
  return `<${x.toString()}>`;
}
console.log(label(numbered), label(plain));
