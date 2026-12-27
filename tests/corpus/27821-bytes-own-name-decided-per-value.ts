// A write that can put a named own property on SOME bytes value makes subarray, slice and toString look at the receiver: a value with an
// own property answers it, and a value whose run-time flavor is not the one its static type says takes the method its flavor has. Receiver
// and arguments are evaluated once.
function show(b: Buffer, from: number, to: number): void {
  console.log(String(b.subarray(from, to)), String(b.slice(from, to)), b.toString(), b.toString("hex", from, to));
}

const plain = Buffer.from("abcdefgh");
show(plain, 1, 4);

const assigned = Buffer.from("ijklmnop");
(assigned as any).toString = () => "own-assign";
show(assigned, 1, 4);

const defined = Buffer.from("qrstuvwx");
(defined as any).subarray = (a: number, b: number) => Buffer.from("own-subarray " + a + " " + b);
(defined as any).slice = (a: number, b: number) => Buffer.from("own-slice " + a + " " + b);
show(defined, 1, 4);

const computed = Buffer.from("yzABCDEF");
const table: any = computed;
const names: string[] = ["sli", "ce"];
table[names.join("")] = (a: number, b: number) => Buffer.from("own-computed " + a + " " + b);
show(computed, 1, 4);

const direct = Buffer.from("GHIJKLMN");
(direct as any).toString = () => "own-direct";
show(direct, 1, 4);

// a Buffer held by a variable typed Uint8Array: its slice is a view, its toString decodes
const held: Uint8Array = Buffer.from("OPQRSTUV");
const cut = held.slice(1, 4);
cut[0] = 122;
console.log(held.join(","), cut.join(","), held.toString());
// a plain Uint8Array held by a variable typed Uint8Array: its slice is a copy
const real: Uint8Array = new Uint8Array([1, 2, 3, 4]);
const copy = real.slice(1, 3);
copy[0] = 9;
console.log(real.join(","), copy.join(","), real.toString());
// a plain Uint8Array asserted to be a Buffer
const posing = new Uint8Array([5, 6, 7]) as Buffer;
console.log(posing.toString(), String(posing.subarray(1, 2).length));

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
for (const b of [plain, assigned]) {
  console.log(String(pick(b).subarray(at(1), at(4))), pick(b).toString("utf8", at(0), at(3)));
}
console.log(receivers, args);

// an own method installed while the arguments are evaluated is not the one this call runs
const late = Buffer.from("WXYZ");
function install(): number {
  (late as any).subarray = () => Buffer.from("late-own");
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
(numbered as any).toString = () => 42;
function label(x: Buffer): string {
  return `<${x.toString()}>`;
}
console.log(label(numbered), label(plain));
