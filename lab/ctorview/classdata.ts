class LaneTag { tag = "t" }
const laneBoxed: any = new LaneTag();
const lane = laneBoxed as { tag: string };
console.log(lane.tag);
interface Msg { text?: string | null; num?: number | null; sub?: { a: number } | null }
const Message: any = function (this: any) {};
Message.prototype.text = null;
Message.prototype.num = null;
Message.prototype.sub = null;
function make(text = "hi"): any { const m: any = new Message(); m.text = text; m.num = 3; m.sub = { a: 1 }; return m; }
class Peer { name = "n"; hits = 0; tag(): string { return this.name; } }
interface D { name: string; hits: number; tag(): string }
const show = (d: D): void => console.log(d.name, d.hits, d.tag());
const p = new Peer();
const d: D = p;
p.name = "changed";
show(d);
const F: any = function (this: any) {};
F.prototype.name = "";
F.prototype.hits = 0;
interface N { name: string; hits: number }
const o: any = new F();
o.name = "ctor";
o.hits = 4;
const n: N = o;
console.log(n.name, n.hits, JSON.stringify(n));
o.hits = 5;
console.log(n.hits);
const dd: N = p;
console.log(dd.name, dd.hits, JSON.stringify(dd));
