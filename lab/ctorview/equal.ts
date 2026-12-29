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
import assert from "node:assert";
const src = make();
const v: Msg = src;
const w2: Msg = src;
const other: Msg = make();
console.log(v === w2, v === other, v === v, v !== w2);
const set = new Set<Msg>([v]);
set.add(w2);
console.log(set.size, set.has(w2), [v, other].indexOf(w2), [v].includes(w2));
const map = new Map<Msg, number>([[v, 1]]);
console.log(map.get(w2));
assert.deepStrictEqual({ ...v }, { ...other });
assert.strictEqual(v.text, "hi");
console.log("deep ok");
const u: unknown = v;
console.log(u === src);
