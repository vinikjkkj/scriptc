// One Object.assign onto an any-typed target opens the own-name gate for every Buffer method name of the program. The numeric reads and writes
// then split at run time: the direct accessor for a Buffer with no own property, the dynamic call for everything else, with Node's answers.
const open: any = {};
Object.assign(open, JSON.parse('{"a":1}'));
console.log(open.a);

function show(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, (e as Error).name, (e as { code?: string }).code, (e as Error).message);
  }
}

class Reader {
  private offset = 0;
  private buffer: Buffer;
  constructor(buffer: Buffer) {
    this.buffer = buffer;
  }
  int16(): number {
    const result = this.buffer.readInt16BE(this.offset);
    this.offset += 2;
    return result;
  }
  int32(): number {
    const result = this.buffer.readInt32BE(this.offset);
    this.offset += 4;
    return result;
  }
  uint32(): number {
    return this.buffer.readUInt32LE(this.offset) + 1;
  }
}

const w = Buffer.alloc(64);
w.writeInt16BE(-2, 0);
w.writeInt32BE(-70000, 2);
w.writeUInt32LE(4000000000, 6);
const r = new Reader(w);
console.log(r.int16(), r.int32(), r.uint32());
console.log(w.writeUInt8(200, 10), w.writeInt8(-3, 11), w.writeUInt16LE(513, 12), w.writeInt16LE(-513, 14), w.writeUInt16BE(65535, 16));
console.log(w.writeUInt32BE(16909060, 18), w.writeInt32LE(-1, 22), w.writeFloatBE(1.5, 26), w.writeFloatLE(-2.5, 30), w.writeDoubleBE(Math.PI, 34));
console.log(w.writeDoubleLE(-Math.E, 42), w.writeUIntBE(1193046, 50, 3), w.writeUIntLE(1193046, 53, 3), w.writeIntBE(-5, 56, 2), w.writeIntLE(-5, 58, 2));
console.log(w.readUInt8(10), w.readInt8(11), w.readUInt16LE(12), w.readInt16LE(14), w.readUInt16BE(16), w.readUInt32BE(18), w.readInt32LE(22));
console.log(w.readFloatBE(26), w.readFloatLE(30), w.readDoubleBE(34), w.readDoubleLE(42));
console.log(w.readUIntBE(50, 3), w.readUIntLE(53, 3), w.readIntBE(56, 2), w.readIntLE(58, 2));
console.log(w.readUInt8(), w.readInt32BE());
w.writeUInt8(7);
console.log(w.readUInt8(), w.toString("hex"));

show("past end", () => w.readInt32BE(61));
show("negative", () => w.readUInt8(-1));
show("fraction", () => w.readUInt16BE(1.5));
show("nan", () => w.readUInt16BE(NaN));
show("far", () => w.readUInt32LE(1e9));
show("write value", () => w.writeUInt8(300, 0));
show("write offset", () => w.writeUInt32BE(1, 61));
show("var length", () => w.readUIntBE(0, 7));
show("empty", () => Buffer.alloc(0).readUInt8(0));
show("any number offset", () => {
  const off: any = JSON.parse("1");
  return w.readUInt8(off);
});

const plain = new Uint8Array(8);
show("not a buffer", () => {
  try {
    (plain as Buffer).readInt32BE(0);
    return "read";
  } catch (e) {
    return (e as Error).name;
  }
});
show("not a buffer, write", () => {
  try {
    (plain as Buffer).writeUInt32BE(1, 0);
    return "written";
  } catch (e) {
    return (e as Error).name;
  }
});

// An own property set after the first call of the same site.
const owned = Buffer.alloc(4);
function first(b: Buffer): number {
  return b.readUInt8(0);
}
console.log(first(owned));
const key = "readUInt8";
(owned as any)[key] = function () {
  return 42;
};
console.log(first(owned), first(w), owned.readUInt8(0));
const writeKey = "writeUInt8";
(owned as any)[writeKey] = function () {
  console.log("own write ran");
  return 9;
};
owned.writeUInt8(1, 0);
console.log(owned.writeUInt8(1, 0), owned[0]);
