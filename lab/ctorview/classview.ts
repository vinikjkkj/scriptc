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
class Peer {
  name = "n";
  hits = 0;
  greet(): string { return "hello " + this.name; }
}
interface G { name: string; hits: number; greet(): string }
function use(g: G): void { console.log(g.name, g.hits); }
const p = new Peer();
const g: G = p;
p.hits = 2;
use(g);
console.log(g.greet());
interface D { name?: string | null; hits?: number | null }
const F: any = function (this: any) {};
F.prototype.name = null;
F.prototype.hits = null;
const o: any = new F();
o.name = "ctor";
o.hits = 4;
const d: D = o;
console.log(d.name, d.hits, JSON.stringify(d));
const dp: D = p;
console.log(dp.name, dp.hits);
