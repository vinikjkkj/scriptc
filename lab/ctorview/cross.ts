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
const src = make();
const v: Msg = src;
const bag: unknown = v;
console.log(JSON.stringify(bag), Object.keys(bag as object).join("|"), bag === src);
const d: any = v;
d.text = "via any";
console.log(src.text, v.text);
const c = structuredClone(v);
console.log(JSON.stringify(c), c.text, c.num);
console.log(Object.getPrototypeOf(d) === Message.prototype, d instanceof Message);
const n: { sub?: { a: number } | null } = v;
console.log(n.sub?.a);
