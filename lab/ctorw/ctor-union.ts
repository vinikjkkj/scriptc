interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }
const plain: Row = { a: "p" };
plain.c = "late";
plain.b = 2;
console.log("plain", Object.keys(plain).join("|"), JSON.stringify(plain));
class LaneTag { tag = "t" }
const laneBoxed: any = new LaneTag();
console.log((laneBoxed as { tag: string }).tag);
const Box: any = function (this: any) {};
function open(): { held: any; view: Row } { const held: any = new Box(); held.a = "x"; held.b = 1; held.d = 4; const view: Row = held; return { held, view }; }
function show(tag: string, held: any, view: Row): void { console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e); }
const w = open();
const pick = (r: Row | undefined): Row | undefined => r;
const u = pick(w.view);
if (u) { u.a = "union"; u.c = "uc"; console.log(u.a, u.c, Object.keys(u).join("|"), JSON.stringify(u)); }
show("union", w.held, w.view);
const s: Row | string = w.view;
if (typeof s !== "string") { s.e = "se"; console.log(JSON.stringify(s)); }
show("either", w.held, w.view);
