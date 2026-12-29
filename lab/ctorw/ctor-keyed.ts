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
const ka = "a" as keyof Row;
const kc = "c" as keyof Row;
function put<K extends keyof Row>(r: Row, k: K, v: Row[K]): void { r[k] = v; }
put(w.view, ka as "a", "keyed");
show("declared", w.held, w.view);
put(w.view, kc as "c", "added");
show("absent", w.held, w.view);
console.log(Object.keys(w.view).join("|"), JSON.stringify(w.view));
