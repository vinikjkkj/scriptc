interface Row { a?: string; b?: number; c?: string }
function asRow(x: any): Row { return x; }
function ask(tag: string, v: Row): void {
  console.log(tag, "in", "c" in v, "a" in v);
  console.log(tag, "own", Object.hasOwn(v, "c"), Object.hasOwn(v, "a"));
  console.log(tag, "keys", Object.keys(v).join("|"));
  console.log(tag, "spread", JSON.stringify({ ...v }), v.c);
  console.log(tag, "json", JSON.stringify(v));
}
class Box {
  a = "x";
  b = 1;
  c?: string = "had";
}
const held: any = new Box();
const view = asRow(held);
ask("cast", view);
try { delete held.c; console.log("deleted"); } catch (e) { console.log("threw", (e as Error).message); }
ask("after delete", view);
