// A typed array's owner link, its cached ArrayBuffer and its own named properties share storage in the runtime: every pairing keeps Node's answers.
import { inspect } from "node:util";

function bufferOf(x: any): any { return x.buffer; }
function loose(x: Uint8Array): any { return x; }

function owners(): void {
  const a = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  console.log("owner", a.byteOffset, a.length, bufferOf(a) === bufferOf(a), bufferOf(a).byteLength);
  const s = a.subarray(2, 6);
  const t = s.subarray(1, 3);
  console.log("view", s.byteOffset, t.byteOffset, bufferOf(s) === bufferOf(a), bufferOf(t) === bufferOf(a), Array.from(t));
  t[0] = 40;
  console.log("aliased", a[3], s[1]);
  const d = new DataView(a.buffer, 4, 4);
  console.log("dataview", d.byteOffset, d.byteLength, d.getUint8(0), bufferOf(d) === bufferOf(a));
}

function windows(): void {
  const a = new Uint8Array(40);
  for (let i = 0; i < 3; i++) console.log("window again", bufferOf(a).byteLength);
  const keep = bufferOf(a);
  console.log("kept", keep === bufferOf(a), new Uint8Array(keep).length);
  const big = new Uint8Array(4096);
  const tail: Uint8Array = big.subarray(10);
  const head: Uint8Array = big.subarray(1);
  console.log("big", tail.byteOffset, bufferOf(big) === bufferOf(head), bufferOf(tail).byteLength);
}

function survive(): void {
  let v: Uint8Array;
  {
    const a = new Uint8Array([9, 8, 7, 6]);
    v = a.subarray(1, 3);
  }
  console.log("view outlives owner", Array.from(v), v.byteOffset, bufferOf(v).byteLength);
}

function props(): void {
  const owner: any = loose(Buffer.from("hello world"));
  const before = bufferOf(owner);
  owner.tag = "o";
  console.log("own on owner", owner.tag, bufferOf(owner) === before, owner.byteOffset >= 0);
  const view: any = owner.subarray(6);
  view.tag = "v";
  view.other = 2;
  console.log("own on view", view.tag, view.other, view.toString(), view.byteOffset - owner.byteOffset, bufferOf(view) === before);
  delete view.other;
  console.log("deleted", view.other, view.tag, view.toString());
  const late: any = loose(new Uint8Array([1, 2]));
  late.name = "n";
  console.log("window after own", bufferOf(late) === bufferOf(late), bufferOf(late).byteLength, late.name);
  const k = Symbol("k");
  late[k] = 5;
  console.log("symbol", late[k], Object.keys(late));
  console.log(inspect(view, { breakLength: 120 }).startsWith("<Buffer 77 6f 72 6c 64"), view.tag);
}

function churn(): void {
  let total = 0;
  for (let i = 0; i < 2000; i++) {
    const a = new Uint8Array(33);
    a[32] = i & 255;
    const s: any = loose(a.subarray(32));
    if (i % 3 === 0) s.mark = i;
    if (i % 5 === 0) total += bufferOf(a).byteLength;
    total += s[0] + (s.mark === i ? 1 : 0);
  }
  console.log("churn", total);
}

owners();
windows();
survive();
props();
churn();
