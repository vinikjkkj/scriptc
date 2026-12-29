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
let reads = 0;
Object.defineProperty(Message.prototype, "late", { get() { reads++; return "g" + reads; }, enumerable: true, configurable: true });
interface L { text?: string | null; late?: string | null }
const v: L = make();
console.log("after cast", reads);
console.log(v.late, v.late, reads);
console.log(JSON.stringify(v), reads);
const u: L | undefined = make();
console.log("after union cast", reads);
console.log(u?.late, reads);
