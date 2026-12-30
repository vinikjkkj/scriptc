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
src.extra = 9;
console.log("added", JSON.stringify(v), Object.keys(v).join("|"));
src.num = 7;
console.log("written", v.num);
delete src.num;
console.log("deleted", v.num, "num" in v, JSON.stringify(v));
const oc = Object.create(Message.prototype);
oc.text = "created";
const v2: Msg = oc;
console.log("create", v2.text, v2.num, JSON.stringify(v2), Object.keys(v2).join("|"));
const frozen = Object.freeze({ text: "frozen", num: 1, sub: null });
const fv: Msg = frozen;
console.log("frozen", fv.text);
try { fv.text = "x"; console.log("wrote", fv.text, frozen.text); } catch (err) { console.log("threw", (err as Error).constructor.name); }
const G: any = function (this: any) {};
G.prototype = { text: "replaced", num: 1 };
const gv: Msg = new G();
console.log("replaced", gv.text, gv.num, JSON.stringify(gv), Object.keys(gv).join("|"));
