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
type A = { kind: "a"; x?: number | null };
type B = { kind: "b"; y?: string | null };
const K: any = function (this: any) {};
K.prototype.x = null;
K.prototype.y = null;
const mk = (kind: string): any => { const o = new K(); o.kind = kind; o.x = 5; o.y = "why"; return o; };
const pick = (o: any): A | B => o;
for (const k of ["a", "b"]) {
  const r = pick(mk(k));
  if (r.kind === "a") console.log("a", r.x, JSON.stringify(r)); else console.log("b", r.y, JSON.stringify(r));
  console.log("x" in r, "y" in r, r.kind);
}
const arr = [mk("a"), mk("b")] as (A | B)[];
console.log(arr.map((r) => r.kind).join(","), JSON.stringify(arr));
