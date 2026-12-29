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
const maybe = (x: any): Msg | undefined => x;
const either = (x: any): Msg | string => x;
const u = maybe(make());
console.log(u?.text, u?.num, u?.sub?.a, maybe(undefined));
if (u) console.log("text" in u, JSON.stringify(u), Object.keys(u).join("|"));
const e = either(make());
console.log(typeof e === "string" ? e : e.text, JSON.stringify(e));
