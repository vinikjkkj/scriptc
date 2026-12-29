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
const v: Msg = make();
const narrow: { text?: string | null } = v;
console.log(narrow.text, "text" in narrow);
function take(n: { num?: number | null }): void { console.log(n.num); }
take(v);
const list: { text?: string | null }[] = [v];
console.log(list[0]!.text, list.length);
const holder: { m: { sub?: { a: number } | null } } = { m: v };
console.log(holder.m.sub?.a);
