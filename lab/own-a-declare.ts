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
  declare c?: string;
  setC(): void { this.c = "set"; }
}
const inst = new Box();
const view = asRow(inst);
ask("cast", view);
inst.setC();
ask("after method", view);
