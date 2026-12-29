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
const s: { [k: string]: unknown } = { ...v, other: 1 };
console.log(JSON.stringify(s), Object.keys(s).join("|"));
const r: Record<string, unknown> = { other: 2 };
const t: Record<string, unknown> = { ...r, ...v };
console.log(JSON.stringify(t));
console.log(v.text, v.num);
