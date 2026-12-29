class Tag { name = "t" }
const boxed: any = new Tag();
const tag = boxed as { name: string };
console.log(tag.name);

interface Msg { text?: string | null; num?: number | null; sub?: { a: number } | null; late?: string | null }
const Message: any = function (this: any) {};
Message.prototype.text = null;
Message.prototype.num = null;
Message.prototype.sub = null;
let reads = 0;
Object.defineProperty(Message.prototype, "late", { get() { reads++; return "g" + reads; }, enumerable: true, configurable: true });

function make(): any { const m: any = new Message(); m.text = "hi"; return m; }
function show(tagline: string, m: Msg): void {
  console.log(tagline, m.text, m.num, m.sub === null ? "null" : m.sub?.a, m.late, reads, Object.keys(m).join("|"), JSON.stringify(m), "num" in m, "text" in m);
}

const src = make();
const view: Msg = src;
console.log("reads after cast", reads);
show("first", view);
src.num = 5; src.sub = { a: 2 };
show("written", view);
view.text = "through";
console.log("source", src.text, Object.keys(src).join("|"));
delete src.text;
show("deleted", view);
src.text = undefined;
show("undef", view);
const fv: Msg = make();
show("second", fv);
const maybe = (x: any): Msg | undefined => x;
const u = maybe(make());
console.log("union", u?.text, u?.num, maybe(undefined));
const either = (x: any): Msg | string => x;
const e = either(make());
console.log("either", typeof e === "string" ? e : e.text);
const spread = { ...view };
console.log("spread", JSON.stringify(spread));
const narrow: { text?: string | null } = view;
console.log("narrow", narrow.text, JSON.stringify(narrow));
console.log("equal", view === (src as Msg), view === view);
console.log(view);
const clone = structuredClone(src);
console.log("clone", JSON.stringify(clone));
const bag: unknown = view;
console.log("cross", JSON.stringify(bag), Object.keys(bag as object).join("|"));
const list: Msg[] = [view, fv];
console.log("list", JSON.stringify(list), list.map((m) => m.text).join(","));
const map = new Map<Msg, number>([[view, 1]]);
console.log("map", map.get(view));


// A class instance read through the same shape: a write through the view reaches the object.
class Boxed { text: string | null = "c"; num: number | null = null }
const held: any = new Boxed();
const seen: Msg = held;
seen.text = "written through";
seen.num = 3;
console.log("class", held.text, held.num, seen.text, seen.num, Object.keys(seen).join("|"));
