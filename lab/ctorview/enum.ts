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
for (const k in v) console.log("forin", k, (v as Record<string, unknown>)[k] === undefined);
console.log(Object.keys(v).join("|"));
console.log("text" in v, "num" in v, "nope" in v, Object.prototype.hasOwnProperty.call(v, "text"), Object.hasOwn(v, "num"));
const keys: (keyof Msg)[] = ["text", "num", "sub"];
for (const k of keys) console.log(k, v[k] === undefined, v[k] === null);
console.log(JSON.stringify(Object.assign({}, v)));
console.log(Object.getOwnPropertyNames(v).join("|"));
