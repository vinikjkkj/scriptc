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
const bad = make();
bad.num = "not a number";
let where = "cast";
try {
  const v: Msg = bad;
  where = "read-text";
  console.log(v.text);
  where = "read-num";
  console.log(v.num);
  console.log("no throw");
} catch (err) { console.log("threw at", where, (err as Error).constructor.name, (err as Error).message); }
