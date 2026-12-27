// A write that can put a named own property on SOME bytes value makes subarray, slice and toString look at the receiver: a value with an
// own property answers it, and a value whose run-time flavor is not the one its static type says takes the method its flavor has. Receiver
// and arguments are evaluated once.
function show(b: Buffer, from: number, to: number): void {
  console.log(String(b.subarray(from, to)), String(b.slice(from, to)), b.toString(), b.toString("hex", from, to));
}

const plain = Buffer.from("abcdefgh");
show(plain, 1, 4);

const assigned = Buffer.from("ijklmnop");
Object.assign(assigned as any, { toString: () => "own-assign" });
show(assigned, 1, 4);

const defined = Buffer.from("qrstuvwx");
(defined as any).subarray = (a: number, b: number) => Buffer.from("own-subarray " + a + " " + b);
show(defined, 1, 4);

const computed = Buffer.from("yzABCDEF");
const table: any = computed;
const names: string[] = ["sli", "ce"];
table[names.join("")] = (a: number, b: number) => Buffer.from("own-computed " + a + " " + b);
show(computed, 1, 4);

const direct = Buffer.from("GHIJKLMN");
(direct as any).toString = () => "own-direct";
show(direct, 1, 4);

