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
const s = { ...v };
console.log(JSON.stringify(s), s.text, s.num, s.sub?.a);
const t = { ...v, extra: 1 };
console.log(JSON.stringify(t), t.text);
const { text, ...rest } = v;
console.log(text, JSON.stringify(rest));
