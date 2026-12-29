// A dynamic local checked into a typed place is read where it lives. The value must outlive the check, the failed check and the local's own end.
class Box {
  n: number;
  constructor(n: number) {
    this.n = n;
  }
}

function take(b: Box): number {
  return b.n;
}

function pick(i: number): any {
  if (i % 5 === 0) return new Box(i);
  if (i % 5 === 1) return i * 2;
  if (i % 5 === 2) return "s" + String(i);
  if (i % 5 === 3) return JSON.parse('{"a":' + String(i) + ',"b":["x","y"]}');
  return new Uint8Array([i & 255, 7]);
}

type Rec = { a: number; b: string[] };

let total = 0;
let text = "";
const kept: string[] = [];
const boxes: Box[] = [];
for (let i = 0; i < 400; i++) {
  let v: any = pick(i);
  if (i % 5 === 0) {
    const b: Box = v;
    total += take(v) + b.n;
    boxes.push(v);
  } else if (i % 5 === 1) {
    const n: number = v;
    total += n;
  } else if (i % 5 === 2) {
    const s: string = v;
    let grown: string = v;
    grown += "!";
    text = grown;
    kept.push(s, v);
  } else if (i % 5 === 3) {
    const r: Rec = v;
    total += r.a + r.b.length;
  } else {
    const bytes: Uint8Array = v;
    total += bytes.length + bytes[1]!;
  }
  v = null;
}

const last: any = "stays";
try {
  const n: number = last;
  console.log(n.toFixed(1));
} catch (e) {
  console.log("threw");
}
const again: string = last;
console.log(total, text, kept.length, kept[kept.length - 1], boxes.length, boxes[boxes.length - 1]!.n, again, last);
